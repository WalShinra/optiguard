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
    ConvergencePoint,
    CvrpConvergenceProfile,
    CvrpInstance,
    CvrpNode,
    CvrpSolution,
    DriftReport,
    EnergyDispatchInstance,
    EnergyHourRecord,
    EnergySystemConfig,
    MetaheuristicProfile,
    SolveResult,
)
from optiguard.solver import (
    CVRP_METAHEURISTICS,
    solve_cvrp,
    solve_cvrp_metaheuristics,
    solve_instance,
    solve_opsd,
)

__version__ = "1.0.0"

__all__ = [
    "__version__",
    "AuditFinding",
    "AuditReport",
    "CVRP_METAHEURISTICS",
    "ConvergencePoint",
    "CvrpConvergenceProfile",
    "CvrpInstance",
    "CvrpNode",
    "CvrpSolution",
    "DriftReport",
    "EnergyDispatchInstance",
    "EnergyHourRecord",
    "EnergySystemConfig",
    "MetaheuristicProfile",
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
    "solve_cvrp_metaheuristics",
    "solve_instance",
    "solve_opsd",
]
