"use client";

import { useMemo, useState } from "react";
import type {
  CvrpReportData,
  DriftReport,
  OpsdInstanceKey,
  OpsdReportData,
} from "@/lib/types";
import {
  buildAlignedHistogram,
  buildEmpiricalEcdfComparison,
  computePsiGaugePct,
  formatCompact,
  formatEur,
  formatGapPct,
  formatNumber,
  formatPValueClause,
  formatSigned,
  resolveOpsdSolverLabel,
  type EcdfComparison,
  type HistogramBin,
} from "@/lib/metrics";
import { StatusBadge } from "./StatusBadge";

type DriftDomainTab =
  | "opsd"
  | "opsd_cross_country"
  | "cvrp"
  | "cvrp_topology";

interface DriftWorkspaceProps {
  opsdReport: OpsdReportData;
  cvrpReport: CvrpReportData;
}

interface ComparisonRow {
  group: "Input" | "Transport" | "Topology" | "Solver";
  metric: string;
  baseline: string;
  target: string;
  delta: string;
  tone?: "ink" | "forest" | "ochre" | "vermilion" | "cobalt";
}

function OverlaidDistributionChart({
  title,
  baselineLabel,
  targetLabel,
  bins,
}: {
  title: string;
  baselineLabel: string;
  targetLabel: string;
  bins: HistogramBin[];
}) {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const maxPct = Math.max(
    10,
    ...bins.flatMap((b) => [b.baselinePct, b.targetPct])
  );
  const roundedMax = Math.ceil(maxPct / 10) * 10;

  const W = 720;
  const H = 260;
  const PAD_L = 44;
  const PAD_R = 16;
  const PAD_T = 20;
  const PAD_B = 42;
  const plotW = W - PAD_L - PAD_R;
  const plotH = H - PAD_T - PAD_B;
  const slotW = bins.length > 0 ? plotW / bins.length : plotW;
  const barW = Math.max(18, slotW - 10);

  const hoveredBin = hoveredIdx !== null ? bins[hoveredIdx] ?? null : null;

  return (
    <section className="flex flex-col border-t border-ink/80 pt-4">
      <div className="mb-3 space-y-1.5">
        <h3 className="font-mono text-[11px] font-semibold uppercase tracking-[0.1em] text-ink">
          {title}
        </h3>
        <div className="flex flex-wrap items-center gap-5 font-mono text-[11px]">
          <span className="inline-flex items-center gap-1.5 text-ink">
            <span
              className="h-2.5 w-2.5 border border-dashed border-cobalt bg-cobalt/15"
              aria-hidden="true"
            />
            {baselineLabel} (Baseline)
          </span>
          <span className="inline-flex items-center gap-1.5 text-ink">
            <span
              className="h-2.5 w-2.5 border border-ochre bg-ochre/25"
              aria-hidden="true"
            />
            {targetLabel} (Target)
          </span>
        </div>
      </div>

      <div className="atlas-canvas border-y border-ink/15 py-2">
        <svg
          viewBox={`0 0 ${W} ${H}`}
          role="img"
          aria-label={`${title} comparing ${baselineLabel} and ${targetLabel}`}
          className="h-auto w-full"
        >
          {[0, 0.25, 0.5, 0.75, 1].map((frac) => {
            const val = Math.round(roundedMax * frac);
            const y = PAD_T + plotH - frac * plotH;
            return (
              <g key={frac}>
                <line
                  x1={PAD_L}
                  y1={y}
                  x2={PAD_L + plotW}
                  y2={y}
                  stroke="#151412"
                  strokeOpacity={0.08}
                  strokeWidth={1}
                />
                <text
                  x={PAD_L - 8}
                  y={y + 3}
                  textAnchor="end"
                  className="fill-graphite font-mono text-[10px]"
                >
                  {val}%
                </text>
              </g>
            );
          })}

          {bins.map((bin, idx) => {
            const slotX = PAD_L + idx * slotW;
            const cx = slotX + slotW / 2;
            const barX = cx - barW / 2;
            const bH = (bin.baselinePct / roundedMax) * plotH;
            const tH = (bin.targetPct / roundedMax) * plotH;
            const isHovered = hoveredIdx === idx;

            return (
              <g
                key={idx}
                onMouseEnter={() => setHoveredIdx(idx)}
                onMouseLeave={() => setHoveredIdx(null)}
                className="cursor-pointer"
              >
                <rect
                  x={slotX}
                  y={PAD_T}
                  width={slotW}
                  height={plotH}
                  fill={isHovered ? "#F6F3EC" : "transparent"}
                />

                {bH > 0 && (
                  <rect
                    x={barX}
                    y={PAD_T + plotH - bH}
                    width={barW}
                    height={bH}
                    fill="#1D4ED8"
                    fillOpacity={isHovered ? 0.2 : 0.12}
                    stroke="#1D4ED8"
                    strokeDasharray="4 2"
                    strokeWidth={1.4}
                  >
                    <title>
                      {`${baselineLabel}: ${bin.baselinePct}% (${bin.baselineCount} pts)`}
                    </title>
                  </rect>
                )}

                {tH > 0 && (
                  <rect
                    x={barX + 5}
                    y={PAD_T + plotH - tH}
                    width={Math.max(8, barW - 10)}
                    height={tH}
                    fill="#B45309"
                    fillOpacity={isHovered ? 0.34 : 0.22}
                    stroke="#B45309"
                    strokeWidth={1.6}
                  >
                    <title>
                      {`${targetLabel}: ${bin.targetPct}% (${bin.targetCount} pts)`}
                    </title>
                  </rect>
                )}

                <text
                  x={cx}
                  y={PAD_T + plotH + 18}
                  textAnchor="middle"
                  className={`font-mono text-[10px] ${
                    isHovered ? "fill-ink font-semibold" : "fill-graphite"
                  }`}
                >
                  {bin.label}
                </text>
              </g>
            );
          })}

          <line
            x1={PAD_L}
            y1={PAD_T + plotH}
            x2={PAD_L + plotW}
            y2={PAD_T + plotH}
            stroke="#151412"
            strokeOpacity={0.5}
            strokeWidth={1}
          />
        </svg>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-ink/15 py-2.5 font-mono text-[11px] tabular-nums text-graphite">
        {hoveredBin ? (
          <>
            <span>
              Bin start{" "}
              <strong className="font-semibold text-ink">
                {hoveredBin.label}
              </strong>
            </span>
            <div className="flex items-center gap-4">
              <span>
                {baselineLabel}:{" "}
                <strong className="font-semibold text-cobalt">
                  {hoveredBin.baselinePct.toFixed(1)}% (
                  {hoveredBin.baselineCount})
                </strong>
              </span>
              <span>
                {targetLabel}:{" "}
                <strong className="font-semibold text-ochre">
                  {hoveredBin.targetPct.toFixed(1)}% ({hoveredBin.targetCount})
                </strong>
              </span>
            </div>
          </>
        ) : (
          <span>
            Hover any bin to inspect exact baseline and target frequencies.
          </span>
        )}
      </div>
    </section>
  );
}

