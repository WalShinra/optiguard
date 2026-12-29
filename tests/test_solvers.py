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
    "filename",
    [
        "de_lu_summer_2020.json",
        "de_lu_winter_2020.json",
        "dk_1_summer_2020.json",
    ],
)
def test_opsd_ortools_beats_greedy_and_satisfies_physics(filename: str) -> None:
    inst = load_opsd_instance(DATA_DIR / "opsd" / filename)
    greedy = solve_opsd(inst, method="greedy")
    ortools = solve_opsd(inst, method="ortools")

    assert greedy.feasible is True
    assert ortools.feasible is True
    assert ortools.status == "OPTIMAL"
    assert ortools.metrics["solver_backend"] == "GLOP"
    assert greedy.objective_value is not None
    assert ortools.objective_value is not None
    # Battery arbitrage under OR-Tools must be cheaper than no-battery greedy
    assert ortools.objective_value < greedy.objective_value
    assert len(ortools.schedule) == 168
    assert all(step.shadow_price_eur_mwh is None for step in greedy.schedule)

    # Verify strict hourly power balance, capacity bounds, LP shadow prices, and battery SoC continuity
    sys_cfg = inst.system
    eta_half = math.sqrt(sys_cfg.battery_efficiency)
    soc = sys_cfg.battery_initial_soc_mwh

    for step in ortools.schedule:
        assert 0.0 <= step.thermal_mw <= sys_cfg.installed_thermal_capacity_mw + 1e-3
        assert 0.0 <= step.battery_charge_mw <= sys_cfg.battery_max_power_mw + 1e-3
        assert 0.0 <= step.battery_discharge_mw <= sys_cfg.battery_max_power_mw + 1e-3
        # Mutual exclusion of charge and discharge
        assert not (step.battery_charge_mw > 1e-2 and step.battery_discharge_mw > 1e-2)
        # Power balance: thermal + discharge - charge - curtailment == net_load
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

        # Real LP shadow price (dual) must be present, finite, and bounded by [0, market_price]
        assert step.shadow_price_eur_mwh is not None
        assert math.isfinite(step.shadow_price_eur_mwh)
        assert -1e-6 <= step.shadow_price_eur_mwh <= step.price_eur_mwh + 1e-3
        if step.curtailment_mw > 1e-2:
            # When curtailment is strictly positive, marginal value of extra load is 0 EUR/MWh
            assert math.isclose(step.shadow_price_eur_mwh, 0.0, abs_tol=1e-3)

    # End-of-horizon state of charge must not drop below initial state
    assert soc >= sys_cfg.battery_initial_soc_mwh - 0.1

    if filename == "dk_1_summer_2020.json":
        # High wind/solar penetration in DK_1 produces real surplus hours where dual < market price
        assert ortools.metrics["shadow_price_divergent_hours"] > 0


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
    ortools = solve_cvrp(inst, method="ortools", time_limit_s=1.0)

    _assert_cvrp_routes_strictly_feasible(inst, greedy)
    _assert_cvrp_routes_strictly_feasible(inst, local)
    _assert_cvrp_routes_strictly_feasible(inst, ortools)

    # Local search must match or improve greedy
    assert local.objective_value <= greedy.objective_value  # type: ignore[operator]
    # OR-Tools must respect the fleet limit policy and beat greedy
    assert ortools.metrics["within_fleet_limit"] is True
    assert ortools.objective_value < greedy.objective_value  # type: ignore[operator]


@pytest.mark.parametrize("name", ["A-n32-k5", "X-n101-k25"])
def test_cvrp_anytime_convergence_profiles_three_metaheuristics(name: str) -> None:
    inst = load_cvrp_instance(DATA_DIR / "cvrplib" / f"{name}.vrp")
    best_res, profile = solve_cvrp_metaheuristics(inst, time_limit_s=0.6)

    _assert_cvrp_routes_strictly_feasible(inst, best_res)
    assert profile.instance_name == name
    assert profile.bks_cost == float(inst.bks.cost)  # type: ignore[union-attr]
    assert profile.time_limit_ms == 600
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
