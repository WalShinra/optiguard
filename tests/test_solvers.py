"""Tests for OPSD and CVRPLIB solvers and strict feasibility constraints."""

from __future__ import annotations

import math
from pathlib import Path

import pytest

from optiguard.parsers import euc_2d_distance, load_cvrp_instance, load_opsd_instance
from optiguard.solver import solve_cvrp, solve_opsd

DATA_DIR = Path(__file__).resolve().parent.parent / "data" / "real"


def test_opsd_solver_blocks_failing_raw_instance() -> None:
    raw = load_opsd_instance(DATA_DIR / "opsd" / "de_lu_raw_issues.json")
    res = solve_opsd(raw, method="ortools", enforce_gate=True)
    assert res.status == "BLOCKED"
    assert res.feasible is False
    assert res.audit_status == "FAIL"
    assert "OPSD_MISSING_VALUE" in res.metrics["audit_errors"]


@pytest.mark.parametrize("filename", ["de_lu_summer_2020.json", "de_lu_winter_2020.json"])
def test_opsd_ortools_beats_greedy_and_satisfies_physics(filename: str) -> None:
    inst = load_opsd_instance(DATA_DIR / "opsd" / filename)
    greedy = solve_opsd(inst, method="greedy")
    ortools = solve_opsd(inst, method="ortools")

    assert greedy.feasible is True
    assert ortools.feasible is True
    assert ortools.status == "OPTIMAL"
    assert greedy.objective_value is not None
    assert ortools.objective_value is not None
    # Battery arbitrage under OR-Tools must be cheaper than no-battery greedy
    assert ortools.objective_value < greedy.objective_value
    assert len(ortools.schedule) == 168

    # Verify strict hourly power balance, capacity bounds, and battery SoC continuity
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

    # End-of-horizon state of charge must not drop below initial state
    assert soc >= sys_cfg.battery_initial_soc_mwh - 0.1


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
        # Cannot beat proven optimal BKS on Set A
        assert total_dist >= inst.bks.cost


@pytest.mark.parametrize("name", ["A-n32-k5", "A-n45-k6", "A-n60-k9"])
def test_cvrp_solvers_feasibility_and_progression(name: str) -> None:
    inst = load_cvrp_instance(DATA_DIR / "cvrplib" / f"{name}.vrp")

    greedy = solve_cvrp(inst, method="greedy")
    local = solve_cvrp(inst, method="local_search")
    ortools = solve_cvrp(inst, method="ortools", time_limit_s=1.5)

    _assert_cvrp_routes_strictly_feasible(inst, greedy)
    _assert_cvrp_routes_strictly_feasible(inst, local)
    _assert_cvrp_routes_strictly_feasible(inst, ortools)

    # Local search must match or improve greedy
    assert local.objective_value <= greedy.objective_value  # type: ignore[operator]
    # OR-Tools must respect the exact fleet limit k and beat greedy
    assert ortools.metrics["within_fleet_limit"] is True
    assert ortools.objective_value < greedy.objective_value  # type: ignore[operator]
