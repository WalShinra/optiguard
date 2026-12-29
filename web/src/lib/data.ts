import fs from "node:fs";
import path from "node:path";
import type {
  BenchmarksData,
  CvrpReportData,
  EnergyRawDataset,
  OpsdReportData,
} from "./types";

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

export function loadOpsdReport(): OpsdReportData {
  const report = readJsonFile<OpsdReportData>("opsd_report.json");
  const rawPath = path.join(DATA_DIR, "de_lu_raw_issues.json");
  if (fs.existsSync(rawPath) && report.instances.de_lu_raw_issues) {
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
