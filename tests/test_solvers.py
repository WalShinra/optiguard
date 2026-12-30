"""Tests for OPSD and CVRPLIB solvers and strict feasibility constraints."""

from __future__ import annotations

import math
from pathlib import Path

import pytest

from optiguard.parsers import euc_2d_distance, load_cvrp_instance, load_opsd_instance
from optiguard.solver import (
    CVRP_METAHEURISTICS,
    solve_cvrp,
    solve_cvrp_metaheuristics,
    solve_opsd,
)

DATA_DIR = Path(__file__).resolve().parent.parent / "data" / "real"


def test_opsd_solver_blocks_failing_raw_instance() -> None:
    raw = load_opsd_instance(DATA_DIR / "opsd" / "de_lu_raw_issues.json")
    res = solve_opsd(raw, method="ortools", enforce_gate=True)
    assert res.status == "BLOCKED"
    assert res.feasible is False
    assert res.audit_status == "FAIL"
    assert "OPSD_MISSING_VALUE" in res.metrics["audit_errors"]


@pytest.mark.parametrize(
    ("filename", "expected_backend"),
    [
        ("de_lu_summer_2020.json", "GLOP"),
        ("de_lu_winter_2020.json", "GLOP"),
        ("de_lu_spring_neg_2020.json", "CBC+GLOP"),
        ("dk_1_summer_2020.json", "GLOP"),
    ],
)
def test_opsd_solvers_economic_hierarchy_kkt_duality_and_physics(
    filename: str, expected_backend: str
) -> None:
    inst = load_opsd_instance(DATA_DIR / "opsd" / filename)
    greedy = solve_opsd(inst, method="greedy")
    quantile = solve_opsd(inst, method="quantile_arb")
    mpc = solve_opsd(inst, method="rolling_mpc")
    ortools = solve_opsd(inst, method="ortools")

    assert greedy.feasible is True
    assert quantile.feasible is True
    assert mpc.feasible is True
    assert ortools.feasible is True
    assert ortools.status == "OPTIMAL"
    assert ortools.metrics["solver_backend"] == expected_backend
    assert ortools.metrics["glop_status"] == "OPTIMAL"
    assert ortools.metrics["lp_kkt_gap_eur"] <= 1e-3
    assert ortools.metrics["kkt_certified"] is True
    assert ortools.metrics["duality_gap_eur"] <= 1e-3
    if expected_backend == "CBC+GLOP":
        assert ortools.metrics["cbc_status"] == "OPTIMAL"
        assert ortools.metrics["kkt_scope"] == "fixed_binary_lp_subproblem"
        assert ortools.metrics["milp_globally_optimal"] is True
    else:
        assert ortools.metrics["cbc_status"] is None
        assert ortools.metrics["kkt_scope"] == "global_convex_lp"
        assert ortools.metrics["milp_globally_optimal"] is None

    assert greedy.objective_value is not None
    assert quantile.objective_value is not None
    assert mpc.objective_value is not None
    assert ortools.objective_value is not None

    # Monotone information and optimization hierarchy: Greedy > Quantile Arb > 24h MPC >= 168h LP
    assert greedy.objective_value > quantile.objective_value
    assert quantile.objective_value > mpc.objective_value
    assert mpc.objective_value >= ortools.objective_value
    assert len(ortools.schedule) == 168
    assert len(mpc.schedule) == 168
    assert len(quantile.schedule) == 168
    assert all(step.shadow_price_eur_mwh is None for step in greedy.schedule)

    sys_cfg = inst.system
    eta_half = math.sqrt(sys_cfg.battery_efficiency)

    for res in (quantile, mpc, ortools):
        soc = sys_cfg.battery_initial_soc_mwh
        for step in res.schedule:
            assert 0.0 <= step.thermal_mw <= sys_cfg.installed_thermal_capacity_mw + 1e-2
            assert 0.0 <= step.battery_charge_mw <= sys_cfg.battery_max_power_mw + 1e-2
            assert 0.0 <= step.battery_discharge_mw <= sys_cfg.battery_max_power_mw + 1e-2
            assert not (step.battery_charge_mw > 1e-2 and step.battery_discharge_mw > 1e-2)
            lhs = (
                step.thermal_mw
                + step.battery_discharge_mw
                - step.battery_charge_mw
                - step.curtailment_mw
            )
            assert math.isclose(lhs, step.net_load_mw, abs_tol=0.1)
            expected_soc = (
                soc + eta_half * step.battery_charge_mw - step.battery_discharge_mw / eta_half
            )
            assert 0.0 <= step.battery_soc_mwh <= sys_cfg.battery_capacity_mwh + 0.1
            assert math.isclose(step.battery_soc_mwh, expected_soc, abs_tol=0.1)
            soc = expected_soc
        assert soc >= sys_cfg.battery_initial_soc_mwh - 0.1

    for step in ortools.schedule:
        assert step.shadow_price_eur_mwh is not None
        assert math.isfinite(step.shadow_price_eur_mwh)
        if expected_backend == "GLOP":
            assert -1e-6 <= step.shadow_price_eur_mwh <= step.price_eur_mwh + 1e-3
        if step.curtailment_mw > 1e-2 and step.price_eur_mwh >= 0:
            assert math.isclose(step.shadow_price_eur_mwh, 0.0, abs_tol=1e-3)

    if filename == "dk_1_summer_2020.json":
        assert ortools.metrics["shadow_price_divergent_hours"] > 0


