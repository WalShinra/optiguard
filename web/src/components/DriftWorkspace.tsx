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

type DriftDomainTab = "opsd" | "cvrp";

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
  tone?: "ink" | "pass" | "warn" | "fail" | "accent";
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
    <section className="flex flex-col border-t-2 border-rule-heavy pt-3">
      <div className="mb-2.5 space-y-1">
        <h3 className="font-mono text-xs font-semibold uppercase tracking-[0.08em] text-ink">
          {title}
        </h3>
        <div className="flex flex-wrap items-center gap-4 font-mono text-[11px]">
          <span className="inline-flex items-center gap-1.5 text-ink">
            <span
              className="h-2.5 w-2.5 border border-ink bg-ink/20"
              aria-hidden="true"
            />
            {baselineLabel}
          </span>
          <span className="inline-flex items-center gap-1.5 text-ink">
            <span
              className="h-2.5 w-2.5 border border-accent bg-accent/45"
              aria-hidden="true"
            />
            {targetLabel}
          </span>
        </div>
      </div>

      <div className="lab-graph-paper border border-rule p-2.5">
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
                  stroke="#E2E8F0"
                  strokeWidth={1}
                />
                <text
                  x={PAD_L - 8}
                  y={y + 3}
                  textAnchor="end"
                  className="fill-slate font-mono text-[10px]"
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
                  fill={isHovered ? "#F8FAFC" : "transparent"}
                />

                {/* Baseline distribution bar */}
                {bH > 0 && (
                  <rect
                    x={barX}
                    y={PAD_T + plotH - bH}
                    width={barW}
                    height={bH}
                    fill="#0F1115"
                    fillOpacity={isHovered ? 0.28 : 0.18}
                    stroke="#0F1115"
                    strokeWidth={1.4}
                  >
                    <title>
                      {baselineLabel}: {bin.baselinePct}% ({bin.baselineCount} pts)
                    </title>
                  </rect>
                )}

                {/* Target distribution overlaid bar (slightly inset horizontally for clarity) */}
                {tH > 0 && (
                  <rect
                    x={barX + 5}
                    y={PAD_T + plotH - tH}
                    width={Math.max(8, barW - 10)}
                    height={tH}
                    fill="#0052CC"
                    fillOpacity={isHovered ? 0.56 : 0.42}
                    stroke="#0052CC"
                    strokeWidth={1.5}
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
                    isHovered ? "fill-ink font-semibold" : "fill-slate"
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
            stroke="#0F1115"
            strokeWidth={1.2}
          />
        </svg>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-rule py-2 font-mono text-[11px] tabular-nums text-slate">
        {hoveredBin ? (
          <>
            <span>
              Bin start <strong className="text-ink">{hoveredBin.label}</strong>
            </span>
            <div className="flex items-center gap-4">
              <span>
                {baselineLabel}:{" "}
                <strong className="text-ink">
                  {hoveredBin.baselinePct.toFixed(1)}% ({hoveredBin.baselineCount})
                </strong>
              </span>
              <span>
                {targetLabel}:{" "}
                <strong className="text-accent">
                  {hoveredBin.targetPct.toFixed(1)}% ({hoveredBin.targetCount})
                </strong>
              </span>
            </div>
          </>
        ) : (
          <span>Hover any bin to inspect exact baseline and target frequencies.</span>
        )}
      </div>
    </section>
  );
}

/**
 * Exact proportional PSI gauge on a 0.00 to 1.00+ capped scale.
 * Threshold ticks (0.10 MOD at 10%, 0.25 HIGH at 25%) and labels share the exact same scale.
 */
