"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type {
  EnergyHourSchedule,
  OpsdInstanceKey,
  OpsdReportData,
} from "@/lib/types";
import { computeEnergyPeakSummary, formatEur, formatNumber } from "@/lib/metrics";
import { AnimatedNumber } from "./AnimatedNumber";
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
  // Example: 2020-06-08T14:00:00Z -> Jun 08 14:00Z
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
  const [datasetKey, setDatasetKey] = useState<OpsdInstanceKey>("de_lu_summer_2020");
  const [hourIndex, setHourIndex] = useState<number>(36);
  const [showSolar, setShowSolar] = useState(true);
  const [showWind, setShowWind] = useState(true);
  const [showNetLoad, setShowNetLoad] = useState(true);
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
        setHourIndex(146); // Jump directly near DST missing price & negative prices
      }
    }
  }, []);

  const instance = report.instances[datasetKey];
  const isBlocked = instance.audit.status === "FAIL";
  const greedyRes = instance.solvers.greedy;
  const ortoolsRes = instance.solvers.ortools;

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

  // Chart dimensions
  const SVG_W = 860;
  const SVG_H = 440;
  const PAD_L = 58;
  const PAD_R = 20;
  const PLOT_W = SVG_W - PAD_L - PAD_R;

  const TOP_Y0 = 20;
  const TOP_H = 225;
  const BOT_Y0 = 285;
  const BOT_H = 120;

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

  // Shaded intervals for negative prices and red markers for missing prices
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
    if (next === "de_lu_raw_issues") {
      setHourIndex(146); // Highlight the 2020-03-29 DST missing prices and negative price drop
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

  return (
    <div className="space-y-4">
      {/* Control Header */}
      <section className="rounded-sm border border-rule bg-panel p-4">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <p className="font-mono text-[11px] uppercase tracking-[0.12em] text-signal">
              02 Energy OPSD / Bidding Zone DE_LU
            </p>
            <h1 className="text-xl font-semibold text-ink">
              Hourly Economic Dispatch and Battery Scheduling
            </h1>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <div className="space-y-1">
              <div className="font-mono text-[10px] uppercase tracking-wider text-muted">
                OPSD 168h Dataset
              </div>
              <div className="flex flex-wrap gap-1" role="group" aria-label="OPSD dataset">
                {DATASET_OPTIONS.map((opt) => {
                  const active = opt.key === datasetKey;
                  const status = report.instances[opt.key].audit.status;
                  return (
                    <button
                      key={opt.key}
                      type="button"
                      onClick={() => handleDatasetSwitch(opt.key)}
                      className="braun-switch inline-flex items-center gap-2 px-3 py-1.5 font-mono text-xs"
                      data-active={
                        active && opt.key !== "de_lu_raw_issues"
                          ? "signal"
                          : active
                            ? "true"
                            : "false"
                      }
                    >
                      <span
                        className={`h-1.5 w-1.5 rounded-full ${
                          status === "FAIL"
                            ? "bg-fail"
                            : active
                              ? "bg-white"
                              : "bg-pass"
                        }`}
                        aria-hidden="true"
                      />
                      <span>{opt.label}</span>
                      <span className="text-[10px] opacity-75">{opt.tag}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Data Gate Banner when FAIL or findings present */}
      {isBlocked && (
        <section
          aria-label="Data Gate failure report"
          className="rounded-sm border border-fail/50 bg-fail/[0.05] p-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-fail/20 pb-2.5">
            <div className="flex items-center gap-2.5">
              <StatusBadge status="FAIL" size="md" />
              <h2 className="text-sm font-semibold text-ink">
                Pre-Solve Data Gate blocked Greedy and OR-Tools on de_lu_raw_issues.json
              </h2>
            </div>
            <span className="font-mono text-xs text-fail tabular-nums">
              {instance.audit.error_count} ERROR / {instance.audit.warning_count} WARNING
            </span>
          </div>

          <div className="mt-3 grid gap-3 md:grid-cols-2">
            {instance.audit.findings.map((finding) => (
              <div
                key={finding.code}
                className="rounded-sm border border-rule bg-panel p-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-xs font-semibold text-ink">
                    {finding.code}
                  </span>
                  <StatusBadge status={finding.severity} />
                </div>
                <p className="mt-1.5 text-xs text-muted">{finding.message}</p>
                {finding.samples.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {finding.samples.map((sample) => (
                      <span
                        key={sample}
                        className="rounded-sm border border-rule bg-chart px-1.5 py-0.5 font-mono text-[10px] text-ink"
                      >
                        {sample}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Comparative KPI Strip */}
      <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-sm border border-rule bg-panel p-3.5">
          <div className="font-mono text-[10px] uppercase tracking-wider text-muted">
            Greedy Dispatch Cost
          </div>
          <div className="mt-1 text-lg font-semibold text-ink">
            <AnimatedNumber
              value={greedyRes.objective_value}
              decimals={0}
              prefix="€"
              fallback="BLOCKED"
            />
          </div>
          <div className="mt-1 font-mono text-[11px] text-muted tabular-nums">
            No lookahead / {greedyRes.solve_time_ms.toFixed(2)} ms
          </div>
        </div>

        <div className="rounded-sm border border-rule bg-panel p-3.5">
          <div className="flex items-center justify-between">
            <span className="font-mono text-[10px] uppercase tracking-wider text-muted">
              OR-Tools LP Cost
            </span>
            <StatusBadge status={ortoolsRes.status} />
          </div>
          <div className="mt-1 text-lg font-semibold text-signal">
            <AnimatedNumber
              value={ortoolsRes.objective_value}
              decimals={0}
              prefix="€"
              fallback="BLOCKED"
            />
          </div>
          <div className="mt-1 font-mono text-[11px] text-muted tabular-nums">
            LP optimal / {ortoolsRes.solve_time_ms.toFixed(1)} ms
          </div>
        </div>

        <div className="rounded-sm border border-rule bg-panel p-3.5">
          <div className="font-mono text-[10px] uppercase tracking-wider text-muted">
            Weekly Savings
          </div>
          <div className="mt-1 text-lg font-semibold text-pass">
            <AnimatedNumber
              value={instance.comparison.savings_eur}
              decimals={0}
              prefix="€"
              fallback="BLOCKED"
            />
          </div>
          <div className="mt-1 font-mono text-[11px] text-muted tabular-nums">
            {instance.comparison.savings_pct !== null
              ? `${instance.comparison.savings_pct.toFixed(3)}% reduction`
              : "Solver did not execute"}
          </div>
        </div>

        <div className="rounded-sm border border-rule bg-panel p-3.5">
          <div className="font-mono text-[10px] uppercase tracking-wider text-muted">
            Thermal Peak Shaving
          </div>
          <div className="mt-1 text-lg font-semibold text-ink">
            <AnimatedNumber
              value={peakSummary ? peakSummary.peakShavingMw : null}
              decimals={0}
              suffix=" MW"
              fallback="BLOCKED"
            />
          </div>
          <div className="mt-1 font-mono text-[11px] text-muted tabular-nums">
            {peakSummary
              ? `${peakSummary.peakShavingPct.toFixed(2)}% off ${formatNumber(peakSummary.greedyPeakThermalMw)} MW peak`
              : `Min price: ${instance.audit.summary.min_price_eur_mwh} EUR/MWh`}
          </div>
        </div>
      </section>

      {/* Interactive 168h Chart + Hourly Scrubbing Telemetry */}
      <div className="grid gap-4 lg:grid-cols-12">
        {/* Dual-Band SVG Chart */}
        <section className="flex flex-col rounded-sm border border-rule bg-panel lg:col-span-8">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-rule px-4 py-2.5">
            <div className="flex flex-wrap items-center gap-3 font-mono text-[11px]">
              <span className="inline-flex items-center gap-1.5 text-ink">
                <span className="h-2 w-3 bg-ink" aria-hidden="true" />
                Load (MW)
              </span>
              <button
                type="button"
                onClick={() => setShowNetLoad((v) => !v)}
                className={`inline-flex items-center gap-1.5 ${
                  showNetLoad ? "text-ink" : "text-muted line-through"
                }`}
              >
                <span className="h-2 w-3 bg-signal" aria-hidden="true" />
                Net Load
              </button>
              <button
                type="button"
                onClick={() => setShowWind((v) => !v)}
                className={`inline-flex items-center gap-1.5 ${
                  showWind ? "text-ink" : "text-muted line-through"
                }`}
              >
                <span className="h-2 w-3 bg-pass" aria-hidden="true" />
                Wind
              </button>
              <button
                type="button"
                onClick={() => setShowSolar((v) => !v)}
                className={`inline-flex items-center gap-1.5 ${
                  showSolar ? "text-ink" : "text-muted line-through"
                }`}
              >
                <span className="h-2 w-3 bg-warn" aria-hidden="true" />
                Solar
              </button>
            </div>
            <div className="font-mono text-[11px] text-muted tabular-nums">
              168h / {instance.metadata.start_timestamp.slice(0, 10)} to{" "}
              {instance.metadata.end_timestamp.slice(0, 10)}
            </div>
          </div>

          <div className="bg-chart p-3">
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
                if (draggingRef.current) {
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
              {/* Day vertical separators (every 24h) */}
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
                      stroke="#ECEAE3"
                      strokeWidth={1}
                    />
                    <line
                      x1={x}
                      y1={BOT_Y0}
                      x2={x}
                      y2={BOT_Y0 + BOT_H}
                      stroke="#ECEAE3"
                      strokeWidth={1}
                    />
                    {day < 7 && (
                      <text
                        x={x + 4}
                        y={BOT_Y0 + BOT_H + 18}
                        className="fill-muted font-mono text-[10px]"
                      >
                        D{day + 1} ({day * 24}h)
                      </text>
                    )}
                  </g>
                );
              })}

              {/* Upper Power Gridlines */}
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
                      stroke="#E9E7E0"
                      strokeWidth={1}
                    />
                    <text
                      x={PAD_L - 8}
                      y={y + 3}
                      textAnchor="end"
                      className="fill-muted font-mono text-[10px]"
                    >
                      {val / 1000}k
                    </text>
                  </g>
                );
              })}

              <text
                x={PAD_L}
                y={TOP_Y0 - 6}
                className="fill-muted font-mono text-[10px] uppercase"
              >
                Power Profile (MW)
              </text>

              {/* Power Series Paths */}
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
                  stroke="#166534"
                  strokeWidth={1.6}
                  opacity={0.9}
                />
              )}
              {showNetLoad && netLoadPath && (
                <path
                  d={netLoadPath}
                  fill="none"
                  stroke="#E05A1E"
                  strokeWidth={1.7}
                  strokeDasharray="4 2"
                />
              )}
              {loadPath && (
                <path
                  d={loadPath}
                  fill="none"
                  stroke="#18191B"
                  strokeWidth={2}
                />
              )}

              <rect
                x={PAD_L}
                y={TOP_Y0}
                width={PLOT_W}
                height={TOP_H}
                fill="none"
                stroke="#CFCDC6"
                strokeWidth={1}
              />

              {/* Lower Price Band */}
              <text
                x={PAD_L}
                y={BOT_Y0 - 8}
                className="fill-muted font-mono text-[10px] uppercase"
              >
                Day-Ahead Price (EUR/MWh)
              </text>

              {/* Negative Price Zone Shading (below 0 EUR/MWh) */}
              {priceDomain.min < 0 && (
                <rect
                  x={PAD_L}
                  y={zeroPriceY}
                  width={PLOT_W}
                  height={BOT_Y0 + BOT_H - zeroPriceY}
                  fill="#B45309"
                  opacity={0.1}
                />
              )}

              {/* Highlighted individual negative price slots */}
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

              {/* Missing price (NaN) red vertical gap alerts */}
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
                    opacity={0.28}
                  />
                </g>
              ))}

              {/* Price Gridlines */}
              {[priceDomain.min, 0, priceDomain.max]
                .filter((v, i, arr) => arr.indexOf(v) === i)
                .map((priceTick) => {
                  const y = yForPrice(priceTick);
                  return (
                    <g key={priceTick}>
                      <line
                        x1={PAD_L}
                        y1={y}
                        x2={PAD_L + PLOT_W}
                        y2={y}
                        stroke={priceTick === 0 ? "#A9A69D" : "#E9E7E0"}
                        strokeWidth={priceTick === 0 ? 1.2 : 1}
                        strokeDasharray={priceTick === 0 ? "3 3" : undefined}
                      />
                      <text
                        x={PAD_L - 8}
                        y={y + 3}
                        textAnchor="end"
                        className="fill-muted font-mono text-[10px]"
                      >
                        €{priceTick}
                      </text>
                    </g>
                  );
                })}

              {pricePath && (
                <path
                  d={pricePath}
                  fill="none"
                  stroke="#18191B"
                  strokeWidth={1.75}
                />
              )}

              <rect
                x={PAD_L}
                y={BOT_Y0}
                width={PLOT_W}
                height={BOT_H}
                fill="none"
                stroke="#CFCDC6"
                strokeWidth={1}
              />

              {/* Active Hour Scrubbing Cursor */}
              {currentHour && (
                <g className="pointer-events-none">
                  <line
                    x1={xForIndex(safeHourIndex)}
                    y1={TOP_Y0}
                    x2={xForIndex(safeHourIndex)}
                    y2={BOT_Y0 + BOT_H}
                    stroke="#E05A1E"
                    strokeWidth={1.5}
                  />
                  {currentHour.load_mw !== null && (
                    <circle
                      cx={xForIndex(safeHourIndex)}
                      cy={yForPower(currentHour.load_mw)}
                      r={4}
                      fill="#E05A1E"
                      stroke="#FFFFFF"
                      strokeWidth={1.5}
                    />
                  )}
                  {currentHour.price_eur_mwh !== null && (
                    <circle
                      cx={xForIndex(safeHourIndex)}
                      cy={yForPrice(currentHour.price_eur_mwh)}
                      r={4}
                      fill="#E05A1E"
                      stroke="#FFFFFF"
                      strokeWidth={1.5}
                    />
                  )}
                </g>
              )}
            </svg>
          </div>

          {/* Native Accessible Hourly Scrubber Control */}
          <div className="border-t border-rule bg-panel px-4 py-3">
            <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
              <label
                htmlFor="opsd-hour-scrubber"
                className="font-mono text-xs font-medium text-ink tabular-nums"
              >
                Hour {safeHourIndex + 1} / {hourlySeries.length} (
                {currentHour ? formatShortTimestamp(currentHour.timestamp) : "N/A"})
              </label>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setHourIndex((h) => Math.max(0, h - 1))}
                  className="braun-switch px-2 py-0.5 font-mono text-xs"
                  aria-label="Previous hour"
                >
                  -1h
                </button>
                <button
                  type="button"
                  onClick={() => setHourIndex((h) => Math.min(maxIndex, h + 1))}
                  className="braun-switch px-2 py-0.5 font-mono text-xs"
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
              className="braun-fader"
              style={
                {
                  "--slider-progress": sliderProgressPct,
                } as React.CSSProperties
              }
            />
          </div>
        </section>

        {/* Right Hour-by-Hour Decision Inspector */}
        <aside className="flex flex-col gap-4 lg:col-span-4">
          {/* Grid Snapshot at Selected Hour */}
          <section className="rounded-sm border border-rule bg-panel p-4">
            <div className="mb-3 flex items-center justify-between border-b border-rule pb-2">
              <span className="font-mono text-[11px] uppercase tracking-wider text-muted">
                Hour Telemetry
              </span>
              <StatusBadge status={instance.audit.status} />
            </div>

            {currentHour ? (
              <div className="space-y-2 font-mono text-xs tabular-nums">
                <div className="flex justify-between">
                  <span className="text-muted">Timestamp</span>
                  <span className="font-medium text-ink">
                    {formatShortTimestamp(currentHour.timestamp)}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted">Total Load</span>
                  <span className="text-ink">
                    {formatNumber(currentHour.load_mw, 0)} MW
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted">Solar / Wind</span>
                  <span className="text-ink">
                    {formatNumber(currentHour.solar_mw, 0)} /{" "}
                    {formatNumber(currentHour.wind_mw, 0)} MW
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted">Net Load</span>
                  <span className="font-medium text-signal">
                    {formatNumber(currentHour.net_load_mw, 0)} MW
                  </span>
                </div>
                <div className="flex justify-between border-t border-rule pt-2">
                  <span className="text-muted">Day-Ahead Price</span>
                  {currentHour.price_eur_mwh === null ? (
                    <span className="font-semibold text-fail">MISSING (NaN)</span>
                  ) : (
                    <span
                      className={`font-semibold ${
                        currentHour.price_eur_mwh < 0 ? "text-warn" : "text-ink"
                      }`}
                    >
                      €{currentHour.price_eur_mwh.toFixed(2)} / MWh
                    </span>
                  )}
                </div>
              </div>
            ) : (
              <p className="text-xs text-muted">No hourly telemetry loaded.</p>
            )}
          </section>

          {/* Greedy vs OR-Tools Hourly Dispatch Decision */}
          <section className="rounded-sm border border-rule bg-panel p-4">
            <div className="mb-3 flex items-center justify-between border-b border-rule pb-2">
              <span className="font-mono text-[11px] uppercase tracking-wider text-muted">
                Greedy vs OR-Tools Decision
              </span>
              <span className="font-mono text-[10px] text-muted">
                H{safeHourIndex + 1}
              </span>
            </div>

            {currentHour?.greedy && currentHour?.ortools ? (
              <div className="space-y-3">
                <div className="grid grid-cols-2 gap-2.5">
                  <div className="rounded-sm border border-rule bg-chart p-2.5 font-mono text-xs tabular-nums">
                    <div className="text-[10px] uppercase text-muted">Greedy</div>
                    <div className="mt-1 font-semibold text-ink">
                      {formatNumber(currentHour.greedy.thermal_mw, 0)} MW
                    </div>
                    <div className="text-[11px] text-muted">
                      Batt: 0 MW
                    </div>
                    <div className="mt-1 border-t border-rule pt-1 text-[11px] text-ink">
                      {formatEur(currentHour.greedy.hourly_cost_eur)}
                    </div>
                  </div>

                  <div className="rounded-sm border border-signal/60 bg-chart p-2.5 font-mono text-xs tabular-nums">
                    <div className="text-[10px] uppercase text-signal">
                      OR-Tools
                    </div>
                    <div className="mt-1 font-semibold text-ink">
                      {formatNumber(currentHour.ortools.thermal_mw, 0)} MW
                    </div>
                    <div className="text-[11px] text-ink">
                      {currentHour.ortools.battery_charge_mw > 0
                        ? `Charge +${formatNumber(currentHour.ortools.battery_charge_mw, 0)} MW`
                        : currentHour.ortools.battery_discharge_mw > 0
                          ? `Disch -${formatNumber(currentHour.ortools.battery_discharge_mw, 0)} MW`
                          : "Batt: Idle"}
                    </div>
                    <div className="mt-1 border-t border-rule pt-1 text-[11px] font-medium text-ink">
                      {formatEur(currentHour.ortools.hourly_cost_eur)}
                    </div>
                  </div>
                </div>

                {/* Battery State of Charge Meter */}
                <div className="rounded-sm border border-rule bg-chart p-3">
                  <div className="mb-1.5 flex items-center justify-between font-mono text-[11px] tabular-nums">
                    <span className="uppercase text-muted">
                      OR-Tools Battery SOC
                    </span>
                    <span className="font-semibold text-ink">
                      {formatNumber(ortoolsSoc, 0)} / {formatNumber(batteryCap, 0)} MWh
                    </span>
                  </div>
                  <div className="h-3 w-full overflow-hidden rounded-sm border border-rule bg-canvas">
                    <div
                      className="braun-bar h-full bg-signal"
                      style={{ width: `${ortoolsSocPct}%` }}
                    />
                  </div>

                  <div className="mt-2.5 mb-1 flex items-center justify-between font-mono text-[10px] tabular-nums text-muted">
                    <span>Greedy Static SOC</span>
                    <span>
                      {formatNumber(greedySoc, 0)} / {formatNumber(batteryCap, 0)} MWh
                    </span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-sm bg-canvas">
                    <div
                      className="braun-bar h-full bg-muted"
                      style={{ width: `${greedySocPct}%` }}
                    />
                  </div>
                </div>
              </div>
            ) : (
              <div className="rounded-sm border border-fail/30 bg-fail/[0.04] p-3 text-xs text-ink">
                <p className="font-mono font-semibold text-fail">
                  SOLVERS BLOCKED BY DATA GATE
                </p>
                <p className="mt-1 text-muted">
                  Neither Greedy nor OR-Tools executed on this dataset due to{" "}
                  <code className="font-mono text-ink">OPSD_MISSING_VALUE</code>{" "}
                  on 2020-03-29T02:00Z and 03:00Z. Scrub to hours 146 to 156 to inspect the missing slots and negative price window.
                </p>
              </div>
            )}
          </section>

          {/* System Parameters */}
          <section className="rounded-sm border border-rule bg-panel p-4 font-mono text-[11px] tabular-nums text-muted">
            <div className="mb-2 border-b border-rule pb-1.5 uppercase tracking-wider">
              Fleet and Storage Constraints
            </div>
            <div className="grid grid-cols-2 gap-y-1.5">
              <span>Thermal Cap</span>
              <span className="text-right text-ink">
                {formatNumber(instance.system.installed_thermal_capacity_mw)} MW
              </span>
              <span>Battery Cap</span>
              <span className="text-right text-ink">
                {formatNumber(instance.system.battery_capacity_mwh)} MWh
              </span>
              <span>Max Power</span>
              <span className="text-right text-ink">
                {formatNumber(instance.system.battery_max_power_mw)} MW
              </span>
              <span>Efficiency</span>
              <span className="text-right text-ink">
                {Math.round(instance.system.battery_efficiency * 100)}%
              </span>
            </div>
          </section>
        </aside>
      </div>
    </div>
  );
}