def test_opsd_cbc_feasible_never_reported_as_globally_optimal(monkeypatch) -> None:
    """When CBC stops at FEASIBLE, overall status must be FEASIBLE even if fixed-mode GLOP is OPTIMAL."""
    from ortools.linear_solver import pywraplp

    inst = load_opsd_instance(DATA_DIR / "opsd" / "de_lu_spring_neg_2020.json")
    orig_create = pywraplp.Solver.CreateSolver

    class _FeasibleCbcProxy:
        def __init__(self, inner):
            self._inner = inner

        def Solve(self):
            real_status = self._inner.Solve()
            assert real_status in (pywraplp.Solver.OPTIMAL, pywraplp.Solver.FEASIBLE)
            return pywraplp.Solver.FEASIBLE

        def __getattr__(self, name: str):
            return getattr(self._inner, name)

    def _patched_create(solver_id: str):
        inner = orig_create(solver_id)
        if solver_id == "CBC" and inner is not None:
            return _FeasibleCbcProxy(inner)
        return inner

    monkeypatch.setattr(pywraplp.Solver, "CreateSolver", staticmethod(_patched_create))

    res = solve_opsd(inst, method="ortools")
    assert res.feasible is True
    assert res.status == "FEASIBLE"
    assert res.metrics["solver_backend"] == "CBC+GLOP"
    assert res.metrics["cbc_status"] == "FEASIBLE"
    assert res.metrics["glop_status"] == "OPTIMAL"
    assert res.metrics["lp_kkt_gap_eur"] <= 1e-3
    assert res.metrics["kkt_scope"] == "fixed_binary_lp_subproblem"
    assert res.metrics["milp_globally_optimal"] is False


def _assert_cvrp_routes_strictly_feasible(inst, result) -> None:
    assert result.feasible is True
    assert result.objective_value is not None

    node_map = {n.node_id: n for n in inst.nodes}
    depot_id = inst.depot_id
    visited_customers: list[int] = []
    total_dist = 0

    for route in result.routes:
        assert route.node_ids[0] == depot_id
        assert route.node_ids[-1] == depot_id
        customers = route.node_ids[1:-1]
        assert len(customers) > 0
        load = sum(node_map[cid].demand or 0 for cid in customers)
        assert load == route.load
        assert load <= inst.capacity

        r_dist = 0
        for a, b in zip(route.node_ids, route.node_ids[1:]):
            r_dist += euc_2d_distance(node_map[a], node_map[b])
        assert r_dist == route.distance
        total_dist += r_dist
        visited_customers.extend(customers)

    expected_customers = {n.node_id for n in inst.nodes if n.node_id != depot_id}
    assert len(visited_customers) == len(expected_customers)
    assert set(visited_customers) == expected_customers
    assert total_dist == int(result.objective_value)

    if inst.bks is not None:
        expected_gap = round(100.0 * (total_dist - inst.bks.cost) / inst.bks.cost, 3)
        assert result.gap_to_bks_pct == expected_gap
        # Cannot beat proven optimal BKS on Set A / Set X
        assert total_dist >= inst.bks.cost


@pytest.mark.parametrize(
    "name",
    ["A-n32-k5", "A-n45-k6", "A-n60-k9", "X-n101-k25", "X-n115-k10"],
)
def test_cvrp_solvers_feasibility_and_progression(name: str) -> None:
    inst = load_cvrp_instance(DATA_DIR / "cvrplib" / f"{name}.vrp")

    greedy = solve_cvrp(inst, method="greedy")
    local = solve_cvrp(inst, method="local_search")
    alns = solve_cvrp(inst, method="alns_mip", time_limit_s=0.6)
    ortools = solve_cvrp(inst, method="ortools", time_limit_s=0.8)

    _assert_cvrp_routes_strictly_feasible(inst, greedy)
    _assert_cvrp_routes_strictly_feasible(inst, local)
    _assert_cvrp_routes_strictly_feasible(inst, alns)
    _assert_cvrp_routes_strictly_feasible(inst, ortools)

    assert alns.lower_bound is not None
    assert inst.bks is not None
    assert 0 < alns.lower_bound <= inst.bks.cost

    # Local search must match or improve greedy
    assert local.objective_value <= greedy.objective_value  # type: ignore[operator]
    # ALNS-MIP and OR-Tools must respect the fleet limit policy and beat greedy
    assert alns.metrics["within_fleet_limit"] is True
    assert ortools.metrics["within_fleet_limit"] is True
    assert alns.objective_value < local.objective_value  # type: ignore[operator]
    assert ortools.objective_value < greedy.objective_value  # type: ignore[operator]


