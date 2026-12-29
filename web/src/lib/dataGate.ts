import type {
  AuditFinding,
  AuditReport,
  AuditStatus,
  EnergyRawRecord,
  EnergySystemConfig,
} from "./types";

export interface OpsdGateInstance {
  domain: "opsd";
  name: string;
  region: string;
  system: EnergySystemConfig;
  records: EnergyRawRecord[];
}

export interface CvrpGateNode {
  node_id: number;
  x: number;
  y: number;
  demand: number | null;
}

export interface CvrpGateInstance {
  domain: "cvrp";
  name: string;
  comment: string;
  dimension: number;
  edge_weight_type: string;
  capacity: number;
  num_vehicles: number | null;
  depot_id: number | null;
  nodes: CvrpGateNode[];
  bks_cost?: number | null;
}

export type GateInstance = OpsdGateInstance | CvrpGateInstance;

export type GateVerdict = "PASS" | "WARN" | "BLOCKED";

export const DEFAULT_ENERGY_SYSTEM: EnergySystemConfig = {
  installed_thermal_capacity_mw: 85000,
  battery_capacity_mwh: 8000,
  battery_max_power_mw: 2000,
  battery_efficiency: 0.9,
  battery_initial_soc_mwh: 4000,
};

const TRUCKS_RE = /No\s+of\s+trucks\s*:\s*(\d+)/i;
const NAME_K_RE = /-k(\d+)\b/i;
const ONE_HOUR_MS = 3_600_000;

function isMissingNumber(value: number | null | undefined): boolean {
  return value === null || value === undefined || Number.isNaN(value) || !Number.isFinite(value);
}

