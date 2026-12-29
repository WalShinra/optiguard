"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type {
  EnergyHourSchedule,
  OpsdInstanceKey,
  OpsdReportData,
} from "@/lib/types";
import {
  computeEnergyPeakSummary,
  formatEur,
  formatNumber,
} from "@/lib/metrics";
import { StatusBadge } from "./StatusBadge";

const DATASET_OPTIONS: { key: OpsdInstanceKey; label: string; tag: string }[] = [
  { key: "de_lu_summer_2020", label: "Summer 2020", tag: "Jun 08-14" },
  { key: "de_lu_winter_2020", label: "Winter 2020", tag: "Jan 13-19" },
  { key: "de_lu_raw_issues", label: "Raw Issues", tag: "Mar 23-29" },
];

interface HourlyPoint {
  index: number;
  timestamp: string;
  load_mw: number | null;
  solar_mw: number | null;
  wind_mw: number | null;
  net_load_mw: number | null;
  price_eur_mwh: number | null;
  greedy: EnergyHourSchedule | null;
  ortools: EnergyHourSchedule | null;
}

interface EnergyWorkspaceProps {
  report: OpsdReportData;
}

function formatShortTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const months = [
    "Jan",
    "Feb",
    "Mar",
    "Apr",
    "May",
    "Jun",
    "Jul",
    "Aug",
    "Sep",
    "Oct",
    "Nov",
    "Dec",
  ];
  const m = months[date.getUTCMonth()];
  const d = String(date.getUTCDate()).padStart(2, "0");
  const hh = String(date.getUTCHours()).padStart(2, "0");
  return `${m} ${d} ${hh}:00 UTC`;
}

function formatPriceEur(price: number): string {
  return price < 0
    ? `-€${Math.abs(price).toFixed(2)}`
    : `€${price.toFixed(2)}`;
}

function buildSegmentedPath(
  values: (number | null)[],
  xForIndex: (i: number) => number,
  yForValue: (v: number) => number
): string {
  let d = "";
  let inSegment = false;
  for (let i = 0; i < values.length; i += 1) {
    const val = values[i];
    if (val === null || Number.isNaN(val)) {
      inSegment = false;
      continue;
    }
    const x = xForIndex(i).toFixed(1);
    const y = yForValue(val).toFixed(1);
    d += inSegment ? ` L${x},${y}` : ` M${x},${y}`;
    inSegment = true;
  }
  return d.trim();
}