@pytest.mark.parametrize("name", ["A-n32-k5", "X-n101-k25"])
def test_cvrp_anytime_convergence_profiles_four_metaheuristics(name: str) -> None:
    inst = load_cvrp_instance(DATA_DIR / "cvrplib" / f"{name}.vrp")
    best_res, profile = solve_cvrp_metaheuristics(inst, time_limit_s=0.5)

    _assert_cvrp_routes_strictly_feasible(inst, best_res)
    assert profile.instance_name == name
    assert profile.bks_cost == float(inst.bks.cost)  # type: ignore[union-attr]
    assert profile.held_karp_lb is not None and profile.held_karp_lb <= profile.bks_cost
    assert profile.time_limit_ms == 500
    assert set(profile.metaheuristics.keys()) == set(CVRP_METAHEURISTICS)
    assert profile.best_metaheuristic in CVRP_METAHEURISTICS
    assert best_res.metrics["metaheuristic"] == profile.best_metaheuristic

    feasible_costs: list[float] = []
    for meta_name in CVRP_METAHEURISTICS:
        mp = profile.metaheuristics[meta_name]
        assert mp.metaheuristic == meta_name
        assert mp.feasible is True
        assert mp.final_cost is not None
        assert mp.runtime_ms > 0.0
        assert len(mp.trajectory) >= 1
        assert mp.trajectory[-1].cost == mp.final_cost

        expected_gap = round(
            100.0 * (mp.final_cost - inst.bks.cost) / inst.bks.cost,  # type: ignore[union-attr]
            3,
        )
        assert mp.gap_to_bks_pct == expected_gap
        assert mp.final_cost >= inst.bks.cost  # type: ignore[union-attr]

        for prev, curr in zip(mp.trajectory, mp.trajectory[1:]):
            assert curr.elapsed_ms >= prev.elapsed_ms >= 0.0
            assert curr.cost < prev.cost

        feasible_costs.append(mp.final_cost)

    # Best metaheuristic solution must be selected as the primary displayed route set
    assert best_res.objective_value == min(feasible_costs)


@pytest.mark.parametrize(
    "name",
    ["A-n32-k5", "A-n45-k6", "A-n60-k9", "X-n101-k25", "X-n115-k10"],
)
def test_cvrp_lower_bounds_strictly_valid_against_bks(name: str) -> None:
    """Verify Held-Karp k-forest LB, radial capacity LB, and max combination satisfy lower_bound <= BKS."""
    from optiguard.alns import (
        compute_held_karp_cvrp_lb,
        compute_held_karp_k_forest_lb,
        compute_radial_capacity_lb,
    )
    from optiguard.solver import _build_distance_matrix, _resolve_ortools_cvrp_setup

    inst = load_cvrp_instance(DATA_DIR / "cvrplib" / f"{name}.vrp")
    assert inst.bks is not None

    nodes = sorted(inst.nodes, key=lambda n: n.node_id)
    depot_idx = next(i for i, n in enumerate(nodes) if n.node_id == inst.depot_id)
    demands = [n.demand or 0 for n in nodes]
    dist = _build_distance_matrix(nodes)
    target_vehicles, fixed_fleet, _, _ = _resolve_ortools_cvrp_setup(inst, demands)
    fixed_k = target_vehicles if fixed_fleet else None

    lb_hk = compute_held_karp_k_forest_lb(
        depot_idx=depot_idx,
        demands=demands,
        capacity=inst.capacity,
        dist=dist,
        fixed_vehicles=fixed_k,
    )
    lb_radial = compute_radial_capacity_lb(
        depot_idx=depot_idx,
        demands=demands,
        capacity=inst.capacity,
        nodes=nodes,
        fixed_vehicles=fixed_k,
    )
    lb_combined = compute_held_karp_cvrp_lb(
        depot_idx=depot_idx,
        demands=demands,
        capacity=inst.capacity,
        dist=dist,
        fixed_vehicles=fixed_k,
        nodes=nodes,
    )

    assert 0 < lb_hk <= inst.bks.cost
    assert 0 < lb_radial <= inst.bks.cost
    assert lb_combined == max(lb_hk, lb_radial)
    assert lb_combined <= inst.bks.cost
