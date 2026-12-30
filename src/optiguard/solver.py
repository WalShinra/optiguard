"""Comparative solvers for OPSD economic dispatch and CVRPLIB vehicle routing."""

from __future__ import annotations

import math
import time
from typing import Any, Literal

import numpy as np
from ortools.constraint_solver import pywrapcp, routing_enums_pb2
from ortools.linear_solver import pywraplp

from optiguard.alns import (
    _two_opt_intra_fast,
    compute_held_karp_cvrp_lb,
    run_optiguard_alns_mip,
)
from optiguard.gate import audit_cvrp, audit_opsd
from optiguard.parsers import euc_2d_distance
from optiguard.schemas import (
    ConvergencePoint,
    CvrpConvergenceProfile,
    CvrpInstance,
    CvrpNode,
    CvrpRouteDetail,
    EnergyDispatchInstance,
    EnergyHourRecord,
    EnergyHourSchedule,
    MetaheuristicProfile,
    SolveResult,
)

OpsdMethod = Literal["greedy", "quantile_arb", "rolling_mpc", "ortools"]
CvrpMethod = Literal["greedy", "local_search", "alns_mip", "ortools"]
CvrpMetaheuristic = Literal[
    "GUIDED_LOCAL_SEARCH",
    "SIMULATED_ANNEALING",
    "TABU_SEARCH",
    "OPTIGUARD_ALNS_MIP",
]

ORTOOLS_METAHEURISTICS: tuple[
    Literal["GUIDED_LOCAL_SEARCH", "SIMULATED_ANNEALING", "TABU_SEARCH"], ...
] = (
    "GUIDED_LOCAL_SEARCH",
    "SIMULATED_ANNEALING",
    "TABU_SEARCH",
)

CVRP_METAHEURISTICS: tuple[CvrpMetaheuristic, ...] = (
    "GUIDED_LOCAL_SEARCH",
    "SIMULATED_ANNEALING",
    "TABU_SEARCH",
    "OPTIGUARD_ALNS_MIP",
)

