"""Comparative solvers for OPSD economic dispatch and CVRPLIB vehicle routing."""

from __future__ import annotations

import math
import time
from typing import Literal

from ortools.constraint_solver import pywrapcp, routing_enums_pb2
from ortools.linear_solver import pywraplp

from optiguard.gate import audit_cvrp, audit_opsd
from optiguard.parsers import euc_2d_distance
from optiguard.schemas import (
    ConvergencePoint,
    CvrpConvergenceProfile,
    CvrpInstance,
    CvrpNode,
    CvrpRouteDetail,
    EnergyDispatchInstance,
    EnergyHourSchedule,
    MetaheuristicProfile,
    SolveResult,
)

OpsdMethod = Literal["greedy", "ortools"]
CvrpMethod = Literal["greedy", "local_search", "ortools"]
CvrpMetaheuristic = Literal[
    "GUIDED_LOCAL_SEARCH",
    "SIMULATED_ANNEALING",
    "TABU_SEARCH",
]

CVRP_METAHEURISTICS: tuple[CvrpMetaheuristic, ...] = (
    "GUIDED_LOCAL_SEARCH",
    "SIMULATED_ANNEALING",
    "TABU_SEARCH",
)

_METAHEURISTIC_ENUM_MAP: dict[CvrpMetaheuristic, int] = {
    "GUIDED_LOCAL_SEARCH": routing_enums_pb2.LocalSearchMetaheuristic.GUIDED_LOCAL_SEARCH,
    "SIMULATED_ANNEALING": routing_enums_pb2.LocalSearchMetaheuristic.SIMULATED_ANNEALING,
    "TABU_SEARCH": routing_enums_pb2.LocalSearchMetaheuristic.TABU_SEARCH,
}


# OPSD Economic Dispatch and Battery Scheduling


def _solve_opsd_greedy(instance: EnergyDispatchInstance) -> SolveResult:
    """Cover net load directly with thermal generation and no battery lookahead."""
    t0 = time.perf_counter()
    sys_cfg = instance.system
    soc = sys_cfg.battery_initial_soc_mwh
    schedule: list[EnergyHourSchedule] = []
    total_cost = 0.0
    total_thermal = 0.0
    total_load = 0.0
    total_renewable = 0.0
    total_curtailment = 0.0
    feasible = True

    for rec in instance.records:
        assert rec.load_mw is not None
        assert rec.solar_mw is not None
        assert rec.wind_mw is not None
        assert rec.price_eur_mwh is not None

        net_load = rec.load_mw - rec.solar_mw - rec.wind_mw
        if net_load >= 0:
            thermal = net_load
            curtailment = 0.0
        else:
            thermal = 0.0
            curtailment = -net_load

        if thermal > sys_cfg.installed_thermal_capacity_mw + 1e-6:
            feasible = False

        hourly_cost = thermal * rec.price_eur_mwh
        total_cost += hourly_cost
        total_thermal += thermal
        total_load += rec.load_mw
        total_renewable += rec.solar_mw + rec.wind_mw
        total_curtailment += curtailment

        schedule.append(
            EnergyHourSchedule(
                timestamp=rec.timestamp,
                load_mw=round(rec.load_mw, 2),
                solar_mw=round(rec.solar_mw, 2),
                wind_mw=round(rec.wind_mw, 2),
                net_load_mw=round(net_load, 2),
                thermal_mw=round(thermal, 2),
                battery_charge_mw=0.0,
                battery_discharge_mw=0.0,
                battery_soc_mwh=round(soc, 2),
                curtailment_mw=round(curtailment, 2),
                price_eur_mwh=round(rec.price_eur_mwh, 2),
                hourly_cost_eur=round(hourly_cost, 2),
            )
        )

    elapsed_ms = (time.perf_counter() - t0) * 1000.0
    hours = len(schedule)
    mean_thermal = total_thermal / hours if hours else 0.0
    thermal_util_pct = (
        100.0 * mean_thermal / sys_cfg.installed_thermal_capacity_mw if hours else 0.0
    )

    return SolveResult(
        domain="opsd",
        instance_name=instance.name,
        method="greedy",
        status="FEASIBLE" if feasible else "INFEASIBLE",
        feasible=feasible,
        objective_value=round(total_cost, 2),
        objective_unit="EUR",
        solve_time_ms=round(elapsed_ms, 3),
        utilization_pct=round(thermal_util_pct, 2),
        schedule=schedule,
        metrics={
            "total_thermal_mwh": round(total_thermal, 2),
            "total_load_mwh": round(total_load, 2),
            "total_renewable_mwh": round(total_renewable, 2),
            "renewable_share_pct": round(100.0 * total_renewable / total_load, 2)
            if total_load
            else 0.0,
            "total_curtailment_mwh": round(total_curtailment, 2),
            "battery_charged_mwh": 0.0,
            "battery_discharged_mwh": 0.0,
            "battery_cycles": 0.0,
            "battery_utilization_pct": 0.0,
            "thermal_utilization_pct": round(thermal_util_pct, 2),
        },
    )


