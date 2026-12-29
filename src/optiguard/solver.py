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
    CvrpInstance,
    CvrpNode,
    CvrpRouteDetail,
    EnergyDispatchInstance,
    EnergyHourSchedule,
    SolveResult,
)

OpsdMethod = Literal["greedy", "ortools"]
CvrpMethod = Literal["greedy", "local_search", "ortools"]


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


def _solve_opsd_ortools(
    instance: EnergyDispatchInstance,
    time_limit_s: float = 10.0,
) -> SolveResult:
    """Optimize thermal dispatch and battery charge/discharge using OR-Tools MILP."""
    t0 = time.perf_counter()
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

    thermal_vars = []
    charge_vars = []
    discharge_vars = []
    curtail_vars = []
    mode_vars = []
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

        th = solver.NumVar(0.0, c_thermal, f"thermal_{t}")
        ch = solver.NumVar(0.0, p_max, f"charge_{t}")
        dis = solver.NumVar(0.0, p_max, f"discharge_{t}")
        curt = solver.NumVar(0.0, max_curtail, f"curtail_{t}")
        is_charging = solver.BoolVar(f"is_charging_{t}")

        # Prevent simultaneous charging and discharging even under negative prices
        solver.Add(ch <= p_max * is_charging)
        solver.Add(dis <= p_max * (1 - is_charging))

        # Power balance: thermal + discharge - charge - curtailment == net_load
        solver.Add(th + dis - ch - curt == net_load)

        # Battery energy balance across hour t -> t+1
        solver.Add(
            soc_vars[t + 1] == soc_vars[t] + eta_half * ch - (1.0 / eta_half) * dis
        )

        objective.SetCoefficient(th, rec.price_eur_mwh)

        thermal_vars.append(th)
        charge_vars.append(ch)
        discharge_vars.append(dis)
        curtail_vars.append(curt)
        mode_vars.append(is_charging)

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


def _run_ortools_attempt(
    nodes: list[CvrpNode],
    depot_idx: int,
    demands: list[int],
    capacity: int,
    num_vehicles: int,
    dist: list[list[int]],
    first_strategy: int,
    time_limit_ms: int,
    use_overflow_vehicle: bool = False,
) -> tuple[list[list[int]] | None, int | None, str]:
    """Run one OR-Tools Routing Guided Local Search pass."""
    total_vehicles = num_vehicles + (1 if use_overflow_vehicle else 0)
    manager = pywrapcp.RoutingIndexManager(len(nodes), total_vehicles, depot_idx)
    routing = pywrapcp.RoutingModel(manager)

    def distance_callback(from_index: int, to_index: int) -> int:
        from_node = manager.IndexToNode(from_index)
        to_node = manager.IndexToNode(to_index)
        return dist[from_node][to_node]

    transit_cb_idx = routing.RegisterTransitCallback(distance_callback)
    routing.SetArcCostEvaluatorOfAllVehicles(transit_cb_idx)

    if use_overflow_vehicle:
        # High penalty lets GLS escape tight bin-packing local optima without keeping the extra vehicle
        routing.SetFixedCostOfVehicle(1_000_000, num_vehicles)

    def demand_callback(from_index: int) -> int:
        return demands[manager.IndexToNode(from_index)]

    demand_cb_idx = routing.RegisterUnaryTransitCallback(demand_callback)
    routing.AddDimensionWithVehicleCapacity(
        demand_cb_idx,
        0,
        [capacity] * total_vehicles,
        True,
        "Capacity",
    )

    search_params = pywrapcp.DefaultRoutingSearchParameters()
    search_params.first_solution_strategy = first_strategy
    search_params.local_search_metaheuristic = (
        routing_enums_pb2.LocalSearchMetaheuristic.GUIDED_LOCAL_SEARCH
    )
    search_params.time_limit.FromMilliseconds(max(100, time_limit_ms))

    solution = routing.SolveWithParameters(search_params)
    if solution is None:
        return None, None, "INFEASIBLE"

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

    if len(routes) > num_vehicles:
        return None, None, "INFEASIBLE"

    cost = sum(_route_distance(r, depot_idx, dist) for r in routes)
    status_name = "OPTIMAL" if routing.status() == 1 else "FEASIBLE"
    return routes, cost, status_name


def _solve_cvrp_ortools(
    nodes: list[CvrpNode],
    depot_idx: int,
    demands: list[int],
    capacity: int,
    num_vehicles: int,
    dist: list[list[int]],
    time_limit_s: float,
) -> tuple[list[list[int]] | None, str]:
    """Solve CVRP with OR-Tools Routing Solver and Guided Local Search."""
    total_ms = max(200, int(time_limit_s * 1000))
    half_ms = max(100, total_ms // 2)

    attempts = [
        (
            routing_enums_pb2.FirstSolutionStrategy.SAVINGS,
            half_ms,
            True,
        ),
        (
            routing_enums_pb2.FirstSolutionStrategy.PATH_CHEAPEST_ARC,
            total_ms - half_ms,
            False,
        ),
    ]

    best_routes: list[list[int]] | None = None
    best_cost: int | None = None
    best_status = "INFEASIBLE"

    for strategy, limit_ms, overflow in attempts:
        routes, cost, status_name = _run_ortools_attempt(
            nodes,
            depot_idx,
            demands,
            capacity,
            num_vehicles,
            dist,
            strategy,
            limit_ms,
            use_overflow_vehicle=overflow,
        )
        if routes is not None and cost is not None:
            if best_cost is None or cost < best_cost:
                best_routes = routes
                best_cost = cost
                best_status = status_name

    return best_routes, best_status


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

    within_fleet_limit = (
        instance.num_vehicles is None or vehicles_used <= instance.num_vehicles
    )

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
        metrics={
            "vehicles_used": vehicles_used,
            "num_vehicles_limit": instance.num_vehicles,
            "within_fleet_limit": within_fleet_limit,
            "total_demand": total_demand,
            "max_route_load": max((r.load for r in route_details), default=0),
            "vehicle_capacity": instance.capacity,
        },
    )


def solve_cvrp(
    instance: CvrpInstance,
    method: CvrpMethod = "ortools",
    time_limit_s: float = 5.0,
    enforce_gate: bool = True,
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
        k = instance.num_vehicles or (len(nodes) - 1)
        routes, status_hint = _solve_cvrp_ortools(
            nodes, depot_idx, demands, instance.capacity, k, dist, time_limit_s
        )
        elapsed_ms = (time.perf_counter() - t0) * 1000.0
        return _package_cvrp_result(
            instance,
            method,
            routes,
            nodes,
            depot_idx,
            demands,
            dist,
            elapsed_ms,
            "FEASIBLE" if routes is not None else "INFEASIBLE",
            audit.status,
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