function EmpiricalEcdfTransportChart({
  title,
  baselineLabel,
  targetLabel,
  unit,
  ecdf,
}: {
  title: string;
  baselineLabel: string;
  targetLabel: string;
  unit: string;
  ecdf: EcdfComparison;
}) {
  const W = 720;
  const H = 260;
  const PAD_L = 44;
  const PAD_R = 18;
  const PAD_T = 20;
  const PAD_B = 42;
  const plotW = W - PAD_L - PAD_R;
  const plotH = H - PAD_T - PAD_B;
  const spanX = ecdf.maxX - ecdf.minX || 1;

  const xFor = (v: number) => PAD_L + ((v - ecdf.minX) / spanX) * plotW;
  const yFor = (cdf: number) => PAD_T + plotH - cdf * plotH;

  const basePath = ecdf.points
    .map(
      (pt, i) =>
        `${i === 0 ? "M" : "L"}${xFor(pt.x).toFixed(1)},${yFor(pt.baselineCdf).toFixed(1)}`
    )
    .join(" ");
  const tgtPath = ecdf.points
    .map(
      (pt, i) =>
        `${i === 0 ? "M" : "L"}${xFor(pt.x).toFixed(1)},${yFor(pt.targetCdf).toFixed(1)}`
    )
    .join(" ");
  const w1Area =
    ecdf.points.length > 1
      ? `${basePath} ${ecdf.points
          .slice()
          .reverse()
          .map(
            (pt) => `L${xFor(pt.x).toFixed(1)},${yFor(pt.targetCdf).toFixed(1)}`
          )
          .join(" ")} Z`
      : "";

  const ksX = xFor(ecdf.ksX);
  const ksY1 = yFor(ecdf.ksBaselineCdf);
  const ksY2 = yFor(ecdf.ksTargetCdf);

  return (
    <section className="flex flex-col border-t border-ink/80 pt-4">
      <div className="mb-3 space-y-1.5">
        <h3 className="font-mono text-[11px] font-semibold uppercase tracking-[0.1em] text-ink">
          {title}
        </h3>
        <div className="flex flex-wrap items-center gap-5 font-mono text-[11px]">
          <span className="inline-flex items-center gap-1.5 text-cobalt">
            <span
              className="h-0.5 w-3.5 border-t-2 border-dashed border-cobalt"
              aria-hidden="true"
            />
            {baselineLabel} ECDF
          </span>
          <span className="inline-flex items-center gap-1.5 text-ochre">
            <span className="h-0.5 w-3.5 bg-ochre" aria-hidden="true" />
            {targetLabel} ECDF
          </span>
          <span className="inline-flex items-center gap-1.5 text-graphite">
            <span className="h-2.5 w-2.5 bg-ochre/20" aria-hidden="true" />
            Shaded W1 Area
          </span>
        </div>
      </div>

      <div className="atlas-canvas border-y border-ink/15 py-2">
        <svg
          viewBox={`0 0 ${W} ${H}`}
          role="img"
          aria-label={`${title} showing empirical cumulative distributions, Wasserstein-1 area ${ecdf.wasserstein1.toFixed(2)} ${unit}, and KS statistic ${ecdf.ksStatistic.toFixed(3)}`}
          className="h-auto w-full"
        >
          {[0, 0.25, 0.5, 0.75, 1].map((lv) => {
            const y = yFor(lv);
            return (
              <g key={lv}>
                <line
                  x1={PAD_L}
                  y1={y}
                  x2={PAD_L + plotW}
                  y2={y}
                  stroke="#151412"
                  strokeOpacity={lv === 0 ? 0.45 : 0.08}
                  strokeWidth={1}
                />
                <text
                  x={PAD_L - 8}
                  y={y + 3}
                  textAnchor="end"
                  className="fill-graphite font-mono text-[10px]"
                >
                  {Math.round(lv * 100)}%
                </text>
              </g>
            );
          })}

          {[0, 0.25, 0.5, 0.75, 1].map((frac) => {
            const v = ecdf.minX + frac * spanX;
            const x = xFor(v);
            return (
              <text
                key={frac}
                x={x}
                y={PAD_T + plotH + 18}
                textAnchor="middle"
                className="fill-graphite font-mono text-[10px]"
              >
                {formatCompact(v)}
              </text>
            );
          })}

          {w1Area && <path d={w1Area} fill="rgba(180, 83, 9, 0.14)" />}
          {basePath && (
            <path
              d={basePath}
              fill="none"
              stroke="#1D4ED8"
              strokeWidth={1.8}
              strokeDasharray="5 3"
            />
          )}
          {tgtPath && (
            <path
              d={tgtPath}
              fill="none"
              stroke="#B45309"
              strokeWidth={2}
            />
          )}

          {/* Kolmogorov-Smirnov Supremum Segment */}
          <line
            x1={ksX}
            y1={ksY1}
            x2={ksX}
            y2={ksY2}
            stroke="#151412"
            strokeWidth={1.5}
            strokeDasharray="2 2"
          />
          <circle cx={ksX} cy={ksY1} r={3} fill="#1D4ED8" />
          <circle cx={ksX} cy={ksY2} r={3} fill="#B45309" />
        </svg>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-ink/15 py-2.5 font-mono text-[11px] tabular-nums text-graphite">
        <span>
          Wasserstein-1:{" "}
          <strong className="font-semibold text-ink">
            {formatNumber(ecdf.wasserstein1, ecdf.wasserstein1 >= 100 ? 1 : 2)}{" "}
            {unit}
          </strong>
        </span>
        <span>
          KS Supremum:{" "}
          <strong className="font-semibold text-ink">
            D = {ecdf.ksStatistic.toFixed(3)}
          </strong>{" "}
          at {formatCompact(ecdf.ksX)} {unit}
        </span>
      </div>
    </section>
  );
}