def _solve_opsd_milp_modes(
    instance: EnergyDispatchInstance,
    time_limit_s: float,
) -> list[int] | None:
    """Resolve binary charge/discharge modes when negative prices are present."""
    sys_cfg = instance.system
    records = instance.records
    n_hours = len(records)

    solver = pywraplp.Solver.CreateSolver("CBC")
    if solver is None:
        solver = pywraplp.Solver.CreateSolver("SCIP")
    if solver is None:
        raise RuntimeError("No MILP backend (CBC/SCIP) available in OR-Tools.")

    solver.SetTimeLimit(int(time_limit_s * 1000))

    eta_half = math.sqrt(sys_cfg.battery_efficiency)
    p_max = sys_cfg.battery_max_power_mw
    e_max = sys_cfg.battery_capacity_mwh
    e_init = min(sys_cfg.battery_initial_soc_mwh, e_max)
    c_thermal = sys_cfg.installed_thermal_capacity_mw

    soc_vars = [solver.NumVar(0.0, e_max, f"soc_{t}") for t in range(n_hours + 1)]
    solver.Add(soc_vars[0] == e_init)
    solver.Add(soc_vars[n_hours] >= e_init)

    objective = solver.Objective()
    objective.SetMinimization()

    mode_vars = []
    for t, rec in enumerate(records):
        assert rec.load_mw is not None
        assert rec.solar_mw is not None
        assert rec.wind_mw is not None
        assert rec.price_eur_mwh is not None

        net_load = rec.load_mw - rec.solar_mw - rec.wind_mw
        max_curtail = max(0.0, -net_load)

        th = solver.NumVar(0.0, c_thermal, f"thermal_{t}")
        ch = solver.NumVar(0.0, p_max, f"charge_{t}")
        dis = solver.NumVar(0.0, p_max, f"discharge_{t}")
        curt = solver.NumVar(0.0, max_curtail, f"curtail_{t}")
        is_charging = solver.BoolVar(f"is_charging_{t}")

        solver.Add(ch <= p_max * is_charging)
        solver.Add(dis <= p_max * (1 - is_charging))
        solver.Add(th + dis - ch - curt == net_load)
        solver.Add(
            soc_vars[t + 1] == soc_vars[t] + eta_half * ch - (1.0 / eta_half) * dis
        )
        objective.SetCoefficient(th, rec.price_eur_mwh)
        mode_vars.append(is_charging)

    status_code = solver.Solve()
    if status_code not in (pywraplp.Solver.OPTIMAL, pywraplp.Solver.FEASIBLE):
        return None
    return [1 if mv.solution_value() >= 0.5 else 0 for mv in mode_vars]


