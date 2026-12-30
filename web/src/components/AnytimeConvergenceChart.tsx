"use client";

import { useMemo, useRef, useState } from "react";
import type {
  CvrpConvergenceProfile,
  CvrpMetaheuristicName,
  MetaheuristicProfile,
} from "@/lib/types";
import { formatGapPct, formatNumber } from "@/lib/metrics";

interface AnytimeConvergenceChartProps {
  profile: CvrpConvergenceProfile;
}

const META_ORDER: CvrpMetaheuristicName[] = [
  "OPTIGUARD_ALNS_MIP",
  "GUIDED_LOCAL_SEARCH",
  "SIMULATED_ANNEALING",
  "TABU_SEARCH",
];

const META_STYLE: Record<
  CvrpMetaheuristicName,
  { label: string; shortLabel: string; color: string; dash?: string }
> = {
  OPTIGUARD_ALNS_MIP: {
    label: "OptiGuard ALNS-MIP",
    shortLabel: "ALNS-MIP",
    color: "#6D28D9",
  },
  GUIDED_LOCAL_SEARCH: {
    label: "Guided Local Search",
    shortLabel: "GLS",
    color: "#1D4ED8",
    dash: "8 3",
  },
  SIMULATED_ANNEALING: {
    label: "Simulated Annealing",
    shortLabel: "SA",
    color: "#B45309",
    dash: "5 3",
  },
  TABU_SEARCH: {
    label: "Tabu Search",
    shortLabel: "TABU",
    color: "#15803D",
    dash: "2 2",
  },
};

function incumbentAtTime(
  mp: MetaheuristicProfile,
  timeMs: number
): number | null {
  if (!mp.trajectory.length) return mp.final_cost;
  let current: number | null = null;
  for (const pt of mp.trajectory) {
    if (pt.elapsed_ms <= timeMs) {
      current = pt.cost;
    } else {
      break;
    }
  }
  return current;
}

