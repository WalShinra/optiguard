"use client";

import { useMemo, useState } from "react";
import type { CvrpReportData, DriftReport, OpsdReportData } from "@/lib/types";
import {
  buildAlignedHistogram,
  formatEur,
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

function DistributionChart({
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
  const maxPct = Math.max(
    10,
    ...bins.flatMap((b) => [b.baselinePct, b.targetPct])
  );
  const roundedMax = Math.ceil(maxPct / 10) * 10;

  const W = 720;
  const H = 250;
  const PAD_L = 44;
  const PAD_R = 16;
  const PAD_T = 22;
  const PAD_B = 42;
  const plotW = W - PAD_L - PAD_R;
  const plotH = H - PAD_T - PAD_B;
  const groupW = bins.length > 0 ? plotW / bins.length : plotW;
  const barW = Math.max(8, Math.min(24, groupW * 0.34));

  return (
    <div className="rounded-sm border border-rule bg-panel">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-rule px-4 py-2.5">
        <h3 className="font-mono text-xs font-semibold uppercase tracking-wider text-ink">
          {title}
        </h3>
        <div className="flex items-center gap-4 font-mono text-[11px]">
          <span className="inline-flex items-center gap-1.5 text-ink">
            <span className="h-2.5 w-2.5 bg-ink" aria-hidden="true" />
            {baselineLabel}
          </span>
          <span className="inline-flex items-center gap-1.5 text-ink">
            <span className="h-2.5 w-2.5 bg-signal" aria-hidden="true" />
            {targetLabel}
          </span>
        </div>
      </div>

      <div className="bg-chart p-3">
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
                  stroke="#E9E7E0"
                  strokeWidth={1}
                />
                <text
                  x={PAD_L - 8}
                  y={y + 3}
                  textAnchor="end"
                  className="fill-muted font-mono text-[10px]"
                >
                  {val}%
                </text>
              </g>
            );
          })}

          {bins.map((bin, idx) => {
            const cx = PAD_L + idx * groupW + groupW / 2;
            const bH = (bin.baselinePct / roundedMax) * plotH;
            const tH = (bin.targetPct / roundedMax) * plotH;
            return (
              <g key={idx}>
                <rect
                  x={cx - barW - 2}
                  y={PAD_T + plotH - bH}
                  width={barW}
                  height={bH}
                  fill="#18191B"
                >
                  <title>
                    {baselineLabel}: {bin.baselinePct}% ({bin.baselineCount} pts)
                  </title>
                </rect>
                <rect
                  x={cx + 2}
                  y={PAD_T + plotH - tH}
                  width={barW}
                  height={tH}
                  fill="#E05A1E"
                >
                  <title>
                    {targetLabel}: {bin.targetPct}% ({bin.targetCount} pts)
                  </title>
                </rect>
                <text
                  x={cx}
                  y={PAD_T + plotH + 16}
                  textAnchor="middle"
                  className="fill-muted font-mono text-[10px]"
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
            stroke="#CFCDC6"
            strokeWidth={1}
          />
        </svg>
      </div>
    </div>
  );
}

function PsiScaleMeter({ psi }: { psi: number }) {
  // Visual gauge capped at 1.0 (0.10 moderate, 0.25 high)
  const pct = Math.min(100, (psi / 1.0) * 100);
  const color =
    psi >= 0.25 ? "bg-fail" : psi >= 0.1 ? "bg-warn" : "bg-pass";
  return (
    <div className="mt-2 space-y-1">
      <div className="relative h-2 w-full overflow-hidden rounded-sm bg-canvas">
        <div
          className={`braun-bar h-full ${color}`}
          style={{ width: `${Math.max(4, pct)}%` }}
        />
        <span
          className="absolute top-0 bottom-0 w-px bg-ink/40"
          style={{ left: "10%" }}
          title="0.10 Moderate threshold"
        />
        <span
          className="absolute top-0 bottom-0 w-px bg-ink/70"
          style={{ left: "25%" }}
          title="0.25 High drift threshold"
        />
      </div>
      <div className="flex justify-between font-mono text-[10px] text-muted tabular-nums">
        <span>0.00</span>
        <span>0.10 MOD</span>
        <span>0.25 HIGH</span>
        <span>1.00+</span>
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
    const summerLoads = opsdReport.instances.de_lu_summer_2020.solvers.ortools.schedule.map(
      (r) => r.load_mw
    );
    const winterLoads = opsdReport.instances.de_lu_winter_2020.solvers.ortools.schedule.map(
      (r) => r.load_mw
    );
    return buildAlignedHistogram(summerLoads, winterLoads, 8, "");
  }, [opsdReport]);

  const opsdPriceBins = useMemo(() => {
    const summerPrices = opsdReport.instances.de_lu_summer_2020.solvers.ortools.schedule.map(
      (r) => r.price_eur_mwh
    );
    const winterPrices = opsdReport.instances.de_lu_winter_2020.solvers.ortools.schedule.map(
      (r) => r.price_eur_mwh
    );
    return buildAlignedHistogram(summerPrices, winterPrices, 8, "€");
  }, [opsdReport]);

  const cvrpDemandBins = useMemo(() => {
    const baseDemands = cvrpReport.instances["A-n32-k5"].nodes
      .filter((n) => n.node_id !== cvrpReport.instances["A-n32-k5"].depot_id)
      .map((n) => n.demand);
    const targetDemands = cvrpReport.instances["A-n60-k9"].nodes
      .filter((n) => n.node_id !== cvrpReport.instances["A-n60-k9"].depot_id)
      .map((n) => n.demand);
    return buildAlignedHistogram(baseDemands, targetDemands, 8, "");
  }, [cvrpReport]);

  const cvrpRouteLoadBins = useMemo(() => {
    const baseLoads = cvrpReport.instances["A-n32-k5"].solvers.ortools.routes.map(
      (r) => r.load
    );
    const targetLoads = cvrpReport.instances["A-n60-k9"].solvers.ortools.routes.map(
      (r) => r.load
    );
    return buildAlignedHistogram(baseLoads, targetLoads, 6, "");
  }, [cvrpReport]);

  const dd = activeDrift.data_drift;
  const sd = activeDrift.solution_drift;

  return (
    <div className="space-y-4">
      {/* Header + Domain Switcher */}
      <section className="rounded-sm border border-rule bg-panel p-4">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <p className="font-mono text-[11px] uppercase tracking-[0.12em] text-signal">
              03 Drift Monitor / Distribution and Solution Stability
            </p>
            <h1 className="text-xl font-semibold text-ink">
              Baseline vs Target Regime Shift
            </h1>
          </div>

          <div className="flex flex-wrap gap-2" role="group" aria-label="Drift domain">
            <button
              type="button"
              onClick={() => setDomain("opsd")}
              className="braun-switch inline-flex items-center gap-2 px-3 py-2 font-mono text-xs"
              data-active={domain === "opsd" ? "signal" : "false"}
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  domain === "opsd" ? "bg-white" : "bg-fail"
                }`}
                aria-hidden="true"
              />
              OPSD: Summer 2020 vs Winter 2020
            </button>
            <button
              type="button"
              onClick={() => setDomain("cvrp")}
              className="braun-switch inline-flex items-center gap-2 px-3 py-2 font-mono text-xs"
              data-active={domain === "cvrp" ? "signal" : "false"}
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  domain === "cvrp" ? "bg-white" : "bg-fail"
                }`}
                aria-hidden="true"
              />
              CVRPLIB: A-n32-k5 vs A-n60-k9
            </button>
          </div>
        </div>
      </section>

      {/* Dual Domain Summary Strip (always visible for direct comparison) */}
      <section className="grid gap-4 md:grid-cols-2">
        {[
          {
            key: "opsd" as const,
            title: "OPSD DE_LU Energy",
            pair: "de_lu_summer_2020 -> de_lu_winter_2020",
            report: opsdReport.drift,
          },
          {
            key: "cvrp" as const,
            title: "CVRPLIB Augerat Set A",
            pair: "A-n32-k5 -> A-n60-k9",
            report: cvrpReport.drift,
          },
        ].map((item) => {
          const selected = domain === item.key;
          return (
            <button
              key={item.key}
              type="button"
              onClick={() => setDomain(item.key)}
              className={`rounded-sm border p-4 text-left transition-colors ${
                selected
                  ? "border-ink bg-chart"
                  : "border-rule bg-panel hover:bg-chart"
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-xs font-semibold text-ink">
                  {item.title}
                </span>
                <StatusBadge status={item.report.status} />
              </div>
              <p className="mt-1 font-mono text-[11px] text-muted">{item.pair}</p>
              <div className="mt-3 grid grid-cols-3 gap-2 border-t border-rule pt-2.5 font-mono text-xs tabular-nums">
                <div>
                  <div className="text-[10px] uppercase text-muted">Demand PSI</div>
                  <div className="font-semibold text-ink">
                    {item.report.data_drift.demand_psi.toFixed(3)}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] uppercase text-muted">Mean Delta</div>
                  <div className="font-semibold text-ink">
                    {formatSigned(item.report.data_drift.mean_demand_delta_pct, 2, "%")}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] uppercase text-muted">Cost Shift</div>
                  <div className="font-semibold text-signal">
                    {formatSigned(
                      item.report.solution_drift?.objective_delta_pct,
                      2,
                      "%"
                    )}
                  </div>
                </div>
              </div>
            </button>
          );
        })}
      </section>

      {/* Active Comparison Alert Bar */}
      <section className="rounded-sm border border-rule bg-panel p-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-rule pb-2.5">
          <div className="flex items-center gap-3">
            <StatusBadge status={activeDrift.status} size="md" />
            <h2 className="font-mono text-sm font-semibold text-ink">
              {activeDrift.baseline_name} vs {activeDrift.target_name}
            </h2>
          </div>
          <span className="font-mono text-xs text-muted">
            Method: {sd?.method ?? "ortools"}
          </span>
        </div>

        <ul className="mt-3 grid gap-2 md:grid-cols-2">
          {activeDrift.alerts.map((alert) => (
            <li
              key={alert}
              className="flex items-start gap-2 rounded-sm border border-rule bg-chart px-3 py-2 font-mono text-xs text-ink"
            >
              <span
                className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-warn"
                aria-hidden="true"
              />
              <span>{alert}</span>
            </li>
          ))}
        </ul>
      </section>

      {/* Data Drift & Solution Drift Metric Cards */}
      <div className="grid gap-4 lg:grid-cols-2">
        {/* Data Drift Panel */}
        <section className="rounded-sm border border-rule bg-panel p-4">
          <div className="mb-3 flex items-center justify-between border-b border-rule pb-2">
            <h2 className="font-mono text-xs font-semibold uppercase tracking-wider text-ink">
              Data Drift Metrics
            </h2>
            <span className="font-mono text-[11px] text-muted">Input Space</span>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="rounded-sm border border-rule bg-chart p-3">
              <div className="font-mono text-[10px] uppercase text-muted">
                Demand PSI Score
              </div>
              <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-fail">
                {dd.demand_psi.toFixed(4)}
              </div>
              <PsiScaleMeter psi={dd.demand_psi} />
            </div>

            <div className="rounded-sm border border-rule bg-chart p-3 font-mono tabular-nums">
              <div className="text-[10px] uppercase text-muted">
                Mean Demand Delta
              </div>
              <div className="mt-1 text-xl font-semibold text-ink">
                {formatSigned(dd.mean_demand_delta_pct, 2, "%")}
              </div>
              <div className="mt-1 text-[11px] text-muted">
                {formatNumber(dd.mean_demand_baseline, 1)} -&gt;{" "}
                {formatNumber(dd.mean_demand_target, 1)}{" "}
                {domain === "opsd" ? "MW" : "units"}
              </div>
            </div>

            <div className="rounded-sm border border-rule bg-chart p-3 font-mono tabular-nums">
              <div className="text-[10px] uppercase text-muted">
                Peak / Max Demand
              </div>
              <div className="mt-1 text-lg font-semibold text-ink">
                {formatSigned(dd.max_demand_delta_pct, 2, "%")}
              </div>
              <div className="mt-1 text-[11px] text-muted">
                {formatNumber(dd.max_demand_baseline, 0)} -&gt;{" "}
                {formatNumber(dd.max_demand_target, 0)}
              </div>
            </div>

            <div className="rounded-sm border border-rule bg-chart p-3 font-mono tabular-nums">
              <div className="text-[10px] uppercase text-muted">
                Missing Value Rate
              </div>
              <div className="mt-1 text-lg font-semibold text-pass">
                {(dd.missing_rate_target * 100).toFixed(2)}%
              </div>
              <div className="mt-1 text-[11px] text-muted">
                Delta: {formatSigned(dd.missing_rate_delta * 100, 2, " pts")}
              </div>
            </div>

            {domain === "opsd" && (
              <>
                <div className="rounded-sm border border-rule bg-chart p-3 font-mono tabular-nums">
                  <div className="text-[10px] uppercase text-muted">
                    Renewable Share Shift
                  </div>
                  <div className="mt-1 text-lg font-semibold text-pass">
                    {formatSigned(dd.renewable_share_delta_pct_pts, 2, " pts")}
                  </div>
                  <div className="mt-1 text-[11px] text-muted">
                    {dd.renewable_share_baseline?.toFixed(2)}% -&gt;{" "}
                    {dd.renewable_share_target?.toFixed(2)}%
                  </div>
                </div>

                <div className="rounded-sm border border-rule bg-chart p-3 font-mono tabular-nums">
                  <div className="text-[10px] uppercase text-muted">
                    Mean Day-Ahead Price
                  </div>
                  <div className="mt-1 text-lg font-semibold text-ink">
                    {formatSigned(dd.mean_price_delta_pct, 2, "%")}
                  </div>
                  <div className="mt-1 text-[11px] text-muted">
                    €{dd.mean_price_baseline?.toFixed(2)} -&gt; €
                    {dd.mean_price_target?.toFixed(2)} / MWh
                  </div>
                </div>
              </>
            )}
          </div>
        </section>

        {/* Solution Drift Panel */}
        <section className="rounded-sm border border-rule bg-panel p-4">
          <div className="mb-3 flex items-center justify-between border-b border-rule pb-2">
            <h2 className="font-mono text-xs font-semibold uppercase tracking-wider text-ink">
              Solution Drift Metrics
            </h2>
            <span className="font-mono text-[11px] text-muted">
              Solver Space ({sd?.method ?? "ortools"})
            </span>
          </div>

          {sd && (
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="rounded-sm border border-rule bg-chart p-3 font-mono tabular-nums">
                <div className="text-[10px] uppercase text-muted">
                  Objective Cost Shift
                </div>
                <div className="mt-1 text-xl font-semibold text-signal">
                  {formatSigned(sd.objective_delta_pct, 2, "%")}
                </div>
                <div className="mt-1 text-[11px] text-muted">
                  {domain === "opsd"
                    ? `${formatEur(sd.objective_baseline)} -> ${formatEur(sd.objective_target)}`
                    : `${formatNumber(sd.objective_baseline)} -> ${formatNumber(sd.objective_target)}`}
                </div>
              </div>

              <div className="rounded-sm border border-rule bg-chart p-3 font-mono tabular-nums">
                <div className="text-[10px] uppercase text-muted">
                  Solver Runtime Shift
                </div>
                <div className="mt-1 text-xl font-semibold text-ink">
                  {formatSigned(sd.solve_time_delta_pct, 2, "%")}
                </div>
                <div className="mt-1 text-[11px] text-muted">
                  {formatNumber(sd.solve_time_ms_baseline, 1)} ms -&gt;{" "}
                  {formatNumber(sd.solve_time_ms_target, 1)} ms
                </div>
              </div>

              <div className="rounded-sm border border-rule bg-chart p-3 font-mono tabular-nums">
                <div className="text-[10px] uppercase text-muted">
                  {domain === "opsd"
                    ? "Thermal Fleet Utilization"
                    : "Truck Capacity Utilization"}
                </div>
                <div className="mt-1 text-lg font-semibold text-ink">
                  {formatSigned(sd.utilization_delta_pct_pts, 2, " pts")}
                </div>
                <div className="mt-1 text-[11px] text-muted">
                  {sd.utilization_baseline_pct?.toFixed(2)}% -&gt;{" "}
                  {sd.utilization_target_pct?.toFixed(2)}%
                </div>
              </div>

              <div className="rounded-sm border border-rule bg-chart p-3 font-mono tabular-nums">
                <div className="text-[10px] uppercase text-muted">
                  {domain === "opsd" ? "Battery Cycles Shift" : "Gap to BKS Shift"}
                </div>
                {domain === "cvrp" ? (
                  <>
                    <div className="mt-1 text-lg font-semibold text-warn">
                      {formatSigned(sd.gap_to_bks_delta_pct_pts, 3, " pts")}
                    </div>
                    <div className="mt-1 text-[11px] text-muted">
                      {sd.gap_to_bks_baseline_pct?.toFixed(2)}% -&gt;{" "}
                      {sd.gap_to_bks_target_pct?.toFixed(3)}%
                    </div>
                  </>
                ) : (
                  <>
                    <div className="mt-1 text-lg font-semibold text-ink">
                      {(
                        Number(
                          opsdReport.instances.de_lu_winter_2020.solvers.ortools.metrics
                            .battery_cycles ?? 0
                        ) -
                        Number(
                          opsdReport.instances.de_lu_summer_2020.solvers.ortools.metrics
                            .battery_cycles ?? 0
                        )
                      ).toFixed(2)}{" "}
                      cyc
                    </div>
                    <div className="mt-1 text-[11px] text-muted">
                      {opsdReport.instances.de_lu_summer_2020.solvers.ortools.metrics.battery_cycles}{" "}
                      -&gt;{" "}
                      {opsdReport.instances.de_lu_winter_2020.solvers.ortools.metrics.battery_cycles}{" "}
                      cycles/wk
                    </div>
                  </>
                )}
              </div>
            </div>
          )}
        </section>
      </div>

      {/* Distribution Comparison Charts */}
      <section className="grid gap-4 lg:grid-cols-2">
        {domain === "opsd" ? (
          <>
            <DistributionChart
              title="Hourly Grid Load Distribution (MW)"
              baselineLabel="Summer 2020"
              targetLabel="Winter 2020"
              bins={opsdLoadBins}
            />
            <DistributionChart
              title="Day-Ahead Price Distribution (EUR/MWh)"
              baselineLabel="Summer 2020"
              targetLabel="Winter 2020"
              bins={opsdPriceBins}
            />
          </>
        ) : (
          <>
            <DistributionChart
              title="Customer Demand Distribution (Units)"
              baselineLabel="A-n32-k5"
              targetLabel="A-n60-k9"
              bins={cvrpDemandBins}
            />
            <DistributionChart
              title="OR-Tools Truck Load Distribution (Max 100)"
              baselineLabel="A-n32-k5 (5 trucks)"
              targetLabel="A-n60-k9 (9 trucks)"
              bins={cvrpRouteLoadBins}
            />
          </>
        )}
      </section>
    </div>
  );
}