def _solve_opsd_ortools(
    instance: EnergyDispatchInstance,
    time_limit_s: float = 10.0,
) -> SolveResult:
    """Optimize thermal dispatch and battery scheduling with OR-Tools GLOP LP and extract shadow prices."""
    t0 = time.perf_counter()
    sys_cfg = instance.system
    records = instance.records
    n_hours = len(records)

    has_negative_prices = any(
        rec.price_eur_mwh is not None and rec.price_eur_mwh < 0.0 for rec in records
    )
    fixed_modes: list[int] | None = None
    backend_name = "GLOP"
    if has_negative_prices:
        # Prevent simultaneous charging/discharging energy burning under negative prices
        fixed_modes = _solve_opsd_milp_modes(instance, time_limit_s=time_limit_s)
        backend_name = "CBC+GLOP"
        if fixed_modes is None:
            elapsed_ms = (time.perf_counter() - t0) * 1000.0
            return SolveResult(
                domain="opsd",
                instance_name=instance.name,
                method="ortools",
                status="INFEASIBLE",
                feasible=False,
                objective_value=None,
                objective_unit="EUR",
                solve_time_ms=round(elapsed_ms, 3),
            )

    solver = pywraplp.Solver.CreateSolver("GLOP")
    if solver is None:
        raise RuntimeError("OR-Tools GLOP linear programming backend is unavailable.")

    solver.SetTimeLimit(int(time_limit_s * 1000))

    eta_half = math.sqrt(sys_cfg.battery_efficiency)
    p_max = sys_cfg.battery_max_power_mw
    e_max = sys_cfg.battery_capacity_mwh
    e_init = min(sys_cfg.battery_initial_soc_mwh, e_max)
    c_thermal = sys_cfg.installed_thermal_capacity_mw

    thermal_vars = []
    charge_vars = []
    discharge_vars = []
    curtail_vars = []
    power_balance_constraints = []
    soc_vars = [solver.NumVar(0.0, e_max, f"soc_{t}") for t in range(n_hours + 1)]

    # Initial and terminal SoC constraints prevent draining initial storage for free
    solver.Add(soc_vars[0] == e_init)
    solver.Add(soc_vars[n_hours] >= e_init)

    objective = solver.Objective()
    objective.SetMinimization()

    for t, rec in enumerate(records):
        assert rec.load_mw is not None
        assert rec.solar_mw is not None
        assert rec.wind_mw is not None
        assert rec.price_eur_mwh is not None

        net_load = rec.load_mw - rec.solar_mw - rec.wind_mw
        max_curtail = max(0.0, -net_load)

        ch_ub = p_max if (fixed_modes is None or fixed_modes[t] == 1) else 0.0
        dis_ub = p_max if (fixed_modes is None or fixed_modes[t] == 0) else 0.0

        th = solver.NumVar(0.0, c_thermal, f"thermal_{t}")
        ch = solver.NumVar(0.0, ch_ub, f"charge_{t}")
        dis = solver.NumVar(0.0, dis_ub, f"discharge_{t}")
        curt = solver.NumVar(0.0, max_curtail, f"curtail_{t}")

        # Hourly power balance: thermal + discharge - charge - curtailment == net_load
        # Its LP dual value is the exact hourly marginal cost (shadow price, EUR/MWh).
        pb_constraint = solver.Add(
            th + dis - ch - curt == net_load, f"power_balance_{t}"
        )

        # Battery energy balance across hour t -> t+1
        solver.Add(
            soc_vars[t + 1] == soc_vars[t] + eta_half * ch - (1.0 / eta_half) * dis,
            f"soc_balance_{t}",
        )

        objective.SetCoefficient(th, rec.price_eur_mwh)

        thermal_vars.append(th)
        charge_vars.append(ch)
        discharge_vars.append(dis)
        curtail_vars.append(curt)
        power_balance_constraints.append(pb_constraint)

    status_code = solver.Solve()
    elapsed_ms = (time.perf_counter() - t0) * 1000.0

    if status_code not in (pywraplp.Solver.OPTIMAL, pywraplp.Solver.FEASIBLE):
        return SolveResult(
            domain="opsd",
            instance_name=instance.name,
            method="ortools",
            status="INFEASIBLE",
            feasible=False,
            objective_value=None,
            objective_unit="EUR",
            solve_time_ms=round(elapsed_ms, 3),
        )

    schedule: list[EnergyHourSchedule] = []
    shadow_prices: list[float] = []
    divergent_shadow_hours = 0
    total_cost = 0.0
    total_thermal = 0.0
    total_load = 0.0
    total_renewable = 0.0
    total_curtailment = 0.0
    total_charged = 0.0
    total_discharged = 0.0

    for t, rec in enumerate(records):
        assert rec.load_mw is not None
        assert rec.solar_mw is not None
        assert rec.wind_mw is not None
        assert rec.price_eur_mwh is not None

        net_load = rec.load_mw - rec.solar_mw - rec.wind_mw
        th_val = max(0.0, thermal_vars[t].solution_value())
        ch_val = max(0.0, charge_vars[t].solution_value())
        dis_val = max(0.0, discharge_vars[t].solution_value())
        curt_val = max(0.0, curtail_vars[t].solution_value())
        soc_val = max(0.0, soc_vars[t + 1].solution_value())

        raw_dual = float(power_balance_constraints[t].dual_value())
        shadow_price = 0.0 if abs(raw_dual) < 1e-9 else round(raw_dual, 4)
        shadow_prices.append(shadow_price)
        if abs(shadow_price - rec.price_eur_mwh) > 0.01:
            divergent_shadow_hours += 1

        hourly_cost = th_val * rec.price_eur_mwh
        total_cost += hourly_cost
        total_thermal += th_val
        total_load += rec.load_mw
        total_renewable += rec.solar_mw + rec.wind_mw
        total_curtailment += curt_val
        total_charged += ch_val
        total_discharged += dis_val

        schedule.append(
            EnergyHourSchedule(
                timestamp=rec.timestamp,
                load_mw=round(rec.load_mw, 2),
                solar_mw=round(rec.solar_mw, 2),
                wind_mw=round(rec.wind_mw, 2),
                net_load_mw=round(net_load, 2),
                thermal_mw=round(th_val, 2),
                battery_charge_mw=round(ch_val, 2),
                battery_discharge_mw=round(dis_val, 2),
                battery_soc_mwh=round(soc_val, 2),
                curtailment_mw=round(curt_val, 2),
                price_eur_mwh=round(rec.price_eur_mwh, 2),
                shadow_price_eur_mwh=shadow_price,
                hourly_cost_eur=round(hourly_cost, 2),
            )
        )

    mean_thermal = total_thermal / n_hours if n_hours else 0.0
    thermal_util_pct = (
        100.0 * mean_thermal / sys_cfg.installed_thermal_capacity_mw if n_hours else 0.0
    )
    battery_cycles = total_discharged / e_max if e_max > 0 else 0.0
    # Daily throughput relative to one full cycle per day
    days = n_hours / 24.0 if n_hours else 1.0
    battery_util_pct = 100.0 * (battery_cycles / days) if e_max > 0 else 0.0

    return SolveResult(
        domain="opsd",
        instance_name=instance.name,
        method="ortools",
        status="OPTIMAL" if status_code == pywraplp.Solver.OPTIMAL else "FEASIBLE",
        feasible=True,
        objective_value=round(total_cost, 2),
        objective_unit="EUR",
        solve_time_ms=round(elapsed_ms, 3),
        utilization_pct=round(thermal_util_pct, 2),
        schedule=schedule,
        metrics={
            "solver_backend": backend_name,
            "total_thermal_mwh": round(total_thermal, 2),
            "total_load_mwh": round(total_load, 2),
            "total_renewable_mwh": round(total_renewable, 2),
            "renewable_share_pct": round(100.0 * total_renewable / total_load, 2)
            if total_load
            else 0.0,
            "total_curtailment_mwh": round(total_curtailment, 2),
            "battery_charged_mwh": round(total_charged, 2),
            "battery_discharged_mwh": round(total_discharged, 2),
            "battery_cycles": round(battery_cycles, 3),
            "battery_utilization_pct": round(battery_util_pct, 2),
            "thermal_utilization_pct": round(thermal_util_pct, 2),
            "shadow_price_min_eur_mwh": round(min(shadow_prices), 4)
            if shadow_prices
            else None,
            "shadow_price_max_eur_mwh": round(max(shadow_prices), 4)
            if shadow_prices
            else None,
            "shadow_price_mean_eur_mwh": round(
                sum(shadow_prices) / len(shadow_prices), 4
            )
            if shadow_prices
            else None,
            "shadow_price_divergent_hours": divergent_shadow_hours,
        },
    )


