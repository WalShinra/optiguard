export type AuditStatus = "PASS" | "WARN" | "FAIL";
export type SolverStatus = "OPTIMAL" | "FEASIBLE" | "INFEASIBLE" | "BLOCKED" | "ERROR";
export type DriftStatus = "STABLE" | "MODERATE_DRIFT" | "HIGH_DRIFT";

export interface AuditFinding {
  code: string;
  severity: "ERROR" | "WARNING" | "INFO";
  field: string;
  message: string;
  count: number;
  samples: string[];
}

export interface AuditReport {
  domain: "opsd" | "cvrp";
  instance_name: string;
  status: AuditStatus;
  error_count: number;
  warning_count: number;
  findings: AuditFinding[];
  summary: Record<string, number | string | boolean | null>;
}

export interface DataDriftMetrics {
  mean_demand_baseline: number;
  mean_demand_target: number;
  mean_demand_delta_pct: number;
  max_demand_baseline: number;
  max_demand_target: number;
  max_demand_delta_pct: number;
  demand_psi: number;
  wasserstein_1?: number;
  normalized_shape_w1?: number;
  ks_statistic?: number;
  ks_p_value?: number;
  ks_p_value_formatted?: string;
  ks_block_bootstrap_p_value?: number | null;
  ks_block_bootstrap_p_value_formatted?: string | null;
  ks_block_size_hours?: number | null;
  ks_bootstrap_replicates?: number | null;
  autocorrelation_caveat?: string | null;
  jensen_shannon_div?: number;
  missing_rate_baseline: number;
  missing_rate_target: number;
  missing_rate_delta: number;
  renewable_share_baseline: number | null;
  renewable_share_target: number | null;
  renewable_share_delta_pct_pts: number | null;
  mean_price_baseline: number | null;
  mean_price_target: number | null;
  mean_price_delta_pct: number | null;
  price_wasserstein_1?: number | null;
  clark_evans_baseline?: number | null;
  clark_evans_target?: number | null;
  depot_eccentricity_baseline?: number | null;
  depot_eccentricity_target?: number | null;
  radial_wasserstein_1?: number | null;
}

export interface SolutionDriftMetrics {
  method: string;
  objective_baseline: number | null;
  objective_target: number | null;
  objective_delta_pct: number | null;
  solve_time_ms_baseline: number | null;
  solve_time_ms_target: number | null;
  solve_time_delta_pct: number | null;
  utilization_baseline_pct: number | null;
  utilization_target_pct: number | null;
  utilization_delta_pct_pts: number | null;
  gap_to_bks_baseline_pct: number | null;
  gap_to_bks_target_pct: number | null;
  gap_to_bks_delta_pct_pts: number | null;
}

export interface DriftReport {
  domain: "opsd" | "cvrp";
  baseline_name: string;
  target_name: string;
  status: DriftStatus;
  data_drift: DataDriftMetrics;
  solution_drift: SolutionDriftMetrics | null;
  alerts: string[];
}

export interface OpsdSummaryRow {
  instance: string;
  region?: string;
  audit_status: AuditStatus;
  error_count: number;
  warning_count: number;
  greedy_cost_eur: number | null;
  quantile_cost_eur?: number | null;
  rolling_mpc_cost_eur?: number | null;
  ortools_cost_eur: number | null;
  savings_eur: number | null;
  savings_pct: number | null;
  vopi_eur?: number | null;
  greedy_time_ms: number;
  quantile_time_ms?: number;
  rolling_mpc_time_ms?: number;
  ortools_time_ms: number;
  battery_cycles: number | null;
  solver_backend?: string | null;
  cbc_status?: string | null;
  glop_status?: string | null;
  lp_kkt_gap_eur?: number | null;
  duality_gap_eur?: number | null;
  kkt_certified?: boolean | null;
  kkt_scope?: string | null;
  milp_globally_optimal?: boolean | null;
}

export type CvrpMetaheuristicName =
  | "GUIDED_LOCAL_SEARCH"
  | "SIMULATED_ANNEALING"
  | "TABU_SEARCH"
  | "OPTIGUARD_ALNS_MIP";

export interface ConvergencePoint {
  elapsed_ms: number;
  cost: number;
}

export interface AlnsOperatorStats {
  iterations?: number;
  elite_route_pool_size?: number;
  mip_recombined?: boolean;
  destroy_weights?: Record<string, number>;
  repair_weights?: Record<string, number>;
  destroy_calls?: Record<string, number>;
  repair_calls?: Record<string, number>;
}

