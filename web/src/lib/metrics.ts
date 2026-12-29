import type {
  CvrpInstanceReport,
  CvrpNode,
  CvrpRouteDetail,
  EnergyHourSchedule,
} from "./types";

/** TSPLIB EUC_2D integer distance matching optiguard.parsers.euc_2d_distance. */
export function euc2dDistance(a: CvrpNode, b: CvrpNode): number {
  return Math.floor(Math.hypot(a.x - b.x, a.y - b.y) + 0.5);
}

/** Expand CVRPLIB BKS customer-only routes into full depot-to-depot route details. */
export function buildBksRoutes(instance: CvrpInstanceReport): CvrpRouteDetail[] {
  if (!instance.bks) {
    return [];
  }
  const nodeMap = new Map<number, CvrpNode>(
    instance.nodes.map((node) => [node.node_id, node])
  );
  const depotId = instance.depot_id;

  return instance.bks.routes.map((customers, index) => {
    const nodeIds = [depotId, ...customers, depotId];
    let load = 0;
    for (const id of customers) {
      load += nodeMap.get(id)?.demand ?? 0;
    }
    let distance = 0;
    for (let i = 0; i < nodeIds.length - 1; i += 1) {
      const from = nodeMap.get(nodeIds[i]);
      const to = nodeMap.get(nodeIds[i + 1]);
      if (from && to) {
        distance += euc2dDistance(from, to);
      }
    }
    return {
      vehicle_id: index + 1,
      node_ids: nodeIds,
      load,
      distance,
    };
  });
}

export interface EnergyPeakSummary {
  greedyPeakThermalMw: number;
  ortoolsPeakThermalMw: number;
  peakShavingMw: number;
  peakShavingPct: number;
  maxPriceEurMwh: number;
  minPriceEurMwh: number;
  negativePriceHours: number;
}

/** Compute thermal peak shaving and price extrema across 168 hourly dispatch points. */
export function computeEnergyPeakSummary(
  greedySchedule: EnergyHourSchedule[],
  ortoolsSchedule: EnergyHourSchedule[]
): EnergyPeakSummary | null {
  if (greedySchedule.length === 0 || ortoolsSchedule.length === 0) {
    return null;
  }
  const greedyPeakThermalMw = Math.max(
    ...greedySchedule.map((row) => row.thermal_mw)
  );
  const ortoolsPeakThermalMw = Math.max(
    ...ortoolsSchedule.map((row) => row.thermal_mw)
  );
  const peakShavingMw = Math.max(0, greedyPeakThermalMw - ortoolsPeakThermalMw);
  const peakShavingPct =
    greedyPeakThermalMw > 0 ? (100 * peakShavingMw) / greedyPeakThermalMw : 0;
  const prices = greedySchedule.map((row) => row.price_eur_mwh);

  return {
    greedyPeakThermalMw: Math.round(greedyPeakThermalMw * 10) / 10,
    ortoolsPeakThermalMw: Math.round(ortoolsPeakThermalMw * 10) / 10,
    peakShavingMw: Math.round(peakShavingMw * 10) / 10,
    peakShavingPct: Math.round(peakShavingPct * 100) / 100,
    maxPriceEurMwh: Math.max(...prices),
    minPriceEurMwh: Math.min(...prices),
    negativePriceHours: prices.filter((p) => p < 0).length,
  };
}

export interface HistogramBin {
  label: string;
  start: number;
  end: number;
  baselinePct: number;
  targetPct: number;
  baselineCount: number;
  targetCount: number;
}

export interface HistogramOptions {
  binCount?: number;
  unitPrefix?: string;
  unitSuffix?: string;
}

/** Format a compact bin edge with optional currency prefix and unit suffix. */
export function formatHistogramEdge(
  value: number,
  unitPrefix = "",
  unitSuffix = ""
): string {
  const rounded = Math.abs(value) < 1000 ? Math.round(value) : value;
  const isNegative = rounded < 0;
  const compact = formatCompact(Math.abs(rounded));
  const sign = isNegative ? "-" : "";
  return `${sign}${unitPrefix}${compact}${unitSuffix}`;
}