def solve_opsd(
    instance: EnergyDispatchInstance,
    method: OpsdMethod = "ortools",
    time_limit_s: float = 10.0,
    enforce_gate: bool = True,
) -> SolveResult:
    """Solve an OPSD dispatch instance with greedy or OR-Tools MILP."""
    audit = audit_opsd(instance)
    if enforce_gate and audit.status == "FAIL":
        return SolveResult(
            domain="opsd",
            instance_name=instance.name,
            method=method,
            status="BLOCKED",
            feasible=False,
            objective_value=None,
            objective_unit="EUR",
            solve_time_ms=0.0,
            audit_status=audit.status,
            metrics={"audit_errors": [f.code for f in audit.findings if f.severity == "ERROR"]},
        )

    if method == "greedy":
        result = _solve_opsd_greedy(instance)
    elif method == "ortools":
        result = _solve_opsd_ortools(instance, time_limit_s=time_limit_s)
    else:
        raise ValueError(f"Unsupported OPSD solver method: {method}")

    result.audit_status = audit.status
    return result


# CVRPLIB Capacitated Vehicle Routing Problem


def _build_distance_matrix(nodes: list[CvrpNode]) -> list[list[int]]:
    n = len(nodes)
    matrix = [[0] * n for _ in range(n)]
    for i in range(n):
        for j in range(i + 1, n):
            d = euc_2d_distance(nodes[i], nodes[j])
            matrix[i][j] = d
            matrix[j][i] = d
    return matrix


def _route_distance(route_idx: list[int], depot_idx: int, dist: list[list[int]]) -> int:
    if not route_idx:
        return 0
    total = dist[depot_idx][route_idx[0]]
    for a, b in zip(route_idx, route_idx[1:]):
        total += dist[a][b]
    total += dist[route_idx[-1]][depot_idx]
    return total


def _construct_nearest_neighbor(
    depot_idx: int,
    demands: list[int],
    capacity: int,
    dist: list[list[int]],
) -> list[list[int]]:
    """Build capacity-feasible routes using a Nearest Neighbor heuristic."""
    unvisited = {i for i in range(len(demands)) if i != depot_idx}
    routes: list[list[int]] = []

    while unvisited:
        route: list[int] = []
        load = 0
        current = depot_idx

        while True:
            candidates = [
                idx for idx in unvisited if load + demands[idx] <= capacity
            ]
            if not candidates:
                break
            nxt = min(candidates, key=lambda idx: (dist[current][idx], idx))
            route.append(nxt)
            load += demands[nxt]
            unvisited.remove(nxt)
            current = nxt

        routes.append(route)

    return routes


def _two_opt_route(
    route: list[int],
    depot_idx: int,
    dist: list[list[int]],
) -> list[int]:
    """Run intra-route 2-opt to local optimality."""
    best = list(route)
    n = len(best)
    if n < 2:
        return best

    improved = True
    while improved:
        improved = False
        best_cost = _route_distance(best, depot_idx, dist)
        for i in range(n - 1):
            for j in range(i + 1, n):
                candidate = best[:i] + best[i : j + 1][::-1] + best[j + 1 :]
                cand_cost = _route_distance(candidate, depot_idx, dist)
                if cand_cost < best_cost:
                    best = candidate
                    best_cost = cand_cost
                    improved = True
                    break
            if improved:
                break
    return best