function PsiScaleRuler({ psi }: { psi: number }) {
  const fillPct = computePsiGaugePct(psi, 1.0);
  const isCapped = psi > 1.0;
  const barColor =
    psi >= 0.25 ? "bg-fail" : psi >= 0.1 ? "bg-warn" : "bg-pass";
  const textColor =
    psi >= 0.25 ? "text-fail" : psi >= 0.1 ? "text-warn" : "text-pass";

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-baseline justify-between gap-2 font-mono text-xs tabular-nums">
        <span className="font-semibold uppercase tracking-[0.08em] text-slate">
          PSI Scale (0.00 to 1.00 capped)
        </span>
        <span className={`font-semibold ${textColor}`}>
          PSI = {psi.toFixed(4)}
          {isCapped ? " (exceeds 1.00 cap)" : ` (${fillPct.toFixed(1)}% of scale)`}
        </span>
      </div>

      {/* Track with proportional threshold lines */}
      <div className="relative pt-1">
        <div className="relative h-3.5 w-full border border-rule bg-surface">
          {/* Threshold zone tints */}
          <div
            className="absolute inset-y-0 left-0 bg-pass/[0.08]"
            style={{ width: "10%" }}
            aria-hidden="true"
          />
          <div
            className="absolute inset-y-0 bg-warn/[0.08]"
            style={{ left: "10%", width: "15%" }}
            aria-hidden="true"
          />

          {/* Actual PSI fill */}
          <div
            className={`lab-bar relative z-10 h-full ${barColor}`}
            style={{ width: `${fillPct}%` }}
            role="meter"
            aria-label="Population Stability Index"
            aria-valuemin={0}
            aria-valuemax={1}
            aria-valuenow={Math.min(1, Number(psi.toFixed(4)))}
            aria-valuetext={`PSI ${psi.toFixed(4)}`}
          />

          {/* Exact geometric threshold ticks at 10% and 25% */}
          <span
            className="pointer-events-none absolute -top-1 -bottom-1 z-20 w-[1.5px] bg-ink"
            style={{ left: "10%" }}
            title="0.10 Moderate drift threshold"
          />
          <span
            className="pointer-events-none absolute -top-1 -bottom-1 z-20 w-[1.5px] bg-ink"
            style={{ left: "25%" }}
            title="0.25 High drift threshold"
          />
        </div>

        {/* Scale labels anchored to exact proportional positions: 0%, 10%, 25%, 100% */}
        <div className="relative mt-2 h-5 font-mono text-[10px] tabular-nums text-slate">
          <span className="absolute left-0 top-0">0.00</span>
          <span
            className="absolute top-0 border-l border-rule pl-1 font-medium text-warn"
            style={{ left: "10%" }}
          >
            0.10 MOD
          </span>
          <span
            className="absolute top-0 border-l border-ink pl-1 font-semibold text-fail"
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

  const activeDrift: DriftReport =
    domain === "opsd" ? opsdReport.drift : cvrpReport.drift;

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
        metric: domain === "opsd" ? "Mean Grid Demand" : "Mean Node Demand",
        baseline: `${formatNumber(dd.mean_demand_baseline, 1)} ${domain === "opsd" ? "MW" : "units"}`,
        target: `${formatNumber(dd.mean_demand_target, 1)} ${domain === "opsd" ? "MW" : "units"}`,
        delta: formatSigned(dd.mean_demand_delta_pct, 2, "%"),
        tone: "ink",
      },
      {
        group: "Input",
        metric: domain === "opsd" ? "Peak Demand" : "Max Node Demand",
        baseline: `${formatNumber(dd.max_demand_baseline, 0)} ${domain === "opsd" ? "MW" : "units"}`,
        target: `${formatNumber(dd.max_demand_target, 0)} ${domain === "opsd" ? "MW" : "units"}`,
        delta: formatSigned(dd.max_demand_delta_pct, 2, "%"),
        tone: "ink",
      },
      {
        group: "Input",
        metric: "Missing Value Rate",
        baseline: `${(dd.missing_rate_baseline * 100).toFixed(2)}%`,
        target: `${(dd.missing_rate_target * 100).toFixed(2)}%`,
        delta: formatSigned(dd.missing_rate_delta * 100, 2, " pts"),
        tone: dd.missing_rate_target === 0 ? "pass" : "fail",
      },
    ];

    if (domain === "opsd") {
      rows.push(
        {
          group: "Input",
          metric: "Renewable Generation Share",
          baseline: `${dd.renewable_share_baseline?.toFixed(2) ?? "N/A"}%`,
          target: `${dd.renewable_share_target?.toFixed(2) ?? "N/A"}%`,
          delta: formatSigned(dd.renewable_share_delta_pct_pts, 2, " pts"),
          tone: "pass",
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
          metric:
            domain === "opsd"
              ? "OR-Tools Objective Cost"
              : "OR-Tools Total Distance",
          baseline:
            domain === "opsd"
              ? formatEur(sd.objective_baseline)
              : formatNumber(sd.objective_baseline),
          target:
            domain === "opsd"
              ? formatEur(sd.objective_target)
              : formatNumber(sd.objective_target),
          delta: formatSigned(sd.objective_delta_pct, 2, "%"),
          tone: "accent",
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
          metric:
            domain === "opsd"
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
          tone: "warn",
        });
      } else {
        const summerCycles = Number(
          opsdReport.instances.de_lu_summer_2020.solvers.ortools.metrics
            .battery_cycles ?? 0
        );
        const winterCycles = Number(
          opsdReport.instances.de_lu_winter_2020.solvers.ortools.metrics
            .battery_cycles ?? 0
        );
        rows.push({
          group: "Solver",
          metric: "Battery Cycles per Week",
          baseline: `${summerCycles.toFixed(2)} cyc`,
          target: `${winterCycles.toFixed(2)} cyc`,
          delta: formatSigned(winterCycles - summerCycles, 2, " cyc"),
          tone: "ink",
        });
      }
    }

    return rows;
  }, [domain, dd, sd, opsdReport]);

  const toneClass: Record<NonNullable<ComparisonRow["tone"]>, string> = {
    ink: "text-ink",
    pass: "text-pass",
    warn: "text-warn",
    fail: "text-fail",
    accent: "text-accent",
  };

  return (
    <div className="space-y-6">
      {/* Header + Domain Switcher + Open Typographic Band */}
      <header className="space-y-4 border-b-2 border-rule-heavy pb-5">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <h1 className="font-serif text-3xl font-medium tracking-tight text-ink">
              Drift Monitor
            </h1>
            <span className="font-mono text-xs text-slate">
              {activeDrift.baseline_name} vs {activeDrift.target_name}
            </span>
          </div>

          <div
            className="flex flex-wrap gap-1.5"
            role="group"
            aria-label="Drift domain comparison"
          >
            <button
              type="button"
              onClick={() => setDomain("opsd")}
              className="lab-control px-3 py-1.5 font-mono text-xs font-medium"
              data-active={domain === "opsd" ? "accent" : "false"}
              aria-pressed={domain === "opsd"}
            >
              OPSD: Summer vs Winter 2020
            </button>
            <button
              type="button"
              onClick={() => setDomain("cvrp")}
              className="lab-control px-3 py-1.5 font-mono text-xs font-medium"
              data-active={domain === "cvrp" ? "accent" : "false"}
              aria-pressed={domain === "cvrp"}
            >
              CVRPLIB: A-n32-k5 vs A-n60-k9
            </button>
          </div>
        </div>

        {/* Open Typographic Metric Band */}
        <div className="grid grid-cols-1 gap-y-4 border-t border-rule pt-4 sm:grid-cols-3 sm:divide-x sm:divide-rule">
          <div className="sm:pr-6">
            <div className="flex items-center justify-between gap-2">
              <span className="font-mono text-[10px] font-medium uppercase tracking-[0.1em] text-slate">
                Demand PSI
              </span>
              <StatusBadge status={activeDrift.status} />
            </div>
            <div
              className={`mt-1.5 font-mono text-[42px] font-semibold leading-none tracking-tight tabular-nums sm:text-[48px] ${
                dd.demand_psi >= 0.25
                  ? "text-fail"
                  : dd.demand_psi >= 0.1
                    ? "text-warn"
                    : "text-pass"
              }`}
            >
              {dd.demand_psi.toFixed(4)}
            </div>
            <p className="mt-1.5 font-mono text-xs text-slate">
              Threshold: 0.10 moderate / 0.25 high
            </p>
          </div>

          <div className="sm:px-6">
            <div className="font-mono text-[10px] font-medium uppercase tracking-[0.1em] text-slate">
              Mean Demand Shift
            </div>
            <div className="mt-1.5 font-mono text-[42px] font-semibold leading-none tracking-tight tabular-nums text-ink sm:text-[48px]">
              {formatSigned(dd.mean_demand_delta_pct, 2, "%")}
            </div>
            <p className="mt-1.5 font-mono text-xs text-slate tabular-nums">
              {formatNumber(dd.mean_demand_baseline, 1)} -&gt;{" "}
              {formatNumber(dd.mean_demand_target, 1)}{" "}
              {domain === "opsd" ? "MW" : "units"}
            </p>
          </div>

          <div className="sm:pl-6">
            <div className="font-mono text-[10px] font-medium uppercase tracking-[0.1em] text-slate">
              Objective Cost Shift
            </div>
            <div className="mt-1.5 font-mono text-[42px] font-semibold leading-none tracking-tight tabular-nums text-accent sm:text-[48px]">
              {formatSigned(sd?.objective_delta_pct, 2, "%")}
            </div>
            <p className="mt-1.5 font-mono text-xs text-slate tabular-nums">
              Method: {sd?.method ?? "ortools"}
            </p>
          </div>
        </div>

        {/* Full-Width Proportional PSI Ruler */}
        <div className="border-t border-rule pt-4">
          <PsiScaleRuler psi={dd.demand_psi} />
        </div>
      </header>

      {/* Adaptive Flex-Wrap Alerts (zero empty grid cells for 3 or 4 alerts) */}
      <section aria-label="Triggered drift alerts" className="space-y-2">
        <div className="flex items-baseline justify-between">
          <h2 className="font-mono text-[11px] font-semibold uppercase tracking-[0.1em] text-slate">
            Triggered Alerts ({activeDrift.alerts.length})
          </h2>
        </div>
        <ul className="flex flex-wrap gap-2">
          {activeDrift.alerts.map((alert) => (
            <li
              key={alert}
              className="min-w-[240px] flex-1 border border-rule border-l-2 border-l-warn bg-canvas px-3 py-2 font-mono text-xs text-ink"
            >
              {alert}
            </li>
          ))}
        </ul>
      </section>

      {/* Overlaid Distribution Histograms (Side-by-Side) */}
      <section
        aria-label="Distribution histograms"
        className="grid gap-6 lg:grid-cols-2"
      >
        {domain === "opsd" ? (
          <>
            <OverlaidDistributionChart
              title="Hourly Grid Load Distribution (MW)"
              baselineLabel="Summer 2020"
              targetLabel="Winter 2020"
              bins={opsdLoadBins}
            />
            <OverlaidDistributionChart
              title="Day-Ahead Price Distribution (EUR/MWh)"
              baselineLabel="Summer 2020"
              targetLabel="Winter 2020"
              bins={opsdPriceBins}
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

      {/* Side-by-Side Baseline vs Target Comparison Ledger */}
      <section
        aria-label="Baseline versus target metric ledger"
        className="border-t-2 border-rule-heavy pt-4"
      >
        <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="font-serif text-xl font-medium text-ink">
            Baseline vs Target Comparison
          </h2>
          <span className="font-mono text-xs text-slate">
            {activeDrift.baseline_name} -&gt; {activeDrift.target_name}
          </span>
        </div>

        <div
          tabIndex={0}
          role="region"
          aria-labelledby="drift-comparison-caption"
          className="lab-table-region border-y border-rule"
        >
          <table className="w-full border-collapse text-left text-xs">
            <caption id="drift-comparison-caption" className="sr-only">
              Side-by-side comparison of baseline and target input and solver metrics
            </caption>
            <thead>
              <tr className="border-b border-rule-heavy bg-surface font-mono text-[11px] uppercase tracking-wider text-slate">
                <th scope="col" className="px-3 py-2.5 font-semibold">Space</th>
                <th scope="col" className="px-3 py-2.5 font-semibold">Metric</th>
                <th scope="col" className="px-3 py-2.5 text-right font-semibold">
                  Baseline ({activeDrift.baseline_name})
                </th>
                <th scope="col" className="px-3 py-2.5 text-right font-semibold">
                  Target ({activeDrift.target_name})
                </th>
                <th scope="col" className="px-3 py-2.5 text-right font-semibold">
                  Delta
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-rule bg-canvas font-mono tabular-nums">
              {comparisonRows.map((row) => (
                <tr key={`${row.group}-${row.metric}`} className="hover:bg-surface">
                  <td className="whitespace-nowrap px-3 py-2.5 text-[11px] uppercase text-slate">
                    {row.group}
                  </td>
                  <th
                    scope="row"
                    className="whitespace-nowrap px-3 py-2.5 font-sans text-xs font-medium text-ink"
                  >
                    {row.metric}
                  </th>
                  <td className="whitespace-nowrap px-3 py-2.5 text-right text-slate">
                    {row.baseline}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2.5 text-right font-semibold text-ink">
                    {row.target}
                  </td>
                  <td
                    className={`whitespace-nowrap px-3 py-2.5 text-right font-semibold ${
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