function roundTo(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

function parseIsoTimestampMs(ts: string): number | null {
  if (typeof ts !== "string" || ts.trim().length === 0) {
    return null;
  }
  const normalized = ts.trim();
  // Require strict ISO-8601 date and time format so arbitrary strings fail cleanly
  const isoPattern =
    /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/i;
  if (!isoPattern.test(normalized)) {
    return null;
  }
  const parsed = Date.parse(normalized);
  return Number.isNaN(parsed) ? null : parsed;
}

export function getGateVerdict(report: AuditReport): GateVerdict {
  if (report.status === "FAIL") return "BLOCKED";
  if (report.status === "WARN") return "WARN";
  return "PASS";
}

export const SOLVER_IMPACT_BY_CODE: Record<string, string> = {
  OPSD_EMPTY_SERIES:
    "GLOP LP has zero hourly balance rows to construct. Solver execution is halted.",
  OPSD_MISSING_VALUE:
    "Missing or NaN numeric cells corrupt LP objective coefficients or right-hand-side net load values, causing GLOP to reject the model or produce invalid dispatch.",
  OPSD_INVALID_TIMESTAMP:
    "Unparseable timestamps prevent chronological battery state-of-charge coupling between consecutive hours.",
  OPSD_TIMESTAMP_ORDER:
    "Duplicate or reversed timestamps break monotonic battery energy conservation (soc[t+1] depends on soc[t]).",
  OPSD_TIMESTAMP_GAP:
    "Non-hourly time steps violate the 1-hour MW-to-MWh integration assumption in the battery balance equation.",
  OPSD_NEGATIVE_LOAD:
    "Negative gross electricity demand violates physical load bounds and distorts thermal and curtailment balances.",
  OPSD_NEGATIVE_GENERATION:
    "Negative solar or wind telemetry inflates net load artificially and violates physical generation lower bounds.",
  OPSD_NEGATIVE_PRICE:
    "Solver remains allowed, but negative day-ahead prices create artificial energy-burning arbitrage unless CBC binary charge/discharge mutual-exclusion variables are activated before GLOP dual extraction.",
  OPSD_CAPACITY_EXCEEDED:
    "Hourly demand exceeds installed thermal capacity, making the power balance constraint mathematically infeasible.",
  CVRP_INVALID_CAPACITY:
    "Zero or negative vehicle capacity makes every customer demand constraint infeasible in OR-Tools Routing.",
  CVRP_DUPLICATE_NODE:
    "Duplicate node IDs corrupt the distance matrix index map and can drop or double-serve customers.",
  CVRP_DUPLICATE_COORDINATES:
    "Zero-distance coincident coordinates create degenerate routing edges and indicate duplicated customer records in NODE_COORD_SECTION.",
  CVRP_DIMENSION_MISMATCH:
    "Mismatch between header DIMENSION and parsed node rows indicates truncated or duplicated coordinate records.",
  CVRP_MISSING_DEPOT:
    "OR-Tools RoutingIndexManager requires a valid depot index present in NODE_COORD_SECTION to anchor all routes.",
  CVRP_NONZERO_DEPOT_DEMAND:
    "Non-zero depot demand consumes vehicle capacity before departure and breaks route load accounting.",
  CVRP_MISSING_DEMAND:
    "Missing demand entries prevent registering a complete unary capacity callback for all routing nodes.",
  CVRP_NEGATIVE_DEMAND:
    "Negative customer demands break cumulative non-decreasing capacity dimensions in CVRP routing.",
  CVRP_DEMAND_EXCEEDS_CAPACITY:
    "A single customer demand exceeds truck capacity Q, making single-visit CVRP mathematically infeasible before search starts.",
  CVRP_FLEET_CAPACITY_EXCEEDED:
    "Total customer demand exceeds k * Q fixed fleet capacity, guaranteeing infeasibility under the target truck count.",
};

export function getSolverImpact(code: string): string {
  return (
    SOLVER_IMPACT_BY_CODE[code] ??
    "Data integrity violation detected by the pre-solve gate. Solver input must be corrected before optimization."
  );
}

/** Validate an OPSD hourly time series matching optiguard.gate.audit_opsd. */
export function auditOpsd(instance: OpsdGateInstance): AuditReport {
  const findings: AuditFinding[] = [];
  const records = instance.records ?? [];

  if (records.length === 0) {
    findings.push({
      code: "OPSD_EMPTY_SERIES",
      severity: "ERROR",
      field: "records",
      message: "Time series contains zero hourly records.",
      count: 1,
      samples: [],
    });
    return {
      domain: "opsd",
      instance_name: instance.name,
      status: "FAIL",
      error_count: 1,
      warning_count: 0,
      findings,
      summary: { hours: 0 },
    };
  }

  // 1. Missing / NaN values per numeric field
  const numericFields = [
    "load_mw",
    "solar_mw",
    "wind_mw",
    "price_eur_mwh",
  ] as const;

  for (const fieldName of numericFields) {
    const missingTs = records
      .filter((rec) => isMissingNumber(rec[fieldName]))
      .map((rec) => rec.timestamp);

    if (missingTs.length > 0) {
      findings.push({
        code: "OPSD_MISSING_VALUE",
        severity: "ERROR",
        field: fieldName,
        message: `Found ${missingTs.length} missing or non-finite values in '${fieldName}'.`,
        count: missingTs.length,
        samples: missingTs.slice(0, 5),
      });
    }
  }

  // 2. Hourly timestamp continuity (step must equal exactly 1 hour)
  const gapSamples: string[] = [];
  const orderSamples: string[] = [];
  const parsedTimes: (number | null)[] = [];

  for (const rec of records) {
    const parsed = parseIsoTimestampMs(rec.timestamp);
    parsedTimes.push(parsed);
    if (parsed === null) {
      findings.push({
        code: "OPSD_INVALID_TIMESTAMP",
        severity: "ERROR",
        field: "timestamp",
        message: `Unparseable ISO-8601 timestamp: ${rec.timestamp}`,
        count: 1,
        samples: [rec.timestamp],
      });
    }
  }

  for (let idx = 1; idx < parsedTimes.length; idx += 1) {
    const prevT = parsedTimes[idx - 1];
    const currT = parsedTimes[idx];
    if (prevT === null || currT === null) continue;
    const deltaMs = currT - prevT;
    if (deltaMs <= 0) {
      orderSamples.push(`${records[idx - 1].timestamp} -> ${records[idx].timestamp}`);
    } else if (deltaMs !== ONE_HOUR_MS) {
      const hours = (deltaMs / ONE_HOUR_MS).toFixed(2);
      gapSamples.push(
        `${records[idx - 1].timestamp} -> ${records[idx].timestamp} (${hours}h)`
      );
    }
  }

  if (orderSamples.length > 0) {
    findings.push({
      code: "OPSD_TIMESTAMP_ORDER",
      severity: "ERROR",
      field: "timestamp",
      message: `Found ${orderSamples.length} duplicate or out-of-order timestamps.`,
      count: orderSamples.length,
      samples: orderSamples.slice(0, 5),
    });
  }

  if (gapSamples.length > 0) {
    findings.push({
      code: "OPSD_TIMESTAMP_GAP",
      severity: "ERROR",
      field: "timestamp",
      message: `Hourly continuity broken at ${gapSamples.length} step(s) (expected exactly 1 hour).`,
      count: gapSamples.length,
      samples: gapSamples.slice(0, 5),
    });
  }

  // 3. Negative loads and negative renewable generation
  const negLoads = records
    .filter((rec) => !isMissingNumber(rec.load_mw) && (rec.load_mw as number) < 0)
    .map((rec) => `${rec.timestamp} (${rec.load_mw} MW)`);

  if (negLoads.length > 0) {
    findings.push({
      code: "OPSD_NEGATIVE_LOAD",
      severity: "ERROR",
      field: "load_mw",
      message: `Found ${negLoads.length} negative load values.`,
      count: negLoads.length,
      samples: negLoads.slice(0, 5),
    });
  }

  for (const genField of ["solar_mw", "wind_mw"] as const) {
    const negGen = records
      .filter(
        (rec) => !isMissingNumber(rec[genField]) && (rec[genField] as number) < 0
      )
      .map((rec) => `${rec.timestamp} (${rec[genField]} MW)`);

    if (negGen.length > 0) {
      findings.push({
        code: "OPSD_NEGATIVE_GENERATION",
        severity: "ERROR",
        field: genField,
        message: `Found ${negGen.length} negative values in '${genField}'.`,
        count: negGen.length,
        samples: negGen.slice(0, 5),
      });
    }
  }

  // 4. Negative day-ahead prices (WARNING)
  const negPrices = records
    .filter(
      (rec) =>
        !isMissingNumber(rec.price_eur_mwh) && (rec.price_eur_mwh as number) < 0
    )
    .map(
      (rec) =>
        `${rec.timestamp} (${(rec.price_eur_mwh as number).toFixed(2)} EUR/MWh)`
    );

  if (negPrices.length > 0) {
    findings.push({
      code: "OPSD_NEGATIVE_PRICE",
      severity: "WARNING",
      field: "price_eur_mwh",
      message: `Observed ${negPrices.length} negative day-ahead market prices. Solver can run, but battery charging incentives shift.`,
      count: negPrices.length,
      samples: negPrices.slice(0, 5),
    });
  }

  // 5. Peak demand exceeding installed capacity
  const cap = instance.system.installed_thermal_capacity_mw;
  const validLoads = records
    .map((r) => r.load_mw)
    .filter((v): v is number => !isMissingNumber(v));

  const peakViolations = records
    .filter((rec) => !isMissingNumber(rec.load_mw) && (rec.load_mw as number) > cap)
    .map(
      (rec) =>
        `${rec.timestamp} (${(rec.load_mw as number).toFixed(1)} MW > ${cap.toFixed(1)} MW)`
    );

  if (peakViolations.length > 0) {
    findings.push({
      code: "OPSD_CAPACITY_EXCEEDED",
      severity: "ERROR",
      field: "load_mw",
      message: `Peak demand exceeds installed capacity (${cap.toFixed(1)} MW) in ${peakViolations.length} hour(s).`,
      count: peakViolations.length,
      samples: peakViolations.slice(0, 5),
    });
  }

  const errorCount = findings.filter((f) => f.severity === "ERROR").length;
  const warningCount = findings.filter((f) => f.severity === "WARNING").length;
  const status: AuditStatus =
    errorCount > 0 ? "FAIL" : warningCount > 0 ? "WARN" : "PASS";

  const validPrices = records
    .map((r) => r.price_eur_mwh)
    .filter((v): v is number => !isMissingNumber(v));

  let missingCells = 0;
  for (const rec of records) {
    for (const field of numericFields) {
      if (isMissingNumber(rec[field])) missingCells += 1;
    }
  }

  const summary: Record<string, number | string | boolean | null> = {
    hours: records.length,
    missing_cells: missingCells,
    negative_price_hours: negPrices.length,
    peak_load_mw: validLoads.length > 0 ? roundTo(Math.max(...validLoads), 2) : null,
    installed_capacity_mw: cap,
    min_price_eur_mwh:
      validPrices.length > 0 ? roundTo(Math.min(...validPrices), 2) : null,
    max_price_eur_mwh:
      validPrices.length > 0 ? roundTo(Math.max(...validPrices), 2) : null,
  };

  return {
    domain: "opsd",
    instance_name: instance.name,
    status,
    error_count: errorCount,
    warning_count: warningCount,
    findings,
    summary,
  };
}

/** Validate a CVRPLIB routing instance matching optiguard.gate.audit_cvrp. */
export function auditCvrp(instance: CvrpGateInstance): AuditReport {
  const findings: AuditFinding[] = [];
  const nodes = instance.nodes ?? [];

  // 1. Vehicle capacity check
  if (instance.capacity <= 0) {
    findings.push({
      code: "CVRP_INVALID_CAPACITY",
      severity: "ERROR",
      field: "capacity",
      message: `Vehicle capacity must be positive, got ${instance.capacity}.`,
      count: 1,
      samples: [],
    });
  }

  // 2. Duplicate node IDs
  const idCounts = new Map<number, number>();
  for (const node of nodes) {
    idCounts.set(node.node_id, (idCounts.get(node.node_id) ?? 0) + 1);
  }
  const duplicateIds: string[] = [];
  for (const [nid, cnt] of idCounts.entries()) {
    if (cnt > 1) duplicateIds.push(String(nid));
  }
  if (duplicateIds.length > 0) {
    findings.push({
      code: "CVRP_DUPLICATE_NODE",
      severity: "ERROR",
      field: "nodes",
      message: `Duplicate node IDs detected: ${duplicateIds.slice(0, 5).join(", ")}.`,
      count: duplicateIds.length,
      samples: duplicateIds.slice(0, 5),
    });
  }

  // 2b. Duplicate (x, y) coordinates across coordinate rows
  const coordGroups = new Map<string, CvrpGateNode[]>();
  for (const node of nodes) {
    const key = `${node.x},${node.y}`;
    const existing = coordGroups.get(key);
    if (existing) {
      existing.push(node);
    } else {
      coordGroups.set(key, [node]);
    }
  }
  const duplicateCoordSamples: string[] = [];
  for (const [coordKey, group] of coordGroups.entries()) {
    if (group.length > 1) {
      const ids = group.map((n) => `node ${n.node_id}`).join(" & ");
      duplicateCoordSamples.push(`${ids} at (${coordKey})`);
    }
  }
  if (duplicateCoordSamples.length > 0) {
    findings.push({
      code: "CVRP_DUPLICATE_COORDINATES",
      severity: "ERROR",
      field: "coordinates",
      message: `Found ${duplicateCoordSamples.length} duplicate (x, y) coordinate location(s) in NODE_COORD_SECTION.`,
      count: duplicateCoordSamples.length,
      samples: duplicateCoordSamples.slice(0, 5),
    });
  }

  // 3. Dimension consistency
  if (nodes.length !== instance.dimension) {
    findings.push({
      code: "CVRP_DIMENSION_MISMATCH",
      severity: "ERROR",
      field: "dimension",
      message: `Declared DIMENSION=${instance.dimension} does not match parsed node count (${nodes.length}).`,
      count: 1,
      samples: [`declared=${instance.dimension}, parsed=${nodes.length}`],
    });
  }

  // 4. Depot presence and zero demand
  const nodeById = new Map<number, CvrpGateNode>();
  for (const node of nodes) {
    nodeById.set(node.node_id, node);
  }

  if (instance.depot_id === null || !nodeById.has(instance.depot_id)) {
    findings.push({
      code: "CVRP_MISSING_DEPOT",
      severity: "ERROR",
      field: "depot_id",
      message: `Depot node '${instance.depot_id}' is missing from node coordinates.`,
      count: 1,
      samples: [String(instance.depot_id)],
    });
  } else {
    const depotNode = nodeById.get(instance.depot_id)!;
    if (depotNode.demand === null || depotNode.demand !== 0) {
      findings.push({
        code: "CVRP_NONZERO_DEPOT_DEMAND",
        severity: "ERROR",
        field: "demand",
        message: `Depot node ${instance.depot_id} must have demand 0, got ${depotNode.demand}.`,
        count: 1,
        samples: [`node ${instance.depot_id} (demand=${depotNode.demand})`],
      });
    }
  }

  // 5. Missing demands, negative demands, and customer demand > vehicle capacity
  const missingDemands = nodes
    .filter((n) => n.demand === null || isMissingNumber(n.demand))
    .map((n) => String(n.node_id));

  if (missingDemands.length > 0) {
    findings.push({
      code: "CVRP_MISSING_DEMAND",
      severity: "ERROR",
      field: "demand",
      message: `Missing demand entry for ${missingDemands.length} node(s).`,
      count: missingDemands.length,
      samples: missingDemands.slice(0, 5),
    });
  }

  const negativeDemands = nodes
    .filter((n) => n.demand !== null && n.demand < 0)
    .map((n) => `node ${n.node_id} (demand=${n.demand})`);

  if (negativeDemands.length > 0) {
    findings.push({
      code: "CVRP_NEGATIVE_DEMAND",
      severity: "ERROR",
      field: "demand",
      message: `Found ${negativeDemands.length} node(s) with negative demand.`,
      count: negativeDemands.length,
      samples: negativeDemands.slice(0, 5),
    });
  }

  const overCap = nodes
    .filter(
      (n) =>
        n.node_id !== instance.depot_id &&
        n.demand !== null &&
        instance.capacity > 0 &&
        n.demand > instance.capacity
    )
    .map(
      (n) =>
        `node ${n.node_id} (demand=${n.demand} > capacity=${instance.capacity})`
    );

  if (overCap.length > 0) {
    findings.push({
      code: "CVRP_DEMAND_EXCEEDS_CAPACITY",
      severity: "ERROR",
      field: "demand",
      message: `${overCap.length} customer(s) have demand above vehicle capacity (${instance.capacity}).`,
      count: overCap.length,
      samples: overCap.slice(0, 5),
    });
  }

  // 6. Total demand vs fleet capacity when k vehicles are fixed
  const totalDemand = nodes
    .filter(
      (n) =>
        n.node_id !== instance.depot_id && n.demand !== null && n.demand >= 0
    )
    .reduce((acc, n) => acc + (n.demand ?? 0), 0);

  if (instance.num_vehicles !== null && instance.capacity > 0) {
    const fleetCapacity = instance.num_vehicles * instance.capacity;
    if (totalDemand > fleetCapacity) {
      findings.push({
        code: "CVRP_FLEET_CAPACITY_EXCEEDED",
        severity: "ERROR",
        field: "num_vehicles",
        message: `Total customer demand (${totalDemand}) exceeds fixed fleet capacity (${instance.num_vehicles} x ${instance.capacity} = ${fleetCapacity}).`,
        count: 1,
        samples: [
          `total_demand=${totalDemand}, fleet_capacity=${fleetCapacity}`,
        ],
      });
    }
  }

  const errorCount = findings.filter((f) => f.severity === "ERROR").length;
  const warningCount = findings.filter((f) => f.severity === "WARNING").length;
  const status: AuditStatus =
    errorCount > 0 ? "FAIL" : warningCount > 0 ? "WARN" : "PASS";

  const fleetCapacityVal =
    instance.num_vehicles !== null
      ? instance.num_vehicles * instance.capacity
      : null;

  const hasDepot = instance.depot_id !== null && nodeById.has(instance.depot_id);

  const summary: Record<string, number | string | boolean | null> = {
    dimension: instance.dimension,
    customers: Math.max(0, nodes.length - (hasDepot ? 1 : 0)),
    vehicle_capacity: instance.capacity,
    num_vehicles: instance.num_vehicles,
    total_demand: totalDemand,
    fleet_capacity: fleetCapacityVal,
    fleet_utilization_lower_bound_pct:
      fleetCapacityVal && fleetCapacityVal > 0
        ? roundTo((100 * totalDemand) / fleetCapacityVal, 2)
        : null,
    bks_cost: instance.bks_cost ?? null,
  };

  return {
    domain: "cvrp",
    instance_name: instance.name,
    status,
    error_count: errorCount,
    warning_count: warningCount,
    findings,
    summary,
  };
}

export function auditGateInstance(instance: GateInstance): AuditReport {
  if (instance.domain === "opsd") {
    return auditOpsd(instance);
  }
  return auditCvrp(instance);
}

/** Parse a TSPLIB/CVRPLIB .vrp text file into a CvrpGateInstance. */
export function parseVrpText(
  rawText: string,
  fallbackName = "uploaded_cvrp"
): CvrpGateInstance {
  const lines = rawText.split(/\r?\n/);
  const headers: Record<string, string> = {};
  const coordEntries: { nodeId: number; x: number; y: number }[] = [];
  const demandMap = new Map<number, number>();
  const depots: number[] = [];

  let section: string | null = null;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    const upper = line.toUpperCase();
    if (
      upper === "NODE_COORD_SECTION" ||
      upper === "DEMAND_SECTION" ||
      upper === "DEPOT_SECTION" ||
      upper === "EOF"
    ) {
      section = upper;
      if (section === "EOF") break;
      continue;
    }

    if (section === null) {
      const colonIdx = line.indexOf(":");
      if (colonIdx !== -1) {
        const key = line.slice(0, colonIdx).trim().toUpperCase();
        const val = line.slice(colonIdx + 1).trim();
        headers[key] = val;
      }
    } else if (section === "NODE_COORD_SECTION") {
      const parts = line.split(/\s+/);
      if (parts.length >= 3) {
        const nodeId = Number.parseInt(parts[0], 10);
        const x = Number.parseFloat(parts[1]);
        const y = Number.parseFloat(parts[2]);
        if (!Number.isNaN(nodeId) && !Number.isNaN(x) && !Number.isNaN(y)) {
          coordEntries.push({ nodeId, x, y });
        }
      }
    } else if (section === "DEMAND_SECTION") {
      const parts = line.split(/\s+/);
      if (parts.length >= 2) {
        const nodeId = Number.parseInt(parts[0], 10);
        const dem = Number.parseInt(parts[1], 10);
        if (!Number.isNaN(nodeId) && !Number.isNaN(dem)) {
          demandMap.set(nodeId, dem);
        }
      }
    } else if (section === "DEPOT_SECTION") {
      const parts = line.split(/\s+/);
      const val = Number.parseInt(parts[0], 10);
      if (val === -1) {
        section = null;
      } else if (!Number.isNaN(val)) {
        depots.push(val);
      }
    }
  }

  if (coordEntries.length === 0 && Object.keys(headers).length === 0) {
    throw new Error(
      "File does not appear to be a valid TSPLIB/CVRPLIB .vrp instance."
    );
  }

  const name = headers.NAME || fallbackName.replace(/\.vrp$/i, "");
  const comment = headers.COMMENT || "";
  const dimension = headers.DIMENSION
    ? Number.parseInt(headers.DIMENSION, 10)
    : coordEntries.length;
  const capacity = headers.CAPACITY ? Number.parseInt(headers.CAPACITY, 10) : 0;
  const edgeWeightType = headers.EDGE_WEIGHT_TYPE || "EUC_2D";

  let numVehicles: number | null = null;
  const trucksMatch = comment.match(TRUCKS_RE);
  if (trucksMatch) {
    numVehicles = Number.parseInt(trucksMatch[1], 10);
  } else {
    const nameMatch = name.match(NAME_K_RE);
    if (nameMatch) {
      numVehicles = Number.parseInt(nameMatch[1], 10);
    }
  }

  const depotId = depots.length > 0 ? depots[0] : null;
  const nodes: CvrpGateNode[] = coordEntries.map((entry) => ({
    node_id: entry.nodeId,
    x: entry.x,
    y: entry.y,
    demand: demandMap.has(entry.nodeId) ? demandMap.get(entry.nodeId)! : null,
  }));

  return {
    domain: "cvrp",
    name,
    comment,
    dimension: Number.isNaN(dimension) ? coordEntries.length : dimension,
    edge_weight_type: edgeWeightType,
    capacity: Number.isNaN(capacity) ? 0 : capacity,
    num_vehicles: numVehicles,
    depot_id: depotId,
    nodes,
    bks_cost: null,
  };
}