def _local_search_improve(
    initial_routes: list[list[int]],
    depot_idx: int,
    demands: list[int],
    capacity: int,
    dist: list[list[int]],
    max_passes: int = 100,
) -> list[list[int]]:
    """Improve CVRP routes using intra-route 2-opt and inter/intra-route relocate."""
    routes = [list(r) for r in initial_routes if r]
    loads = [sum(demands[i] for i in r) for r in routes]

    for _ in range(max_passes):
        improved = False

        # Step 1: 2-opt on each route
        for r_idx in range(len(routes)):
            old_cost = _route_distance(routes[r_idx], depot_idx, dist)
            new_route = _two_opt_route(routes[r_idx], depot_idx, dist)
            if _route_distance(new_route, depot_idx, dist) < old_cost:
                routes[r_idx] = new_route
                improved = True

        # Step 2: Best-improvement relocate (single customer move within or across routes)
        best_delta = 0
        best_move: tuple[int, int, int, int] | None = None

        for src_r in range(len(routes)):
            src_route = routes[src_r]
            src_cost = _route_distance(src_route, depot_idx, dist)
            for src_pos, cust in enumerate(src_route):
                cust_dem = demands[cust]
                reduced_src = src_route[:src_pos] + src_route[src_pos + 1 :]
                reduced_src_cost = _route_distance(reduced_src, depot_idx, dist)

                for dst_r in range(len(routes)):
                    if dst_r == src_r:
                        for ins_pos in range(len(reduced_src) + 1):
                            if ins_pos == src_pos:
                                continue
                            cand = (
                                reduced_src[:ins_pos] + [cust] + reduced_src[ins_pos:]
                            )
                            delta = _route_distance(cand, depot_idx, dist) - src_cost
                            if delta < best_delta:
                                best_delta = delta
                                best_move = (src_r, src_pos, dst_r, ins_pos)
                    else:
                        if loads[dst_r] + cust_dem > capacity:
                            continue
                        dst_route = routes[dst_r]
                        dst_cost = _route_distance(dst_route, depot_idx, dist)
                        for ins_pos in range(len(dst_route) + 1):
                            cand_dst = (
                                dst_route[:ins_pos] + [cust] + dst_route[ins_pos:]
                            )
                            new_pair_cost = reduced_src_cost + _route_distance(
                                cand_dst, depot_idx, dist
                            )
                            delta = new_pair_cost - (src_cost + dst_cost)
                            if delta < best_delta:
                                best_delta = delta
                                best_move = (src_r, src_pos, dst_r, ins_pos)

        if best_move is not None:
            src_r, src_pos, dst_r, ins_pos = best_move
            cust = routes[src_r].pop(src_pos)
            loads[src_r] -= demands[cust]
            routes[dst_r].insert(ins_pos, cust)
            loads[dst_r] += demands[cust]
            # Remove emptied routes
            if not routes[src_r]:
                routes.pop(src_r)
                loads.pop(src_r)
            improved = True

        if not improved:
            break

    # Final 2-opt cleanup
    return [_two_opt_route(r, depot_idx, dist) for r in routes if r]


def _is_fixed_fleet_instance(instance: CvrpInstance) -> bool:
    """Return True when the instance enforces a fixed k-vehicle upper bound (e.g., Set A)."""
    if instance.num_vehicles is None:
        return False
    if instance.name.upper().startswith("X-"):
        return False
    if instance.bks is not None and len(instance.bks.routes) > instance.num_vehicles:
        return False
    return True


def _resolve_ortools_cvrp_setup(
    instance: CvrpInstance,
    demands: list[int],
) -> tuple[int, bool, bool, int]:
    """Return (target_vehicles, fixed_fleet, use_overflow_vehicle, first_strategy)."""
    fixed_fleet = _is_fixed_fleet_instance(instance)
    if fixed_fleet:
        assert instance.num_vehicles is not None
        return (
            instance.num_vehicles,
            True,
            True,
            routing_enums_pb2.FirstSolutionStrategy.SAVINGS,
        )

    min_k = math.ceil(sum(demands) / instance.capacity) if instance.capacity > 0 else 1
    bks_k = len(instance.bks.routes) if instance.bks else 0
    target_vehicles = max(instance.num_vehicles or 0, bks_k, min_k)
    if bks_k == 0:
        # Unconstrained fleet without a BKS hint: allow modest headroom for feasible packing
        target_vehicles += 2
    return (
        target_vehicles,
        False,
        False,
        routing_enums_pb2.FirstSolutionStrategy.PATH_CHEAPEST_ARC,
    )


