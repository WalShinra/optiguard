import fs from "node:fs";
import path from "node:path";
import type {
  BenchmarksData,
  CvrpReportData,
  EnergyRawDataset,
  MultiseedStatsData,
  OpsdReportData,
  ProvenanceData,
} from "./types";
import type {
  CvrpGateInstance,
  GateInstance,
  OpsdGateInstance,
} from "./dataGate";

const FALLBACK_ENERGY_SYSTEM = {
  installed_thermal_capacity_mw: 85000,
  battery_capacity_mwh: 8000,
  battery_max_power_mw: 2000,
  battery_efficiency: 0.9,
  battery_initial_soc_mwh: 4000,
};

const DATA_DIR = path.join(process.cwd(), "public", "data");

function readJsonFile<T>(filename: string): T {
  const fullPath = path.join(DATA_DIR, filename);
  const raw = fs.readFileSync(fullPath, "utf-8");
  return JSON.parse(raw) as T;
}

export function loadBenchmarks(): BenchmarksData {
  return readJsonFile<BenchmarksData>("benchmarks.json");
}

export function loadCvrpReport(): CvrpReportData {
  return readJsonFile<CvrpReportData>("cvrp_report.json");
}

export function loadProvenance(): ProvenanceData | null {
  const fullPath = path.join(DATA_DIR, "provenance.json");
  if (!fs.existsSync(fullPath)) {
    return null;
  }
  return JSON.parse(fs.readFileSync(fullPath, "utf-8")) as ProvenanceData;
}

export function loadMultiseedStats(): MultiseedStatsData | null {
  const fullPath = path.join(DATA_DIR, "multiseed_stats.json");
  if (!fs.existsSync(fullPath)) {
    return null;
  }
  return JSON.parse(fs.readFileSync(fullPath, "utf-8")) as MultiseedStatsData;
}

export function loadOpsdReport(): OpsdReportData {
  const report = readJsonFile<OpsdReportData>("opsd_report.json");
  const rawPath = path.join(DATA_DIR, "de_lu_raw_issues.json");
  if (
    fs.existsSync(rawPath) &&
    report.instances.de_lu_raw_issues &&
    (!report.instances.de_lu_raw_issues.raw_records ||
      report.instances.de_lu_raw_issues.raw_records.length === 0)
  ) {
    const rawDataset = JSON.parse(
      fs.readFileSync(rawPath, "utf-8")
    ) as EnergyRawDataset;
    return {
      ...report,
      instances: {
        ...report.instances,
        de_lu_raw_issues: {
          ...report.instances.de_lu_raw_issues,
          raw_records: rawDataset.records,
        },
      },
    };
  }
  return report;
}

export type PlaygroundPresetKey =
  | "de_lu_summer_2020"
  | "de_lu_spring_neg_2020"
  | "de_lu_raw_issues"
  | "A-n32-k5"
  | "A-n60-k9"
  | "X-n101-k25";

export interface PlaygroundPreset {
  key: PlaygroundPresetKey;
  label: string;
  subtitle: string;
  domain: "opsd" | "cvrp";
  instance: GateInstance;
}

export function loadPlaygroundPresets(): Record<
  PlaygroundPresetKey,
  PlaygroundPreset
> {
  const opsd = loadOpsdReport();
  const cvrp = loadCvrpReport();

  const buildOpsdFromSolved = (
    key: "de_lu_summer_2020" | "de_lu_spring_neg_2020"
  ): OpsdGateInstance => {
    const entry = opsd.instances[key] ?? opsd.instances.de_lu_summer_2020;
    return {
      domain: "opsd",
      name: key,
      region: entry.region ?? "DE_LU",
      system: entry.system ?? FALLBACK_ENERGY_SYSTEM,
      records: entry.solvers.ortools.schedule.map((row) => ({
        timestamp: row.timestamp,
        load_mw: row.load_mw,
        solar_mw: row.solar_mw,
        wind_mw: row.wind_mw,
        price_eur_mwh: row.price_eur_mwh,
      })),
    };
  };

  const rawIssues = opsd.instances.de_lu_raw_issues;
  const rawIssuesInstance: OpsdGateInstance = {
    domain: "opsd",
    name: "de_lu_raw_issues",
    region: rawIssues.region ?? "DE_LU",
    system: rawIssues.system ?? FALLBACK_ENERGY_SYSTEM,
    records: (rawIssues.raw_records ?? []).map((row) => ({
      timestamp: row.timestamp,
      load_mw: row.load_mw,
      solar_mw: row.solar_mw,
      wind_mw: row.wind_mw,
      price_eur_mwh: row.price_eur_mwh,
    })),
  };

  const buildCvrpPreset = (
    key: "A-n32-k5" | "A-n60-k9" | "X-n101-k25"
  ): CvrpGateInstance => {
    const inst = cvrp.instances[key];
    return {
      domain: "cvrp",
      name: inst.name,
      comment: inst.comment,
      dimension: inst.dimension,
      edge_weight_type: "EUC_2D",
      capacity: inst.capacity,
      num_vehicles: inst.num_vehicles,
      depot_id: inst.depot_id,
      nodes: inst.nodes.map((n) => ({
        node_id: n.node_id,
        x: n.x,
        y: n.y,
        demand: n.demand,
      })),
      bks_cost: inst.bks?.cost ?? null,
    };
  };

  return {
    de_lu_summer_2020: {
      key: "de_lu_summer_2020",
      label: "de_lu_summer_2020",
      subtitle: "OPSD DE_LU · 168h clean week (PASS)",
      domain: "opsd",
      instance: buildOpsdFromSolved("de_lu_summer_2020"),
    },
    de_lu_spring_neg_2020: {
      key: "de_lu_spring_neg_2020",
      label: "de_lu_spring_neg_2020",
      subtitle: "OPSD DE_LU · 18 neg prices to -83.94 EUR (WARN)",
      domain: "opsd",
      instance: buildOpsdFromSolved("de_lu_spring_neg_2020"),
    },
    de_lu_raw_issues: {
      key: "de_lu_raw_issues",
      label: "de_lu_raw_issues",
      subtitle: "OPSD DE_LU · Real 2020-03-29 DST NaNs (BLOCKED)",
      domain: "opsd",
      instance: rawIssuesInstance,
    },
    "A-n32-k5": {
      key: "A-n32-k5",
      label: "A-n32-k5",
      subtitle: "CVRPLIB Set A · 32 nodes, cap 100 (PASS)",
      domain: "cvrp",
      instance: buildCvrpPreset("A-n32-k5"),
    },
    "A-n60-k9": {
      key: "A-n60-k9",
      label: "A-n60-k9",
      subtitle: "CVRPLIB Set A · 60 nodes, cap 100 (PASS)",
      domain: "cvrp",
      instance: buildCvrpPreset("A-n60-k9"),
    },
    "X-n101-k25": {
      key: "X-n101-k25",
      label: "X-n101-k25",
      subtitle: "CVRPLIB Set X · 101 nodes, cap 206 (PASS)",
      domain: "cvrp",
      instance: buildCvrpPreset("X-n101-k25"),
    },
  };
}
