"""OptiGuard: pre-solve data quality gate, combinatorial solvers, and drift monitor."""

from optiguard.drift import compare_instances
from optiguard.gate import audit_cvrp, audit_instance, audit_opsd
from optiguard.parsers import (
    load_cvrp_instance,
    load_instance,
    load_opsd_instance,
    parse_sol_file,
    parse_vrp_file,
)
from optiguard.schemas import (
    AuditFinding,
    AuditReport,
    CvrpInstance,
    CvrpNode,
    CvrpSolution,
    DriftReport,
    EnergyDispatchInstance,
    EnergyHourRecord,
    EnergySystemConfig,
    SolveResult,
)
from optiguard.solver import solve_cvrp, solve_instance, solve_opsd

__all__ = [
    "AuditFinding",
    "AuditReport",
    "CvrpInstance",
    "CvrpNode",
    "CvrpSolution",
    "DriftReport",
    "EnergyDispatchInstance",
    "EnergyHourRecord",
    "EnergySystemConfig",
    "SolveResult",
    "audit_cvrp",
    "audit_instance",
    "audit_opsd",
    "compare_instances",
    "load_cvrp_instance",
    "load_instance",
    "load_opsd_instance",
    "parse_sol_file",
    "parse_vrp_file",
    "solve_cvrp",
    "solve_instance",
    "solve_opsd",
]