def _run_ortools_metaheuristic(
    instance: CvrpInstance,
    nodes: list[CvrpNode],
    depot_idx: int,
    demands: list[int],
    dist: list[list[int]],
    metaheuristic: CvrpMetaheuristic,
    time_limit_ms: int,
) -> tuple[list[list[int]] | None, MetaheuristicProfile]:
    """Run one OR-Tools Routing metaheuristic and record real anytime convergence checkpoints."""
    target_vehicles, fixed_fleet, use_overflow, first_strategy = (
        _resolve_ortools_cvrp_setup(instance, demands)
    )
    total_vehicles = target_vehicles + (1 if use_overflow else 0)
    overflow_penalty = 1_000_000

    manager = pywrapcp.RoutingIndexManager(len(nodes), total_vehicles, depot_idx)
    routing = pywrapcp.RoutingModel(manager)

    def distance_callback(from_index: int, to_index: int) -> int:
        from_node = manager.IndexToNode(from_index)
        to_node = manager.IndexToNode(to_index)
        return dist[from_node][to_node]

    transit_cb_idx = routing.RegisterTransitCallback(distance_callback)
    routing.SetArcCostEvaluatorOfAllVehicles(transit_cb_idx)

    if use_overflow:
        # High penalty lets metaheuristics escape tight bin-packing local optima without keeping the extra vehicle
        routing.SetFixedCostOfVehicle(overflow_penalty, target_vehicles)

    def demand_callback(from_index: int) -> int:
        return demands[manager.IndexToNode(from_index)]

    demand_cb_idx = routing.RegisterUnaryTransitCallback(demand_callback)
    routing.AddDimensionWithVehicleCapacity(
        demand_cb_idx,
        0,
        [instance.capacity] * total_vehicles,
        True,
        "Capacity",
    )

    t0 = time.perf_counter()
    trajectory: list[ConvergencePoint] = []
    best_seen_cost: int | None = None

    def on_solution() -> None:
        nonlocal best_seen_cost
        obj_val = int(routing.CostVar().Value())
        if use_overflow and obj_val >= overflow_penalty:
            return
        if best_seen_cost is None or obj_val < best_seen_cost:
            best_seen_cost = obj_val
            elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 2)
            trajectory.append(
                ConvergencePoint(elapsed_ms=elapsed_ms, cost=float(obj_val))
            )

    routing.AddAtSolutionCallback(on_solution)

    search_params = pywrapcp.DefaultRoutingSearchParameters()
    search_params.first_solution_strategy = first_strategy
    search_params.local_search_metaheuristic = _METAHEURISTIC_ENUM_MAP[metaheuristic]
    search_params.time_limit.FromMilliseconds(max(100, time_limit_ms))

    solution = routing.SolveWithParameters(search_params)
    elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 3)

    if solution is None:
        return None, MetaheuristicProfile(
            metaheuristic=metaheuristic,
            status="INFEASIBLE",
            feasible=False,
            final_cost=None,
            gap_to_bks_pct=None,
            runtime_ms=elapsed_ms,
            vehicles_used=None,
            within_fleet_limit=False if fixed_fleet else None,
            trajectory=trajectory,
        )

    routes: list[list[int]] = []
    for vehicle_id in range(total_vehicles):
        index = routing.Start(vehicle_id)
        route: list[int] = []
        while not routing.IsEnd(index):
            node_idx = manager.IndexToNode(index)
            if node_idx != depot_idx:
                route.append(node_idx)
            index = solution.Value(routing.NextVar(index))
        if route:
            routes.append(route)

    if fixed_fleet and len(routes) > target_vehicles:
        return None, MetaheuristicProfile(
            metaheuristic=metaheuristic,
            status="INFEASIBLE",
            feasible=False,
            final_cost=None,
            gap_to_bks_pct=None,
            runtime_ms=elapsed_ms,
            vehicles_used=len(routes),
            within_fleet_limit=False,
            trajectory=trajectory,
        )

    cost = sum(_route_distance(r, depot_idx, dist) for r in routes)
    if not trajectory or trajectory[-1].cost > float(cost):
        trajectory.append(
            ConvergencePoint(elapsed_ms=round(elapsed_ms, 2), cost=float(cost))
        )

    bks_cost = float(instance.bks.cost) if instance.bks else None
    gap_pct = (
        round(100.0 * (cost - bks_cost) / bks_cost, 3)
        if bks_cost is not None and bks_cost > 0
        else None
    )
    within_fleet = (len(routes) <= target_vehicles) if fixed_fleet else True
    status_name: Literal["OPTIMAL", "FEASIBLE"] = (
        "OPTIMAL" if routing.status() == 1 else "FEASIBLE"
    )

    profile = MetaheuristicProfile(
        metaheuristic=metaheuristic,
        status=status_name,
        feasible=True,
        final_cost=float(cost),
        gap_to_bks_pct=gap_pct,
        runtime_ms=elapsed_ms,
        vehicles_used=len(routes),
        within_fleet_limit=within_fleet,
        trajectory=trajectory,
    )
    return routes, profile