export function AnytimeConvergenceChart({
  profile,
}: AnytimeConvergenceChartProps) {
  const [scaleMode, setScaleMode] = useState<"linear" | "log">("linear");
  const [scrubMs, setScrubMs] = useState<number | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);

  const SVG_W = 860;
  const SVG_H = 264;
  const PAD_L = 62;
  const PAD_R = 82;
  const PAD_T = 22;
  const PAD_B = 36;
  const PLOT_W = SVG_W - PAD_L - PAD_R;
  const PLOT_H = SVG_H - PAD_T - PAD_B;

  const maxTimeMs = useMemo(() => {
    const runtimes = META_ORDER.map(
      (m) => profile.metaheuristics[m]?.runtime_ms ?? 0
    );
    return Math.max(profile.time_limit_ms, ...runtimes, 100);
  }, [profile]);

  const minLogMs = 5;

  const costDomain = useMemo(() => {
    const costs: number[] = [];
    if (profile.bks_cost !== null) costs.push(profile.bks_cost);
    for (const m of META_ORDER) {
      const mp = profile.metaheuristics[m];
      if (!mp) continue;
      for (const pt of mp.trajectory) {
        costs.push(pt.cost);
      }
      if (mp.final_cost !== null) costs.push(mp.final_cost);
    }
    if (costs.length === 0) return { min: 0, max: 100 };
    const rawMin = Math.min(...costs);
    const rawMax = Math.max(...costs);
    const span = Math.max(10, rawMax - rawMin);
    return {
      min: Math.max(0, rawMin - span * 0.08),
      max: rawMax + span * 0.08,
    };
  }, [profile]);

  const xForMs = (ms: number): number => {
    const clamped = Math.max(0, Math.min(maxTimeMs, ms));
    if (scaleMode === "log") {
      const logMin = Math.log10(minLogMs);
      const logMax = Math.log10(Math.max(minLogMs * 2, maxTimeMs));
      const v = Math.log10(Math.max(minLogMs, clamped));
      return PAD_L + ((v - logMin) / (logMax - logMin || 1)) * PLOT_W;
    }
    return PAD_L + (clamped / (maxTimeMs || 1)) * PLOT_W;
  };

  const msForSvgX = (svgX: number): number => {
    const frac = Math.max(0, Math.min(1, (svgX - PAD_L) / PLOT_W));
    if (scaleMode === "log") {
      const logMin = Math.log10(minLogMs);
      const logMax = Math.log10(Math.max(minLogMs * 2, maxTimeMs));
      return Math.pow(10, logMin + frac * (logMax - logMin));
    }
    return frac * maxTimeMs;
  };

  const yForCost = (cost: number): number => {
    const span = costDomain.max - costDomain.min || 1;
    return PAD_T + PLOT_H - ((cost - costDomain.min) / span) * PLOT_H;
  };

  const xTicks = useMemo(() => {
    if (scaleMode === "log") {
      return [10, 30, 100, 300, 1000, Math.round(maxTimeMs)].filter(
        (v, i, arr) => v <= maxTimeMs && arr.indexOf(v) === i
      );
    }
    const step = maxTimeMs <= 1000 ? 200 : 500;
    const ticks: number[] = [];
    for (let t = 0; t <= maxTimeMs; t += step) {
      ticks.push(t);
    }
    if (ticks[ticks.length - 1] < maxTimeMs - step * 0.25) {
      ticks.push(Math.round(maxTimeMs));
    }
    return ticks;
  }, [scaleMode, maxTimeMs]);

  const yTicks = useMemo(() => {
    return [0, 0.25, 0.5, 0.75, 1].map((frac) =>
      Math.round(costDomain.min + frac * (costDomain.max - costDomain.min))
    );
  }, [costDomain]);

  const series = useMemo(() => {
    return META_ORDER.map((meta) => {
      const mp = profile.metaheuristics[meta];
      const pts = mp?.trajectory ?? [];
      let pathD = "";
      if (pts.length > 0) {
        const firstX = xForMs(pts[0].elapsed_ms);
        const firstY = yForCost(pts[0].cost);
        pathD = `M${firstX.toFixed(1)},${firstY.toFixed(1)}`;
        for (let i = 1; i < pts.length; i += 1) {
          const nextX = xForMs(pts[i].elapsed_ms);
          const nextY = yForCost(pts[i].cost);
          // Step-function anytime incumbent curve
          pathD += ` H${nextX.toFixed(1)} V${nextY.toFixed(1)}`;
        }
        const endX = xForMs(Math.min(maxTimeMs, Math.max(mp.runtime_ms, profile.time_limit_ms)));
        pathD += ` H${endX.toFixed(1)}`;
      }
      return {
        meta,
        mp,
        style: META_STYLE[meta],
        pathD,
        endX: xForMs(Math.min(maxTimeMs, Math.max(mp?.runtime_ms ?? 0, profile.time_limit_ms))),
        endY:
          mp?.final_cost !== null && mp?.final_cost !== undefined
            ? yForCost(mp.final_cost)
            : null,
      };
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile, scaleMode, costDomain, maxTimeMs]);

  function handlePointerMove(clientX: number) {
    const svg = svgRef.current;
    if (!svg) return;
    const rect = svg.getBoundingClientRect();
    const svgX = ((clientX - rect.left) / rect.width) * SVG_W;
    setScrubMs(Math.round(msForSvgX(svgX)));
  }

  return (
    <section
      aria-label="Anytime convergence profile across OptiGuard ALNS-MIP and three OR-Tools metaheuristics"
      className="space-y-4 border-t border-ink/80 pt-6"
    >
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1">
          <div className="font-mono text-[10px] font-medium uppercase tracking-[0.14em] text-cobalt">
            1-SEED CI SNAPSHOT · ALNS-MIP (1,400 MS CAP) &amp; OR-TOOLS ({formatNumber(profile.time_limit_ms)} MS CAP)
          </div>
          <h2 className="font-serif text-[26px] font-normal text-ink sm:text-3xl">
            Anytime Convergence Profile
          </h2>
          <p className="text-xs text-graphite">
            Incumbent route distance versus elapsed search time (ms) in the
            1-seed CI snapshot: OPTIGUARD_ALNS_MIP under a 1,400 ms cap
            alongside three Google OR-Tools metaheuristics (Guided Local
            Search, Simulated Annealing, and Tabu Search) under a 3,000 ms cap
            each, averaging 0.93% vs 4.62% mean gap to BKS across the 5
            instances.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-4 print:hidden">
          <div className="flex flex-wrap items-center gap-4 font-mono text-[11px]">
            {META_ORDER.map((meta) => {
              const st = META_STYLE[meta];
              return (
                <span
                  key={meta}
                  className="inline-flex items-center gap-1.5 text-ink"
                >
                  <svg
                    width="18"
                    height="6"
                    aria-hidden="true"
                    className="overflow-visible"
                  >
                    <line
                      x1="0"
                      y1="3"
                      x2="18"
                      y2="3"
                      stroke={st.color}
                      strokeWidth="2"
                      strokeDasharray={st.dash}
                    />
                  </svg>
                  <span>{st.shortLabel}</span>
                </span>
              );
            })}
            <span className="inline-flex items-center gap-1.5 text-graphite">
              <svg width="18" height="6" aria-hidden="true">
                <line
                  x1="0"
                  y1="3"
                  x2="18"
                  y2="3"
                  stroke="#151412"
                  strokeWidth="1.2"
                  strokeDasharray="4 3"
                />
              </svg>
              <span>BKS</span>
            </span>
          </div>

          <div
            className="inline-flex border border-ink/25 font-mono text-[10px]"
            role="group"
            aria-label="Convergence time axis scale"
          >
            <button
              type="button"
              onClick={() => setScaleMode("linear")}
              aria-pressed={scaleMode === "linear"}
              className={`px-2.5 py-1 uppercase tracking-[0.06em] ${
                scaleMode === "linear"
                  ? "bg-ink text-paper"
                  : "text-graphite hover:text-ink"
              }`}
            >
              Linear ms
            </button>
            <button
              type="button"
              onClick={() => setScaleMode("log")}
              aria-pressed={scaleMode === "log"}
              className={`border-l border-ink/25 px-2.5 py-1 uppercase tracking-[0.06em] ${
                scaleMode === "log"
                  ? "bg-ink text-paper"
                  : "text-graphite hover:text-ink"
              }`}
            >
              Log ms
            </button>
          </div>
        </div>
      </div>

      {/* Tufte-style SVG Plot */}
      <div className="atlas-canvas border-y border-ink/15 py-2">
        <svg
          ref={svgRef}
          viewBox={`0 0 ${SVG_W} ${SVG_H}`}
          role="img"
          aria-label={`Anytime convergence chart for ${profile.instance_name} comparing OptiGuard ALNS-MIP, Guided Local Search, Simulated Annealing, and Tabu Search against BKS ${profile.bks_cost ?? "N/A"}`}
          className="h-auto w-full cursor-crosshair select-none"
          onPointerMove={(e) => handlePointerMove(e.clientX)}
          onPointerLeave={() => setScrubMs(null)}
        >
          {/* Horizontal gridlines */}
          {yTicks.map((val, idx) => {
            const y = yForCost(val);
            return (
              <g key={`y-${idx}-${val}`}>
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
                  {formatNumber(val)}
                </text>
              </g>
            );
          })}

          {/* Vertical time ticks */}
          {xTicks.map((ms) => {
            const x = xForMs(ms);
            return (
              <g key={`x-${ms}`}>
                <line
                  x1={x}
                  y1={PAD_T}
                  x2={x}
                  y2={PAD_T + PLOT_H}
                  stroke="#151412"
                  strokeOpacity={0.07}
                  strokeWidth={1}
                />
                <text
                  x={x}
                  y={PAD_T + PLOT_H + 18}
                  textAnchor="middle"
                  className="fill-graphite font-mono text-[10px]"
                >
                  {formatNumber(ms)} ms
                </text>
              </g>
            );
          })}

          {/* Axis hairline frame (Tufte left + bottom axis) */}
          <line
            x1={PAD_L}
            y1={PAD_T}
            x2={PAD_L}
            y2={PAD_T + PLOT_H}
            stroke="#151412"
            strokeOpacity={0.35}
            strokeWidth={1}
          />
          <line
            x1={PAD_L}
            y1={PAD_T + PLOT_H}
            x2={PAD_L + PLOT_W}
            y2={PAD_T + PLOT_H}
            stroke="#151412"
            strokeOpacity={0.35}
            strokeWidth={1}
          />

          {/* Axis Title */}
          <text
            x={PAD_L}
            y={13}
            className="fill-graphite font-mono text-[10px] uppercase tracking-[0.06em]"
          >
            Route Distance (EUC_2D)
          </text>

          {/* Dashed Horizontal BKS Reference Line */}
          {profile.bks_cost !== null && (
            <g>
              <line
                x1={PAD_L}
                y1={yForCost(profile.bks_cost)}
                x2={PAD_L + PLOT_W}
                y2={yForCost(profile.bks_cost)}
                stroke="#151412"
                strokeOpacity={0.75}
                strokeWidth={1.25}
                strokeDasharray="5 4"
              />
              <text
                x={PAD_L + PLOT_W + 6}
                y={yForCost(profile.bks_cost) + 3}
                className="fill-ink font-mono text-[10px] font-semibold"
              >
                BKS {formatNumber(profile.bks_cost)}
              </text>
            </g>
          )}

          {/* Metaheuristic Step Trajectories */}
          {series.map(({ meta, mp, style, pathD }) => {
            if (!mp || !pathD) return null;
            const isBest = profile.best_metaheuristic === meta;
            const pts = mp.trajectory;
            const showAllDots = pts.length <= 30;
            const markerPoints = showAllDots
              ? pts
              : [pts[0], pts[Math.floor(pts.length / 2)], pts[pts.length - 1]];

            return (
              <g key={meta}>
                <path
                  d={pathD}
                  fill="none"
                  stroke={style.color}
                  strokeWidth={isBest ? 2.2 : 1.75}
                  strokeDasharray={style.dash}
                  opacity={isBest ? 1 : 0.88}
                />
                {markerPoints.map((pt, idx) => (
                  <circle
                    key={`${meta}-pt-${idx}`}
                    cx={xForMs(pt.elapsed_ms)}
                    cy={yForCost(pt.cost)}
                    r={idx === markerPoints.length - 1 ? 3 : 2}
                    fill="#FFFFFF"
                    stroke={style.color}
                    strokeWidth={1.5}
                  />
                ))}
              </g>
            );
          })}

          {/* Interactive Hover Hairline */}
          {scrubMs !== null && (
            <g className="pointer-events-none">
              <line
                x1={xForMs(scrubMs)}
                y1={PAD_T}
                x2={xForMs(scrubMs)}
                y2={PAD_T + PLOT_H}
                stroke="#151412"
                strokeOpacity={0.45}
                strokeWidth={1}
                strokeDasharray="2 2"
              />
              {META_ORDER.map((meta) => {
                const mp = profile.metaheuristics[meta];
                if (!mp) return null;
                const val = incumbentAtTime(mp, scrubMs);
                if (val === null) return null;
                return (
                  <circle
                    key={`scrub-${meta}`}
                    cx={xForMs(scrubMs)}
                    cy={yForCost(val)}
                    r={3.5}
                    fill={META_STYLE[meta].color}
                    stroke="#FFFFFF"
                    strokeWidth={1.5}
                  />
                );
              })}
            </g>
          )}
        </svg>
      </div>

      {/* Live Scrub Telemetry Strip */}
      <div className="flex flex-wrap items-center justify-between gap-3 font-mono text-[11px] tabular-nums text-graphite print:hidden">
        {scrubMs !== null ? (
          <>
            <span>
              At <strong className="font-semibold text-ink">{formatNumber(scrubMs)} ms</strong>:
            </span>
            <div className="flex flex-wrap items-center gap-5">
              {META_ORDER.map((meta) => {
                const mp = profile.metaheuristics[meta];
                const val = mp ? incumbentAtTime(mp, scrubMs) : null;
                return (
                  <span key={`readout-${meta}`}>
                    <span style={{ color: META_STYLE[meta].color }} className="font-semibold">
                      {META_STYLE[meta].shortLabel}:
                    </span>{" "}
                    <strong className="font-semibold text-ink">
                      {val !== null ? formatNumber(val) : "searching"}
                    </strong>
                  </span>
                );
              })}
            </div>
          </>
        ) : (
          <span>
            Hover chart to read incumbent distance at any elapsed millisecond.
          </span>
        )}
      </div>

      {/* Compact Metaheuristic Comparison Row */}
      <div
        tabIndex={0}
        role="region"
        aria-labelledby="convergence-comparison-caption"
        className="atlas-table-region"
      >
        <table className="w-full border-collapse text-left font-mono text-xs tabular-nums">
          <caption id="convergence-comparison-caption" className="sr-only">
            Comparison of final distance, BKS gap, improvement checkpoints,
            vehicles used, and runtime across OptiGuard ALNS-MIP and three
            OR-Tools metaheuristics
          </caption>
          <thead>
            <tr className="border-b border-ink/15 text-[10px] font-medium uppercase tracking-[0.12em] text-graphite">
              <th scope="col" className="py-2.5 pr-4 font-medium">
                Metaheuristic
              </th>
              <th scope="col" className="px-4 py-2.5 text-right font-medium">
                Final Distance
              </th>
              <th scope="col" className="px-4 py-2.5 text-right font-medium">
                Gap to BKS
              </th>
              <th scope="col" className="px-4 py-2.5 text-right font-medium">
                Checkpoints
              </th>
              <th scope="col" className="px-4 py-2.5 text-right font-medium">
                Trucks
              </th>
              <th scope="col" className="px-4 py-2.5 text-right font-medium">
                Runtime
              </th>
              <th scope="col" className="py-2.5 pl-4 text-right font-medium">
                Rank
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-ink/15">
            {META_ORDER.map((meta) => {
              const mp = profile.metaheuristics[meta];
              if (!mp) return null;
              const isBest = profile.best_metaheuristic === meta;
              const st = META_STYLE[meta];
              return (
                <tr
                  key={meta}
                  className={isBest ? "bg-ink/[0.03]" : undefined}
                >
                  <th
                    scope="row"
                    className="whitespace-nowrap py-2.5 pr-4 font-medium text-ink"
                  >
                    <span className="inline-flex items-center gap-2">
                      <span
                        className="inline-block h-2 w-2 rounded-full"
                        style={{ backgroundColor: st.color }}
                        aria-hidden="true"
                      />
                      <span>{meta}</span>
                    </span>
                  </th>
                  <td className="whitespace-nowrap px-4 py-2.5 text-right font-semibold text-ink">
                    {formatNumber(mp.final_cost)}
                  </td>
                  <td
                    className={`whitespace-nowrap px-4 py-2.5 text-right font-semibold ${
                      mp.gap_to_bks_pct !== null && mp.gap_to_bks_pct <= 0.005
                        ? "text-forest"
                        : "text-cobalt"
                    }`}
                  >
                    {formatGapPct(mp.gap_to_bks_pct)}
                  </td>
                  <td className="whitespace-nowrap px-4 py-2.5 text-right text-graphite">
                    {mp.trajectory.length}
                  </td>
                  <td className="whitespace-nowrap px-4 py-2.5 text-right text-graphite">
                    {mp.vehicles_used ?? "N/A"}
                  </td>
                  <td className="whitespace-nowrap px-4 py-2.5 text-right text-graphite">
                    {formatNumber(mp.runtime_ms, 1)} ms
                  </td>
                  <td className="whitespace-nowrap py-2.5 pl-4 text-right">
                    {isBest ? (
                      <span className="font-semibold uppercase tracking-[0.08em] text-forest">
                        BEST
                      </span>
                    ) : (
                      <span className="text-graphite">
                        +{formatNumber(
                          mp.final_cost !== null &&
                            profile.metaheuristics[
                              profile.best_metaheuristic ?? meta
                            ]?.final_cost !== null
                            ? mp.final_cost -
                                (profile.metaheuristics[
                                  profile.best_metaheuristic ?? meta
                                ].final_cost as number)
                            : 0
                        )}
                      </span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* ALNS Adaptive Operator Weights & Route-Pool MILP Telemetry */}
      {profile.metaheuristics.OPTIGUARD_ALNS_MIP?.operator_stats && (
        <div className="flex flex-wrap items-center justify-between gap-4 border-t border-ink/15 pt-3 font-mono text-[11px] tabular-nums text-graphite">
          <div className="flex flex-wrap items-center gap-4">
            <span className="font-semibold uppercase tracking-[0.08em] text-ink">
              ALNS-MIP Telemetry:
            </span>
            <span>
              Iters:{" "}
              <strong className="text-ink">
                {formatNumber(
                  profile.metaheuristics.OPTIGUARD_ALNS_MIP.operator_stats
                    .iterations ?? 0
                )}
              </strong>
            </span>
            <span>
              Elite Route Pool:{" "}
              <strong className="text-ink">
                {formatNumber(
                  profile.metaheuristics.OPTIGUARD_ALNS_MIP.operator_stats
                    .elite_route_pool_size ?? 0
                )}{" "}
                routes
              </strong>
            </span>
            <span>
              Set-Partitioning MIP:{" "}
              <strong
                className={
                  profile.metaheuristics.OPTIGUARD_ALNS_MIP.operator_stats
                    .mip_recombined
                    ? "text-forest"
                    : "text-ink"
                }
              >
                {profile.metaheuristics.OPTIGUARD_ALNS_MIP.operator_stats
                  .mip_recombined
                  ? "RECOMBINED NEW INCUMBENT"
                  : "VERIFIED POOL"}
              </strong>
            </span>
          </div>

          {profile.held_karp_lb !== null && profile.held_karp_lb !== undefined && (
            <div>
              Held-Karp + Radial LB:{" "}
              <strong className="text-ink">
                {formatNumber(profile.held_karp_lb)}
              </strong>{" "}
              ≤ BKS{" "}
              <strong className="text-ink">
                {formatNumber(profile.bks_cost)}
              </strong>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