export interface MetaheuristicProfile {
  metaheuristic: CvrpMetaheuristicName;
  status: SolverStatus;
  feasible: boolean;
  final_cost: number | null;
  gap_to_bks_pct: number | null;
  gap_to_lb_pct?: number | null;
  runtime_ms: number;
  vehicles_used: number | null;
  within_fleet_limit: boolean | null;
  trajectory: ConvergencePoint[];
  operator_stats?: AlnsOperatorStats;
}

export interface CvrpConvergenceProfile {
  instance_name: string;
  bks_cost: number | null;
  held_karp_lb?: number | null;
  time_limit_ms: number;
  best_metaheuristic: CvrpMetaheuristicName | null;
  best_ortools_metaheuristic?: CvrpMetaheuristicName | null;
  metaheuristics: Record<CvrpMetaheuristicName, MetaheuristicProfile>;
}

export interface CvrpSummaryRow {
  instance: string;
  dimension: number;
  capacity: number;
  num_vehicles: number;
  audit_status: AuditStatus;
  held_karp_lb?: number | null;
  bks_cost: number | null;
  greedy_cost: number | null;
  greedy_gap_pct: number | null;
  greedy_time_ms: number;
  local_search_cost: number | null;
  local_search_gap_pct: number | null;
  local_search_time_ms: number;
  ortools_cost: number | null;
  ortools_gap_pct: number | null;
  ortools_time_ms: number;
  alns_mip_cost?: number | null;
  alns_mip_gap_pct?: number | null;
  alns_mip_time_ms?: number;
  best_metaheuristic?: CvrpMetaheuristicName | null;
  best_ortools_metaheuristic?: CvrpMetaheuristicName | null;
}

export interface BenchmarksData {
  generated_at: string;
  opsd: {
    summary: OpsdSummaryRow[];
    drift: DriftReport;
    cross_country_drift?: DriftReport;
  };
  cvrp: {
    summary: CvrpSummaryRow[];
    convergence_profiles?: Record<CvrpInstanceKey, CvrpConvergenceProfile>;
    drift: DriftReport;
    topology_drift?: DriftReport;
  };
}

export interface EnergySystemConfig {
  installed_thermal_capacity_mw: number;
  battery_capacity_mwh: number;
  battery_max_power_mw: number;
  battery_efficiency: number;
  battery_initial_soc_mwh: number;
}

export interface EnergyHourSchedule {
  timestamp: string;
  load_mw: number;
  solar_mw: number;
  wind_mw: number;
  net_load_mw: number;
  thermal_mw: number;
  battery_charge_mw: number;
  battery_discharge_mw: number;
  battery_soc_mwh: number;
  curtailment_mw: number;
  price_eur_mwh: number;
  shadow_price_eur_mwh?: number | null;
  hourly_cost_eur: number;
}

export interface EnergyRawRecord {
  timestamp: string;
  load_mw: number | null;
  solar_mw: number | null;
  wind_mw: number | null;
  price_eur_mwh: number | null;
}

export interface EnergyRawDataset {
  name: string;
  region: string;
  records: EnergyRawRecord[];
}

export interface CvrpNode {
  node_id: number;
  x: number;
  y: number;
  demand: number;
}

export interface CvrpRouteDetail {
  vehicle_id: number;
  node_ids: number[];
  load: number;
  distance: number;
}

export interface SolveResult {
  domain: "opsd" | "cvrp";
  instance_name: string;
  method: string;
  status: SolverStatus;
  feasible: boolean;
  objective_value: number | null;
  objective_unit: string;
  solve_time_ms: number;
  bks_cost: number | null;
  gap_to_bks_pct: number | null;
  lower_bound?: number | null;
  gap_to_lb_pct?: number | null;
  utilization_pct: number | null;
  routes: CvrpRouteDetail[];
  schedule: EnergyHourSchedule[];
  metrics: Record<string, unknown>;
  audit_status: AuditStatus | null;
}

export interface OpsdInstanceMetadata {
  source: string;
  source_url: string;
  license: string;
  citation: string;
  dataset_version: string;
  description: string;
  start_timestamp: string;
  end_timestamp: string;
  fetched_at: string;
}