export function EnergyWorkspace({ report }: EnergyWorkspaceProps) {
  const [datasetKey, setDatasetKey] =
    useState<OpsdInstanceKey>("de_lu_summer_2020");
  const [hourIndex, setHourIndex] = useState<number>(36);
  const [showSolar, setShowSolar] = useState(true);
  const [showWind, setShowWind] = useState(true);
  const [showNetLoad, setShowNetLoad] = useState(true);
  const [expandNegativeSamples, setExpandNegativeSamples] = useState(false);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const draggingRef = useRef(false);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const paramDataset = params.get("dataset") as OpsdInstanceKey | null;
    if (
      paramDataset &&
      DATASET_OPTIONS.some((opt) => opt.key === paramDataset)
    ) {
      setDatasetKey(paramDataset);
      if (paramDataset === "de_lu_raw_issues") {
        setHourIndex(146);
      }
    }
  }, []);

  const instance = report.instances[datasetKey];
  const isBlocked = instance.audit.status === "FAIL";
  const greedyRes = instance.solvers.greedy;
  const ortoolsRes = instance.solvers.ortools;
  const greedyBlocked = greedyRes.status === "BLOCKED" || isBlocked;
  const ortoolsBlocked = ortoolsRes.status === "BLOCKED" || isBlocked;

  const hourlySeries: HourlyPoint[] = useMemo(() => {
    if (ortoolsRes.schedule.length > 0 && greedyRes.schedule.length > 0) {
      return ortoolsRes.schedule.map((orRow, idx) => {
        const grRow = greedyRes.schedule[idx] ?? null;
        return {
          index: idx,
          timestamp: orRow.timestamp,
          load_mw: orRow.load_mw,
          solar_mw: orRow.solar_mw,
          wind_mw: orRow.wind_mw,
          net_load_mw: orRow.net_load_mw,
          price_eur_mwh: orRow.price_eur_mwh,
          greedy: grRow,
          ortools: orRow,
        };
      });
    }
    const raw = instance.raw_records ?? [];
    return raw.map((rec, idx) => {
      const net =
        rec.load_mw !== null && rec.solar_mw !== null && rec.wind_mw !== null
          ? Math.round((rec.load_mw - rec.solar_mw - rec.wind_mw) * 100) / 100
          : null;
      return {
        index: idx,
        timestamp: rec.timestamp,
        load_mw: rec.load_mw,
        solar_mw: rec.solar_mw,
        wind_mw: rec.wind_mw,
        net_load_mw: net,
        price_eur_mwh: rec.price_eur_mwh,
        greedy: null,
        ortools: null,
      };
    });
  }, [instance, greedyRes.schedule, ortoolsRes.schedule]);

  const maxIndex = Math.max(0, hourlySeries.length - 1);
  const safeHourIndex = Math.min(hourIndex, maxIndex);
  const currentHour = hourlySeries[safeHourIndex] ?? null;

  const peakSummary = useMemo(
    () => computeEnergyPeakSummary(greedyRes.schedule, ortoolsRes.schedule),
    [greedyRes.schedule, ortoolsRes.schedule]
  );

  const allNegativePriceLabels = useMemo(() => {
    return hourlySeries
      .filter((p) => p.price_eur_mwh !== null && p.price_eur_mwh < 0)
      .map(
        (p) =>
          `${p.timestamp} (${(p.price_eur_mwh as number).toFixed(2)} EUR/MWh)`
      );
  }, [hourlySeries]);

  const SVG_W = 860;
  const SVG_H = 448;
  const PAD_L = 56;
  const PAD_R = 18;
  const PLOT_W = SVG_W - PAD_L - PAD_R;

  const TOP_Y0 = 22;
  const TOP_H = 228;
  const BOT_Y0 = 290;
  const BOT_H = 122;

  const maxPowerMw = useMemo(() => {
    const loads = hourlySeries
      .map((p) => p.load_mw ?? 0)
      .filter((v) => Number.isFinite(v));
    const maxVal = Math.max(70000, ...loads);
    return Math.ceil(maxVal / 10000) * 10000;
  }, [hourlySeries]);

  const priceDomain = useMemo(() => {
    const prices = hourlySeries
      .map((p) => p.price_eur_mwh)
      .filter((v): v is number => v !== null && Number.isFinite(v));
    if (prices.length === 0) return { min: -20, max: 60 };
    const minP = Math.min(0, Math.floor(Math.min(...prices) / 10) * 10);
    const maxP = Math.max(40, Math.ceil(Math.max(...prices) / 10) * 10);
    return { min: minP, max: maxP };
  }, [hourlySeries]);

  const xForIndex = (i: number) =>
    PAD_L + (maxIndex > 0 ? (i / maxIndex) * PLOT_W : 0);
  const yForPower = (mw: number) =>
    TOP_Y0 + TOP_H - (Math.max(0, mw) / maxPowerMw) * TOP_H;
  const yForPrice = (eur: number) =>
    BOT_Y0 +
    BOT_H -
    ((eur - priceDomain.min) / (priceDomain.max - priceDomain.min || 1)) * BOT_H;

  const zeroPriceY = yForPrice(0);

  const loadPath = useMemo(
    () =>
      buildSegmentedPath(
        hourlySeries.map((p) => p.load_mw),
        xForIndex,
        yForPower
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [hourlySeries, maxPowerMw]
  );
  const solarPath = useMemo(
    () =>
      buildSegmentedPath(
        hourlySeries.map((p) => p.solar_mw),
        xForIndex,
        yForPower
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [hourlySeries, maxPowerMw]
  );
  const windPath = useMemo(
    () =>
      buildSegmentedPath(
        hourlySeries.map((p) => p.wind_mw),
        xForIndex,
        yForPower
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [hourlySeries, maxPowerMw]
  );
  const netLoadPath = useMemo(
    () =>
      buildSegmentedPath(
        hourlySeries.map((p) => p.net_load_mw),
        xForIndex,
        yForPower
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [hourlySeries, maxPowerMw]
  );
  const pricePath = useMemo(
    () =>
      buildSegmentedPath(
        hourlySeries.map((p) => p.price_eur_mwh),
        xForIndex,
        yForPrice
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [hourlySeries, priceDomain]
  );

  const negativePriceIndices = useMemo(
    () =>
      hourlySeries
        .filter((p) => p.price_eur_mwh !== null && p.price_eur_mwh < 0)
        .map((p) => p.index),
    [hourlySeries]
  );
  const missingPriceIndices = useMemo(
    () =>
      hourlySeries
        .filter((p) => p.price_eur_mwh === null)
        .map((p) => p.index),
    [hourlySeries]
  );

  const slotWidth = maxIndex > 0 ? PLOT_W / maxIndex : 4;

  function updateHourFromPointer(clientX: number) {
    const svg = svgRef.current;
    if (!svg || maxIndex === 0) return;
    const rect = svg.getBoundingClientRect();
    const svgX = ((clientX - rect.left) / rect.width) * SVG_W;
    const clamped = Math.max(PAD_L, Math.min(PAD_L + PLOT_W, svgX));
    const idx = Math.round(((clamped - PAD_L) / PLOT_W) * maxIndex);
    setHourIndex(idx);
  }

  function handleDatasetSwitch(next: OpsdInstanceKey) {
    setDatasetKey(next);
    setExpandNegativeSamples(false);
    if (next === "de_lu_raw_issues") {
      setHourIndex(146);
    } else {
      setHourIndex(36);
    }
  }

  const sliderProgressPct =
    maxIndex > 0 ? `${((safeHourIndex / maxIndex) * 100).toFixed(2)}%` : "0%";

  const batteryCap = instance.system.battery_capacity_mwh;
  const ortoolsSoc = currentHour?.ortools?.battery_soc_mwh ?? null;
  const greedySoc = currentHour?.greedy?.battery_soc_mwh ?? null;
  const ortoolsSocPct =
    ortoolsSoc !== null && batteryCap > 0
      ? Math.min(100, (100 * ortoolsSoc) / batteryCap)
      : 0;
  const greedySocPct =
    greedySoc !== null && batteryCap > 0
      ? Math.min(100, (100 * greedySoc) / batteryCap)
      : 0;

  const minRawPrice =
    typeof instance.audit.summary.min_price_eur_mwh === "number"
      ? formatPriceEur(instance.audit.summary.min_price_eur_mwh)
      : "N/A";

  return (
    <div className="space-y-5">
      {/* Header + Dataset Selector + Open Typographic Band */}
      <header className="space-y-4 border-b-2 border-rule-heavy pb-4">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <h1 className="font-serif text-3xl font-medium tracking-tight text-ink">
              Energy OPSD
            </h1>
            <span className="font-mono text-xs text-slate">
              Bidding Zone DE_LU / 168h Economic Dispatch
            </span>
          </div>

          <div
            className="flex flex-wrap gap-1"
            role="group"
            aria-label="OPSD dataset"
          >
            {DATASET_OPTIONS.map((opt) => {
              const active = opt.key === datasetKey;
              const status = report.instances[opt.key].audit.status;
              return (
                <button
                  key={opt.key}
                  type="button"
                  onClick={() => handleDatasetSwitch(opt.key)}
                  className="lab-control inline-flex items-center gap-2 px-3 py-1.5 font-mono text-xs font-medium"
                  data-active={
                    active && opt.key !== "de_lu_raw_issues"
                      ? "accent"
                      : active
                        ? "true"
                        : "false"
                  }
                  aria-pressed={active}
                >
                  <span>{opt.label}</span>
                  <span className="text-[10px] opacity-75">{opt.tag}</span>
                  {status === "FAIL" && !active && (
                    <span className="font-semibold text-fail">FAIL</span>
                  )}
                </button>
              );
            })}
          </div>
        </div>

        {/* Open Typographic Metric Band (no boxed cards, instant exact figures) */}
        <div className="grid grid-cols-1 gap-y-4 border-t border-rule pt-4 sm:grid-cols-2 lg:grid-cols-4 lg:divide-x lg:divide-rule">
          <div className="lg:pr-6">
            <div className="flex items-center justify-between gap-2">
              <span className="font-mono text-[10px] font-medium uppercase tracking-[0.1em] text-slate">
                OR-Tools LP Cost
              </span>
              <StatusBadge status={ortoolsRes.status} />
            </div>
            <div
              className={`mt-1.5 font-mono text-3xl font-semibold leading-none tracking-tight tabular-nums xl:text-4xl ${
                ortoolsBlocked ? "text-fail" : "text-accent"
              }`}
            >
              {formatEur(ortoolsRes.objective_value)}
            </div>
            <div className="mt-1.5 font-mono text-xs text-slate tabular-nums">
              {ortoolsBlocked
                ? "Solver skipped (gate failed)"
                : `LP optimal / ${ortoolsRes.solve_time_ms.toFixed(1)} ms`}
            </div>
          </div>

          <div className="lg:px-6">
            <div className="font-mono text-[10px] font-medium uppercase tracking-[0.1em] text-slate">
              Weekly Savings
            </div>
            <div
              className={`mt-1.5 font-mono text-3xl font-semibold leading-none tracking-tight tabular-nums xl:text-4xl ${
                isBlocked ? "text-fail" : "text-pass"
              }`}
            >
              {formatEur(instance.comparison.savings_eur)}
            </div>
            <div className="mt-1.5 font-mono text-xs text-slate tabular-nums">
              {instance.comparison.savings_pct !== null
                ? `${instance.comparison.savings_pct.toFixed(3)}% vs greedy`
                : "Solver skipped (gate failed)"}
            </div>
          </div>

          <div className="lg:px-6">
            <div className="font-mono text-[10px] font-medium uppercase tracking-[0.1em] text-slate">
              Greedy Dispatch Cost
            </div>
            <div
              className={`mt-1.5 font-mono text-3xl font-semibold leading-none tracking-tight tabular-nums xl:text-4xl ${
                greedyBlocked ? "text-fail" : "text-ink"
              }`}
            >
              {formatEur(greedyRes.objective_value)}
            </div>
            <div className="mt-1.5 font-mono text-xs text-slate tabular-nums">
              {greedyBlocked
                ? "Solver skipped (gate failed)"
                : `No lookahead / ${greedyRes.solve_time_ms.toFixed(2)} ms`}
            </div>
          </div>

          <div className="lg:pl-6">
            <div className="font-mono text-[10px] font-medium uppercase tracking-[0.1em] text-slate">
              Thermal Peak Shaving
            </div>
            <div
              className={`mt-1.5 font-mono text-3xl font-semibold leading-none tracking-tight tabular-nums xl:text-4xl ${
                isBlocked ? "text-fail" : "text-ink"
              }`}
            >
              {peakSummary ? `${formatNumber(peakSummary.peakShavingMw)} MW` : "BLOCKED"}
            </div>
            <div className="mt-1.5 font-mono text-xs text-slate tabular-nums">
              {peakSummary
                ? `${peakSummary.peakShavingPct.toFixed(2)}% off ${formatNumber(peakSummary.greedyPeakThermalMw)} MW peak`
                : `Min price: ${minRawPrice} / MWh`}
            </div>
          </div>
        </div>
      </header>

      {/* Data Gate Failure Ledger (shown directly on Raw Issues) */}
      {isBlocked && (
        <section
          aria-label="Data Gate failure report"
          className="border-y border-rule border-t-2 border-t-fail py-3.5"
        >
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2.5">
              <StatusBadge status="FAIL" size="md" />
              <h2 className="text-sm font-semibold text-ink">
                Pre-Solve Data Gate blocked execution on{" "}
                <code className="font-mono text-xs">de_lu_raw_issues.json</code>
              </h2>
            </div>
            <span className="font-mono text-xs font-semibold text-fail tabular-nums">
              {instance.audit.error_count} ERROR / {instance.audit.warning_count} WARNING
            </span>
          </div>

          <div className="grid gap-4 md:grid-cols-2 md:divide-x md:divide-rule">
            {instance.audit.findings.map((finding, idx) => {
              const hiddenCount = Math.max(
                0,
                finding.count - finding.samples.length
              );
              const isNegativeFinding = finding.code === "OPSD_NEGATIVE_PRICE";
              const displayedSamples =
                isNegativeFinding &&
                expandNegativeSamples &&
                allNegativePriceLabels.length >= finding.count
                  ? allNegativePriceLabels
                  : finding.samples;

              return (
                <div
                  key={finding.code}
                  className={idx === 1 ? "md:pl-4" : ""}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-xs font-semibold text-ink">
                      {finding.code}
                    </span>
                    <StatusBadge status={finding.severity} />
                  </div>
                  <p className="mt-1 text-xs text-slate">{finding.message}</p>
                  {displayedSamples.length > 0 && (
                    <div className="mt-2 flex flex-wrap items-center gap-1.5">
                      {displayedSamples.map((sample) => (
                        <span
                          key={sample}
                          className="border border-rule bg-surface px-1.5 py-0.5 font-mono text-[10px] text-ink tabular-nums"
                        >
                          {sample}
                        </span>
                      ))}
                      {hiddenCount > 0 && !expandNegativeSamples && (
                        <button
                          type="button"
                          onClick={() => setExpandNegativeSamples(true)}
                          className="border border-warn bg-warn/[0.08] px-1.5 py-0.5 font-mono text-[10px] font-semibold text-warn hover:bg-warn/[0.15]"
                        >
                          +{hiddenCount} more
                        </button>
                      )}
                      {isNegativeFinding && expandNegativeSamples && hiddenCount > 0 && (
                        <button
                          type="button"
                          onClick={() => setExpandNegativeSamples(false)}
                          className="border border-rule bg-canvas px-1.5 py-0.5 font-mono text-[10px] font-medium text-slate hover:text-ink"
                        >
                          Show 5
                        </button>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Canvas-First Asymmetric Split: 2/3 Interactive 168h Curve + 1/3 Telemetry & Vertical SoC Gauge */}
      <div className="grid gap-6 lg:grid-cols-12">
        {/* Left 2/3: Interactive 168h Dual-Band SVG Chart */}
        <section className="flex flex-col lg:col-span-8">
          <div className="flex flex-wrap items-center justify-between gap-2 border-y border-rule py-2">
            <div className="flex flex-wrap items-center gap-3 font-mono text-[11px]">
              <span className="inline-flex items-center gap-1.5 font-semibold text-ink">
                <span className="h-0.5 w-3.5 bg-ink" aria-hidden="true" />
                Load (MW)
              </span>
              <button
                type="button"
                onClick={() => setShowNetLoad((v) => !v)}
                className={`inline-flex items-center gap-1.5 ${
                  showNetLoad ? "font-medium text-ink" : "text-slate line-through"
                }`}
                aria-pressed={showNetLoad}
              >
                <span className="h-0.5 w-3.5 bg-accent" aria-hidden="true" />
                Net Load
              </button>
              <button
                type="button"
                onClick={() => setShowWind((v) => !v)}
                className={`inline-flex items-center gap-1.5 ${
                  showWind ? "font-medium text-ink" : "text-slate line-through"
                }`}
                aria-pressed={showWind}
              >
                <span className="h-0.5 w-3.5 bg-pass" aria-hidden="true" />
                Wind
              </button>
              <button
                type="button"
                onClick={() => setShowSolar((v) => !v)}
                className={`inline-flex items-center gap-1.5 ${
                  showSolar ? "font-medium text-ink" : "text-slate line-through"
                }`}
                aria-pressed={showSolar}
              >
                <span className="h-0.5 w-3.5 bg-warn" aria-hidden="true" />
                Solar
              </button>
            </div>
            <div className="font-mono text-[11px] text-slate tabular-nums">
              {instance.metadata.start_timestamp.slice(0, 10)} to{" "}
              {instance.metadata.end_timestamp.slice(0, 10)} (hover or drag to scrub)
            </div>
          </div>

          <div className="lab-graph-paper border-b border-rule p-2 sm:p-3">
            <svg
              ref={svgRef}
              viewBox={`0 0 ${SVG_W} ${SVG_H}`}
              role="img"
              aria-label={`168-hour load, renewable generation, and day-ahead electricity price for ${datasetKey}`}
              className="h-auto w-full cursor-crosshair select-none touch-none"
              onPointerDown={(e) => {
                draggingRef.current = true;
                updateHourFromPointer(e.clientX);
              }}
              onPointerMove={(e) => {
                if (e.pointerType === "mouse" || draggingRef.current) {
                  updateHourFromPointer(e.clientX);
                }
              }}
              onPointerUp={() => {
                draggingRef.current = false;
              }}
              onPointerLeave={() => {
                draggingRef.current = false;
              }}
            >
              {/* Day vertical gridlines */}
              {Array.from({ length: 8 }, (_, day) => {
                const idx = Math.min(maxIndex, day * 24);
                const x = xForIndex(idx);
                return (
                  <g key={day}>
                    <line
                      x1={x}
                      y1={TOP_Y0}
                      x2={x}
                      y2={TOP_Y0 + TOP_H}
                      stroke="#E2E8F0"
                      strokeWidth={1}
                    />
                    <line
                      x1={x}
                      y1={BOT_Y0}
                      x2={x}
                      y2={BOT_Y0 + BOT_H}
                      stroke="#E2E8F0"
                      strokeWidth={1}
                    />
                    {day < 7 && (
                      <text
                        x={x + 4}
                        y={BOT_Y0 + BOT_H + 18}
                        className="fill-slate font-mono text-[10px]"
                      >
                        D{day + 1} ({day * 24}h)
                      </text>
                    )}
                  </g>
                );
              })}

              {/* Power horizontal gridlines */}
              {[0, 0.25, 0.5, 0.75, 1].map((frac) => {
                const val = Math.round(maxPowerMw * frac);
                const y = yForPower(val);
                return (
                  <g key={frac}>
                    <line
                      x1={PAD_L}
                      y1={y}
                      x2={PAD_L + PLOT_W}
                      y2={y}
                      stroke="#F1F5F9"
                      strokeWidth={1}
                    />
                    <text
                      x={PAD_L - 8}
                      y={y + 3}
                      textAnchor="end"
                      className="fill-slate font-mono text-[10px]"
                    >
                      {val / 1000}k
                    </text>
                  </g>
                );
              })}

              <text
                x={PAD_L}
                y={TOP_Y0 - 7}
                className="fill-slate font-mono text-[10px] font-semibold uppercase"
              >
                Power Profile (MW)
              </text>

              {showSolar && solarPath && (
                <path
                  d={solarPath}
                  fill="none"
                  stroke="#B45309"
                  strokeWidth={1.5}
                  opacity={0.9}
                />
              )}
              {showWind && windPath && (
                <path
                  d={windPath}
                  fill="none"
                  stroke="#15803D"
                  strokeWidth={1.6}
                  opacity={0.9}
                />
              )}
              {showNetLoad && netLoadPath && (
                <path
                  d={netLoadPath}
                  fill="none"
                  stroke="#0052CC"
                  strokeWidth={1.75}
                  strokeDasharray="4 2"
                />
              )}
              {loadPath && (
                <path
                  d={loadPath}
                  fill="none"
                  stroke="#0F1115"
                  strokeWidth={2}
                />
              )}

              <rect
                x={PAD_L}
                y={TOP_Y0}
                width={PLOT_W}
                height={TOP_H}
                fill="none"
                stroke="#CBD5E1"
                strokeWidth={1}
              />

              {/* Lower Day-Ahead Price Band */}
              <text
                x={PAD_L}
                y={BOT_Y0 - 8}
                className="fill-slate font-mono text-[10px] font-semibold uppercase"
              >
                Day-Ahead Price (EUR/MWh)
              </text>

              {priceDomain.min < 0 && (
                <rect
                  x={PAD_L}
                  y={zeroPriceY}
                  width={PLOT_W}
                  height={BOT_Y0 + BOT_H - zeroPriceY}
                  fill="#B45309"
                  opacity={0.09}
                />
              )}

              {negativePriceIndices.map((idx) => (
                <rect
                  key={`neg-${idx}`}
                  x={xForIndex(idx) - slotWidth / 2}
                  y={BOT_Y0}
                  width={Math.max(3, slotWidth)}
                  height={BOT_H}
                  fill="#B45309"
                  opacity={0.14}
                />
              ))}

              {missingPriceIndices.map((idx) => (
                <g key={`missing-${idx}`}>
                  <rect
                    x={xForIndex(idx) - Math.max(3, slotWidth / 2)}
                    y={TOP_Y0}
                    width={Math.max(6, slotWidth)}
                    height={TOP_H}
                    fill="#B91C1C"
                    opacity={0.12}
                  />
                  <rect
                    x={xForIndex(idx) - Math.max(3, slotWidth / 2)}
                    y={BOT_Y0}
                    width={Math.max(6, slotWidth)}
                    height={BOT_H}
                    fill="#B91C1C"
                    opacity={0.25}
                  />
                </g>
              ))}

              {[priceDomain.min, 0, priceDomain.max]
                .filter((v, i, arr) => arr.indexOf(v) === i)
                .map((priceTick) => {
                  const y = yForPrice(priceTick);
                  const tickLabel =
                    priceTick < 0
                      ? `-€${Math.abs(priceTick)}`
                      : `€${priceTick}`;
                  return (
                    <g key={priceTick}>
                      <line
                        x1={PAD_L}
                        y1={y}
                        x2={PAD_L + PLOT_W}
                        y2={y}
                        stroke={priceTick === 0 ? "#475569" : "#F1F5F9"}
                        strokeWidth={priceTick === 0 ? 1.1 : 1}
                        strokeDasharray={priceTick === 0 ? "3 3" : undefined}
                      />
                      <text
                        x={PAD_L - 8}
                        y={y + 3}
                        textAnchor="end"
                        className="fill-slate font-mono text-[10px]"
                      >
                        {tickLabel}
                      </text>
                    </g>
                  );
                })}

              {pricePath && (
                <path
                  d={pricePath}
                  fill="none"
                  stroke="#0F1115"
                  strokeWidth={1.75}
                />
              )}

              <rect
                x={PAD_L}
                y={BOT_Y0}
                width={PLOT_W}
                height={BOT_H}
                fill="none"
                stroke="#CBD5E1"
                strokeWidth={1}
              />

              {/* Active Hour Scrubbing Hairline */}
              {currentHour && (
                <g className="pointer-events-none">
                  <line
                    x1={xForIndex(safeHourIndex)}
                    y1={TOP_Y0}
                    x2={xForIndex(safeHourIndex)}
                    y2={BOT_Y0 + BOT_H}
                    stroke="#0052CC"
                    strokeWidth={1.5}
                  />
                  {currentHour.load_mw !== null && (
                    <circle
                      cx={xForIndex(safeHourIndex)}
                      cy={yForPower(currentHour.load_mw)}
                      r={4}
                      fill="#0052CC"
                      stroke="#FFFFFF"
                      strokeWidth={1.5}
                    />
                  )}
                  {currentHour.price_eur_mwh !== null && (
                    <circle
                      cx={xForIndex(safeHourIndex)}
                      cy={yForPrice(currentHour.price_eur_mwh)}
                      r={4}
                      fill="#0052CC"
                      stroke="#FFFFFF"
                      strokeWidth={1.5}
                    />
                  )}
                </g>
              )}
            </svg>
          </div>

          {/* Accessible Native Range Scrubber */}
          <div className="border-b border-rule py-3">
            <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
              <label
                htmlFor="opsd-hour-scrubber"
                className="font-mono text-xs font-semibold text-ink tabular-nums"
              >
                Hour {safeHourIndex + 1} / {hourlySeries.length} (
                {currentHour ? formatShortTimestamp(currentHour.timestamp) : "N/A"})
              </label>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setHourIndex((h) => Math.max(0, h - 1))}
                  className="lab-control px-2.5 py-0.5 font-mono text-xs"
                  aria-label="Previous hour"
                >
                  -1h
                </button>
                <button
                  type="button"
                  onClick={() => setHourIndex((h) => Math.min(maxIndex, h + 1))}
                  className="lab-control px-2.5 py-0.5 font-mono text-xs"
                  aria-label="Next hour"
                >
                  +1h
                </button>
              </div>
            </div>
            <input
              id="opsd-hour-scrubber"
              type="range"
              min={0}
              max={maxIndex}
              step={1}
              value={safeHourIndex}
              aria-valuetext={
                currentHour
                  ? `Hour ${safeHourIndex + 1}, ${formatShortTimestamp(currentHour.timestamp)}`
                  : `Hour ${safeHourIndex + 1}`
              }
              onChange={(e) => setHourIndex(Number(e.target.value))}
              className="lab-scrubber"
              style={
                {
                  "--slider-progress": sliderProgressPct,
                } as React.CSSProperties
              }
            />
          </div>
        </section>

        {/* Right 1/3: Hourly Telemetry + Animated Vertical Battery SoC Gauge */}
        <aside className="flex flex-col gap-5 lg:col-span-4 lg:border-l lg:border-rule lg:pl-6">
          {/* Hourly Grid Telemetry */}
          <section aria-label="Hourly grid telemetry" className="border-b border-rule pb-4">
            <div className="mb-3 flex items-center justify-between border-b border-rule pb-2">
              <h2 className="font-mono text-[11px] font-semibold uppercase tracking-[0.1em] text-ink">
                Hour {safeHourIndex + 1} Telemetry
              </h2>
              <StatusBadge status={instance.audit.status} />
            </div>

            {currentHour ? (
              <dl className="space-y-2 font-mono text-xs tabular-nums">
                <div className="flex justify-between">
                  <dt className="text-slate">Timestamp</dt>
                  <dd className="font-semibold text-ink">
                    {formatShortTimestamp(currentHour.timestamp)}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-slate">Total Load</dt>
                  <dd className="text-ink">
                    {formatNumber(currentHour.load_mw, 0)} MW
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-slate">Solar / Wind</dt>
                  <dd className="text-ink">
                    {formatNumber(currentHour.solar_mw, 0)} /{" "}
                    {formatNumber(currentHour.wind_mw, 0)} MW
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-slate">Net Load</dt>
                  <dd className="font-semibold text-accent">
                    {formatNumber(currentHour.net_load_mw, 0)} MW
                  </dd>
                </div>
                <div className="flex justify-between border-t border-rule pt-2">
                  <dt className="text-slate">Day-Ahead Price</dt>
                  {currentHour.price_eur_mwh === null ? (
                    <dd className="font-semibold text-fail">MISSING (NaN)</dd>
                  ) : (
                    <dd
                      className={`font-semibold ${
                        currentHour.price_eur_mwh < 0 ? "text-warn" : "text-ink"
                      }`}
                    >
                      {formatPriceEur(currentHour.price_eur_mwh)} / MWh
                    </dd>
                  )}
                </div>
              </dl>
            ) : (
              <p className="text-xs text-slate">No hourly telemetry loaded.</p>
            )}
          </section>

          {/* Animated Vertical Battery SoC Gauge + Hourly Dispatch */}
          <section aria-label="Battery state of charge and dispatch" className="border-b border-rule pb-5">
            <div className="mb-3 flex items-center justify-between border-b border-rule pb-2">
              <h2 className="font-mono text-[11px] font-semibold uppercase tracking-[0.1em] text-ink">
                Battery SoC &amp; Dispatch
              </h2>
              <span className="font-mono text-[11px] text-slate tabular-nums">
                Cap {formatNumber(batteryCap)} MWh
              </span>
            </div>

            {currentHour?.greedy && currentHour?.ortools ? (
              <div className="grid grid-cols-[124px_1fr] gap-4">
                {/* Vertical Animated Battery SoC Column Gauge */}
                <div className="flex flex-col items-start">
                  <div className="flex h-44 w-full items-end gap-3 border border-rule lab-graph-paper p-2.5">
                    {/* Scale labels */}
                    <div className="flex h-full flex-col justify-between font-mono text-[9px] text-slate tabular-nums">
                      <span>100%</span>
                      <span>50%</span>
                      <span>0%</span>
                    </div>

                    {/* OR-Tools vertical column */}
                    <div className="flex h-full flex-1 flex-col items-center justify-end">
                      <div className="relative flex h-full w-full items-end border border-rule bg-surface">
                        <div
                          className="lab-bar w-full bg-accent"
                          style={{ height: `${ortoolsSocPct}%` }}
                          aria-label={`OR-Tools battery state of charge ${Math.round(ortoolsSocPct)} percent`}
                        />
                      </div>
                    </div>

                    {/* Greedy reference vertical column */}
                    <div className="flex h-full w-4 flex-col items-center justify-end">
                      <div className="relative flex h-full w-full items-end border border-rule bg-surface">
                        <div
                          className="lab-bar w-full bg-slate"
                          style={{ height: `${greedySocPct}%` }}
                          aria-label={`Greedy static battery state of charge ${Math.round(greedySocPct)} percent`}
                        />
                      </div>
                    </div>
                  </div>
                  <div className="mt-1.5 flex w-full justify-between font-mono text-[10px] text-slate tabular-nums">
                    <span className="font-semibold text-accent">
                      OR {Math.round(ortoolsSocPct)}%
                    </span>
                    <span>GR {Math.round(greedySocPct)}%</span>
                  </div>
                </div>

                {/* Hourly Dispatch Comparison */}
                <div className="flex flex-col justify-between space-y-3 font-mono text-xs tabular-nums">
                  <div className="border-l-2 border-accent pl-3">
                    <div className="text-[10px] font-semibold uppercase text-accent">
                      OR-Tools LP
                    </div>
                    <div className="mt-0.5 text-base font-semibold text-ink">
                      {formatNumber(currentHour.ortools.thermal_mw, 0)} MW
                    </div>
                    <div className="text-[11px] text-ink">
                      {currentHour.ortools.battery_charge_mw > 0
                        ? `Charge +${formatNumber(currentHour.ortools.battery_charge_mw, 0)} MW`
                        : currentHour.ortools.battery_discharge_mw > 0
                          ? `Disch -${formatNumber(currentHour.ortools.battery_discharge_mw, 0)} MW`
                          : "Battery idle"}
                    </div>
                    <div className="mt-1 text-[11px] text-slate">
                      SoC: {formatNumber(ortoolsSoc, 0)} MWh
                    </div>
                    <div className="text-[11px] font-semibold text-ink">
                      {formatEur(currentHour.ortools.hourly_cost_eur)} / hr
                    </div>
                  </div>

                  <div className="border-l-2 border-rule pl-3">
                    <div className="text-[10px] font-semibold uppercase text-slate">
                      Greedy Baseline
                    </div>
                    <div className="mt-0.5 text-base font-semibold text-ink">
                      {formatNumber(currentHour.greedy.thermal_mw, 0)} MW
                    </div>
                    <div className="text-[11px] text-slate">Battery idle</div>
                    <div className="mt-1 text-[11px] font-medium text-ink">
                      {formatEur(currentHour.greedy.hourly_cost_eur)} / hr
                    </div>
                  </div>
                </div>
              </div>
            ) : (
              <div className="space-y-3 border-l-2 border-fail pl-3 text-xs">
                <p className="font-mono font-semibold text-fail">
                  SOLVER SKIPPED (GATE FAILED)
                </p>
                <p className="leading-relaxed text-slate">
                  Both Greedy and OR-Tools stopped before dispatch due to{" "}
                  <code className="font-mono text-ink">OPSD_MISSING_VALUE</code>{" "}
                  at 2020-03-29 02:00 UTC and 03:00 UTC.
                </p>
                <div className="flex flex-wrap gap-1.5 pt-1">
                  <button
                    type="button"
                    onClick={() => setHourIndex(146)}
                    className="lab-control px-2.5 py-1 font-mono text-[11px] font-medium"
                  >
                    Jump to NaN (H147)
                  </button>
                  <button
                    type="button"
                    onClick={() => setHourIndex(155)}
                    className="lab-control px-2.5 py-1 font-mono text-[11px] font-medium"
                  >
                    Jump to -€10.87 (H156)
                  </button>
                </div>
              </div>
            )}
          </section>

          {/* System Parameters */}
          <section aria-label="Storage and fleet constraints" className="font-mono text-xs tabular-nums">
            <h2 className="mb-2 text-[10px] font-semibold uppercase tracking-[0.1em] text-slate">
              System Constraints
            </h2>
            <dl className="grid grid-cols-2 gap-y-1.5">
              <dt className="text-slate">Thermal Cap</dt>
              <dd className="text-right text-ink">
                {formatNumber(instance.system.installed_thermal_capacity_mw)} MW
              </dd>
              <dt className="text-slate">Battery Cap</dt>
              <dd className="text-right text-ink">
                {formatNumber(instance.system.battery_capacity_mwh)} MWh
              </dd>
              <dt className="text-slate">Max Power</dt>
              <dd className="text-right text-ink">
                {formatNumber(instance.system.battery_max_power_mw)} MW
              </dd>
              <dt className="text-slate">Efficiency</dt>
              <dd className="text-right text-ink">
                {Math.round(instance.system.battery_efficiency * 100)}%
              </dd>
            </dl>
          </section>
        </aside>
      </div>
    </div>
  );
}