function PsiScaleRuler({ psi }: { psi: number }) {
  const fillPct = computePsiGaugePct(psi, 1.0);
  const isCapped = psi > 1.0;
  const barColor =
    psi >= 0.25 ? "bg-ochre" : psi >= 0.1 ? "bg-ochre" : "bg-forest";
  const textColor =
    psi >= 0.25 ? "text-ochre" : psi >= 0.1 ? "text-ochre" : "text-forest";

  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-baseline justify-between gap-2 font-mono text-xs tabular-nums">
        <span className="text-[10px] font-medium uppercase tracking-[0.12em] text-graphite">
          PSI Scale (0.00 to 1.00 capped)
        </span>
        <span className={`font-semibold ${textColor}`}>
          PSI = {psi.toFixed(4)}
          {isCapped
            ? " (exceeds 1.00 cap)"
            : ` (${fillPct.toFixed(1)}% of scale)`}
        </span>
      </div>

      <div className="relative pt-1">
        <div className="relative h-2.5 w-full bg-ink/10">
          <div
            className="absolute inset-y-0 left-0 bg-forest/15"
            style={{ width: "10%" }}
            aria-hidden="true"
          />
          <div
            className="absolute inset-y-0 bg-ochre/15"
            style={{ left: "10%", width: "15%" }}
            aria-hidden="true"
          />

          <div
            className={`atlas-bar relative z-10 h-full ${barColor}`}
            style={{ width: `${fillPct}%` }}
            role="meter"
            aria-label="Population Stability Index"
            aria-valuemin={0}
            aria-valuemax={1}
            aria-valuenow={Math.min(1, Number(psi.toFixed(4)))}
            aria-valuetext={`PSI ${psi.toFixed(4)}`}
          />

          <span
            className="pointer-events-none absolute -bottom-1 -top-1 z-20 w-[1.5px] bg-ink"
            style={{ left: "10%" }}
            title="0.10 Moderate drift threshold"
          />
          <span
            className="pointer-events-none absolute -bottom-1 -top-1 z-20 w-[1.5px] bg-ink"
            style={{ left: "25%" }}
            title="0.25 High drift threshold"
          />
        </div>

        <div className="relative mt-2 h-5 font-mono text-[10px] tabular-nums text-graphite">
          <span className="absolute left-0 top-0">0.00</span>
          <span
            className="absolute top-0 border-l border-ink/25 pl-1 font-medium text-ochre"
            style={{ left: "10%" }}
          >
            0.10 MOD
          </span>
          <span
            className="absolute top-0 border-l border-ink pl-1 font-semibold text-ochre"
            style={{ left: "25%" }}
          >
            0.25 HIGH
          </span>
          <span className="absolute right-0 top-0">1.00+</span>
        </div>
      </div>
    </div>
  );
}

