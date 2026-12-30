"""Pydantic v2 data models for OptiGuard instances, audits, solves, and drift reports."""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field


class DatasetMetadata(BaseModel):
    """Provenance metadata attached to a loaded dataset."""

    model_config = ConfigDict(extra="allow")

    source: str = ""
    source_url: str = ""
    license: str = ""
    citation: str = ""
    dataset_version: str = ""
    description: str = ""
    start_timestamp: str = ""
    end_timestamp: str = ""
    fetched_at: str = ""


class EnergySystemConfig(BaseModel):
    """Physical fleet and battery parameters for the OPSD dispatch problem."""

    installed_thermal_capacity_mw: float = Field(default=85000.0, gt=0)
    battery_capacity_mwh: float = Field(default=8000.0, ge=0)
    battery_max_power_mw: float = Field(default=2000.0, ge=0)
    battery_efficiency: float = Field(default=0.90, gt=0, le=1.0)
    battery_initial_soc_mwh: float = Field(default=4000.0, ge=0)


class EnergyHourRecord(BaseModel):
    """Single hourly observation from OPSD DE_LU."""

    timestamp: str
    load_mw: float | None = None
    solar_mw: float | None = None
    wind_mw: float | None = None
    price_eur_mwh: float | None = None


class EnergyDispatchInstance(BaseModel):
    """Hourly economic dispatch and battery scheduling instance."""

    domain: Literal["opsd"] = "opsd"
    name: str
    region: str = "DE_LU"
    metadata: DatasetMetadata = Field(default_factory=DatasetMetadata)
    system: EnergySystemConfig = Field(default_factory=EnergySystemConfig)
    records: list[EnergyHourRecord]


class CvrpNode(BaseModel):
    """Single node in a TSPLIB/CVRPLIB instance."""

    node_id: int
    x: float
    y: float
    demand: int | None = None


class CvrpSolution(BaseModel):
    """Parsed Best Known Solution (.sol) from CVRPLIB.

    Routes are stored using the .vrp node IDs (depot is usually 1, customers 2..N).
    """

    routes: list[list[int]]
    cost: int
    source_path: str | None = None


class CvrpInstance(BaseModel):
    """Capacitated Vehicle Routing Problem instance parsed from TSPLIB/CVRPLIB."""

    domain: Literal["cvrp"] = "cvrp"
    name: str
    comment: str = ""
    dimension: int
    edge_weight_type: str = "EUC_2D"
    capacity: int
    num_vehicles: int | None = None
    depot_id: int | None = None
    nodes: list[CvrpNode]
    bks: CvrpSolution | None = None
    source_path: str | None = None


class AuditFinding(BaseModel):
    """Single data quality finding emitted by the pre-solve gate."""

    code: str
    severity: Literal["ERROR", "WARNING", "INFO"]
    field: str
    message: str
    count: int = 1
    samples: list[str] = Field(default_factory=list)


class AuditReport(BaseModel):
    """Structured pre-solve quality report for an OPSD or CVRP instance."""

    domain: Literal["opsd", "cvrp"]
    instance_name: str
    status: Literal["PASS", "WARN", "FAIL"]
    error_count: int
    warning_count: int
    findings: list[AuditFinding] = Field(default_factory=list)
    summary: dict[str, Any] = Field(default_factory=dict)


class EnergyHourSchedule(BaseModel):
    """Hourly dispatch decision for OPSD."""

    timestamp: str
    load_mw: float
    solar_mw: float
    wind_mw: float
    net_load_mw: float
    thermal_mw: float
    battery_charge_mw: float
    battery_discharge_mw: float
    battery_soc_mwh: float
    curtailment_mw: float
    price_eur_mwh: float
    shadow_price_eur_mwh: float | None = None
    hourly_cost_eur: float


class CvrpRouteDetail(BaseModel):
    """Single vehicle route in a CVRP solution."""

    vehicle_id: int
    node_ids: list[int]
    load: int
    distance: int


class ConvergencePoint(BaseModel):
    """Single anytime improvement checkpoint (elapsed_ms, cost)."""

    elapsed_ms: float
    cost: float


