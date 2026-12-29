"use client";

import { useMemo, useState } from "react";
import type { CvrpReportData, DriftReport, OpsdReportData } from "@/lib/types";
import {
  buildAlignedHistogram,
  computePsiGaugePct,
  formatEur,
  formatGapPct,
  formatNumber,
  formatSigned,
  type HistogramBin,
} from "@/lib/metrics";
import { StatusBadge } from "./StatusBadge";

type DriftDomainTab = "opsd" | "opsd_cross_country" | "cvrp";

interface DriftWorkspaceProps {
  opsdReport: OpsdReportData;
  cvrpReport: CvrpReportData;
}

interface ComparisonRow {
  group: "Input" | "Solver";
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
            {targetLabel} (Shifted)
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

                {/* Baseline distribution bar in Cobalt */}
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
                      {baselineLabel}: {bin.baselinePct}% ({bin.baselineCount}{" "}
                      pts)
                    </title>
                  </rect>
                )}

                {/* Target shifted distribution bar in Ochre */}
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
                      {targetLabel}: {bin.targetPct}% ({bin.targetCount} pts)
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

  const isOpsdDomain = domain === "opsd" || domain === "opsd_cross_country";

  const activeDrift: DriftReport =
    domain === "cvrp"
      ? cvrpReport.drift
      : domain === "opsd_cross_country" && opsdReport.cross_country_drift
        ? opsdReport.cross_country_drift
        : opsdReport.drift;

  const opsdLoadBins = useMemo(() => {
    const summerLoads =
      opsdReport.instances.de_lu_summer_2020.solvers.ortools.schedule.map(
        (r) => r.load_mw
      );
    const winterLoads =
      opsdReport.instances.de_lu_winter_2020.solvers.ortools.schedule.map(
        (r) => r.load_mw
      );
    return buildAlignedHistogram(summerLoads, winterLoads, { binCount: 8 });
  }, [opsdReport]);

  const opsdPriceBins = useMemo(() => {
    const summerPrices =
      opsdReport.instances.de_lu_summer_2020.solvers.ortools.schedule.map(
        (r) => r.price_eur_mwh
      );
    const winterPrices =
      opsdReport.instances.de_lu_winter_2020.solvers.ortools.schedule.map(
        (r) => r.price_eur_mwh
      );
    return buildAlignedHistogram(summerPrices, winterPrices, {
      binCount: 8,
      unitPrefix: "€",
    });
  }, [opsdReport]);

  const crossCountryLoadBins = useMemo(() => {
    const deLoads =
      opsdReport.instances.de_lu_summer_2020.solvers.ortools.schedule.map(
        (r) => r.load_mw
      );
    const dkLoads =
      opsdReport.instances.dk_1_summer_2020?.solvers.ortools.schedule.map(
        (r) => r.load_mw
      ) ?? [];
    return buildAlignedHistogram(deLoads, dkLoads, { binCount: 8 });
  }, [opsdReport]);

  const crossCountryPriceBins = useMemo(() => {
    const dePrices =
      opsdReport.instances.de_lu_summer_2020.solvers.ortools.schedule.map(
        (r) => r.price_eur_mwh
      );
    const dkPrices =
      opsdReport.instances.dk_1_summer_2020?.solvers.ortools.schedule.map(
        (r) => r.price_eur_mwh
      ) ?? [];
    return buildAlignedHistogram(dePrices, dkPrices, {
      binCount: 8,
      unitPrefix: "€",
    });
  }, [opsdReport]);

  const cvrpDemandBins = useMemo(() => {
    const baseDemands = cvrpReport.instances["A-n32-k5"].nodes
      .filter((n) => n.node_id !== cvrpReport.instances["A-n32-k5"].depot_id)
      .map((n) => n.demand);
    const targetDemands = cvrpReport.instances["A-n60-k9"].nodes
      .filter((n) => n.node_id !== cvrpReport.instances["A-n60-k9"].depot_id)
      .map((n) => n.demand);
    return buildAlignedHistogram(baseDemands, targetDemands, { binCount: 8 });
  }, [cvrpReport]);

  const cvrpRouteLoadBins = useMemo(() => {
    const baseLoads =
      cvrpReport.instances["A-n32-k5"].solvers.ortools.routes.map(
        (r) => r.load
      );
    const targetLoads =
      cvrpReport.instances["A-n60-k9"].solvers.ortools.routes.map(
        (r) => r.load
      );
    return buildAlignedHistogram(baseLoads, targetLoads, { binCount: 6 });
  }, [cvrpReport]);

  const dd = activeDrift.data_drift;
  const sd = activeDrift.solution_drift;

  const comparisonRows: ComparisonRow[] = useMemo(() => {
    const rows: ComparisonRow[] = [
      {
        group: "Input",
        metric: isOpsdDomain ? "Mean Grid Demand" : "Mean Node Demand",
        baseline: `${formatNumber(dd.mean_demand_baseline, 1)} ${isOpsdDomain ? "MW" : "units"}`,
        target: `${formatNumber(dd.mean_demand_target, 1)} ${isOpsdDomain ? "MW" : "units"}`,
        delta: formatSigned(dd.mean_demand_delta_pct, 2, "%"),
        tone: "ink",
      },
      {
        group: "Input",
        metric: isOpsdDomain ? "Peak Demand" : "Max Node Demand",
        baseline: `${formatNumber(dd.max_demand_baseline, 0)} ${isOpsdDomain ? "MW" : "units"}`,
        target: `${formatNumber(dd.max_demand_target, 0)} ${isOpsdDomain ? "MW" : "units"}`,
        delta: formatSigned(dd.max_demand_delta_pct, 2, "%"),
        tone: "ink",
      },
      {
        group: "Input",
        metric: "Missing Value Rate",
        baseline: `${(dd.missing_rate_baseline * 100).toFixed(2)}%`,
        target: `${(dd.missing_rate_target * 100).toFixed(2)}%`,
        delta: formatSigned(dd.missing_rate_delta * 100, 2, " pts"),
        tone: dd.missing_rate_target === 0 ? "forest" : "vermilion",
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
    }

    if (sd) {
      rows.push(
        {
          group: "Solver",
          metric: isOpsdDomain
            ? "OR-Tools Objective Cost"
            : "OR-Tools Total Distance",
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

      if (domain === "cvrp") {
        rows.push({
          group: "Solver",
          metric: "Gap to BKS",
          baseline: formatGapPct(sd.gap_to_bks_baseline_pct),
          target: formatGapPct(sd.gap_to_bks_target_pct),
          delta: formatSigned(sd.gap_to_bks_delta_pct_pts, 2, " pts"),
          tone: "ochre",
        });
      } else {
        const baseKey = activeDrift.baseline_name as keyof OpsdReportData["instances"];
        const targetKey = activeDrift.target_name as keyof OpsdReportData["instances"];
        const baseCycles = Number(
          opsdReport.instances[baseKey]?.solvers.ortools.metrics
            .battery_cycles ?? 0
        );
        const targetCycles = Number(
          opsdReport.instances[targetKey]?.solvers.ortools.metrics
            .battery_cycles ?? 0
        );
        rows.push({
          group: "Solver",
          metric: "Battery Cycles per Week",
          baseline: `${baseCycles.toFixed(2)} cyc`,
          target: `${targetCycles.toFixed(2)} cyc`,
          delta: formatSigned(targetCycles - baseCycles, 2, " cyc"),
          tone: "ink",
        });
      }
    }

    return rows;
  }, [domain, isOpsdDomain, dd, sd, opsdReport, activeDrift]);

  const toneClass: Record<NonNullable<ComparisonRow["tone"]>, string> = {
    ink: "text-ink",
    forest: "text-forest",
    ochre: "text-ochre",
    vermilion: "text-vermilion",
    cobalt: "text-cobalt",
  };

  return (
    <div className="space-y-10">
      {/* Editorial Header + Underlined Domain Switcher + Metric Band */}
      <header className="space-y-6 border-b border-ink/20 pb-8">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
          <div className="space-y-1.5">
            <div className="font-mono text-[10px] font-medium uppercase tracking-[0.14em] text-cobalt">
              DISTRIBUTION &amp; SOLUTION DRIFT · {activeDrift.baseline_name} →{" "}
              {activeDrift.target_name}
            </div>
            <h1 className="font-serif text-4xl font-normal tracking-[-0.02em] text-ink sm:text-5xl">
              Drift Monitor
            </h1>
          </div>

          <div
            className="flex flex-wrap items-center gap-6"
            role="group"
            aria-label="Drift domain comparison"
          >
            <button
              type="button"
              onClick={() => setDomain("opsd")}
              aria-pressed={domain === "opsd"}
              className={`relative pb-1.5 font-mono text-xs transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-cobalt ${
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
                className={`relative pb-1.5 font-mono text-xs transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-cobalt ${
                  domain === "opsd_cross_country"
                    ? "font-semibold text-ink"
                    : "font-normal text-graphite hover:text-ink"
                }`}
              >
                OPSD Cross-Country: DE_LU vs DK_1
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
              className={`relative pb-1.5 font-mono text-xs transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-cobalt ${
                domain === "cvrp"
                  ? "font-semibold text-ink"
                  : "font-normal text-graphite hover:text-ink"
              }`}
            >
              CVRPLIB: A-n32-k5 vs A-n60-k9
              {domain === "cvrp" && (
                <span
                  className="absolute inset-x-0 bottom-0 h-[2px] bg-cobalt"
                  aria-hidden="true"
                />
              )}
            </button>
          </div>
        </div>

        {/* Open Typographic Metric Band */}
        <div className="grid grid-cols-1 gap-y-6 border-t border-ink/15 pt-6 sm:grid-cols-3 sm:divide-x sm:divide-ink/15">
          <div className="sm:pr-6">
            <div className="flex items-center justify-between gap-2">
              <span className="font-mono text-[10px] font-medium uppercase tracking-[0.12em] text-graphite">
                Demand PSI
              </span>
              <StatusBadge status={activeDrift.status} />
            </div>
            <div
              className={`mt-2 font-serif text-5xl font-normal leading-none tracking-[-0.02em] tabular-nums ${
                dd.demand_psi >= 0.1 ? "text-ochre" : "text-forest"
              }`}
            >
              {dd.demand_psi.toFixed(4)}
            </div>
            <p className="mt-2 font-mono text-xs text-graphite">
              Threshold: 0.10 moderate · 0.25 high
            </p>
          </div>

          <div className="sm:px-6">
            <div className="font-mono text-[10px] font-medium uppercase tracking-[0.12em] text-graphite">
              Mean Demand Shift
            </div>
            <div className="mt-2 font-serif text-5xl font-normal leading-none tracking-[-0.02em] tabular-nums text-ink">
              {formatSigned(dd.mean_demand_delta_pct, 2, "%")}
            </div>
            <p className="mt-2 font-mono text-xs tabular-nums text-graphite">
              {formatNumber(dd.mean_demand_baseline, 1)} →{" "}
              {formatNumber(dd.mean_demand_target, 1)}{" "}
              {isOpsdDomain ? "MW" : "units"}
            </p>
          </div>

          <div className="sm:pl-6">
            <div className="font-mono text-[10px] font-medium uppercase tracking-[0.12em] text-graphite">
              Objective Cost Shift
            </div>
            <div className="mt-2 font-serif text-5xl font-normal leading-none tracking-[-0.02em] tabular-nums text-cobalt">
              {formatSigned(sd?.objective_delta_pct, 2, "%")}
            </div>
            <p className="mt-2 font-mono text-xs tabular-nums text-graphite">
              Method: {sd?.method ?? "ortools"}
            </p>
          </div>
        </div>

        {/* Full-Width Proportional PSI Ruler */}
        <div className="border-t border-ink/15 pt-5">
          <PsiScaleRuler psi={dd.demand_psi} />
        </div>
      </header>

      {/* Editorial Alert Strip (zero boxed cards) */}
      <section aria-label="Triggered drift alerts" className="space-y-3">
        <h2 className="font-mono text-[10px] font-medium uppercase tracking-[0.12em] text-graphite">
          Triggered Alerts ({activeDrift.alerts.length})
        </h2>
        <ul className="grid grid-cols-1 gap-x-8 gap-y-3 sm:grid-cols-2 lg:grid-cols-4">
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

      {/* Overlaid Distribution Histograms (Side-by-Side) */}
      <section
        aria-label="Distribution histograms"
        className="grid gap-8 lg:grid-cols-2"
      >
        {domain === "opsd" ? (
          <>
            <OverlaidDistributionChart
              title="Hourly Grid Load Distribution (MW)"
              baselineLabel="DE_LU Summer 2020"
              targetLabel="DE_LU Winter 2020"
              bins={opsdLoadBins}
            />
            <OverlaidDistributionChart
              title="Day-Ahead Price Distribution (EUR/MWh)"
              baselineLabel="DE_LU Summer 2020"
              targetLabel="DE_LU Winter 2020"
              bins={opsdPriceBins}
            />
          </>
        ) : domain === "opsd_cross_country" ? (
          <>
            <OverlaidDistributionChart
              title="Cross-Country Grid Load Distribution (MW)"
              baselineLabel="DE_LU Summer"
              targetLabel="DK_1 Summer"
              bins={crossCountryLoadBins}
            />
            <OverlaidDistributionChart
              title="Cross-Country Day-Ahead Price Distribution (EUR/MWh)"
              baselineLabel="DE_LU Summer"
              targetLabel="DK_1 Summer"
              bins={crossCountryPriceBins}
            />
          </>
        ) : (
          <>
            <OverlaidDistributionChart
              title="Customer Demand Distribution (Units)"
              baselineLabel="A-n32-k5"
              targetLabel="A-n60-k9"
              bins={cvrpDemandBins}
            />
            <OverlaidDistributionChart
              title="OR-Tools Truck Load Distribution (Max 100)"
              baselineLabel="A-n32-k5 (5 trucks)"
              targetLabel="A-n60-k9 (9 trucks)"
              bins={cvrpRouteLoadBins}
            />
          </>
        )}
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
              Side-by-side comparison of baseline and target input and solver
              metrics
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
                  Delta
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-ink/15 font-mono tabular-nums">
              {comparisonRows.map((row) => (
                <tr
                  key={`${row.group}-${row.metric}`}
                  className="transition-colors hover:bg-ink/[0.025]"
                >
                  <td className="whitespace-nowrap py-3.5 pr-4 text-[11px] uppercase text-graphite">
                    {row.group}
                  </td>
                  <th
                    scope="row"
                    className="whitespace-nowrap px-4 py-3.5 font-sans text-xs font-medium text-ink"
                  >
                    {row.metric}
                  </th>
                  <td className="whitespace-nowrap px-4 py-3.5 text-right text-graphite">
                    {row.baseline}
                  </td>
                  <td className="whitespace-nowrap px-4 py-3.5 text-right font-semibold text-ink">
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