_METAHEURISTIC_ENUM_MAP: dict[str, int] = {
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


def _solve_opsd_quantile_arb(instance: EnergyDispatchInstance) -> SolveResult:
    """Causal trailing-24h quantile battery arbitrage heuristic with zero future lookahead."""
    t0 = time.perf_counter()
    sys_cfg = instance.system
    records = instance.records
    n_hours = len(records)

    eta_half = math.sqrt(sys_cfg.battery_efficiency)
    p_max = sys_cfg.battery_max_power_mw
    e_max = sys_cfg.battery_capacity_mwh
    e_init = min(sys_cfg.battery_initial_soc_mwh, e_max)
    c_thermal = sys_cfg.installed_thermal_capacity_mw

    soc = e_init
    schedule: list[EnergyHourSchedule] = []
    seen_prices: list[float] = []
    total_cost = 0.0
    total_thermal = 0.0
    total_load = 0.0
    total_renewable = 0.0
    total_curtailment = 0.0
    total_charged = 0.0
    total_discharged = 0.0
    feasible = True

    for t, rec in enumerate(records):
        assert rec.load_mw is not None
        assert rec.solar_mw is not None
        assert rec.wind_mw is not None
        assert rec.price_eur_mwh is not None

        price = rec.price_eur_mwh
        net_load = rec.load_mw - rec.solar_mw - rec.wind_mw
        rem_hours = n_hours - t

        # Compute minimum charge needed now so soc[n_hours] >= e_init remains reachable
        max_future_charge_gain = max(0.0, (rem_hours - 1) * p_max * eta_half)
        required_soc_next = max(0.0, e_init - max_future_charge_gain)

        window = seen_prices[-24:] if len(seen_prices) >= 4 else seen_prices
        if window:
            q_low = float(np.quantile(window, 0.30))
            q_high = float(np.quantile(window, 0.72))
        else:
            q_low = price
            q_high = price + 1e9

        ch = 0.0
        dis = 0.0
        max_ch_soc = max(0.0, (e_max - soc) / eta_half) if e_max > 0 else 0.0
        max_dis_soc = max(0.0, (soc - required_soc_next) * eta_half) if e_max > 0 else 0.0

        if soc < required_soc_next:
            # Mandatory terminal SoC recovery
            need_ch = (required_soc_next - soc) / eta_half
            ch = min(p_max, max_ch_soc, max(0.0, c_thermal - max(0.0, net_load)), need_ch)
        elif net_load < 0.0:
            # Absorb free renewable surplus before curtailing
            ch = min(p_max, max_ch_soc, -net_load if price >= 0 else c_thermal - net_load)
        elif price < 0.0 or (len(window) >= 4 and price <= q_low and (q_high - price) >= 3.0):
            headroom_th = max(0.0, c_thermal - max(0.0, net_load))
            ch = min(p_max, max_ch_soc, headroom_th)
        elif len(window) >= 4 and price >= q_high and price > 0.0 and net_load > 0.0:
            # Ensure efficiency spread covers round-trip loss
            if q_low <= 0.0 or (price * sys_cfg.battery_efficiency > q_low):
                dis = min(p_max, max_dis_soc, net_load)

        residual = net_load + ch - dis
        if residual >= 0.0:
            th = residual
            curt = 0.0
        else:
            th = 0.0
            curt = -residual

        if th > c_thermal + 1e-6:
            feasible = False

        soc = min(e_max, max(0.0, soc + eta_half * ch - dis / eta_half))
        seen_prices.append(price)

        hourly_cost = th * price
        total_cost += hourly_cost
        total_thermal += th
        total_load += rec.load_mw
        total_renewable += rec.solar_mw + rec.wind_mw
        total_curtailment += curt
        total_charged += ch
        total_discharged += dis

        schedule.append(
            EnergyHourSchedule(
                timestamp=rec.timestamp,
                load_mw=round(rec.load_mw, 2),
                solar_mw=round(rec.solar_mw, 2),
                wind_mw=round(rec.wind_mw, 2),
                net_load_mw=round(net_load, 2),
                thermal_mw=round(th, 2),
                battery_charge_mw=round(ch, 2),
                battery_discharge_mw=round(dis, 2),
                battery_soc_mwh=round(soc, 2),
                curtailment_mw=round(curt, 2),
                price_eur_mwh=round(price, 2),
                hourly_cost_eur=round(hourly_cost, 2),
            )
        )

    if soc < e_init - 1e-2:
        feasible = False

    elapsed_ms = (time.perf_counter() - t0) * 1000.0
    mean_thermal = total_thermal / n_hours if n_hours else 0.0
    thermal_util_pct = (
        100.0 * mean_thermal / c_thermal if n_hours else 0.0
    )
    battery_cycles = total_discharged / e_max if e_max > 0 else 0.0
    days = n_hours / 24.0 if n_hours else 1.0
    battery_util_pct = 100.0 * (battery_cycles / days) if e_max > 0 else 0.0

    return SolveResult(
        domain="opsd",
        instance_name=instance.name,
        method="quantile_arb",
        status="FEASIBLE" if feasible else "INFEASIBLE",
        feasible=feasible,
        objective_value=round(total_cost, 2),
        objective_unit="EUR",
        solve_time_ms=round(elapsed_ms, 3),
        utilization_pct=round(thermal_util_pct, 2),
        schedule=schedule,
        metrics={
            "lookahead_hours": 0,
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


_PYWRAPLP_STATUS_NAMES: dict[int, str] = {
    pywraplp.Solver.OPTIMAL: "OPTIMAL",
    pywraplp.Solver.FEASIBLE: "FEASIBLE",
    pywraplp.Solver.INFEASIBLE: "INFEASIBLE",
    pywraplp.Solver.UNBOUNDED: "UNBOUNDED",
    pywraplp.Solver.ABNORMAL: "ABNORMAL",
    pywraplp.Solver.MODEL_INVALID: "MODEL_INVALID",
    pywraplp.Solver.NOT_SOLVED: "NOT_SOLVED",
}

_STATUS_SEVERITY_ORDER: tuple[str, ...] = (
    "INFEASIBLE",
    "MODEL_INVALID",
    "ABNORMAL",
    "UNBOUNDED",
    "NOT_SOLVED",
    "FEASIBLE",
    "OPTIMAL",
)


def _pywraplp_status_name(status_code: int) -> str:
    return _PYWRAPLP_STATUS_NAMES.get(status_code, "NOT_SOLVED")


def _aggregate_solver_status(statuses: list[str]) -> str | None:
    """Return the most restrictive status across multiple solver blocks."""
    if not statuses:
        return None
    for candidate in _STATUS_SEVERITY_ORDER:
        if candidate in statuses:
            return candidate
    return statuses[0]


def _solve_opsd_window_lp(
    records: list[EnergyHourRecord],
    installed_thermal_capacity_mw: float,
    battery_capacity_mwh: float,
    battery_max_power_mw: float,
    battery_efficiency: float,
    soc_start_mwh: float,
    enforce_terminal_soc_min: float | None,
    terminal_soc_value_eur_mwh: float,
    time_limit_s: float,
) -> dict[str, Any]:
    """Solve an OPSD dispatch window and return separate CBC MILP and GLOP LP statuses.

    When all prices are non-negative, the model is a convex LP solved directly by GLOP,
    and the primal-dual KKT gap certifies global optimality of that LP.

    When negative prices are present, CBC first solves the MILP with binary battery
    charge/discharge mutual-exclusion variables. GLOP then solves the continuous LP
    subproblem with those binary modes fixed to extract hourly shadow prices and the
    continuous LP KKT primal-dual gap. That LP KKT gap certifies optimality of the
    fixed-mode LP subproblem only; it does not certify global MILP optimality if CBC
    stops at FEASIBLE rather than OPTIMAL.
    """
    n_hours = len(records)
    eta_half = math.sqrt(battery_efficiency)
    p_max = battery_max_power_mw
    e_max = battery_capacity_mwh
    e_start = min(max(0.0, soc_start_mwh), e_max)
    c_thermal = installed_thermal_capacity_mw

    has_negative_prices = any(
        rec.price_eur_mwh is not None and rec.price_eur_mwh < 0.0 for rec in records
    )
    fixed_modes: list[int] | None = None
    backend_name = "GLOP"
    cbc_status: str | None = None

    if has_negative_prices:
        backend_name = "CBC+GLOP"
        milp = pywraplp.Solver.CreateSolver("CBC") or pywraplp.Solver.CreateSolver("SCIP")
        if milp is None:
            raise RuntimeError("No MILP backend (CBC/SCIP) available in OR-Tools.")
        milp.SetTimeLimit(max(200, int(time_limit_s * 1000)))
        m_soc = [milp.NumVar(0.0, e_max, f"msoc_{t}") for t in range(n_hours + 1)]
        milp.Add(m_soc[0] == e_start)
        if enforce_terminal_soc_min is not None:
            milp.Add(m_soc[n_hours] >= min(e_max, enforce_terminal_soc_min))
        m_obj = milp.Objective()
        m_obj.SetMinimization()
        if enforce_terminal_soc_min is None and abs(terminal_soc_value_eur_mwh) > 1e-9:
            m_obj.SetCoefficient(m_soc[n_hours], -terminal_soc_value_eur_mwh)

        mode_vars = []
        for t, rec in enumerate(records):
            assert rec.load_mw is not None and rec.solar_mw is not None
            assert rec.wind_mw is not None and rec.price_eur_mwh is not None
            nl = rec.load_mw - rec.solar_mw - rec.wind_mw
            th = milp.NumVar(0.0, c_thermal, f"mth_{t}")
            ch = milp.NumVar(0.0, p_max, f"mch_{t}")
            dis = milp.NumVar(0.0, p_max, f"mdis_{t}")
            curt = milp.NumVar(0.0, max(0.0, -nl), f"mcurt_{t}")
            is_ch = milp.BoolVar(f"misch_{t}")
            milp.Add(ch <= p_max * is_ch)
            milp.Add(dis <= p_max * (1 - is_ch))
            milp.Add(th + dis - ch - curt == nl)
            milp.Add(m_soc[t + 1] == m_soc[t] + eta_half * ch - (1.0 / eta_half) * dis)
            m_obj.SetCoefficient(th, rec.price_eur_mwh)
            mode_vars.append(is_ch)

        m_status = milp.Solve()
        cbc_status = _pywraplp_status_name(m_status)
        if m_status not in (pywraplp.Solver.OPTIMAL, pywraplp.Solver.FEASIBLE):
            return {
                "feasible": False,
                "backend_name": backend_name,
                "cbc_status": cbc_status,
                "glop_status": "NOT_SOLVED",
                "lp_kkt_gap_eur": None,
            }
        fixed_modes = [1 if mv.solution_value() >= 0.5 else 0 for mv in mode_vars]

    solver = pywraplp.Solver.CreateSolver("GLOP")
    if solver is None:
        raise RuntimeError("OR-Tools GLOP linear programming backend is unavailable.")
    solver.SetTimeLimit(max(200, int(time_limit_s * 1000)))

    soc_vars = [solver.NumVar(0.0, e_max, f"soc_{t}") for t in range(n_hours + 1)]
    c_init = solver.Add(soc_vars[0] == e_start, "soc_init")
    c_term = None
    e_term_rhs = 0.0
    if enforce_terminal_soc_min is not None:
        e_term_rhs = min(e_max, enforce_terminal_soc_min)
        c_term = solver.Add(soc_vars[n_hours] >= e_term_rhs, "soc_terminal")

    objective = solver.Objective()
    objective.SetMinimization()
    if enforce_terminal_soc_min is None and abs(terminal_soc_value_eur_mwh) > 1e-9:
        objective.SetCoefficient(soc_vars[n_hours], -terminal_soc_value_eur_mwh)

    thermal_vars = []
    charge_vars = []
    discharge_vars = []
    curtail_vars = []
    pb_constraints = []
    net_loads: list[float] = []
    bounded_vars: list[tuple[Any, float]] = [(v, e_max) for v in soc_vars]

    for t, rec in enumerate(records):
        assert rec.load_mw is not None and rec.solar_mw is not None
        assert rec.wind_mw is not None and rec.price_eur_mwh is not None

        net_load = rec.load_mw - rec.solar_mw - rec.wind_mw
        max_curtail = max(0.0, -net_load)
        ch_ub = p_max if (fixed_modes is None or fixed_modes[t] == 1) else 0.0
        dis_ub = p_max if (fixed_modes is None or fixed_modes[t] == 0) else 0.0

        th = solver.NumVar(0.0, c_thermal, f"thermal_{t}")
        ch = solver.NumVar(0.0, ch_ub, f"charge_{t}")
        dis = solver.NumVar(0.0, dis_ub, f"discharge_{t}")
        curt = solver.NumVar(0.0, max_curtail, f"curtail_{t}")

        pb = solver.Add(th + dis - ch - curt == net_load, f"power_balance_{t}")
        solver.Add(
            soc_vars[t + 1] - soc_vars[t] - eta_half * ch + (1.0 / eta_half) * dis == 0.0,
            f"soc_balance_{t}",
        )
        objective.SetCoefficient(th, rec.price_eur_mwh)

        thermal_vars.append(th)
        charge_vars.append(ch)
        discharge_vars.append(dis)
        curtail_vars.append(curt)
        pb_constraints.append(pb)
        net_loads.append(net_load)
        bounded_vars.extend(
            [(th, c_thermal), (ch, ch_ub), (dis, dis_ub), (curt, max_curtail)]
        )

    status_code = solver.Solve()
    glop_status = _pywraplp_status_name(status_code)
    if status_code not in (pywraplp.Solver.OPTIMAL, pywraplp.Solver.FEASIBLE):
        return {
            "feasible": False,
            "backend_name": backend_name,
            "cbc_status": cbc_status,
            "glop_status": glop_status,
            "lp_kkt_gap_eur": None,
        }

    primal_lp_obj = float(objective.Value())
    dual_lp_obj = (
        sum(float(pb_constraints[t].dual_value()) * net_loads[t] for t in range(n_hours))
        + float(c_init.dual_value()) * e_start
        + (float(c_term.dual_value()) * e_term_rhs if c_term is not None else 0.0)
        + sum(min(0.0, float(v.reduced_cost())) * ub for v, ub in bounded_vars)
    )
    duality_gap = abs(primal_lp_obj - dual_lp_obj)

    schedule: list[EnergyHourSchedule] = []
    shadow_prices: list[float] = []
    divergent_shadow_hours = 0

    for t, rec in enumerate(records):
        assert rec.load_mw is not None and rec.solar_mw is not None
        assert rec.wind_mw is not None and rec.price_eur_mwh is not None

        net_load = net_loads[t]
        th_val = max(0.0, thermal_vars[t].solution_value())
        ch_val = max(0.0, charge_vars[t].solution_value())
        dis_val = max(0.0, discharge_vars[t].solution_value())
        curt_val = max(0.0, curtail_vars[t].solution_value())
        soc_val = max(0.0, soc_vars[t + 1].solution_value())

        raw_dual = float(pb_constraints[t].dual_value())
        shadow_price = 0.0 if abs(raw_dual) < 1e-9 else round(raw_dual, 4)
        shadow_prices.append(shadow_price)
        if abs(shadow_price - rec.price_eur_mwh) > 0.01:
            divergent_shadow_hours += 1

        hourly_cost = th_val * rec.price_eur_mwh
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

    return {
        "feasible": True,
        "status_code": status_code,
        "cbc_status": cbc_status,
        "glop_status": glop_status,
        "backend_name": backend_name,
        "schedule": schedule,
        "shadow_prices": shadow_prices,
        "divergent_shadow_hours": divergent_shadow_hours,
        "terminal_soc": max(0.0, soc_vars[n_hours].solution_value()),
        "primal_lp_obj": primal_lp_obj,
        "dual_lp_obj": dual_lp_obj,
        "duality_gap": duality_gap,
        "lp_kkt_gap_eur": duality_gap,
    }


def _package_opsd_schedule(
    instance: EnergyDispatchInstance,
    method: str,
    status: Literal["OPTIMAL", "FEASIBLE"],
    schedule: list[EnergyHourSchedule],
    elapsed_ms: float,
    extra_metrics: dict[str, Any] | None = None,
) -> SolveResult:
    sys_cfg = instance.system
    n_hours = len(schedule)
    e_max = sys_cfg.battery_capacity_mwh

    # Recompute exact unrounded sum from thermal_mw * price_eur_mwh if needed, or sum exact products
    total_cost = sum(
        row.thermal_mw * (rec.price_eur_mwh or 0.0)
        for row, rec in zip(schedule, instance.records)
    )
    total_thermal = sum(row.thermal_mw for row in schedule)
    total_load = sum(row.load_mw for row in schedule)
    total_renewable = sum(row.solar_mw + row.wind_mw for row in schedule)
    total_curtailment = sum(row.curtailment_mw for row in schedule)
    total_charged = sum(row.battery_charge_mw for row in schedule)
    total_discharged = sum(row.battery_discharge_mw for row in schedule)

    mean_thermal = total_thermal / n_hours if n_hours else 0.0
    thermal_util_pct = (
        100.0 * mean_thermal / sys_cfg.installed_thermal_capacity_mw if n_hours else 0.0
    )
    battery_cycles = total_discharged / e_max if e_max > 0 else 0.0
    days = n_hours / 24.0 if n_hours else 1.0
    battery_util_pct = 100.0 * (battery_cycles / days) if e_max > 0 else 0.0

    metrics: dict[str, Any] = {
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
    }
    if extra_metrics:
        metrics.update(extra_metrics)

    return SolveResult(
        domain="opsd",
        instance_name=instance.name,
        method=method,
        status=status,
        feasible=True,
        objective_value=round(total_cost, 2),
        objective_unit="EUR",
        solve_time_ms=round(elapsed_ms, 3),
        utilization_pct=round(thermal_util_pct, 2),
        schedule=schedule,
        metrics=metrics,
    )


def _solve_opsd_rolling_mpc(
    instance: EnergyDispatchInstance,
    window_hours: int = 24,
    time_limit_s: float = 10.0,
) -> SolveResult:
    """Solve OPSD dispatch using sequential 24h Day-Ahead Rolling-Horizon MPC LPs.

    In European day-ahead electricity auctions (EPEX SPOT / Nord Pool), hourly prices
    clear once per day for the next 24-hour delivery block rather than 168 hours ahead.
    Each daily LP optimizes its 24h block using a causal terminal SoC valuation equal to
    the positive mean price of the current/trailing cleared day, and enforces terminal
    storage restoration s_T >= E_init on the final block.
    """
    t0 = time.perf_counter()
    sys_cfg = instance.system
    records = instance.records
    n_hours = len(records)
    e_max = sys_cfg.battery_capacity_mwh
    e_init = min(sys_cfg.battery_initial_soc_mwh, e_max)
    eta_half = math.sqrt(sys_cfg.battery_efficiency)

    full_schedule: list[EnergyHourSchedule] = []
    all_shadows: list[float] = []
    divergent_total = 0
    curr_soc = e_init
    blocks = [
        records[start : min(n_hours, start + window_hours)]
        for start in range(0, n_hours, window_hours)
    ]
    backends_used: set[str] = set()
    cbc_statuses: list[str] = []
    glop_statuses: list[str] = []
    max_block_duality_gap = 0.0

    for b_idx, block in enumerate(blocks):
        is_last = b_idx == len(blocks) - 1
        positive_prices = [
            r.price_eur_mwh
            for r in block
            if r.price_eur_mwh is not None and r.price_eur_mwh > 0.0
        ]
        # Causal continuation value of 1 MWh stored energy at end of 24h day-ahead window
        mean_pos_price = (
            sum(positive_prices) / len(positive_prices) if positive_prices else 0.0
        )
        terminal_val = mean_pos_price * eta_half

        win_res = _solve_opsd_window_lp(
            records=block,
            installed_thermal_capacity_mw=sys_cfg.installed_thermal_capacity_mw,
            battery_capacity_mwh=e_max,
            battery_max_power_mw=sys_cfg.battery_max_power_mw,
            battery_efficiency=sys_cfg.battery_efficiency,
            soc_start_mwh=curr_soc,
            enforce_terminal_soc_min=e_init if is_last else None,
            terminal_soc_value_eur_mwh=0.0 if is_last else terminal_val,
            time_limit_s=max(0.5, time_limit_s / max(1, len(blocks))),
        )
        if not win_res["feasible"]:
            elapsed_ms = (time.perf_counter() - t0) * 1000.0
            return SolveResult(
                domain="opsd",
                instance_name=instance.name,
                method="rolling_mpc",
                status="INFEASIBLE",
                feasible=False,
                objective_value=None,
                objective_unit="EUR",
                solve_time_ms=round(elapsed_ms, 3),
                metrics={
                    "solver_backend": win_res["backend_name"],
                    "cbc_status": win_res["cbc_status"],
                    "glop_status": win_res["glop_status"],
                    "lp_kkt_gap_eur": None,
                },
            )

        backends_used.add(win_res["backend_name"])
        if win_res["cbc_status"] is not None:
            cbc_statuses.append(win_res["cbc_status"])
        glop_statuses.append(win_res["glop_status"])
        full_schedule.extend(win_res["schedule"])
        all_shadows.extend(win_res["shadow_prices"])
        divergent_total += int(win_res["divergent_shadow_hours"])
        curr_soc = float(win_res["terminal_soc"])
        max_block_duality_gap = max(max_block_duality_gap, float(win_res["lp_kkt_gap_eur"]))

    elapsed_ms = (time.perf_counter() - t0) * 1000.0
    backend_str = "CBC+GLOP" if "CBC+GLOP" in backends_used else "GLOP"
    agg_cbc = _aggregate_solver_status(cbc_statuses)
    agg_glop = _aggregate_solver_status(glop_statuses)
    res = _package_opsd_schedule(
        instance=instance,
        method="rolling_mpc",
        status="FEASIBLE",
        schedule=full_schedule,
        elapsed_ms=elapsed_ms,
        extra_metrics={
            "solver_backend": backend_str,
            "cbc_status": agg_cbc,
            "glop_status": agg_glop,
            "lookahead_hours": window_hours,
            "horizon_blocks": len(blocks),
            "shadow_price_min_eur_mwh": round(min(all_shadows), 4) if all_shadows else None,
            "shadow_price_max_eur_mwh": round(max(all_shadows), 4) if all_shadows else None,
            "shadow_price_mean_eur_mwh": round(sum(all_shadows) / len(all_shadows), 4)
            if all_shadows
            else None,
            "shadow_price_divergent_hours": divergent_total,
            "lp_kkt_gap_eur": round(max_block_duality_gap, 8),
            "max_block_duality_gap_eur": round(max_block_duality_gap, 8),
            "kkt_scope": (
                "rolling_24h_fixed_binary_lp_subproblems"
                if agg_cbc is not None
                else "rolling_24h_convex_lp_blocks"
            ),
        },
    )
    return res


def _solve_opsd_ortools(
    instance: EnergyDispatchInstance,
    time_limit_s: float = 10.0,
) -> SolveResult:
    """Optimize 168h thermal dispatch and battery scheduling with OR-Tools GLOP or CBC+GLOP.

    Reports cbc_status separately from glop_status and lp_kkt_gap_eur. Overall status
    is OPTIMAL only when GLOP is OPTIMAL and (if CBC ran due to negative prices) CBC
    also returned OPTIMAL. When CBC stops at FEASIBLE, overall status is FEASIBLE,
    and lp_kkt_gap_eur certifies optimality only for the fixed-binary LP subproblem.
    """
    t0 = time.perf_counter()
    sys_cfg = instance.system
    e_max = sys_cfg.battery_capacity_mwh
    e_init = min(sys_cfg.battery_initial_soc_mwh, e_max)

    win_res = _solve_opsd_window_lp(
        records=instance.records,
        installed_thermal_capacity_mw=sys_cfg.installed_thermal_capacity_mw,
        battery_capacity_mwh=e_max,
        battery_max_power_mw=sys_cfg.battery_max_power_mw,
        battery_efficiency=sys_cfg.battery_efficiency,
        soc_start_mwh=e_init,
        enforce_terminal_soc_min=e_init,
        terminal_soc_value_eur_mwh=0.0,
        time_limit_s=time_limit_s,
    )
    elapsed_ms = (time.perf_counter() - t0) * 1000.0

    if not win_res["feasible"]:
        return SolveResult(
            domain="opsd",
            instance_name=instance.name,
            method="ortools",
            status="INFEASIBLE",
            feasible=False,
            objective_value=None,
            objective_unit="EUR",
            solve_time_ms=round(elapsed_ms, 3),
            metrics={
                "solver_backend": win_res["backend_name"],
                "cbc_status": win_res["cbc_status"],
                "glop_status": win_res["glop_status"],
                "lp_kkt_gap_eur": None,
                "duality_gap_eur": None,
                "kkt_certified": False,
                "milp_globally_optimal": False if win_res["cbc_status"] is not None else None,
            },
        )

    shadow_prices: list[float] = win_res["shadow_prices"]
    lp_kkt_gap = float(win_res["lp_kkt_gap_eur"])
    primal_obj = float(win_res["primal_lp_obj"])
    dual_obj = float(win_res["dual_lp_obj"])
    cbc_status: str | None = win_res["cbc_status"]
    glop_status: str = win_res["glop_status"]

    # Never report a CBC FEASIBLE solution as globally OPTIMAL.
    if cbc_status is not None:
        overall_status: Literal["OPTIMAL", "FEASIBLE"] = (
            "OPTIMAL"
            if (cbc_status == "OPTIMAL" and glop_status == "OPTIMAL")
            else "FEASIBLE"
        )
        kkt_scope = "fixed_binary_lp_subproblem"
        milp_globally_optimal: bool | None = cbc_status == "OPTIMAL"
    else:
        overall_status = "OPTIMAL" if glop_status == "OPTIMAL" else "FEASIBLE"
        kkt_scope = "global_convex_lp"
        milp_globally_optimal = None

    lp_kkt_certified = glop_status == "OPTIMAL" and lp_kkt_gap <= 1e-3

    res = _package_opsd_schedule(
        instance=instance,
        method="ortools",
        status=overall_status,
        schedule=win_res["schedule"],
        elapsed_ms=elapsed_ms,
        extra_metrics={
            "solver_backend": win_res["backend_name"],
            "cbc_status": cbc_status,
            "glop_status": glop_status,
            "lookahead_hours": len(instance.records),
            "primal_objective_eur": round(primal_obj, 2),
            "dual_objective_eur": round(dual_obj, 2),
            "lp_kkt_gap_eur": round(lp_kkt_gap, 8),
            "duality_gap_eur": round(lp_kkt_gap, 8),
            "kkt_certified": lp_kkt_certified,
            "kkt_scope": kkt_scope,
            "milp_globally_optimal": milp_globally_optimal,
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
            "shadow_price_divergent_hours": win_res["divergent_shadow_hours"],
        },
    )
    # Preserve exact unrounded LP primal objective rounded to cents
    res.objective_value = round(primal_obj, 2)
    return res


def solve_opsd(
    instance: EnergyDispatchInstance,
    method: OpsdMethod = "ortools",
    time_limit_s: float = 10.0,
    enforce_gate: bool = True,
) -> SolveResult:
    """Solve an OPSD dispatch instance with greedy, quantile_arb, rolling_mpc, or ortools."""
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
    elif method == "quantile_arb":
        result = _solve_opsd_quantile_arb(instance)
    elif method == "rolling_mpc":
        result = _solve_opsd_rolling_mpc(instance, time_limit_s=time_limit_s)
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
    """Run O(1)-delta intra-route 2-opt to local optimality."""
    best = list(route)
    _two_opt_intra_fast(best, depot_idx, dist)
    return best


def _local_search_improve(
    initial_routes: list[list[int]],
    depot_idx: int,
    demands: list[int],
    capacity: int,
    dist: list[list[int]],
    max_passes: int = 100,
) -> list[list[int]]:
    """Improve CVRP routes using O(1)-delta intra-route 2-opt and single-customer relocate."""
    routes = [list(r) for r in initial_routes if r]
    loads = [sum(demands[i] for i in r) for r in routes]

    for _ in range(max_passes):
        improved = False

        for r in routes:
            if _two_opt_intra_fast(r, depot_idx, dist):
                improved = True

        best_delta = 0
        best_move: tuple[int, int, int, int] | None = None

        for src_r, src_route in enumerate(routes):
            n_src = len(src_route)
            for src_pos, cust in enumerate(src_route):
                cust_dem = demands[cust]
                prev_s = depot_idx if src_pos == 0 else src_route[src_pos - 1]
                next_s = depot_idx if src_pos + 1 == n_src else src_route[src_pos + 1]
                rem_delta = dist[prev_s][next_s] - dist[prev_s][cust] - dist[cust][next_s]

                for dst_r, dst_route in enumerate(routes):
                    if dst_r == src_r:
                        for ins_pos in range(n_src):
                            if ins_pos == src_pos or ins_pos == src_pos + 1:
                                continue
                            prev_d = depot_idx if ins_pos == 0 else src_route[ins_pos - 1]
                            next_d = src_route[ins_pos]
                            delta = rem_delta + dist[prev_d][cust] + dist[cust][next_d] - dist[prev_d][next_d]
                            if delta < best_delta:
                                best_delta = delta
                                adj = ins_pos - 1 if ins_pos > src_pos else ins_pos
                                best_move = (src_r, src_pos, dst_r, adj)
                        if src_pos != n_src - 1:
                            prev_d = src_route[-1]
                            delta = rem_delta + dist[prev_d][cust] + dist[cust][depot_idx] - dist[prev_d][depot_idx]
                            if delta < best_delta:
                                best_delta = delta
                                best_move = (src_r, src_pos, dst_r, n_src - 1)
                    else:
                        if loads[dst_r] + cust_dem > capacity:
                            continue
                        n_dst = len(dst_route)
                        for ins_pos in range(n_dst + 1):
                            prev_d = depot_idx if ins_pos == 0 else dst_route[ins_pos - 1]
                            next_d = depot_idx if ins_pos == n_dst else dst_route[ins_pos]
                            delta = rem_delta + dist[prev_d][cust] + dist[cust][next_d] - dist[prev_d][next_d]
                            if delta < best_delta:
                                best_delta = delta
                                best_move = (src_r, src_pos, dst_r, ins_pos)

        if best_move is not None:
            src_r, src_pos, dst_r, ins_pos = best_move
            cust = routes[src_r].pop(src_pos)
            loads[src_r] -= demands[cust]
            routes[dst_r].insert(ins_pos, cust)
            loads[dst_r] += demands[cust]
            if not routes[src_r]:
                routes.pop(src_r)
                loads.pop(src_r)
            improved = True

        if not improved:
            break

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
    metaheuristic: Literal["GUIDED_LOCAL_SEARCH", "SIMULATED_ANNEALING", "TABU_SEARCH"],
    time_limit_ms: int,
    held_karp_lb: int | None = None,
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
    gap_lb = (
        round(100.0 * (cost - held_karp_lb) / held_karp_lb, 3)
        if held_karp_lb is not None and held_karp_lb > 0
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
        gap_to_lb_pct=gap_lb,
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
    held_karp_lb: int | None = None,
    extra_metrics: dict[str, object] | None = None,
    convergence_profile: CvrpConvergenceProfile | None = None,
) -> SolveResult:
    lb_float = float(held_karp_lb) if held_karp_lb is not None else None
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
            lower_bound=lb_float,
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
    gap_lb = (
        round(100.0 * (total_distance - lb_float) / lb_float, 3)
        if lb_float is not None and lb_float > 0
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
        "fixed_fleet_constraint": fixed_fleet,
        "within_fleet_limit": within_fleet_limit,
        "total_demand": total_demand,
        "max_route_load": max((r.load for r in route_details), default=0),
        "vehicle_capacity": instance.capacity,
    }
    if held_karp_lb is not None:
        metrics["held_karp_lb"] = held_karp_lb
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
        lower_bound=lb_float,
        gap_to_lb_pct=gap_lb,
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
    """Run OR-Tools (GLS, SA, TS) and OptiGuard ALNS-MIP, returning best OR-Tools SolveResult and full 4-trajectory profile."""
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
            held_karp_lb=None,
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

    target_vehicles, fixed_fleet, _, _ = _resolve_ortools_cvrp_setup(instance, demands)
    hk_lb = compute_held_karp_cvrp_lb(
        depot_idx=depot_idx,
        demands=demands,
        capacity=instance.capacity,
        dist=dist,
        fixed_vehicles=target_vehicles if fixed_fleet else None,
        nodes=nodes,
    )

    profiles: dict[str, MetaheuristicProfile] = {}
    routes_by_meta: dict[str, list[list[int]] | None] = {}

    for meta in ORTOOLS_METAHEURISTICS:
        routes, profile = _run_ortools_metaheuristic(
            instance,
            nodes,
            depot_idx,
            demands,
            dist,
            metaheuristic=meta,
            time_limit_ms=time_limit_ms,
            held_karp_lb=hk_lb,
        )
        profiles[meta] = profile
        routes_by_meta[meta] = routes

    alns_routes, alns_profile = run_optiguard_alns_mip(
        instance=instance,
        nodes=nodes,
        depot_idx=depot_idx,
        demands=demands,
        dist=dist,
        fixed_fleet=fixed_fleet,
        target_vehicles=target_vehicles,
        held_karp_lb=hk_lb,
        time_limit_ms=time_limit_ms,
    )
    profiles["OPTIGUARD_ALNS_MIP"] = alns_profile
    routes_by_meta["OPTIGUARD_ALNS_MIP"] = alns_routes

    def _rank_key(meta: str) -> tuple[float, int, float, int]:
        prof = profiles[meta]
        assert prof.final_cost is not None
        last_elapsed = prof.trajectory[-1].elapsed_ms if prof.trajectory else prof.runtime_ms
        fleet_penalty = 0 if prof.within_fleet_limit else 1
        return (prof.final_cost, fleet_penalty, last_elapsed, CVRP_METAHEURISTICS.index(meta))  # type: ignore[arg-type]

    feasible_all = [
        meta
        for meta in CVRP_METAHEURISTICS
        if profiles[meta].feasible
        and profiles[meta].final_cost is not None
        and routes_by_meta[meta] is not None
    ]
    best_overall = min(feasible_all, key=_rank_key) if feasible_all else None

    feasible_ortools = [
        meta
        for meta in ORTOOLS_METAHEURISTICS
        if profiles[meta].feasible
        and profiles[meta].final_cost is not None
        and routes_by_meta[meta] is not None
    ]
    best_ortools = min(feasible_ortools, key=_rank_key) if feasible_ortools else None

    conv = CvrpConvergenceProfile(
        instance_name=instance.name,
        bks_cost=bks_cost,
        held_karp_lb=float(hk_lb),
        time_limit_ms=time_limit_ms,
        best_metaheuristic=best_overall,
        best_ortools_metaheuristic=best_ortools,
        metaheuristics=profiles,
    )

    if best_overall is None:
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
            held_karp_lb=hk_lb,
            extra_metrics={"metaheuristic": None},
            convergence_profile=conv,
        )
        return res, conv

    best_prof = profiles[best_overall]
    best_routes = routes_by_meta[best_overall]
    best_method = "alns_mip" if best_overall == "OPTIGUARD_ALNS_MIP" else "ortools"
    status_hint: Literal["OPTIMAL", "FEASIBLE", "INFEASIBLE"] = (
        "OPTIMAL" if best_prof.status == "OPTIMAL" else "FEASIBLE"
    )
    res = _package_cvrp_result(
        instance,
        best_method,
        best_routes,
        nodes,
        depot_idx,
        demands,
        dist,
        best_prof.runtime_ms,
        status_hint,
        audit.status,
        held_karp_lb=hk_lb,
        extra_metrics={"metaheuristic": best_overall},
        convergence_profile=conv,
    )
    return res, conv


def solve_cvrp_benchmark_suite(
    instance: CvrpInstance,
    time_limit_s: float = 3.0,
    enforce_gate: bool = True,
) -> tuple[SolveResult, SolveResult, CvrpConvergenceProfile]:
    """Run all 3 OR-Tools metaheuristics and OptiGuard ALNS-MIP once, returning (ortools_best, alns_mip, convergence_profile)."""
    time_limit_ms = max(100, int(round(time_limit_s * 1000)))
    bks_cost = float(instance.bks.cost) if instance.bks else None
    audit = audit_cvrp(instance)

    if enforce_gate and audit.status == "FAIL":
        _, conv = solve_cvrp_metaheuristics(
            instance, time_limit_s=time_limit_s, enforce_gate=enforce_gate
        )
        blocked_or = solve_cvrp(instance, method="ortools", enforce_gate=True)
        blocked_alns = solve_cvrp(instance, method="alns_mip", enforce_gate=True)
        return blocked_or, blocked_alns, conv

    nodes = sorted(instance.nodes, key=lambda n: n.node_id)
    depot_idx = next(i for i, n in enumerate(nodes) if n.node_id == instance.depot_id)
    demands = [n.demand or 0 for n in nodes]
    dist = _build_distance_matrix(nodes)
    target_vehicles, fixed_fleet, _, _ = _resolve_ortools_cvrp_setup(instance, demands)
    hk_lb = compute_held_karp_cvrp_lb(
        depot_idx=depot_idx,
        demands=demands,
        capacity=instance.capacity,
        dist=dist,
        fixed_vehicles=target_vehicles if fixed_fleet else None,
        nodes=nodes,
    )

    profiles: dict[str, MetaheuristicProfile] = {}
    routes_by_meta: dict[str, list[list[int]] | None] = {}

    for meta in ORTOOLS_METAHEURISTICS:
        routes, profile = _run_ortools_metaheuristic(
            instance,
            nodes,
            depot_idx,
            demands,
            dist,
            metaheuristic=meta,
            time_limit_ms=time_limit_ms,
            held_karp_lb=hk_lb,
        )
        profiles[meta] = profile
        routes_by_meta[meta] = routes

    alns_routes, alns_profile = run_optiguard_alns_mip(
        instance=instance,
        nodes=nodes,
        depot_idx=depot_idx,
        demands=demands,
        dist=dist,
        fixed_fleet=fixed_fleet,
        target_vehicles=target_vehicles,
        held_karp_lb=hk_lb,
        time_limit_ms=time_limit_ms,
    )
    profiles["OPTIGUARD_ALNS_MIP"] = alns_profile
    routes_by_meta["OPTIGUARD_ALNS_MIP"] = alns_routes

    def _rank_key(meta: str) -> tuple[float, int, float, int]:
        prof = profiles[meta]
        assert prof.final_cost is not None
        last_elapsed = prof.trajectory[-1].elapsed_ms if prof.trajectory else prof.runtime_ms
        fleet_penalty = 0 if prof.within_fleet_limit else 1
        return (prof.final_cost, fleet_penalty, last_elapsed, CVRP_METAHEURISTICS.index(meta))  # type: ignore[arg-type]

    feasible_all = [
        meta
        for meta in CVRP_METAHEURISTICS
        if profiles[meta].feasible
        and profiles[meta].final_cost is not None
        and routes_by_meta[meta] is not None
    ]
    best_overall = min(feasible_all, key=_rank_key) if feasible_all else None

    feasible_or = [
        meta
        for meta in ORTOOLS_METAHEURISTICS
        if profiles[meta].feasible
        and profiles[meta].final_cost is not None
        and routes_by_meta[meta] is not None
    ]
    best_ortools = min(feasible_or, key=_rank_key) if feasible_or else None

    conv = CvrpConvergenceProfile(
        instance_name=instance.name,
        bks_cost=bks_cost,
        held_karp_lb=float(hk_lb),
        time_limit_ms=time_limit_ms,
        best_metaheuristic=best_overall,
        best_ortools_metaheuristic=best_ortools,
        metaheuristics=profiles,
    )

    if best_ortools is None:
        or_res = _package_cvrp_result(
            instance,
            "ortools",
            None,
            nodes,
            depot_idx,
            demands,
            dist,
            sum(profiles[m].runtime_ms for m in ORTOOLS_METAHEURISTICS),
            "INFEASIBLE",
            audit.status,
            held_karp_lb=hk_lb,
            extra_metrics={"metaheuristic": None},
            convergence_profile=conv,
        )
    else:
        or_prof = profiles[best_ortools]
        or_res = _package_cvrp_result(
            instance,
            "ortools",
            routes_by_meta[best_ortools],
            nodes,
            depot_idx,
            demands,
            dist,
            or_prof.runtime_ms,
            "OPTIMAL" if or_prof.status == "OPTIMAL" else "FEASIBLE",
            audit.status,
            held_karp_lb=hk_lb,
            extra_metrics={"metaheuristic": best_ortools},
            convergence_profile=conv,
        )

    alns_status: Literal["OPTIMAL", "FEASIBLE", "INFEASIBLE"] = (
        "OPTIMAL"
        if alns_profile.status == "OPTIMAL"
        else ("FEASIBLE" if alns_routes is not None else "INFEASIBLE")
    )
    alns_res = _package_cvrp_result(
        instance,
        "alns_mip",
        alns_routes,
        nodes,
        depot_idx,
        demands,
        dist,
        alns_profile.runtime_ms,
        alns_status,
        audit.status,
        held_karp_lb=hk_lb,
        extra_metrics={
            "metaheuristic": "OPTIGUARD_ALNS_MIP",
            "operator_stats": alns_profile.operator_stats,
        },
        convergence_profile=conv,
    )
    return or_res, alns_res, conv


def solve_cvrp(
    instance: CvrpInstance,
    method: CvrpMethod = "ortools",
    time_limit_s: float = 5.0,
    enforce_gate: bool = True,
    metaheuristic: Literal[
        "GUIDED_LOCAL_SEARCH", "SIMULATED_ANNEALING", "TABU_SEARCH"
    ] = "GUIDED_LOCAL_SEARCH",
) -> SolveResult:
    """Solve a CVRPLIB instance with greedy, local_search, alns_mip, or ortools."""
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
    target_vehicles, fixed_fleet, _, _ = _resolve_ortools_cvrp_setup(instance, demands)
    hk_lb = compute_held_karp_cvrp_lb(
        depot_idx=depot_idx,
        demands=demands,
        capacity=instance.capacity,
        dist=dist,
        fixed_vehicles=target_vehicles if fixed_fleet else None,
        nodes=nodes,
    )

    t0 = time.perf_counter()
    if method == "greedy":
        routes = _construct_nearest_neighbor(depot_idx, demands, instance.capacity, dist)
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
            "FEASIBLE",
            audit.status,
            held_karp_lb=hk_lb,
        )

    if method == "local_search":
        init_routes = _construct_nearest_neighbor(depot_idx, demands, instance.capacity, dist)
        routes = _local_search_improve(init_routes, depot_idx, demands, instance.capacity, dist)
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
            "FEASIBLE",
            audit.status,
            held_karp_lb=hk_lb,
        )

    if method == "alns_mip":
        time_limit_ms = max(100, int(round(time_limit_s * 1000)))
        routes, profile = run_optiguard_alns_mip(
            instance=instance,
            nodes=nodes,
            depot_idx=depot_idx,
            demands=demands,
            dist=dist,
            fixed_fleet=fixed_fleet,
            target_vehicles=target_vehicles,
            held_karp_lb=hk_lb,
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
            held_karp_lb=hk_lb,
            extra_metrics={
                "metaheuristic": "OPTIGUARD_ALNS_MIP",
                "operator_stats": profile.operator_stats,
            },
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
            held_karp_lb=hk_lb,
        )
        status_hint = (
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
            held_karp_lb=hk_lb,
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
        if method in ("local_search", "alns_mip"):
            raise ValueError(
                f"Method '{method}' applies to CVRP instances; use 'greedy', 'quantile_arb', 'rolling_mpc', or 'ortools' for OPSD."
            )
        return solve_opsd(
            instance,
            method=method,  # type: ignore[arg-type]
            time_limit_s=time_limit_s,
            enforce_gate=enforce_gate,
        )
    if method in ("quantile_arb", "rolling_mpc"):
        raise ValueError(
            f"Method '{method}' applies to OPSD instances; use 'greedy', 'local_search', 'alns_mip', or 'ortools' for CVRP."
        )
    return solve_cvrp(
        instance,
        method=method,  # type: ignore[arg-type]
        time_limit_s=time_limit_s,
        enforce_gate=enforce_gate,
    )