def _package_cvrp_result(
    instance: CvrpInstance,
    method: str,
    routes_idx: list[list[int]] | None,
    nodes: list[CvrpNode],
    depot_idx: int,
    demands: list[int],
    dist: list[list[int]],
    elapsed_ms: float,
    status_hint: Literal["OPTIMAL", "FEASIBLE", "INFEASIBLE"],
    audit_status: Literal["PASS", "WARN", "FAIL"],
    extra_metrics: dict[str, object] | None = None,
    convergence_profile: CvrpConvergenceProfile | None = None,
) -> SolveResult:
    if routes_idx is None:
        return SolveResult(
            domain="cvrp",
            instance_name=instance.name,
            method=method,
            status="INFEASIBLE",
            feasible=False,
            objective_value=None,
            objective_unit="distance",
            solve_time_ms=round(elapsed_ms, 3),
            bks_cost=float(instance.bks.cost) if instance.bks else None,
            audit_status=audit_status,
            metrics=dict(extra_metrics or {}),
            convergence_profile=convergence_profile,
        )

    depot_node_id = nodes[depot_idx].node_id
    route_details: list[CvrpRouteDetail] = []
    total_distance = 0
    total_demand = 0
    visited: list[int] = []
    feasible = True

    for v_id, r_idx in enumerate(routes_idx, start=1):
        load = sum(demands[i] for i in r_idx)
        r_dist = _route_distance(r_idx, depot_idx, dist)
        if load > instance.capacity:
            feasible = False
        visited.extend(r_idx)
        total_distance += r_dist
        total_demand += load
        full_node_ids = [depot_node_id] + [nodes[i].node_id for i in r_idx] + [depot_node_id]
        route_details.append(
            CvrpRouteDetail(
                vehicle_id=v_id,
                node_ids=full_node_ids,
                load=load,
                distance=r_dist,
            )
        )

    expected_customers = {i for i in range(len(nodes)) if i != depot_idx}
    if len(visited) != len(expected_customers) or set(visited) != expected_customers:
        feasible = False

    vehicles_used = len(route_details)
    fleet_cap_used = vehicles_used * instance.capacity
    util_pct = (100.0 * total_demand / fleet_cap_used) if fleet_cap_used else 0.0

    bks_cost = float(instance.bks.cost) if instance.bks else None
    gap_pct = (
        round(100.0 * (total_distance - bks_cost) / bks_cost, 3)
        if bks_cost is not None and bks_cost > 0
        else None
    )

    fixed_fleet = _is_fixed_fleet_instance(instance)
    within_fleet_limit = (
        (instance.num_vehicles is None or vehicles_used <= instance.num_vehicles)
        if fixed_fleet
        else True
    )

    metrics: dict[str, object] = {
        "vehicles_used": vehicles_used,
        "num_vehicles_limit": instance.num_vehicles,
        "within_fleet_limit": within_fleet_limit,
        "total_demand": total_demand,
        "max_route_load": max((r.load for r in route_details), default=0),
        "vehicle_capacity": instance.capacity,
    }
    if extra_metrics:
        metrics.update(extra_metrics)

    return SolveResult(
        domain="cvrp",
        instance_name=instance.name,
        method=method,
        status=status_hint if feasible else "INFEASIBLE",
        feasible=feasible,
        objective_value=float(total_distance),
        objective_unit="distance",
        solve_time_ms=round(elapsed_ms, 3),
        bks_cost=bks_cost,
        gap_to_bks_pct=gap_pct,
        utilization_pct=round(util_pct, 2),
        routes=route_details,
        audit_status=audit_status,
        metrics=metrics,
        convergence_profile=convergence_profile,
    )


def solve_cvrp_metaheuristics(
    instance: CvrpInstance,
    time_limit_s: float = 3.0,
    enforce_gate: bool = True,
) -> tuple[SolveResult, CvrpConvergenceProfile]:
    """Run OR-Tools under 3 metaheuristics (GLS, SA, TS) with identical time limits.

    Returns the best feasible metaheuristic solution as the primary SolveResult along
    with the full anytime convergence profiles across all three metaheuristics.
    """
    time_limit_ms = max(100, int(round(time_limit_s * 1000)))
    bks_cost = float(instance.bks.cost) if instance.bks else None
    audit = audit_cvrp(instance)

    if enforce_gate and audit.status == "FAIL":
        blocked_profiles = {
            meta: MetaheuristicProfile(
                metaheuristic=meta,
                status="BLOCKED",
                feasible=False,
                runtime_ms=0.0,
                trajectory=[],
            )
            for meta in CVRP_METAHEURISTICS
        }
        conv = CvrpConvergenceProfile(
            instance_name=instance.name,
            bks_cost=bks_cost,
            time_limit_ms=time_limit_ms,
            best_metaheuristic=None,
            metaheuristics=blocked_profiles,
        )
        blocked_result = SolveResult(
            domain="cvrp",
            instance_name=instance.name,
            method="ortools",
            status="BLOCKED",
            feasible=False,
            objective_value=None,
            objective_unit="distance",
            solve_time_ms=0.0,
            bks_cost=bks_cost,
            audit_status=audit.status,
            metrics={"audit_errors": [f.code for f in audit.findings if f.severity == "ERROR"]},
            convergence_profile=conv,
        )
        return blocked_result, conv

    nodes = sorted(instance.nodes, key=lambda n: n.node_id)
    depot_idx = next(i for i, n in enumerate(nodes) if n.node_id == instance.depot_id)
    demands = [n.demand or 0 for n in nodes]
    dist = _build_distance_matrix(nodes)

    profiles: dict[str, MetaheuristicProfile] = {}
    routes_by_meta: dict[str, list[list[int]] | None] = {}

    for meta in CVRP_METAHEURISTICS:
        routes, profile = _run_ortools_metaheuristic(
            instance,
            nodes,
            depot_idx,
            demands,
            dist,
            metaheuristic=meta,
            time_limit_ms=time_limit_ms,
        )
        profiles[meta] = profile
        routes_by_meta[meta] = routes

    feasible_metas = [
        meta
        for meta in CVRP_METAHEURISTICS
        if profiles[meta].feasible
        and profiles[meta].final_cost is not None
        and routes_by_meta[meta] is not None
    ]

    best_meta: CvrpMetaheuristic | None = None
    if feasible_metas:
        def _rank_key(meta: CvrpMetaheuristic) -> tuple[float, int, float, int]:
            prof = profiles[meta]
            assert prof.final_cost is not None
            last_elapsed = prof.trajectory[-1].elapsed_ms if prof.trajectory else prof.runtime_ms
            fleet_penalty = 0 if prof.within_fleet_limit else 1
            return (prof.final_cost, fleet_penalty, last_elapsed, CVRP_METAHEURISTICS.index(meta))

        best_meta = min(feasible_metas, key=_rank_key)

    conv = CvrpConvergenceProfile(
        instance_name=instance.name,
        bks_cost=bks_cost,
        time_limit_ms=time_limit_ms,
        best_metaheuristic=best_meta,
        metaheuristics=profiles,
    )

    if best_meta is None:
        total_ms = sum(p.runtime_ms for p in profiles.values())
        res = _package_cvrp_result(
            instance,
            "ortools",
            None,
            nodes,
            depot_idx,
            demands,
            dist,
            total_ms,
            "INFEASIBLE",
            audit.status,
            extra_metrics={"metaheuristic": None},
            convergence_profile=conv,
        )
        return res, conv

    best_profile = profiles[best_meta]
    best_routes = routes_by_meta[best_meta]
    status_hint: Literal["OPTIMAL", "FEASIBLE", "INFEASIBLE"] = (
        "OPTIMAL" if best_profile.status == "OPTIMAL" else "FEASIBLE"
    )
    res = _package_cvrp_result(
        instance,
        "ortools",
        best_routes,
        nodes,
        depot_idx,
        demands,
        dist,
        best_profile.runtime_ms,
        status_hint,
        audit.status,
        extra_metrics={"metaheuristic": best_meta},
        convergence_profile=conv,
    )
    return res, conv