export function DriftWorkspace({
  opsdReport,
  cvrpReport,
}: DriftWorkspaceProps) {
  const [domain, setDomain] = useState<DriftDomainTab>("opsd");
  const hasCrossCountry = Boolean(opsdReport.cross_country_drift);
  const hasTopologyDrift = Boolean(cvrpReport.topology_drift);

  const isOpsdDomain = domain === "opsd" || domain === "opsd_cross_country";

  const activeDrift: DriftReport =
    domain === "cvrp_topology" && cvrpReport.topology_drift
      ? cvrpReport.topology_drift
      : domain === "cvrp"
        ? cvrpReport.drift
        : domain === "opsd_cross_country" && opsdReport.cross_country_drift
          ? opsdReport.cross_country_drift
          : opsdReport.drift;

  const seriesPair = useMemo(() => {
    if (domain === "opsd") {
      return {
        baselineLabel: "DE_LU Summer 2020",
        targetLabel: "DE_LU Winter 2020",
        unit: "MW",
        histTitle: "Hourly Grid Load Distribution (MW)",
        ecdfTitle: "Empirical Load ECDF & Wasserstein-1 Transport (MW)",
        baseVals:
          opsdReport.instances.de_lu_summer_2020.solvers.ortools.schedule.map(
            (r) => r.load_mw
          ),
        tgtVals:
          opsdReport.instances.de_lu_winter_2020.solvers.ortools.schedule.map(
            (r) => r.load_mw
          ),
      };
    }
    if (domain === "opsd_cross_country") {
      return {
        baselineLabel: "DE_LU Summer",
        targetLabel: "DK_1 Summer",
        unit: "MW",
        histTitle: "Cross-Country Grid Load Distribution (MW)",
        ecdfTitle: "Cross-Country Load ECDF & Scale Shift (MW)",
        baseVals:
          opsdReport.instances.de_lu_summer_2020.solvers.ortools.schedule.map(
            (r) => r.load_mw
          ),
        tgtVals:
          opsdReport.instances.dk_1_summer_2020?.solvers.ortools.schedule.map(
            (r) => r.load_mw
          ) ?? [],
      };
    }
    if (domain === "cvrp_topology") {
      const a60 = cvrpReport.instances["A-n60-k9"];
      const x101 = cvrpReport.instances["X-n101-k25"];
      return {
        baselineLabel: "A-n60-k9 (Set A)",
        targetLabel: "X-n101-k25 (Set X)",
        unit: "units",
        histTitle: "Customer Demand Distribution: Set A vs Set X",
        ecdfTitle: "Customer Demand ECDF & Wasserstein-1 Shift",
        baseVals: a60.nodes
          .filter((n) => n.node_id !== a60.depot_id)
          .map((n) => n.demand),
        tgtVals: x101.nodes
          .filter((n) => n.node_id !== x101.depot_id)
          .map((n) => n.demand),
      };
    }
    const a32 = cvrpReport.instances["A-n32-k5"];
    const a60 = cvrpReport.instances["A-n60-k9"];
    return {
      baselineLabel: "A-n32-k5",
      targetLabel: "A-n60-k9",
      unit: "units",
      histTitle: "Customer Demand Distribution (Units)",
      ecdfTitle: "Customer Demand ECDF & Wasserstein-1 Transport",
      baseVals: a32.nodes
        .filter((n) => n.node_id !== a32.depot_id)
        .map((n) => n.demand),
      tgtVals: a60.nodes
        .filter((n) => n.node_id !== a60.depot_id)
        .map((n) => n.demand),
    };
  }, [domain, opsdReport, cvrpReport]);

  const activeBins = useMemo(
    () =>
      buildAlignedHistogram(seriesPair.baseVals, seriesPair.tgtVals, {
        binCount: 8,
      }),
    [seriesPair]
  );

  const activeEcdf = useMemo(
    () =>
      buildEmpiricalEcdfComparison(seriesPair.baseVals, seriesPair.tgtVals, 64),
    [seriesPair]
  );

  const dd = activeDrift.data_drift;
  const sd = activeDrift.solution_drift;

  const exactSolverMethodLabel = useMemo(() => {
    if (isOpsdDomain) {
      const baseInst =
        opsdReport.instances[activeDrift.baseline_name as OpsdInstanceKey];
      const tgtInst =
        opsdReport.instances[activeDrift.target_name as OpsdInstanceKey];
      const baseBackend =
        typeof baseInst?.solvers.ortools.metrics.solver_backend === "string"
          ? baseInst.solvers.ortools.metrics.solver_backend
          : null;
      const tgtBackend =
        typeof tgtInst?.solvers.ortools.metrics.solver_backend === "string"
          ? tgtInst.solvers.ortools.metrics.solver_backend
          : null;
      return resolveOpsdSolverLabel(baseBackend, tgtBackend);
    }
    if (sd?.method === "alns_mip") return "OPTIGUARD_ALNS_MIP";
    if (sd?.method === "ortools") return "OR-Tools Routing";
    return sd?.method ?? "OR-Tools Routing";
  }, [
    isOpsdDomain,
    opsdReport.instances,
    activeDrift.baseline_name,
    activeDrift.target_name,
    sd?.method,
  ]);

  const ksIidClause = formatPValueClause(
    dd.ks_p_value,
    dd.ks_p_value_formatted
  );
  const hasBlockBootstrap =
    dd.ks_block_bootstrap_p_value !== null &&
    dd.ks_block_bootstrap_p_value !== undefined;
  const ksBlockClause = hasBlockBootstrap
    ? formatPValueClause(
        dd.ks_block_bootstrap_p_value,
        dd.ks_block_bootstrap_p_value_formatted
      )
    : null;

  const comparisonRows: ComparisonRow[] = useMemo(() => {
    const unit = isOpsdDomain ? "MW" : "units";
    const rows: ComparisonRow[] = [
      {
        group: "Input",
        metric: isOpsdDomain ? "Mean Grid Demand" : "Mean Node Demand",
        baseline: `${formatNumber(dd.mean_demand_baseline, 1)} ${unit}`,
        target: `${formatNumber(dd.mean_demand_target, 1)} ${unit}`,
        delta: formatSigned(dd.mean_demand_delta_pct, 2, "%"),
        tone: "ink",
      },
      {
        group: "Input",
        metric: isOpsdDomain ? "Peak Demand" : "Max Node Demand",
        baseline: `${formatNumber(dd.max_demand_baseline, 0)} ${unit}`,
        target: `${formatNumber(dd.max_demand_target, 0)} ${unit}`,
        delta: formatSigned(dd.max_demand_delta_pct, 2, "%"),
        tone: "ink",
      },
      {
        group: "Transport",
        metric: `Wasserstein-1 Distance (Raw ${unit})`,
        baseline: "0.00",
        target: `${formatNumber(dd.wasserstein_1 ?? activeEcdf.wasserstein1, 2)} ${unit}`,
        delta: `W1 = ${formatNumber(dd.wasserstein_1 ?? activeEcdf.wasserstein1, 2)}`,
        tone: "ochre",
      },
      {
        group: "Transport",
        metric: "Scale-Invariant Shape W1 (Mean-Normalized)",
        baseline: "1.00x mean",
        target: "1.00x mean",
        delta: `W1_norm = ${(dd.normalized_shape_w1 ?? 0).toFixed(4)}`,
        tone: (dd.normalized_shape_w1 ?? 0) < 0.1 ? "forest" : "ochre",
      },
      {
        group: "Transport",
        metric: "Two-Sample Kolmogorov-Smirnov (D, p-value)",
        baseline: "ECDF F_base",
        target: "ECDF F_target",
        delta: ksBlockClause
          ? `D=${(dd.ks_statistic ?? activeEcdf.ksStatistic).toFixed(3)} (24h block ${ksBlockClause}, IID ${ksIidClause})`
          : `D=${(dd.ks_statistic ?? activeEcdf.ksStatistic).toFixed(3)} (${ksIidClause})`,
        tone:
          (dd.ks_block_bootstrap_p_value ?? dd.ks_p_value ?? 1) < 0.05
            ? "ochre"
            : "forest",
      },
      {
        group: "Transport",
        metric: "Jensen-Shannon Divergence (0 to 1 bits)",
        baseline: "0.0000",
        target: (dd.jensen_shannon_div ?? 0).toFixed(4),
        delta: `JSD = ${(dd.jensen_shannon_div ?? 0).toFixed(4)}`,
        tone: "cobalt",
      },
    ];

    if (isOpsdDomain) {
      rows.push(
        {
          group: "Input",
          metric: "Renewable Generation Share",
          baseline: `${dd.renewable_share_baseline?.toFixed(2) ?? "N/A"}%`,
          target: `${dd.renewable_share_target?.toFixed(2) ?? "N/A"}%`,
          delta: formatSigned(dd.renewable_share_delta_pct_pts, 2, " pts"),
          tone: "forest",
        },
        {
          group: "Input",
          metric: "Mean Day-Ahead Price",
          baseline:
            dd.mean_price_baseline !== null
              ? `€${dd.mean_price_baseline.toFixed(2)} / MWh`
              : "N/A",
          target:
            dd.mean_price_target !== null
              ? `€${dd.mean_price_target.toFixed(2)} / MWh`
              : "N/A",
          delta: formatSigned(dd.mean_price_delta_pct, 2, "%"),
          tone: "ink",
        }
      );
    } else if (
      dd.clark_evans_baseline !== null &&
      dd.clark_evans_baseline !== undefined &&
      dd.clark_evans_target !== null &&
      dd.clark_evans_target !== undefined
    ) {
      rows.push(
        {
          group: "Topology",
          metric: "Clark-Evans Spatial Clustering R (<1 clustered, ~1 CSR)",
          baseline: dd.clark_evans_baseline.toFixed(4),
          target: dd.clark_evans_target.toFixed(4),
          delta: formatSigned(
            dd.clark_evans_target - dd.clark_evans_baseline,
            4
          ),
          tone: "cobalt",
        },
        {
          group: "Topology",
          metric: "Depot Eccentricity (0 central to 1 corner)",
          baseline: (dd.depot_eccentricity_baseline ?? 0).toFixed(4),
          target: (dd.depot_eccentricity_target ?? 0).toFixed(4),
          delta: `Radial W1 = ${(dd.radial_wasserstein_1 ?? 0).toFixed(4)}`,
          tone: "ink",
        }
      );
    }

    if (sd) {
      rows.push(
        {
          group: "Solver",
          metric: isOpsdDomain
            ? `Solver Objective Cost (${exactSolverMethodLabel})`
            : `Total Route Distance (${exactSolverMethodLabel})`,
          baseline: isOpsdDomain
            ? formatEur(sd.objective_baseline)
            : formatNumber(sd.objective_baseline),
          target: isOpsdDomain
            ? formatEur(sd.objective_target)
            : formatNumber(sd.objective_target),
          delta: formatSigned(sd.objective_delta_pct, 2, "%"),
          tone: "cobalt",
        },
        {
          group: "Solver",
          metric: "Solver Runtime",
          baseline: `${formatNumber(sd.solve_time_ms_baseline, 1)} ms`,
          target: `${formatNumber(sd.solve_time_ms_target, 1)} ms`,
          delta: formatSigned(sd.solve_time_delta_pct, 2, "%"),
          tone: "ink",
        },
        {
          group: "Solver",
          metric: isOpsdDomain
            ? "Thermal Fleet Utilization"
            : "Truck Capacity Utilization",
          baseline: `${sd.utilization_baseline_pct?.toFixed(2) ?? "N/A"}%`,
          target: `${sd.utilization_target_pct?.toFixed(2) ?? "N/A"}%`,
          delta: formatSigned(sd.utilization_delta_pct_pts, 2, " pts"),
          tone: "ink",
        }
      );

      if (!isOpsdDomain) {
        rows.push({
          group: "Solver",
          metric: "Gap to Published BKS",
          baseline: formatGapPct(sd.gap_to_bks_baseline_pct),
          target: formatGapPct(sd.gap_to_bks_target_pct),
          delta: formatSigned(sd.gap_to_bks_delta_pct_pts, 2, " pts"),
          tone: "ochre",
        });
      }
    }

    return rows;
  }, [
    isOpsdDomain,
    dd,
    sd,
    activeEcdf,
    exactSolverMethodLabel,
    ksBlockClause,
    ksIidClause,
  ]);

  const toneClass: Record<NonNullable<ComparisonRow["tone"]>, string> = {
    ink: "text-ink",
    forest: "text-forest",
    ochre: "text-ochre",
    vermilion: "text-vermilion",
    cobalt: "text-cobalt",
  };

  return (
    <div className="space-y-10">
      <header className="space-y-5 border-b border-ink/20 pb-8">
        <div className="space-y-4">
          <div className="space-y-1.5">
            <div className="font-mono text-[10px] font-medium uppercase tracking-[0.14em] text-cobalt">
              OPTIMAL TRANSPORT, TOPOLOGY &amp; SOLUTION DRIFT ·{" "}
              {activeDrift.baseline_name} → {activeDrift.target_name}
            </div>
            <h1 className="font-serif text-4xl font-normal tracking-[-0.02em] text-ink sm:text-5xl">
              Drift Monitor
            </h1>
          </div>

          <div
            className="flex items-center gap-6 overflow-x-auto border-t border-ink/15 pt-4 pb-1 lg:pb-0"
            role="group"
            aria-label="Drift domain comparison"
          >
            <button
              type="button"
              onClick={() => setDomain("opsd")}
              aria-pressed={domain === "opsd"}
              className={`relative shrink-0 whitespace-nowrap pb-1.5 font-mono text-xs transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-cobalt ${
                domain === "opsd"
                  ? "font-semibold text-ink"
                  : "font-normal text-graphite hover:text-ink"
              }`}
            >
              OPSD: Summer vs Winter
              {domain === "opsd" && (
                <span
                  className="absolute inset-x-0 bottom-0 h-[2px] bg-cobalt"
                  aria-hidden="true"
                />
              )}
            </button>
            {hasCrossCountry && (
              <button
                type="button"
                onClick={() => setDomain("opsd_cross_country")}
                aria-pressed={domain === "opsd_cross_country"}
                className={`relative shrink-0 whitespace-nowrap pb-1.5 font-mono text-xs transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-cobalt ${
                  domain === "opsd_cross_country"
                    ? "font-semibold text-ink"
                    : "font-normal text-graphite hover:text-ink"
                }`}
              >
                OPSD: DE_LU vs DK_1
                {domain === "opsd_cross_country" && (
                  <span
                    className="absolute inset-x-0 bottom-0 h-[2px] bg-cobalt"
                    aria-hidden="true"
                  />
                )}
              </button>
            )}
            <button
              type="button"
              onClick={() => setDomain("cvrp")}
              aria-pressed={domain === "cvrp"}
              className={`relative shrink-0 whitespace-nowrap pb-1.5 font-mono text-xs transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-cobalt ${
                domain === "cvrp"
                  ? "font-semibold text-ink"
                  : "font-normal text-graphite hover:text-ink"
              }`}
            >
              CVRP Scale: A-n32 vs A-n60
              {domain === "cvrp" && (
                <span
                  className="absolute inset-x-0 bottom-0 h-[2px] bg-cobalt"
                  aria-hidden="true"
                />
              )}
            </button>
            {hasTopologyDrift && (
              <button
                type="button"
                onClick={() => setDomain("cvrp_topology")}
                aria-pressed={domain === "cvrp_topology"}
                className={`relative shrink-0 whitespace-nowrap pb-1.5 font-mono text-xs transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-cobalt ${
                  domain === "cvrp_topology"
                    ? "font-semibold text-ink"
                    : "font-normal text-graphite hover:text-ink"
                }`}
              >
                CVRP Topology: Set A vs Set X
                {domain === "cvrp_topology" && (
                  <span
                    className="absolute inset-x-0 bottom-0 h-[2px] bg-cobalt"
                    aria-hidden="true"
                  />
                )}
              </button>
            )}
          </div>
        </div>

        {/* 4-Column Typographic Metric Band */}
        <div className="grid grid-cols-1 gap-y-6 border-t border-ink/15 pt-6 sm:grid-cols-2 lg:grid-cols-4 lg:divide-x lg:divide-ink/15">
          <div className="lg:pr-6">
            <div className="flex items-center justify-between gap-2">
              <span className="font-mono text-[10px] font-medium uppercase tracking-[0.12em] text-graphite">
                Demand PSI
              </span>
              <StatusBadge status={activeDrift.status} />
            </div>
            <div
              className={`mt-2 font-serif text-4xl font-normal leading-none tracking-[-0.02em] tabular-nums sm:text-5xl ${
                dd.demand_psi >= 0.1 ? "text-ochre" : "text-forest"
              }`}
            >
              {dd.demand_psi.toFixed(4)}
            </div>
            <p className="mt-2 font-mono text-xs text-graphite">
              JSD = {(dd.jensen_shannon_div ?? 0).toFixed(4)} bits
            </p>
          </div>

          <div className="lg:px-6">
            <div className="font-mono text-[10px] font-medium uppercase tracking-[0.12em] text-graphite">
              Wasserstein-1 (Raw / Shape)
            </div>
            <div className="mt-2 font-serif text-4xl font-normal leading-none tracking-[-0.02em] tabular-nums text-ink sm:text-5xl">
              {formatCompact(dd.wasserstein_1 ?? activeEcdf.wasserstein1)}
            </div>
            <p className="mt-2 font-mono text-xs tabular-nums text-graphite">
              Shape W1_norm = {(dd.normalized_shape_w1 ?? 0).toFixed(4)}
            </p>
          </div>

          <div className="lg:px-6">
            <div className="font-mono text-[10px] font-medium uppercase tracking-[0.12em] text-graphite">
              Kolmogorov-Smirnov D
            </div>
            <div className="mt-2 font-serif text-4xl font-normal leading-none tracking-[-0.02em] tabular-nums text-ink sm:text-5xl">
              {(dd.ks_statistic ?? activeEcdf.ksStatistic).toFixed(3)}
            </div>
            <p className="mt-2 font-mono text-xs tabular-nums text-graphite">
              {ksBlockClause
                ? `24h block ${ksBlockClause} (IID ${ksIidClause})`
                : ksIidClause}
            </p>
          </div>

          <div className="lg:pl-6">
            <div className="font-mono text-[10px] font-medium uppercase tracking-[0.12em] text-graphite">
              Objective Cost Shift
            </div>
            <div className="mt-2 font-serif text-4xl font-normal leading-none tracking-[-0.02em] tabular-nums text-cobalt sm:text-5xl">
              {formatSigned(sd?.objective_delta_pct, 2, "%")}
            </div>
            <p className="mt-2 font-mono text-xs tabular-nums text-graphite">
              Method: {exactSolverMethodLabel}
            </p>
          </div>
        </div>

        <div className="border-t border-ink/15 pt-5">
          <PsiScaleRuler psi={dd.demand_psi} />
        </div>

        {/* Block-Bootstrap / Autocorrelation Inference Note on OPSD Time Series */}
        {isOpsdDomain && (
          <div className="border-l-2 border-cobalt bg-[rgba(29,78,216,0.03)] px-4 py-3 text-xs leading-relaxed text-graphite">
            <div className="font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-cobalt">
              Time-Series Autocorrelation &amp; Block-Bootstrap Note (
              {dd.ks_block_size_hours ?? 24}h blocks, B ={" "}
              {formatNumber(dd.ks_bootstrap_replicates ?? 1000)})
            </div>
            <p className="mt-1">
              {dd.autocorrelation_caveat ??
                "Hourly OPSD observations exhibit diurnal and serial autocorrelation; classic IID KS p-values are anti-conservative. Use the 24-hour non-overlapping block-bootstrap KS p-value for time-series inference."}
            </p>
          </div>
        )}
      </header>

      {/* Brief Drift Taxonomy Distinction */}
      <section
        aria-label="Distinction between distribution shift, concept drift, and operational degradation"
        className="grid grid-cols-1 gap-6 border-b border-ink/15 pb-8 md:grid-cols-3 md:divide-x md:divide-ink/15"
      >
        <div className="space-y-1.5 md:pr-6">
          <h2 className="font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-ink">
            01 · Data Distribution Shift
          </h2>
          <p className="text-xs leading-relaxed text-graphite">
            Input covariates move across time or regions, such as higher winter
            electricity load or different grid scales. Expected seasonal shift
            does not automatically imply solver or model degradation.
          </p>
        </div>
        <div className="space-y-1.5 md:px-6">
          <h2 className="font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-ink">
            02 · Concept Drift
          </h2>
          <p className="text-xs leading-relaxed text-graphite">
            The mapping between inputs and optimal decisions changes, such as
            negative day-ahead prices altering storage arbitrage or routing
            topology shifting from uniform Set A to clustered Set X.
          </p>
        </div>
        <div className="space-y-1.5 md:pl-6">
          <h2 className="font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-ink">
            03 · Operational Degradation
          </h2>
          <p className="text-xs leading-relaxed text-graphite">
            Measured solver quality, feasibility, or runtime deteriorates on the
            target workload, such as widening optimality gaps to BKS, gate
            blocks, or solve times exceeding operational budgets.
          </p>
        </div>
      </section>

      <section aria-label="Triggered drift alerts" className="space-y-3">
        <h2 className="font-mono text-[10px] font-medium uppercase tracking-[0.12em] text-graphite">
          Triggered Alerts ({activeDrift.alerts.length})
        </h2>
        <ul className="grid grid-cols-1 gap-x-8 gap-y-3 sm:grid-cols-2 lg:grid-cols-3">
          {activeDrift.alerts.map((alert) => (
            <li
              key={alert}
              className="border-l-2 border-ochre py-0.5 pl-3 font-mono text-xs leading-relaxed text-ink"
            >
              {alert}
            </li>
          ))}
        </ul>
      </section>

      {/* Side-by-Side Histogram + Empirical ECDF Optimal Transport Chart */}
      <section
        aria-label="Distribution histograms and empirical CDF optimal transport"
        className="grid gap-8 lg:grid-cols-2"
      >
        <OverlaidDistributionChart
          title={seriesPair.histTitle}
          baselineLabel={seriesPair.baselineLabel}
          targetLabel={seriesPair.targetLabel}
          bins={activeBins}
        />
        <EmpiricalEcdfTransportChart
          title={seriesPair.ecdfTitle}
          baselineLabel={seriesPair.baselineLabel}
          targetLabel={seriesPair.targetLabel}
          unit={seriesPair.unit}
          ecdf={activeEcdf}
        />
      </section>

      {/* Baseline vs Target Comparison Ledger */}
      <section
        aria-label="Baseline versus target metric ledger"
        className="pt-2"
      >
        <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-ink/80 pb-4">
          <h2 className="font-serif text-[28px] font-normal text-ink sm:text-3xl">
            Baseline vs Target Comparison
          </h2>
          <span className="font-mono text-xs text-graphite">
            {activeDrift.baseline_name} → {activeDrift.target_name}
          </span>
        </div>

        <div
          tabIndex={0}
          role="region"
          aria-labelledby="drift-comparison-caption"
          className="atlas-table-region"
        >
          <table className="w-full border-collapse text-left text-xs">
            <caption id="drift-comparison-caption" className="sr-only">
              Side-by-side comparison of baseline and target input, optimal
              transport, spatial topology, and solver metrics
            </caption>
            <thead>
              <tr className="border-b border-ink/15 font-mono text-[10px] font-medium uppercase tracking-[0.12em] text-graphite">
                <th scope="col" className="py-3.5 pr-4 font-medium">
                  Space
                </th>
                <th scope="col" className="px-4 py-3.5 font-medium">
                  Metric
                </th>
                <th scope="col" className="px-4 py-3.5 text-right font-medium">
                  Baseline ({activeDrift.baseline_name})
                </th>
                <th scope="col" className="px-4 py-3.5 text-right font-medium">
                  Target ({activeDrift.target_name})
                </th>
                <th scope="col" className="py-3.5 pl-4 text-right font-medium">
                  Delta / Test
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-ink/15 font-mono tabular-nums">
              {comparisonRows.map((row) => (
                <tr
                  key={`${row.group}-${row.metric}`}
                  className="transition-colors hover:bg-ink/[0.025]"
                >
                  <td className="whitespace-nowrap py-3.5 pr-4 text-[11px] uppercase tracking-[0.08em] text-graphite">
                    {row.group}
                  </td>
                  <th
                    scope="row"
                    className="px-4 py-3.5 font-sans text-xs font-medium text-ink"
                  >
                    {row.metric}
                  </th>
                  <td className="whitespace-nowrap px-4 py-3.5 text-right text-graphite">
                    {row.baseline}
                  </td>
                  <td className="whitespace-nowrap px-4 py-3.5 text-right text-ink">
                    {row.target}
                  </td>
                  <td
                    className={`whitespace-nowrap py-3.5 pl-4 text-right font-semibold ${
                      toneClass[row.tone ?? "ink"]
                    }`}
                  >
                    {row.delta}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