class MetaheuristicProfile(BaseModel):
    """Anytime convergence profile and final quality for a CVRP metaheuristic."""

    metaheuristic: Literal[
        "GUIDED_LOCAL_SEARCH",
        "SIMULATED_ANNEALING",
        "TABU_SEARCH",
        "OPTIGUARD_ALNS_MIP",
    ]
    status: Literal["OPTIMAL", "FEASIBLE", "INFEASIBLE", "BLOCKED", "ERROR"]
    feasible: bool
    final_cost: float | None = None
    gap_to_bks_pct: float | None = None
    gap_to_lb_pct: float | None = None
    runtime_ms: float
    vehicles_used: int | None = None
    within_fleet_limit: bool | None = None
    trajectory: list[ConvergencePoint] = Field(default_factory=list)
    operator_stats: dict[str, Any] = Field(default_factory=dict)


class CvrpConvergenceProfile(BaseModel):
    """Comparison of anytime convergence trajectories across OR-Tools and OptiGuard ALNS-MIP."""

    instance_name: str
    bks_cost: float | None = None
    held_karp_lb: float | None = None
    time_limit_ms: int
    best_metaheuristic: str | None = None
    best_ortools_metaheuristic: str | None = None
    metaheuristics: dict[str, MetaheuristicProfile] = Field(default_factory=dict)


class SolveResult(BaseModel):
    """Standardized output returned by all OPSD and CVRPLIB solvers."""

    domain: Literal["opsd", "cvrp"]
    instance_name: str
    method: str
    status: Literal["OPTIMAL", "FEASIBLE", "INFEASIBLE", "BLOCKED", "ERROR"]
    feasible: bool
    objective_value: float | None = None
    objective_unit: str
    solve_time_ms: float
    bks_cost: float | None = None
    gap_to_bks_pct: float | None = None
    lower_bound: float | None = None
    gap_to_lb_pct: float | None = None
    utilization_pct: float | None = None
    routes: list[CvrpRouteDetail] = Field(default_factory=list)
    schedule: list[EnergyHourSchedule] = Field(default_factory=list)
    metrics: dict[str, Any] = Field(default_factory=dict)
    audit_status: Literal["PASS", "WARN", "FAIL"] | None = None
    convergence_profile: CvrpConvergenceProfile | None = None


class DataDriftMetrics(BaseModel):
    """Input distribution and spatial drift metrics between baseline and target instances."""

    mean_demand_baseline: float
    mean_demand_target: float
    mean_demand_delta_pct: float
    max_demand_baseline: float
    max_demand_target: float
    max_demand_delta_pct: float
    demand_psi: float
    wasserstein_1: float = 0.0
    normalized_shape_w1: float = 0.0
    ks_statistic: float = 0.0
    ks_p_value: float = 1.0
    ks_p_value_formatted: str = "1.0000"
    ks_block_bootstrap_p_value: float | None = None
    ks_block_bootstrap_p_value_formatted: str | None = None
    ks_block_size_hours: int | None = None
    ks_bootstrap_replicates: int | None = None
    autocorrelation_caveat: str | None = None
    jensen_shannon_div: float = 0.0
    missing_rate_baseline: float
    missing_rate_target: float
    missing_rate_delta: float
    renewable_share_baseline: float | None = None
    renewable_share_target: float | None = None
    renewable_share_delta_pct_pts: float | None = None
    mean_price_baseline: float | None = None
    mean_price_target: float | None = None
    mean_price_delta_pct: float | None = None
    price_wasserstein_1: float | None = None
    clark_evans_baseline: float | None = None
    clark_evans_target: float | None = None
    depot_eccentricity_baseline: float | None = None
    depot_eccentricity_target: float | None = None
    radial_wasserstein_1: float | None = None


class SolutionDriftMetrics(BaseModel):
    """Solver outcome drift metrics between baseline and target instances."""

    method: str
    objective_baseline: float | None = None
    objective_target: float | None = None
    objective_delta_pct: float | None = None
    solve_time_ms_baseline: float | None = None
    solve_time_ms_target: float | None = None
    solve_time_delta_pct: float | None = None
    utilization_baseline_pct: float | None = None
    utilization_target_pct: float | None = None
    utilization_delta_pct_pts: float | None = None
    gap_to_bks_baseline_pct: float | None = None
    gap_to_bks_target_pct: float | None = None
    gap_to_bks_delta_pct_pts: float | None = None


class DriftReport(BaseModel):
    """Combined data and solution drift report with alert status."""

    domain: Literal["opsd", "cvrp"]
    baseline_name: str
    target_name: str
    status: Literal["STABLE", "MODERATE_DRIFT", "HIGH_DRIFT"]
    data_drift: DataDriftMetrics
    solution_drift: SolutionDriftMetrics | None = None
    alerts: list[str] = Field(default_factory=list)