def solve_cvrp(
    instance: CvrpInstance,
    method: CvrpMethod = "ortools",
    time_limit_s: float = 5.0,
    enforce_gate: bool = True,
    metaheuristic: CvrpMetaheuristic = "GUIDED_LOCAL_SEARCH",
) -> SolveResult:
    """Solve a CVRPLIB instance with greedy, local_search, or ortools."""
    audit = audit_cvrp(instance)
    if enforce_gate and audit.status == "FAIL":
        return SolveResult(
            domain="cvrp",
            instance_name=instance.name,
            method=method,
            status="BLOCKED",
            feasible=False,
            objective_value=None,
            objective_unit="distance",
            solve_time_ms=0.0,
            bks_cost=float(instance.bks.cost) if instance.bks else None,
            audit_status=audit.status,
            metrics={"audit_errors": [f.code for f in audit.findings if f.severity == "ERROR"]},
        )

    nodes = sorted(instance.nodes, key=lambda n: n.node_id)
    depot_idx = next(i for i, n in enumerate(nodes) if n.node_id == instance.depot_id)
    demands = [n.demand or 0 for n in nodes]
    dist = _build_distance_matrix(nodes)

    t0 = time.perf_counter()
    if method == "greedy":
        routes = _construct_nearest_neighbor(depot_idx, demands, instance.capacity, dist)
        elapsed_ms = (time.perf_counter() - t0) * 1000.0
        return _package_cvrp_result(
            instance, method, routes, nodes, depot_idx, demands, dist, elapsed_ms, "FEASIBLE", audit.status
        )

    if method == "local_search":
        init_routes = _construct_nearest_neighbor(depot_idx, demands, instance.capacity, dist)
        routes = _local_search_improve(init_routes, depot_idx, demands, instance.capacity, dist)
        elapsed_ms = (time.perf_counter() - t0) * 1000.0
        return _package_cvrp_result(
            instance, method, routes, nodes, depot_idx, demands, dist, elapsed_ms, "FEASIBLE", audit.status
        )

    if method == "ortools":
        time_limit_ms = max(100, int(round(time_limit_s * 1000)))
        routes, profile = _run_ortools_metaheuristic(
            instance,
            nodes,
            depot_idx,
            demands,
            dist,
            metaheuristic=metaheuristic,
            time_limit_ms=time_limit_ms,
        )
        status_hint: Literal["OPTIMAL", "FEASIBLE", "INFEASIBLE"] = (
            "OPTIMAL"
            if profile.status == "OPTIMAL"
            else ("FEASIBLE" if routes is not None else "INFEASIBLE")
        )
        return _package_cvrp_result(
            instance,
            method,
            routes,
            nodes,
            depot_idx,
            demands,
            dist,
            profile.runtime_ms,
            status_hint,
            audit.status,
            extra_metrics={"metaheuristic": metaheuristic},
        )

    raise ValueError(f"Unsupported CVRP solver method: {method}")


def solve_instance(
    instance: EnergyDispatchInstance | CvrpInstance,
    method: str = "ortools",
    time_limit_s: float = 5.0,
    enforce_gate: bool = True,
) -> SolveResult:
    """Dispatch solving to OPSD or CVRP based on instance domain."""
    if isinstance(instance, EnergyDispatchInstance):
        if method == "local_search":
            raise ValueError("Method 'local_search' applies to CVRP instances; use 'greedy' or 'ortools' for OPSD.")
        return solve_opsd(
            instance,
            method=method,  # type: ignore[arg-type]
            time_limit_s=time_limit_s,
            enforce_gate=enforce_gate,
        )
    return solve_cvrp(
        instance,
        method=method,  # type: ignore[arg-type]
        time_limit_s=time_limit_s,
        enforce_gate=enforce_gate,
    )