/** Build aligned histogram distributions for Drift Monitor comparison charts. */
export function buildAlignedHistogram(
  baselineValues: number[],
  targetValues: number[],
  binCountOrOptions: number | HistogramOptions = 8,
  unitSuffix = ""
): HistogramBin[] {
  const options: HistogramOptions =
    typeof binCountOrOptions === "number"
      ? { binCount: binCountOrOptions, unitSuffix }
      : binCountOrOptions;
  const binCount = options.binCount ?? 8;
  const prefix = options.unitPrefix ?? "";
  const suffix = options.unitSuffix ?? "";

  const combined = [...baselineValues, ...targetValues];
  if (combined.length === 0) {
    return [];
  }
  const minVal = Math.min(...combined);
  const maxVal = Math.max(...combined);
  const span = maxVal - minVal || 1;
  const step = span / binCount;

  const bins: HistogramBin[] = Array.from({ length: binCount }, (_, idx) => {
    const start = minVal + idx * step;
    const end = idx === binCount - 1 ? maxVal : start + step;
    return {
      label: formatHistogramEdge(start, prefix, suffix),
      start,
      end,
      baselinePct: 0,
      targetPct: 0,
      baselineCount: 0,
      targetCount: 0,
    };
  });

  const place = (value: number, key: "baselineCount" | "targetCount") => {
    const rawIdx = Math.floor((value - minVal) / step);
    const idx = Math.min(binCount - 1, Math.max(0, rawIdx));
    bins[idx][key] += 1;
  };

  for (const val of baselineValues) place(val, "baselineCount");
  for (const val of targetValues) place(val, "targetCount");

  const bTotal = baselineValues.length || 1;
  const tTotal = targetValues.length || 1;
  for (const bin of bins) {
    bin.baselinePct = Math.round((1000 * bin.baselineCount) / bTotal) / 10;
    bin.targetPct = Math.round((1000 * bin.targetCount) / tTotal) / 10;
  }

  return bins;
}

export function formatCompact(value: number): string {
  if (Math.abs(value) >= 1_000_000) {
    return `${(value / 1_000_000).toFixed(2)}M`;
  }
  if (Math.abs(value) >= 1_000) {
    return `${(value / 1_000).toFixed(1)}k`;
  }
  return `${Math.round(value)}`;
}

export function formatEur(value: number | null): string {
  if (value === null) return "BLOCKED";
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "EUR",
    maximumFractionDigits: 0,
  }).format(value);
}

/** Sum displayed whole-euro OPSD savings so totals match individual rounded rows. */
export function computeTotalOpsdSavingsEur(
  rows: { savings_eur: number | null }[]
): number {
  return rows.reduce(
    (acc, row) => acc + (row.savings_eur !== null ? Math.round(row.savings_eur) : 0),
    0
  );
}

/** Format BKS gap percentages with deterministic half-up rounding across all views. */
export function formatGapPct(
  value: number | null | undefined,
  decimals = 2
): string {
  if (value === null || value === undefined || Number.isNaN(value)) {
    return "N/A";
  }
  const factor = 10 ** decimals;
  const rounded = Math.round((value + Math.sign(value) * Number.EPSILON) * factor) / factor;
  const normalized = Object.is(rounded, -0) ? 0 : rounded;
  return `${normalized.toFixed(decimals)}%`;
}

/** Format vehicle stop counts with proper singular and plural grammar. */
export function formatStopCount(count: number): string {
  return `${count} ${count === 1 ? "stop" : "stops"}`;
}

/** Map a PSI score onto the 0 to 1.0 capped percentage scale (0 to 100). */
export function computePsiGaugePct(psi: number, cap = 1.0): number {
  if (!Number.isFinite(psi) || psi <= 0) return 0;
  return Math.min(100, (psi / cap) * 100);
}

export function formatNumber(
  value: number | null | undefined,
  decimals = 0
): string {
  if (value === null || value === undefined || Number.isNaN(value)) {
    return "N/A";
  }
  return new Intl.NumberFormat("en-US", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(value);
}

export function formatSigned(
  value: number | null | undefined,
  decimals = 2,
  suffix = ""
): string {
  if (value === null || value === undefined || Number.isNaN(value)) {
    return "N/A";
  }
  const factor = 10 ** decimals;
  const rounded = Math.round((value + Math.sign(value) * Number.EPSILON) * factor) / factor;
  const normalized = Object.is(rounded, -0) ? 0 : rounded;
  const sign = normalized > 0 ? "+" : "";
  return `${sign}${normalized.toFixed(decimals)}${suffix}`;
}

/** Compute dynamic Y-axis maximum (MW) per selected OPSD region and week. */
export function computePowerAxisMaxMw(values: (number | null | undefined)[]): number {
  const finite = values.filter(
    (v): v is number => typeof v === "number" && Number.isFinite(v) && v > 0
  );
  const maxVal = finite.length > 0 ? Math.max(...finite) : 1000;
  if (maxVal <= 5000) return Math.ceil(maxVal / 500) * 500;
  if (maxVal <= 15000) return Math.ceil(maxVal / 2000) * 2000;
  return Math.ceil(maxVal / 10000) * 10000;
}

/** Format CVRP fleet usage status comparing actual vehicles used against target k. */
export function formatFleetUsageStatus(
  vehiclesUsed: number,
  targetVehicles: number
): { withinTarget: boolean; excess: number; label: string } {
  const excess = Math.max(0, vehiclesUsed - targetVehicles);
  if (excess > 0) {
    return {
      withinTarget: false,
      excess,
      label: `Exceeds target fleet (+${excess})`,
    };
  }
  return {
    withinTarget: true,
    excess: 0,
    label: "Within target fleet",
  };
}

