"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type {
  EnergyHourSchedule,
  OpsdInstanceKey,
  OpsdReportData,
} from "@/lib/types";
import {
  computeEnergyPeakSummary,
  computePowerAxisMaxMw,
  formatEur,
  formatNumber,
  formatSigned,
} from "@/lib/metrics";
import { StatusBadge } from "./StatusBadge";

const DATASET_OPTIONS: { key: OpsdInstanceKey; label: string; tag: string }[] = [
  { key: "de_lu_summer_2020", label: "DE_LU Summer", tag: "Jun 08-14" },
  { key: "de_lu_winter_2020", label: "DE_LU Winter", tag: "Jan 13-19" },
  { key: "de_lu_spring_neg_2020", label: "DE_LU Spring Neg", tag: "Apr 20-26" },
  { key: "dk_1_summer_2020", label: "DK_1 Summer", tag: "Jun 08-14" },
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
  shadow_price_eur_mwh: number | null;
  greedy: EnergyHourSchedule | null;
  quantile: EnergyHourSchedule | null;
  mpc: EnergyHourSchedule | null;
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

function formatPowerTick(mw: number): string {
  if (mw === 0) return "0";
  if (mw >= 1000) {
    const k = mw / 1000;
    return `${Number.isInteger(k) ? k.toFixed(0) : k.toFixed(1)}k`;
  }
  return `${Math.round(mw)}`;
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
    useState<OpsdInstanceKey>("de_lu_spring_neg_2020");
  const [hourIndex, setHourIndex] = useState<number>(38);
  const [showSolar, setShowSolar] = useState(true);
  const [showWind, setShowWind] = useState(true);
  const [showNetLoad, setShowNetLoad] = useState(true);
  const [showShadowPrice, setShowShadowPrice] = useState(true);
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
  const isWarn = instance.audit.status === "WARN";
  const greedyRes = instance.solvers.greedy;
  const quantileRes = instance.solvers.quantile_arb ?? null;
  const mpcRes = instance.solvers.rolling_mpc ?? null;
  const ortoolsRes = instance.solvers.ortools;

  const hourlySeries: HourlyPoint[] = useMemo(() => {
    if (ortoolsRes.schedule.length > 0 && greedyRes.schedule.length > 0) {
      return ortoolsRes.schedule.map((orRow, idx) => {
        const grRow = greedyRes.schedule[idx] ?? null;
        const quRow = quantileRes?.schedule[idx] ?? null;
        const mpRow = mpcRes?.schedule[idx] ?? null;
        return {
          index: idx,
          timestamp: orRow.timestamp,
          load_mw: orRow.load_mw,
          solar_mw: orRow.solar_mw,
          wind_mw: orRow.wind_mw,
          net_load_mw: orRow.net_load_mw,
          price_eur_mwh: orRow.price_eur_mwh,
          shadow_price_eur_mwh: orRow.shadow_price_eur_mwh ?? null,
          greedy: grRow,
          quantile: quRow,
          mpc: mpRow,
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
        shadow_price_eur_mwh: null,
        greedy: null,
        quantile: null,
        mpc: null,
        ortools: null,
      };
    });
  }, [instance, greedyRes.schedule, quantileRes, mpcRes, ortoolsRes.schedule]);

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

  const hasShadowPrices = useMemo(
    () => hourlySeries.some((p) => p.shadow_price_eur_mwh !== null),
    [hourlySeries]
  );

  const divergentShadowIndices = useMemo(
    () =>
      hourlySeries
        .filter(
          (p) =>
            p.shadow_price_eur_mwh !== null &&
            p.price_eur_mwh !== null &&
            Math.abs(p.shadow_price_eur_mwh - p.price_eur_mwh) > 0.01
        )
        .map((p) => p.index),
    [hourlySeries]
  );

  // Derive quick jump targets dynamically from the audit samples and series
  const quickJumps = useMemo(() => {
    const jumps: { index: number; hourCode: string; label: string }[] = [];

    const firstMissing = missingPriceIndices[0];
    if (firstMissing !== undefined) {
      jumps.push({
        index: firstMissing,
        hourCode: `H${firstMissing + 1}`,
        label: `Jump to NaN (H${firstMissing + 1})`,
      });
    }

    const negFinding = instance.audit.findings.find(
      (f) => f.code === "OPSD_NEGATIVE_PRICE"
    );
    let featuredNegIdx: number | undefined;
    if (negFinding && negFinding.samples.length > 0) {
      const lastSampleTs = negFinding.samples[negFinding.samples.length - 1].split(" ")[0];
      const match = hourlySeries.find((p) => p.timestamp === lastSampleTs);
      if (match) featuredNegIdx = match.index;
    }
    if (featuredNegIdx === undefined) {
      featuredNegIdx = negativePriceIndices[0];
    }
    if (featuredNegIdx !== undefined) {
      const priceVal = hourlySeries[featuredNegIdx]?.price_eur_mwh;
      const priceText =
        priceVal !== null && priceVal !== undefined
          ? formatPriceEur(priceVal)
          : "negative price";
      jumps.push({
        index: featuredNegIdx,
        hourCode: `H${featuredNegIdx + 1}`,
        label: `Jump to ${priceText} (H${featuredNegIdx + 1})`,
      });
    }

    return jumps;
  }, [hourlySeries, instance.audit.findings, missingPriceIndices, negativePriceIndices]);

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
    return computePowerAxisMaxMw(
      hourlySeries.flatMap((p) => [p.load_mw, p.solar_mw, p.wind_mw])
    );
  }, [hourlySeries]);

  const priceDomain = useMemo(() => {
    const prices = hourlySeries
      .flatMap((p) => [
        p.price_eur_mwh,
        showShadowPrice ? p.shadow_price_eur_mwh : null,
      ])
      .filter((v): v is number => v !== null && Number.isFinite(v));
    if (prices.length === 0) return { min: -20, max: 60 };
    const minP = Math.min(0, Math.floor(Math.min(...prices) / 10) * 10);
    const maxP = Math.max(40, Math.ceil(Math.max(...prices) / 10) * 10);
    return { min: minP, max: maxP };
  }, [hourlySeries, showShadowPrice]);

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
  const shadowPricePath = useMemo(
    () =>
      buildSegmentedPath(
        hourlySeries.map((p) => p.shadow_price_eur_mwh),
        xForIndex,
        yForPrice
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [hourlySeries, priceDomain]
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

  const printVerdict = isBlocked
    ? "BLOCKED"
    : instance.audit.status === "WARN"
      ? "WARN"
      : "PASS";

  const solverBackend =
    typeof ortoolsRes.metrics.solver_backend === "string"
      ? ortoolsRes.metrics.solver_backend
      : "GLOP";
  const cbcStatus =
    typeof ortoolsRes.metrics.cbc_status === "string"
      ? ortoolsRes.metrics.cbc_status
      : null;
  const glopStatus =
    typeof ortoolsRes.metrics.glop_status === "string"
      ? ortoolsRes.metrics.glop_status
      : ortoolsRes.status;
  const lpKktGapEur =
    typeof ortoolsRes.metrics.lp_kkt_gap_eur === "number"
      ? ortoolsRes.metrics.lp_kkt_gap_eur
      : Number(ortoolsRes.metrics.duality_gap_eur ?? 0);
  const kktScope =
    typeof ortoolsRes.metrics.kkt_scope === "string"
      ? ortoolsRes.metrics.kkt_scope
      : cbcStatus !== null
        ? "fixed_binary_lp_subproblem"
        : "global_convex_lp";
  const milpGloballyOptimal =
    typeof ortoolsRes.metrics.milp_globally_optimal === "boolean"
      ? ortoolsRes.metrics.milp_globally_optimal
      : cbcStatus !== null
        ? cbcStatus === "OPTIMAL"
        : null;

  return (
    <div className="space-y-8">
      {/* Formal A4 Print-Only Audit Header */}
      <div className="hidden print:block border-b-2 border-ink pb-4">
        <div className="flex items-start justify-between gap-4">
          <div>
            <div className="font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-graphite">
              OPTIGUARD PRE-SOLVE &amp; DISPATCH AUDIT REPORT
            </div>
            <h2 className="mt-1 font-serif text-3xl font-normal text-ink">
              OPSD {instance.region ?? "DE_LU"} ({datasetKey})
            </h2>
            <p className="mt-1 font-mono text-[11px] text-graphite">
              {instance.metadata.start_timestamp.slice(0, 10)} to{" "}
              {instance.metadata.end_timestamp.slice(0, 10)} ·{" "}
              {hourlySeries.length}h dispatch · OPSD{" "}
              {instance.metadata.dataset_version} (CC BY 4.0) · Snapshot{" "}
              {report.generated_at}
            </p>
          </div>
          <div
            className={`border-2 px-4 py-2 text-center font-mono ${
              printVerdict === "BLOCKED"
                ? "border-vermilion text-vermilion"
                : printVerdict === "WARN"
                  ? "border-ochre text-ochre"
                  : "border-forest text-forest"
            }`}
          >
            <div className="text-[9px] uppercase tracking-[0.14em]">
              GATE VERDICT
            </div>
            <div className="text-lg font-semibold tracking-[0.1em]">
              {printVerdict}
            </div>
          </div>
        </div>
      </div>

      {/* Editorial Header + Single-Row Dataset Switcher & Print Action */}
      <header className="space-y-5 border-b border-ink/20 pb-8">
        <div className="space-y-4 print:hidden">
          <div className="space-y-1.5">
            <div className="font-mono text-[10px] font-medium uppercase tracking-[0.14em] text-cobalt">
              OPSD {instance.region ?? "DE_LU"} · 168H ECONOMIC DISPATCH
            </div>
            <h1 className="font-serif text-4xl font-normal tracking-[-0.02em] text-ink sm:text-5xl">
              Energy OPSD
            </h1>
          </div>

          <div className="flex flex-col gap-3 border-t border-ink/15 pt-4 lg:flex-row lg:items-center lg:justify-between">
            <div
              className="flex items-center gap-5 overflow-x-auto pb-1 lg:pb-0"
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
                    aria-pressed={active}
                    className={`relative inline-flex shrink-0 items-baseline gap-1.5 whitespace-nowrap pb-1.5 font-mono text-xs transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-cobalt ${
                      active
                        ? "font-semibold text-ink"
                        : "font-normal text-graphite hover:text-ink"
                    }`}
                  >
                    <span>{opt.label}</span>
                    <span className="text-[10px] text-graphite">{opt.tag}</span>
                    {status === "WARN" && (
                      <span className="text-[10px] font-semibold text-ochre">
                        WARN
                      </span>
                    )}
                    {status === "FAIL" && (
                      <span className="text-[10px] font-semibold text-vermilion">
                        FAIL
                      </span>
                    )}
                    {active && (
                      <span
                        className={`absolute inset-x-0 bottom-0 h-[2px] ${
                          status === "FAIL"
                            ? "bg-vermilion"
                            : status === "WARN"
                              ? "bg-ochre"
                              : "bg-cobalt"
                        }`}
                        aria-hidden="true"
                      />
                    )}
                  </button>
                );
              })}
            </div>
            <button
              type="button"
              onClick={() => window.print()}
              className="atlas-btn shrink-0 self-start whitespace-nowrap px-3 py-1.5 font-mono text-[11px] font-medium text-ink lg:self-auto"
            >
              Print / Export Audit PDF
            </button>
          </div>
        </div>

        {/* Either Gate Halt Banner (FAIL) OR Optional WARN Strip + 4-Col Metric Band */}
        {isBlocked ? (
          <section
            aria-label="Pre-Solve Data Gate failure report"
            className="border-t-2 border-vermilion bg-[rgba(185,28,28,0.04)] px-5 py-6"
          >
            <div className="flex flex-wrap items-baseline justify-between gap-3">
              <div className="space-y-1">
                <div className="font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-vermilion">
                  PRE-SOLVE DATA GATE · HALTED
                </div>
                <h2 className="font-serif text-2xl font-normal text-ink sm:text-3xl">
                  Solver execution halted on{" "}
                  <span className="font-mono text-lg sm:text-xl">
                    {instance.audit.instance_name}
                  </span>
                </h2>
              </div>
              <div className="font-mono text-xs font-semibold tabular-nums text-vermilion">
                {instance.audit.error_count} ERROR ·{" "}
                {instance.audit.warning_count} WARNING
              </div>
            </div>

            <p className="mt-2 max-w-[68ch] text-sm text-graphite">
              All dispatch solvers stopped before execution because raw price
              telemetry failed pre-solve integrity checks.
            </p>

            {/* Detailed Audit Findings */}
            <div className="mt-5 grid gap-5 border-t border-ink/15 pt-5 md:grid-cols-2 md:divide-x md:divide-ink/15">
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
                    className={idx === 1 ? "md:pl-5" : ""}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-xs font-semibold text-ink">
                        {finding.code}
                      </span>
                      <StatusBadge status={finding.severity} />
                    </div>
                    <p className="mt-1.5 text-xs leading-relaxed text-graphite">
                      {finding.message}
                    </p>
                    {displayedSamples.length > 0 && (
                      <div className="mt-2.5 flex flex-wrap items-center gap-x-2 gap-y-1.5">
                        {displayedSamples.map((sample) => (
                          <span
                            key={sample}
                            className="border-b border-ink/25 pb-0.5 font-mono text-[10px] tabular-nums text-ink"
                          >
                            {sample}
                          </span>
                        ))}
                        {hiddenCount > 0 && !expandNegativeSamples && (
                          <button
                            type="button"
                            onClick={() => setExpandNegativeSamples(true)}
                            className="font-mono text-[10px] font-semibold text-ochre hover:underline"
                          >
                            +{hiddenCount} more
                          </button>
                        )}
                        {isNegativeFinding &&
                          expandNegativeSamples &&
                          hiddenCount > 0 && (
                            <button
                              type="button"
                              onClick={() => setExpandNegativeSamples(false)}
                              className="font-mono text-[10px] font-medium text-graphite hover:text-ink hover:underline"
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

            {quickJumps.length > 0 && (
              <div className="mt-5 flex flex-wrap items-center gap-3 border-t border-ink/15 pt-4">
                <span className="font-mono text-[10px] font-medium uppercase tracking-[0.12em] text-graphite">
                  Quick Jump:
                </span>
                {quickJumps.map((jump) => {
                  const isCurrent = safeHourIndex === jump.index;
                  return (
                    <button
                      key={jump.hourCode}
                      type="button"
                      onClick={() => setHourIndex(jump.index)}
                      className="atlas-btn px-3 py-1.5 font-mono text-xs font-medium"
                      data-active={isCurrent ? "true" : "false"}
                      aria-pressed={isCurrent}
                    >
                      {jump.label}
                    </button>
                  );
                })}
              </div>
            )}
          </section>
        ) : (
          <div className="space-y-5">
            {isWarn && (
              <div
                role="status"
                className="flex flex-wrap items-center justify-between gap-3 border-l-2 border-ochre bg-[rgba(180,83,9,0.04)] px-4 py-3 font-mono text-xs"
              >
                <div className="space-y-0.5">
                  <span className="font-semibold uppercase tracking-[0.1em] text-ochre">
                    GATE WARN · OPSD_NEGATIVE_PRICE ({negativePriceIndices.length}{" "}
                    HOURS, MIN{" "}
                    {formatPriceEur(
                      Number(instance.audit.summary.min_price_eur_mwh ?? 0)
                    )}
                    /MWh)
                  </span>
                  <p className="font-sans text-xs text-graphite">
                    Zero missing cells. Activated{" "}
                    <strong className="font-mono font-semibold text-ink">
                      {solverBackend}
                    </strong>{" "}
                    binary charge/discharge mutual exclusion (CBC MILP:{" "}
                    <strong className="font-mono font-semibold text-ink">
                      {cbcStatus ?? "N/A"}
                    </strong>
                    ), followed by GLOP LP shadow price extraction on fixed
                    binary modes (LP KKT gap {lpKktGapEur.toExponential(1)} EUR).
                  </p>
                </div>
                {negativePriceIndices.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      const minIdx = negativePriceIndices.reduce((best, idx) =>
                        (hourlySeries[idx]?.price_eur_mwh ?? 0) <
                        (hourlySeries[best]?.price_eur_mwh ?? 0)
                          ? idx
                          : best
                      );
                      setHourIndex(minIdx);
                    }}
                    className="atlas-btn px-3 py-1.5 font-mono text-[11px] font-medium text-ink"
                  >
                    Jump to Min Negative Price
                  </button>
                )}
              </div>
            )}

            <div className="grid grid-cols-1 gap-y-6 border-t border-ink/15 pt-6 sm:grid-cols-2 lg:grid-cols-4 lg:divide-x lg:divide-ink/15">
              <div className="lg:pr-6">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-[10px] font-medium uppercase tracking-[0.12em] text-graphite">
                    {cbcStatus !== null
                      ? "168h MILP+LP Cost"
                      : "168h LP Oracle Cost"}
                  </span>
                  <StatusBadge status={ortoolsRes.status} />
                </div>
                <div className="mt-2 font-serif text-4xl font-normal leading-none tracking-[-0.02em] tabular-nums text-cobalt">
                  {formatEur(ortoolsRes.objective_value)}
                </div>
                <div className="mt-2 space-y-0.5 font-mono text-[11px] tabular-nums text-graphite">
                  {cbcStatus !== null ? (
                    <>
                      <div>
                        CBC MILP:{" "}
                        <strong
                          className={
                            cbcStatus === "OPTIMAL"
                              ? "font-semibold text-forest"
                              : "font-semibold text-ochre"
                          }
                        >
                          {cbcStatus}
                        </strong>
                        {cbcStatus === "FEASIBLE" && " (not globally optimal)"}
                      </div>
                      <div>
                        GLOP LP (fixed modes): {glopStatus} · KKT gap{" "}
                        {lpKktGapEur.toExponential(1)} EUR
                      </div>
                    </>
                  ) : (
                    <>
                      <div>
                        GLOP LP:{" "}
                        <strong
                          className={
                            glopStatus === "OPTIMAL"
                              ? "font-semibold text-forest"
                              : "font-semibold text-ochre"
                          }
                        >
                          {glopStatus}
                        </strong>
                      </div>
                      <div>
                        LP KKT gap: {lpKktGapEur.toExponential(1)} EUR (
                        {kktScope === "global_convex_lp" &&
                        glopStatus === "OPTIMAL"
                          ? "global convex LP"
                          : "LP subproblem"}
                        )
                      </div>
                    </>
                  )}
                </div>
              </div>

              <div className="lg:px-6">
                <div className="font-mono text-[10px] font-medium uppercase tracking-[0.12em] text-graphite">
                  24h Day-Ahead Rolling MPC
                </div>
                <div className="mt-2 font-serif text-4xl font-normal leading-none tracking-[-0.02em] tabular-nums text-ink">
                  {formatEur(mpcRes?.objective_value ?? null)}
                </div>
                <div className="mt-2 font-mono text-xs tabular-nums text-graphite">
                  VoPI regret:{" "}
                  <strong className="font-medium text-ink">
                    {formatEur(instance.comparison.vopi_eur ?? null)}
                  </strong>{" "}
                  vs 168h
                </div>
              </div>

              <div className="lg:px-6">
                <div className="font-mono text-[10px] font-medium uppercase tracking-[0.12em] text-graphite">
                  Weekly Savings vs Greedy
                </div>
                <div className="mt-2 font-serif text-4xl font-normal leading-none tracking-[-0.02em] tabular-nums text-forest">
                  {formatEur(instance.comparison.savings_eur)}
                </div>
                <div className="mt-2 font-mono text-xs tabular-nums text-graphite">
                  {instance.comparison.savings_pct !== null
                    ? `${instance.comparison.savings_pct.toFixed(3)}% off ${formatEur(greedyRes.objective_value)}`
                    : "N/A"}
                </div>
              </div>

              <div className="lg:pl-6">
                <div className="font-mono text-[10px] font-medium uppercase tracking-[0.12em] text-graphite">
                  Thermal Peak Shaving
                </div>
                <div className="mt-2 font-serif text-4xl font-normal leading-none tracking-[-0.02em] tabular-nums text-ink">
                  {peakSummary
                    ? `${formatNumber(peakSummary.peakShavingMw)} MW`
                    : "N/A"}
                </div>
                <div className="mt-2 font-mono text-xs tabular-nums text-graphite">
                  {peakSummary
                    ? `${peakSummary.peakShavingPct.toFixed(2)}% off ${formatNumber(peakSummary.greedyPeakThermalMw)} MW peak`
                    : ""}
                </div>
              </div>
            </div>

            <p className="border-t border-ink/15 pt-3 text-xs leading-relaxed text-graphite">
              Model scope: Reported OPSD cost savings (EUR 4,388,545 across the
              four 168h weeks) are historical backtesting results under
              simplified copperplate and price-taker model assumptions, not
              realized grid-operator savings.
            </p>
          </div>
        )}
      </header>

      {/* Main 12-Col Layout: 8 cols Interactive 168h Chart + 4 cols Hourly Telemetry & Battery Gauge */}
      <div className="grid gap-8 lg:grid-cols-12">
        {/* Left 8 cols: Dual-Band 168h SVG Chart + Range Scrubber */}
        <section className="flex flex-col lg:col-span-8">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-ink/20 pb-2.5">
            <div className="flex flex-wrap items-center gap-4 font-mono text-[11px]">
              <span className="inline-flex items-center gap-1.5 font-semibold text-ink">
                <span className="h-0.5 w-3.5 bg-ink" aria-hidden="true" />
                Load (MW)
              </span>
              <button
                type="button"
                onClick={() => setShowNetLoad((v) => !v)}
                className={`inline-flex items-center gap-1.5 ${
                  showNetLoad
                    ? "font-medium text-ink"
                    : "text-graphite line-through"
                }`}
                aria-pressed={showNetLoad}
              >
                <span className="h-0.5 w-3.5 bg-cobalt" aria-hidden="true" />
                Net Load
              </button>
              <button
                type="button"
                onClick={() => setShowWind((v) => !v)}
                className={`inline-flex items-center gap-1.5 ${
                  showWind
                    ? "font-medium text-ink"
                    : "text-graphite line-through"
                }`}
                aria-pressed={showWind}
              >
                <span className="h-0.5 w-3.5 bg-forest" aria-hidden="true" />
                Wind
              </button>
              <button
                type="button"
                onClick={() => setShowSolar((v) => !v)}
                className={`inline-flex items-center gap-1.5 ${
                  showSolar
                    ? "font-medium text-ink"
                    : "text-graphite line-through"
                }`}
                aria-pressed={showSolar}
              >
                <span className="h-0.5 w-3.5 bg-ochre" aria-hidden="true" />
                Solar
              </button>
              {hasShadowPrices && (
                <button
                  type="button"
                  onClick={() => setShowShadowPrice((v) => !v)}
                  className={`inline-flex items-center gap-1.5 ${
                    showShadowPrice
                      ? "font-medium text-cobalt"
                      : "text-graphite line-through"
                  }`}
                  aria-pressed={showShadowPrice}
                >
                  <span
                    className="h-0.5 w-3.5 border-t-2 border-dashed border-cobalt"
                    aria-hidden="true"
                  />
                  LP Shadow Price
                </button>
              )}
            </div>
            <div className="font-mono text-[11px] tabular-nums text-graphite">
              {instance.metadata.start_timestamp.slice(0, 10)} to{" "}
              {instance.metadata.end_timestamp.slice(0, 10)} (hover or drag to
              scrub)
            </div>
          </div>

          <div className="atlas-canvas border-b border-ink/15 py-2">
            <svg
              ref={svgRef}
              viewBox={`0 0 ${SVG_W} ${SVG_H}`}
              role="img"
              aria-label={`168-hour load, renewable generation, day-ahead price, and LP shadow price for ${datasetKey}`}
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
                      stroke="#151412"
                      strokeOpacity={0.1}
                      strokeWidth={1}
                    />
                    <line
                      x1={x}
                      y1={BOT_Y0}
                      x2={x}
                      y2={BOT_Y0 + BOT_H}
                      stroke="#151412"
                      strokeOpacity={0.1}
                      strokeWidth={1}
                    />
                    {day < 7 && (
                      <text
                        x={x + 4}
                        y={BOT_Y0 + BOT_H + 18}
                        className="fill-graphite font-mono text-[10px]"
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
                      stroke="#151412"
                      strokeOpacity={0.07}
                      strokeWidth={1}
                    />
                    <text
                      x={PAD_L - 8}
                      y={y + 3}
                      textAnchor="end"
                      className="fill-graphite font-mono text-[10px]"
                    >
                      {formatPowerTick(val)}
                    </text>
                  </g>
                );
              })}

              <text
                x={PAD_L}
                y={TOP_Y0 - 7}
                className="fill-graphite font-mono text-[10px] font-medium uppercase tracking-[0.06em]"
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
                  stroke="#1D4ED8"
                  strokeWidth={1.75}
                  strokeDasharray="4 2"
                />
              )}
              {loadPath && (
                <path
                  d={loadPath}
                  fill="none"
                  stroke="#151412"
                  strokeWidth={2}
                />
              )}

              <rect
                x={PAD_L}
                y={TOP_Y0}
                width={PLOT_W}
                height={TOP_H}
                fill="none"
                stroke="#151412"
                strokeOpacity={0.22}
                strokeWidth={1}
              />

              {/* Lower Day-Ahead Price & LP Shadow Price Band */}
              <text
                x={PAD_L}
                y={BOT_Y0 - 8}
                className="fill-graphite font-mono text-[10px] font-medium uppercase tracking-[0.06em]"
              >
                Day-Ahead Price{showShadowPrice && hasShadowPrices ? " & LP Shadow Price" : ""} (EUR/MWh)
              </text>

              {priceDomain.min < 0 && (
                <rect
                  x={PAD_L}
                  y={zeroPriceY}
                  width={PLOT_W}
                  height={BOT_Y0 + BOT_H - zeroPriceY}
                  fill="#B45309"
                  opacity={0.08}
                />
              )}

              {showShadowPrice &&
                divergentShadowIndices.map((idx) => (
                  <rect
                    key={`div-${idx}`}
                    x={xForIndex(idx) - slotWidth / 2}
                    y={BOT_Y0}
                    width={Math.max(3, slotWidth)}
                    height={BOT_H}
                    fill="#1D4ED8"
                    opacity={0.08}
                  />
                ))}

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
                    opacity={0.24}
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
                        stroke={priceTick === 0 ? "#5C5852" : "#151412"}
                        strokeOpacity={priceTick === 0 ? 0.65 : 0.08}
                        strokeWidth={priceTick === 0 ? 1.1 : 1}
                        strokeDasharray={priceTick === 0 ? "3 3" : undefined}
                      />
                      <text
                        x={PAD_L - 8}
                        y={y + 3}
                        textAnchor="end"
                        className="fill-graphite font-mono text-[10px]"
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
                  stroke="#151412"
                  strokeWidth={1.75}
                />
              )}

              {showShadowPrice && shadowPricePath && (
                <path
                  d={shadowPricePath}
                  fill="none"
                  stroke="#1D4ED8"
                  strokeWidth={1.75}
                  strokeDasharray="5 2.5"
                />
              )}

              <rect
                x={PAD_L}
                y={BOT_Y0}
                width={PLOT_W}
                height={BOT_H}
                fill="none"
                stroke="#151412"
                strokeOpacity={0.22}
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
                    stroke="#1D4ED8"
                    strokeWidth={1.5}
                  />
                  {currentHour.load_mw !== null && (
                    <circle
                      cx={xForIndex(safeHourIndex)}
                      cy={yForPower(currentHour.load_mw)}
                      r={4}
                      fill="#1D4ED8"
                      stroke="#FFFFFF"
                      strokeWidth={1.5}
                    />
                  )}
                  {currentHour.price_eur_mwh !== null && (
                    <circle
                      cx={xForIndex(safeHourIndex)}
                      cy={yForPrice(currentHour.price_eur_mwh)}
                      r={4}
                      fill="#151412"
                      stroke="#FFFFFF"
                      strokeWidth={1.5}
                    />
                  )}
                  {showShadowPrice && currentHour.shadow_price_eur_mwh !== null && (
                    <circle
                      cx={xForIndex(safeHourIndex)}
                      cy={yForPrice(currentHour.shadow_price_eur_mwh)}
                      r={4}
                      fill="#1D4ED8"
                      stroke="#FFFFFF"
                      strokeWidth={1.5}
                    />
                  )}
                </g>
              )}
            </svg>
          </div>

          {/* Accessible Native Range Scrubber */}
          <div className="border-b border-ink/15 py-3.5 print:hidden">
            <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
              <label
                htmlFor="opsd-hour-scrubber"
                className="font-mono text-xs font-semibold tabular-nums text-ink"
              >
                Hour {safeHourIndex + 1} / {hourlySeries.length} (
                {currentHour
                  ? formatShortTimestamp(currentHour.timestamp)
                  : "N/A"}
                )
              </label>
              <div className="flex flex-wrap items-center gap-1.5">
                {divergentShadowIndices.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setHourIndex(divergentShadowIndices[0])}
                    className="atlas-btn px-2.5 py-0.5 font-mono text-[11px] font-medium text-cobalt"
                  >
                    Jump to €0.00 LP Shadow (H{divergentShadowIndices[0] + 1})
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setHourIndex((h) => Math.max(0, h - 1))}
                  className="atlas-btn px-2.5 py-0.5 font-mono text-xs"
                  aria-label="Previous hour"
                >
                  -1h
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setHourIndex((h) => Math.min(maxIndex, h + 1))
                  }
                  className="atlas-btn px-2.5 py-0.5 font-mono text-xs"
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
              className="atlas-scrubber"
              style={
                {
                  "--slider-progress": sliderProgressPct,
                } as React.CSSProperties
              }
            />
          </div>
        </section>

        {/* Right 4 cols: Hourly Telemetry + Battery SoC Gauge */}
        <aside className="flex flex-col gap-6 lg:col-span-4 lg:border-l lg:border-ink/15 lg:pl-6 print:border-l-0 print:pl-0">
          {/* Hourly Grid Telemetry */}
          <section
            aria-label="Hourly grid telemetry"
            className="border-b border-ink/15 pb-5"
          >
            <div className="mb-3 flex items-center justify-between border-b border-ink/20 pb-2">
              <h2 className="font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-ink">
                Hour {safeHourIndex + 1} Telemetry
              </h2>
              <StatusBadge status={instance.audit.status} />
            </div>

            {currentHour ? (
              <dl className="space-y-2 font-mono text-xs tabular-nums">
                <div className="flex justify-between">
                  <dt className="text-graphite">Timestamp</dt>
                  <dd className="font-semibold text-ink">
                    {formatShortTimestamp(currentHour.timestamp)}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-graphite">Total Load</dt>
                  <dd className="text-ink">
                    {formatNumber(currentHour.load_mw, 0)} MW
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-graphite">Solar / Wind</dt>
                  <dd className="text-ink">
                    {formatNumber(currentHour.solar_mw, 0)} /{" "}
                    {formatNumber(currentHour.wind_mw, 0)} MW
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-graphite">Net Load</dt>
                  <dd className="font-semibold text-cobalt">
                    {formatNumber(currentHour.net_load_mw, 0)} MW
                  </dd>
                </div>
                <div className="flex justify-between border-t border-ink/15 pt-2">
                  <dt className="text-graphite">Day-Ahead Price</dt>
                  {currentHour.price_eur_mwh === null ? (
                    <dd className="font-semibold text-vermilion">
                      MISSING (NaN)
                    </dd>
                  ) : (
                    <dd
                      className={`font-semibold ${
                        currentHour.price_eur_mwh < 0
                          ? "text-ochre"
                          : "text-ink"
                      }`}
                    >
                      {formatPriceEur(currentHour.price_eur_mwh)} / MWh
                    </dd>
                  )}
                </div>
                <div className="flex justify-between">
                  <dt className="text-graphite">LP Shadow Price</dt>
                  {currentHour.shadow_price_eur_mwh === null ? (
                    <dd className="text-graphite">N/A (Halted)</dd>
                  ) : (
                    <dd className="font-semibold text-cobalt">
                      {formatPriceEur(currentHour.shadow_price_eur_mwh)} / MWh
                    </dd>
                  )}
                </div>
                {currentHour.shadow_price_eur_mwh !== null &&
                  currentHour.price_eur_mwh !== null && (
                    <div className="flex justify-between text-[11px]">
                      <dt className="text-graphite">Dual Spread</dt>
                      {Math.abs(
                        currentHour.shadow_price_eur_mwh -
                          currentHour.price_eur_mwh
                      ) > 0.01 ? (
                        <dd className="font-medium text-cobalt">
                          {formatSigned(
                            currentHour.shadow_price_eur_mwh -
                              currentHour.price_eur_mwh,
                            2,
                            " EUR/MWh"
                          )}{" "}
                          (surplus)
                        </dd>
                      ) : (
                        <dd className="text-graphite">Tracks market price</dd>
                      )}
                    </div>
                  )}
              </dl>
            ) : (
              <p className="text-xs text-graphite">No hourly telemetry loaded.</p>
            )}
          </section>

          {/* Vertical Battery SoC Gauge + Hourly Dispatch */}
          <section
            aria-label="Battery state of charge and dispatch"
            className="border-b border-ink/15 pb-5"
          >
            <div className="mb-3 flex items-center justify-between border-b border-ink/20 pb-2">
              <h2 className="font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-ink">
                Battery SoC &amp; Dispatch
              </h2>
              <span className="font-mono text-[11px] tabular-nums text-graphite">
                Cap {formatNumber(batteryCap)} MWh
              </span>
            </div>

            {currentHour?.greedy && currentHour?.ortools ? (
              <div className="grid grid-cols-[126px_1fr] gap-4">
                {/* Vertical Battery SoC Column Gauge (168h LP vs 24h MPC vs Greedy) */}
                {(() => {
                  const mpcSoc = currentHour.mpc?.battery_soc_mwh ?? null;
                  const mpcSocPct =
                    mpcSoc !== null && batteryCap > 0
                      ? Math.min(100, (100 * mpcSoc) / batteryCap)
                      : 0;
                  return (
                    <div className="flex flex-col items-start">
                      <div className="atlas-canvas flex h-44 w-full items-end gap-2 border border-ink/15 p-2.5">
                        <div className="flex h-full flex-col justify-between font-mono text-[9px] tabular-nums text-graphite">
                          <span>100%</span>
                          <span>50%</span>
                          <span>0%</span>
                        </div>

                        <div className="flex h-full flex-1 flex-col items-center justify-end">
                          <div className="relative flex h-full w-full items-end border border-ink/20 bg-paper">
                            <div
                              className="atlas-bar w-full bg-cobalt"
                              style={{ height: `${ortoolsSocPct}%` }}
                              aria-label={`168h LP battery state of charge ${Math.round(ortoolsSocPct)} percent`}
                            />
                          </div>
                        </div>

                        {currentHour.mpc && (
                          <div className="flex h-full flex-1 flex-col items-center justify-end">
                            <div className="relative flex h-full w-full items-end border border-ink/20 bg-paper">
                              <div
                                className="atlas-bar w-full bg-forest"
                                style={{ height: `${mpcSocPct}%` }}
                                aria-label={`24h Rolling MPC battery state of charge ${Math.round(mpcSocPct)} percent`}
                              />
                            </div>
                          </div>
                        )}

                        <div className="flex h-full w-3.5 flex-col items-center justify-end">
                          <div className="relative flex h-full w-full items-end border border-ink/20 bg-paper">
                            <div
                              className="atlas-bar w-full bg-graphite"
                              style={{ height: `${greedySocPct}%` }}
                              aria-label={`Greedy static battery state of charge ${Math.round(greedySocPct)} percent`}
                            />
                          </div>
                        </div>
                      </div>
                      <div className="mt-1.5 flex w-full justify-between font-mono text-[10px] tabular-nums text-graphite">
                        <span className="font-semibold text-cobalt">
                          LP {Math.round(ortoolsSocPct)}%
                        </span>
                        {currentHour.mpc && (
                          <span className="font-semibold text-forest">
                            MPC {Math.round(mpcSocPct)}%
                          </span>
                        )}
                        <span>GR {Math.round(greedySocPct)}%</span>
                      </div>
                    </div>
                  );
                })()}

                {/* Hourly Dispatch Comparison */}
                <div className="flex flex-col justify-between space-y-2.5 font-mono text-xs tabular-nums">
                  <div className="border-l-2 border-cobalt pl-3">
                    <div className="text-[10px] font-semibold uppercase tracking-[0.08em] text-cobalt">
                      168h LP Oracle
                    </div>
                    <div className="mt-0.5 text-sm font-semibold text-ink">
                      {formatNumber(currentHour.ortools.thermal_mw, 0)} MW
                    </div>
                    <div className="text-[11px] text-ink">
                      {currentHour.ortools.battery_charge_mw > 0
                        ? `Charge +${formatNumber(currentHour.ortools.battery_charge_mw, 0)} MW`
                        : currentHour.ortools.battery_discharge_mw > 0
                          ? `Disch -${formatNumber(currentHour.ortools.battery_discharge_mw, 0)} MW`
                          : "Battery idle"}
                    </div>
                    <div className="text-[11px] text-graphite">
                      SoC {formatNumber(ortoolsSoc, 0)} MWh ·{" "}
                      {formatEur(currentHour.ortools.hourly_cost_eur)}/hr
                    </div>
                  </div>

                  {currentHour.mpc && (
                    <div className="border-l-2 border-forest pl-3">
                      <div className="text-[10px] font-semibold uppercase tracking-[0.08em] text-forest">
                        24h Day-Ahead MPC
                      </div>
                      <div className="mt-0.5 text-sm font-semibold text-ink">
                        {formatNumber(currentHour.mpc.thermal_mw, 0)} MW
                      </div>
                      <div className="text-[11px] text-graphite">
                        SoC {formatNumber(currentHour.mpc.battery_soc_mwh, 0)}{" "}
                        MWh · {formatEur(currentHour.mpc.hourly_cost_eur)}/hr
                      </div>
                    </div>
                  )}

                  <div className="border-l-2 border-ink/20 pl-3">
                    <div className="text-[10px] font-semibold uppercase tracking-[0.08em] text-graphite">
                      Greedy (0h Lookahead)
                    </div>
                    <div className="mt-0.5 text-sm font-semibold text-ink">
                      {formatNumber(currentHour.greedy.thermal_mw, 0)} MW
                    </div>
                    <div className="text-[11px] text-graphite">
                      Idle · {formatEur(currentHour.greedy.hourly_cost_eur)}/hr
                    </div>
                  </div>
                </div>
              </div>
            ) : (
              <div className="space-y-2 border-l-2 border-vermilion pl-3 text-xs">
                <p className="font-mono font-semibold text-vermilion">
                  DISPATCH NOT COMPUTED
                </p>
                <p className="leading-relaxed text-graphite">
                  Battery schedule is unavailable while the Pre-Solve Data Gate
                  is in FAIL state. Use the quick jump controls above to inspect
                  missing or negative price hours.
                </p>
              </div>
            )}
          </section>

          {/* 4-Regime Information Hierarchy & System Parameters */}
          <section
            aria-label="Dispatch information hierarchy and storage constraints"
            className="space-y-4 font-mono text-xs tabular-nums"
          >
            {!isBlocked && (
              <div className="border-b border-ink/15 pb-4">
                <h2 className="mb-2 text-[10px] font-semibold uppercase tracking-[0.12em] text-graphite">
                  168h Information Hierarchy
                </h2>
                <dl className="space-y-1.5">
                  <div className="flex justify-between">
                    <dt className="text-cobalt">168h LP Oracle</dt>
                    <dd className="font-semibold text-ink">
                      {formatEur(ortoolsRes.objective_value)}
                    </dd>
                  </div>
                  {mpcRes && (
                    <div className="flex justify-between">
                      <dt className="text-forest">24h Rolling MPC</dt>
                      <dd className="text-ink">
                        {formatEur(mpcRes.objective_value)}
                      </dd>
                    </div>
                  )}
                  {quantileRes && (
                    <div className="flex justify-between">
                      <dt className="text-ochre">Causal Quantile Arb</dt>
                      <dd className="text-ink">
                        {formatEur(quantileRes.objective_value)}
                      </dd>
                    </div>
                  )}
                  <div className="flex justify-between">
                    <dt className="text-graphite">Greedy No-Battery</dt>
                    <dd className="text-graphite">
                      {formatEur(greedyRes.objective_value)}
                    </dd>
                  </div>
                </dl>
              </div>
            )}

            {!isBlocked && (
              <div className="border-b border-ink/15 pb-4">
                <h2 className="mb-2 text-[10px] font-semibold uppercase tracking-[0.12em] text-graphite">
                  Solver Certification
                </h2>
                <dl className="space-y-1.5">
                  <div className="flex justify-between gap-2">
                    <dt className="text-graphite">Backend</dt>
                    <dd className="font-semibold text-ink">{solverBackend}</dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt className="text-graphite">CBC MILP Status</dt>
                    <dd
                      className={
                        cbcStatus === null
                          ? "text-graphite"
                          : cbcStatus === "OPTIMAL"
                            ? "font-semibold text-forest"
                            : "font-semibold text-ochre"
                      }
                    >
                      {cbcStatus === null
                        ? "Not used (convex LP)"
                        : cbcStatus === "OPTIMAL" && milpGloballyOptimal !== false
                          ? "OPTIMAL (global MILP)"
                          : `${cbcStatus} (not globally optimal)`}
                    </dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt className="text-graphite">GLOP LP Status</dt>
                    <dd
                      className={
                        glopStatus === "OPTIMAL"
                          ? "font-semibold text-forest"
                          : "font-semibold text-ochre"
                      }
                    >
                      {glopStatus}
                    </dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt className="text-graphite">GLOP LP KKT Gap</dt>
                    <dd className="text-ink">
                      {lpKktGapEur.toExponential(1)} EUR
                    </dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt className="text-graphite">KKT Scope</dt>
                    <dd className="text-right text-graphite">
                      {kktScope === "fixed_binary_lp_subproblem"
                        ? "Fixed-mode LP subproblem"
                        : "Global convex LP"}
                    </dd>
                  </div>
                </dl>
              </div>
            )}

            <div>
              <h2 className="mb-2.5 text-[10px] font-semibold uppercase tracking-[0.12em] text-graphite">
                System Constraints
              </h2>
              <dl className="grid grid-cols-2 gap-y-2">
                <dt className="text-graphite">Thermal Cap</dt>
                <dd className="text-right text-ink">
                  {formatNumber(instance.system.installed_thermal_capacity_mw)}{" "}
                  MW
                </dd>
                <dt className="text-graphite">Battery Cap</dt>
                <dd className="text-right text-ink">
                  {formatNumber(instance.system.battery_capacity_mwh)} MWh
                </dd>
                <dt className="text-graphite">Max Power</dt>
                <dd className="text-right text-ink">
                  {formatNumber(instance.system.battery_max_power_mw)} MW
                </dd>
                <dt className="text-graphite">Efficiency</dt>
                <dd className="text-right text-ink">
                  {Math.round(instance.system.battery_efficiency * 100)}%
                </dd>
              </dl>
            </div>
          </section>
        </aside>
      </div>

      {/* Print-Only Pre-Solve Audit Summary */}
      <section className="hidden print:block border-t border-ink pt-4 font-mono text-[11px]">
        <div className="font-semibold uppercase tracking-[0.12em] text-ink">
          Pre-Solve Data Gate Summary
        </div>
        <div className="mt-2 grid grid-cols-4 gap-4 tabular-nums">
          <div>
            <span className="text-graphite">Status: </span>
            <strong className="text-ink">{instance.audit.status}</strong>
          </div>
          <div>
            <span className="text-graphite">Errors / Warnings: </span>
            <strong className="text-ink">
              {instance.audit.error_count} / {instance.audit.warning_count}
            </strong>
          </div>
          <div>
            <span className="text-graphite">Missing Cells: </span>
            <strong className="text-ink">
              {String(instance.audit.summary.missing_cells ?? 0)}
            </strong>
          </div>
          <div>
            <span className="text-graphite">Divergent LP Dual Hours: </span>
            <strong className="text-ink">{divergentShadowIndices.length}</strong>
          </div>
        </div>
      </section>
    </div>
  );
}