/** Serialize a CvrpGateInstance back into clean TSPLIB .vrp text. */
export function serializeVrpText(instance: CvrpGateInstance): string {
  const lines: string[] = [
    `NAME : ${instance.name}`,
    `COMMENT : ${instance.comment || "OptiGuard CVRP instance"}`,
    "TYPE : CVRP",
    `DIMENSION : ${instance.dimension}`,
    `EDGE_WEIGHT_TYPE : ${instance.edge_weight_type}`,
    `CAPACITY : ${instance.capacity}`,
    "NODE_COORD_SECTION",
  ];
  for (const node of instance.nodes) {
    lines.push(`${node.node_id} ${node.x} ${node.y}`);
  }
  lines.push("DEMAND_SECTION");
  const seenDemand = new Set<number>();
  for (const node of instance.nodes) {
    if (seenDemand.has(node.node_id)) continue;
    seenDemand.add(node.node_id);
    if (node.demand !== null) {
      lines.push(`${node.node_id} ${node.demand}`);
    }
  }
  lines.push("DEPOT_SECTION");
  if (instance.depot_id !== null) {
    lines.push(String(instance.depot_id));
  }
  lines.push("-1");
  lines.push("EOF");
  return lines.join("\n");
}

function toNullableNumber(val: unknown): number | null {
  if (val === null || val === undefined || val === "") return null;
  if (typeof val === "number") return Number.isFinite(val) ? val : null;
  if (typeof val === "string") {
    const lower = val.trim().toLowerCase();
    if (lower === "nan" || lower === "null" || lower === "none") return null;
    const parsed = Number(val);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/** Parse an OPSD JSON payload into an OpsdGateInstance. */
export function parseOpsdJson(
  rawText: string,
  fallbackName = "uploaded_opsd"
): OpsdGateInstance {
  let payload: unknown;
  try {
    payload = JSON.parse(rawText);
  } catch (err) {
    throw new Error(
      `Invalid JSON syntax: ${err instanceof Error ? err.message : "could not parse file"}`
    );
  }

  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    throw new Error("Expected a JSON object containing an OPSD 'records' array.");
  }

  const obj = payload as Record<string, unknown>;
  if (!Array.isArray(obj.records)) {
    throw new Error("JSON object must include a 'records' array of hourly observations.");
  }

  const rawSystem =
    typeof obj.system === "object" && obj.system !== null
      ? (obj.system as Record<string, unknown>)
      : {};

  const system: EnergySystemConfig = {
    installed_thermal_capacity_mw:
      toNullableNumber(rawSystem.installed_thermal_capacity_mw) ??
      DEFAULT_ENERGY_SYSTEM.installed_thermal_capacity_mw,
    battery_capacity_mwh:
      toNullableNumber(rawSystem.battery_capacity_mwh) ??
      DEFAULT_ENERGY_SYSTEM.battery_capacity_mwh,
    battery_max_power_mw:
      toNullableNumber(rawSystem.battery_max_power_mw) ??
      DEFAULT_ENERGY_SYSTEM.battery_max_power_mw,
    battery_efficiency:
      toNullableNumber(rawSystem.battery_efficiency) ??
      DEFAULT_ENERGY_SYSTEM.battery_efficiency,
    battery_initial_soc_mwh:
      toNullableNumber(rawSystem.battery_initial_soc_mwh) ??
      DEFAULT_ENERGY_SYSTEM.battery_initial_soc_mwh,
  };

  const records: EnergyRawRecord[] = obj.records.map((item) => {
    const rec =
      typeof item === "object" && item !== null
        ? (item as Record<string, unknown>)
        : {};
    return {
      timestamp: typeof rec.timestamp === "string" ? rec.timestamp : "",
      load_mw: toNullableNumber(rec.load_mw),
      solar_mw: toNullableNumber(rec.solar_mw),
      wind_mw: toNullableNumber(rec.wind_mw),
      price_eur_mwh: toNullableNumber(rec.price_eur_mwh),
    };
  });

  const name =
    typeof obj.name === "string" && obj.name.trim().length > 0
      ? obj.name.trim()
      : fallbackName.replace(/\.json$/i, "");
  const region =
    typeof obj.region === "string" && obj.region.trim().length > 0
      ? obj.region.trim()
      : "DE_LU";

  return {
    domain: "opsd",
    name,
    region,
    system,
    records,
  };
}

/** Auto-detect and parse an uploaded .json (OPSD) or .vrp (CVRP) file. */
export function parseUploadedFile(
  filename: string,
  rawText: string
): GateInstance {
  const lower = filename.toLowerCase();
  if (lower.endsWith(".vrp")) {
    return parseVrpText(rawText, filename);
  }
  if (lower.endsWith(".json")) {
    return parseOpsdJson(rawText, filename);
  }
  const trimmed = rawText.trimStart();
  if (trimmed.startsWith("{")) {
    return parseOpsdJson(rawText, filename);
  }
  if (trimmed.toUpperCase().includes("NODE_COORD_SECTION")) {
    return parseVrpText(rawText, filename);
  }
  throw new Error(
    "Unsupported file format. Upload an OPSD .json file or a TSPLIB/CVRPLIB .vrp file."
  );
}

/** Fault injector 1: Inject 2 DST transition NaN/null prices into an OPSD series. */
export function injectOpsdDstNaNs(instance: OpsdGateInstance): OpsdGateInstance {
  const records = instance.records.map((r) => ({ ...r }));
  const preferredIndices = [145, 146];
  let injected = 0;

  for (const idx of preferredIndices) {
    if (idx < records.length && records[idx].price_eur_mwh !== null) {
      records[idx].price_eur_mwh = null;
      injected += 1;
    }
  }

  for (let i = 0; i < records.length && injected < 2; i += 1) {
    if (records[i].price_eur_mwh !== null) {
      records[i].price_eur_mwh = null;
      injected += 1;
    }
  }

  return {
    ...instance,
    records,
  };
}

/** Fault injector 2: Inject an extreme negative day-ahead price (-85.50 EUR/MWh). */
export function injectOpsdExtremeNegativePrice(
  instance: OpsdGateInstance
): OpsdGateInstance {
  const records = instance.records.map((r) => ({ ...r }));
  if (records.length === 0) return { ...instance, records };
  const targetIdx = Math.min(60, Math.floor(records.length / 2));
  records[targetIdx].price_eur_mwh = -85.5;
  return {
    ...instance,
    records,
  };
}

/** Fault injector 3: Inject customer demand exceeding truck capacity Q. */
export function injectCvrpOverCapacityDemand(
  instance: CvrpGateInstance
): CvrpGateInstance {
  const nodes = instance.nodes.map((n) => ({ ...n }));
  const target = nodes.find((n) => n.node_id !== instance.depot_id);
  if (target) {
    target.demand = instance.capacity + 25;
  }
  return {
    ...instance,
    nodes,
  };
}

/** Fault injector 4: Inject a duplicate node coordinate row in NODE_COORD_SECTION. */
export function injectCvrpDuplicateNodeCoords(
  instance: CvrpGateInstance
): CvrpGateInstance {
  const nodes = instance.nodes.map((n) => ({ ...n }));
  const target = nodes.find((n) => n.node_id !== instance.depot_id) ?? nodes[0];
  if (target) {
    nodes.push({ ...target });
  }
  return {
    ...instance,
    nodes,
  };
}