export interface OpsdInstanceReport {
  region?: string;
  metadata: OpsdInstanceMetadata;
  system: EnergySystemConfig;
  audit: AuditReport;
  solvers: {
    greedy: SolveResult;
    quantile_arb?: SolveResult;
    rolling_mpc?: SolveResult;
    ortools: SolveResult;
  };
  comparison: {
    savings_eur: number | null;
    savings_pct: number | null;
    mpc_savings_eur?: number | null;
    vopi_eur?: number | null;
  };
  raw_records?: EnergyRawRecord[];
}

export type OpsdInstanceKey =
  | "de_lu_summer_2020"
  | "de_lu_winter_2020"
  | "de_lu_spring_neg_2020"
  | "dk_1_summer_2020"
  | "de_lu_raw_issues";

export interface OpsdReportData {
  generated_at: string;
  domain: "opsd";
  source: string;
  instances: Record<OpsdInstanceKey, OpsdInstanceReport>;
  drift: DriftReport;
  cross_country_drift?: DriftReport;
}

export interface CvrpBksSolution {
  routes: number[][];
  cost: number;
  source_path: string | null;
}

export interface CvrpInstanceReport {
  name: string;
  comment: string;
  dimension: number;
  capacity: number;
  num_vehicles: number;
  depot_id: number;
  held_karp_lb?: number | null;
  nodes: CvrpNode[];
  bks: CvrpBksSolution | null;
  audit: AuditReport;
  solvers: {
    greedy: SolveResult;
    local_search: SolveResult;
    ortools: SolveResult;
    alns_mip?: SolveResult;
  };
  convergence_profile?: CvrpConvergenceProfile;
}

export type CvrpInstanceKey =
  | "A-n32-k5"
  | "A-n45-k6"
  | "A-n60-k9"
  | "X-n101-k25"
  | "X-n115-k10";

export interface CvrpReportData {
  generated_at: string;
  domain: "cvrp";
  source: string;
  instances: Record<CvrpInstanceKey, CvrpInstanceReport>;
  drift: DriftReport;
  topology_drift?: DriftReport;
}

export interface DatasetChecksumEntry {
  domain: "opsd" | "cvrp";
  name: string;
  file: string;
  bytes: number;
  sha256: string;
}

export interface ProvenanceData {
  generated_at: string;
  git_commit: string | null;
  environment: {
    python_version: string;
    ortools_version: string;
    numpy_version: string;
    pydantic_version: string;
    platform: string;
  };
  gate_specification: {
    opsd_rules: number;
    cvrp_rules: number;
    synthetic_data_used: boolean;
  };
  dataset_checksums: DatasetChecksumEntry[];
}

export interface MultiseedInstanceStat {
  instance: string;
  dimension: number;
  capacity: number;
  num_vehicles: number;
  fixed_fleet: boolean;
  bks_cost: number | null;
  lower_bound: number | null;
  num_seeds: number;
  feasible_seeds: number;
  within_fleet_limit_seeds: number;
  mean_cost: number;
  std_cost: number;
  best_cost: number;
  worst_cost: number;
  mean_gap_to_bks_pct: number | null;
  std_gap_to_bks_pct: number | null;
  best_gap_to_bks_pct: number | null;
  worst_gap_to_bks_pct: number | null;
  mean_runtime_ms: number;
  std_runtime_ms: number;
  seed_costs: number[];
  seed_runtimes_ms: number[];
}

export interface MultiseedStatsData {
  generated_at: string;
  git_commit: string | null;
  protocol: {
    description: string;
    std_definition: string;
    execution_mode: string;
  };
  hardware: {
    cpu_model: string;
    logical_cores: number;
    memory_gb: number;
    system: string;
    machine: string;
    platform: string;
  };
  environment: {
    optiguard_version: string;
    python_version: string;
    ortools_version: string;
    numpy_version: string;
    pydantic_version: string;
  };
  solver_parameters: {
    method: string;
    time_limit_ms: number;
    mip_reserve_ms: number;
    num_seeds: number;
    seeds: number[];
    rng_algorithm: string;
    stop_on_bks: boolean;
    cw_gammas: number[];
    granular_k_max: number;
    destroy_operators: string[];
    repair_operators: string[];
    vnd_neighborhoods: string[];
    set_partitioning_pool_cap: number;
    set_partitioning_backend: string;
  };
  aggregate: {
    instances_evaluated: number;
    total_runs: number;
    feasible_runs: number;
    mean_gap_to_bks_pct: number | null;
    best_gap_to_bks_pct: number | null;
    worst_gap_to_bks_pct: number | null;
    mean_runtime_ms: number;
  };
  instances: MultiseedInstanceStat[];
}

