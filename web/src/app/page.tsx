import Link from "next/link";
import { loadBenchmarks, loadOpsdReport } from "@/lib/data";
import {
  buildEmpiricalEcdfComparison,
  computeTotalOpsdSavingsEur,
  formatCompact,
  formatEur,
  formatGapPct,
  formatNumber,
} from "@/lib/metrics";
import { CliSnippet } from "@/components/CliSnippet";
import { OverviewLedger } from "@/components/OverviewLedger";
import type { DriftStatus } from "@/lib/types";

function shortDriftLabel(status: DriftStatus): string {
  if (status === "HIGH_DRIFT") return "HIGH";
  if (status === "MODERATE_DRIFT") return "MOD";
  return "STABLE";
}

function driftToneClass(status: DriftStatus): string {
  if (status === "HIGH_DRIFT") return "text-ochre";
  if (status === "MODERATE_DRIFT") return "text-ochre";
  return "text-forest";
}

export default function OverviewPage() {
  const benchmarks = loadBenchmarks();
  const opsdReport = loadOpsdReport();
  const opsdRows = benchmarks.opsd.summary;
  const cvrpRows = benchmarks.cvrp.summary;

  const totalInstances = opsdRows.length + cvrpRows.length;
  const passInstances = [...opsdRows, ...cvrpRows].filter(
    (r) => r.audit_status === "PASS"
  ).length;
  const warnInstances = [...opsdRows, ...cvrpRows].filter(
    (r) => r.audit_status === "WARN"
  ).length;
  const failInstances = [...opsdRows, ...cvrpRows].filter(
    (r) => r.audit_status === "FAIL"
  ).length;

  const totalOpsdSavingsEur = computeTotalOpsdSavingsEur(opsdRows);
  const validOpsdWeeks = opsdRows.filter((row) => row.savings_eur !== null).length;

  // Mean CVRP gap across all 5 instances: OptiGuard ALNS-MIP vs OR-Tools
  const alnsGaps = cvrpRows
    .map((r) => r.alns_mip_gap_pct)
    .filter((v): v is number => typeof v === "number");
  const ortoolsGaps = cvrpRows
    .map((r) => r.ortools_gap_pct)
    .filter((v): v is number => typeof v === "number");
  const meanAlnsGap =
    alnsGaps.length > 0
      ? alnsGaps.reduce((a, b) => a + b, 0) / alnsGaps.length
      : null;
  const meanOrtoolsGap =
    ortoolsGaps.length > 0
      ? ortoolsGaps.reduce((a, b) => a + b, 0) / ortoolsGaps.length
      : null;

  // Real Empirical CDF from the 168h OPSD Summer vs Winter hourly load arrays (zero fake Gaussians)
  const summerLoads =
    opsdReport.instances.de_lu_summer_2020.solvers.ortools.schedule.map(
      (r) => r.load_mw
    );
  const winterLoads =
    opsdReport.instances.de_lu_winter_2020.solvers.ortools.schedule.map(
      (r) => r.load_mw
    );
  const ecdf = buildEmpiricalEcdfComparison(summerLoads, winterLoads, 56);

  const opsdPsi = benchmarks.opsd.drift.data_drift.demand_psi;
  const opsdW1 =
    benchmarks.opsd.drift.data_drift.wasserstein_1 ?? ecdf.wasserstein1;
  const opsdKs =
    benchmarks.opsd.drift.data_drift.ks_statistic ?? ecdf.ksStatistic;
  const opsdDriftShort = shortDriftLabel(benchmarks.opsd.drift.status);

  const W = 420;
  const H = 126;
  const PAD_L = 32;
  const PAD_R = 16;
  const PAD_T = 16;
  const PAD_B = 22;
  const plotW = W - PAD_L - PAD_R;
  const plotH = H - PAD_T - PAD_B;
  const spanX = ecdf.maxX - ecdf.minX || 1;
  const xFor = (v: number) => PAD_L + ((v - ecdf.minX) / spanX) * plotW;
  const yFor = (cdf: number) => PAD_T + plotH - cdf * plotH;

  const basePolyline = ecdf.points
    .map(
      (pt, i) =>
        `${i === 0 ? "M" : "L"}${xFor(pt.x).toFixed(1)},${yFor(pt.baselineCdf).toFixed(1)}`
    )
    .join(" ");
  const targetPolyline = ecdf.points
    .map(
      (pt, i) =>
        `${i === 0 ? "M" : "L"}${xFor(pt.x).toFixed(1)},${yFor(pt.targetCdf).toFixed(1)}`
    )
    .join(" ");
  const w1AreaPath =
    ecdf.points.length > 1
      ? `${basePolyline} ${ecdf.points
          .slice()
          .reverse()
          .map(
            (pt) => `L${xFor(pt.x).toFixed(1)},${yFor(pt.targetCdf).toFixed(1)}`
          )
          .join(" ")} Z`
      : "";
  const ksSvgX = xFor(ecdf.ksX);
  const ksY1 = yFor(ecdf.ksBaselineCdf);
  const ksY2 = yFor(ecdf.ksTargetCdf);

  return (
    <div className="space-y-12">
      {/* Hero Broadsheet: 7 / 5 asymmetric grid */}
      <section className="grid grid-cols-1 gap-8 border-b border-ink/20 pb-12 pt-4 lg:grid-cols-12 lg:items-end">
        <div className="space-y-5 lg:col-span-7">
          <div className="font-mono text-[11px] font-medium uppercase tracking-[0.14em] text-cobalt">
            RESEARCH LEDGER · PRE-SOLVE INTEGRITY &amp; COMBINATORIAL BENCHMARKS
          </div>
          <h1 className="font-serif text-5xl font-normal leading-[1.06] tracking-[-0.02em] text-ink sm:text-6xl">
            Verified optimization,
            <br />
            <em className="italic">before</em> the solver runs.
          </h1>
          <div className="max-w-[60ch] space-y-2 text-[15px] leading-relaxed text-graphite">
            <p>
              <strong className="font-medium text-ink">The problem:</strong>{" "}
              Optimization systems are only as reliable as their input data.
            </p>
            <p>
              <strong className="font-medium text-ink">The solution:</strong>{" "}
              OptiGuard validates, benchmarks, and monitors optimization
              pipelines before and after solver execution.
            </p>
          </div>
        </div>

        <div className="flex flex-col gap-3 lg:col-span-5 lg:items-end">
          <div className="flex flex-wrap gap-3">
            <Link
              href="/logistics/"
              className="inline-flex items-center border border-ink bg-ink px-5 py-3 font-mono text-[11px] font-medium uppercase tracking-[0.12em] text-paper transition-colors hover:bg-ink/90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cobalt"
            >
              INSPECT CVRP ROUTES →
            </Link>
            <Link
              href="/playground/"
              className="inline-flex items-center border border-ink bg-paper-bright px-5 py-3 font-mono text-[11px] font-medium uppercase tracking-[0.12em] text-ink transition-colors hover:bg-ink/[0.04] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cobalt"
            >
              LIVE BROWSER SOLVER
            </Link>
          </div>
          <div className="font-mono text-[11px] tabular-nums text-graphite">
            Pre-solve Gate:{" "}
            <span className="font-semibold text-forest">
              {passInstances}/{totalInstances} PASS
            </span>{" "}
            <span aria-hidden="true" className="text-ink/30">
              ·
            </span>{" "}
            <span className="font-semibold text-ochre">
              {warnInstances} WARN (CBC+GLOP)
            </span>{" "}
            <span aria-hidden="true" className="text-ink/30">
              ·
            </span>{" "}
            <span className="font-semibold text-vermilion">
              {failInstances} BLOCKED
            </span>
          </div>
        </div>
      </section>

      {/* Metrics Band + Real Empirical ECDF Wasserstein Drift Plot (4 / 3 / 5 columns) */}
      <section
        aria-label="Key benchmark metrics and empirical ECDF drift plot"
        className="grid grid-cols-1 gap-y-8 lg:grid-cols-12"
      >
        {/* Col 1: OPSD Savings */}
        <div className="flex flex-col justify-between lg:col-span-4 lg:border-r lg:border-ink/15 lg:pr-8">
          <div>
            <div className="font-mono text-[10px] font-medium uppercase tracking-[0.12em] text-graphite">
              OPSD BACKTEST SAVINGS ({validOpsdWeeks} 168H WEEKS)
            </div>
            <div className="mt-3 font-serif text-5xl font-normal leading-none tracking-[-0.02em] tabular-nums text-ink">
              {formatEur(totalOpsdSavingsEur)}
            </div>
          </div>
          <p className="mt-6 text-xs leading-relaxed text-graphite tabular-nums">
            Historical backtesting vs greedy baseline across {validOpsdWeeks}{" "}
            ENTSO-E weeks under simplified copperplate and price-taker
            assumptions, not realized grid-operator savings (including{" "}
            <strong className="font-medium text-ink">de_lu_spring_neg_2020</strong>
            , 18 negative-price hours down to -83.94 EUR/MWh). LP optimality
            certified through KKT strong duality; MILP optimality independently
            verified by CBC.
          </p>
        </div>

        {/* Col 2: CVRP Mean Gap to BKS (ALNS-MIP vs OR-Tools) */}
        <div className="flex flex-col justify-between lg:col-span-3 lg:border-r lg:border-ink/15 lg:px-8">
          <div>
            <div className="font-mono text-[10px] font-medium uppercase tracking-[0.12em] text-graphite">
              MEAN CVRP GAP TO BKS (1-SEED CI)
            </div>
            <div className="mt-3 font-serif text-5xl font-normal leading-none tracking-[-0.02em] tabular-nums text-forest">
              {formatGapPct(meanAlnsGap)}
            </div>
          </div>
          <p className="mt-6 text-xs leading-relaxed text-graphite tabular-nums">
            1-seed CI snapshot across 5 Set A and Set X instances:{" "}
            <strong className="font-medium text-ink">OPTIGUARD_ALNS_MIP</strong>{" "}
            (1,400 ms cap) vs Google{" "}
            <strong className="font-medium text-ink">
              OR-Tools ({formatGapPct(meanOrtoolsGap)}, 3,000 ms cap)
            </strong>
            , checked against Held-Karp and radial lower bounds. Separate
            offline 30-seed ALNS-MIP stability run (3,000 ms budget): 0.92% mean
            gap.
          </p>
        </div>

        {/* Col 3: Real Empirical ECDF + Wasserstein-1 Optimal Transport Area */}
        <div className="flex flex-col justify-between lg:col-span-5 lg:pl-8">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <Link
              href="/drift/"
              className="font-mono text-[10px] font-medium uppercase tracking-[0.12em] text-graphite transition-colors hover:text-cobalt"
            >
              EMPIRICAL ECDF &amp; WASSERSTEIN-1 DRIFT (MW)
            </Link>
            <span className="font-mono text-[11px] font-medium tabular-nums text-ochre">
              W1 {formatNumber(Math.round(opsdW1))} MW · KS {opsdKs.toFixed(2)}
            </span>
          </div>

          <div className="my-2">
            <svg
              viewBox={`0 0 ${W} ${H}`}
              role="img"
              aria-label={`Empirical cumulative distribution plot of real DE_LU Summer vs Winter 2020 hourly loads. Wasserstein-1 distance ${Math.round(opsdW1)} MW, KS statistic ${opsdKs.toFixed(3)}.`}
              className="h-auto w-full"
            >
              {/* Grid lines for CDF 0.0, 0.5, 1.0 */}
              {[0, 0.5, 1].map((lv) => {
                const y = yFor(lv);
                return (
                  <g key={lv}>
                    <line
                      x1={PAD_L}
                      y1={y}
                      x2={PAD_L + plotW}
                      y2={y}
                      stroke="#151412"
                      strokeOpacity={lv === 0 ? 0.3 : 0.08}
                      strokeWidth="1"
                    />
                    <text
                      x={PAD_L - 5}
                      y={y + 3}
                      textAnchor="end"
                      className="fill-graphite font-mono text-[9px]"
                    >
                      {lv.toFixed(1)}
                    </text>
                  </g>
                );
              })}

              {/* Shaded Wasserstein-1 area between Summer and Winter empirical CDFs */}
              {w1AreaPath && (
                <path d={w1AreaPath} fill="rgba(180, 83, 9, 0.14)" />
              )}

              {/* Summer 2020 empirical CDF (Cobalt dashed) */}
              <path
                d={basePolyline}
                fill="none"
                stroke="#1D4ED8"
                strokeWidth="1.7"
                strokeDasharray="4 2.5"
              />

              {/* Winter 2020 empirical CDF (Ochre solid) */}
              <path
                d={targetPolyline}
                fill="none"
                stroke="#B45309"
                strokeWidth="2"
              />

              {/* Exact Kolmogorov-Smirnov vertical supremum segment */}
              <line
                x1={ksSvgX}
                y1={ksY1}
                x2={ksSvgX}
                y2={ksY2}
                stroke="#151412"
                strokeWidth="1.4"
                strokeDasharray="2 2"
              />
              <circle cx={ksSvgX} cy={ksY1} r="2.5" fill="#1D4ED8" />
              <circle cx={ksSvgX} cy={ksY2} r="2.5" fill="#B45309" />

              {/* Real MW domain tick labels */}
              <text
                x={PAD_L}
                y={H - 5}
                textAnchor="start"
                className="fill-graphite font-mono text-[9px]"
              >
                {formatCompact(ecdf.minX)} MW
              </text>
              <text
                x={ksSvgX}
                y={H - 5}
                textAnchor="middle"
                className="fill-ink font-mono text-[9px] font-medium"
              >
                D_KS={opsdKs.toFixed(2)} at {formatCompact(ecdf.ksX)} MW
              </text>
              <text
                x={PAD_L + plotW}
                y={H - 5}
                textAnchor="end"
                className="fill-graphite font-mono text-[9px]"
              >
                {formatCompact(ecdf.maxX)} MW
              </text>
            </svg>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] tabular-nums text-graphite">
            <span>
              Summer → Winter PSI:{" "}
              <strong
                className={`font-semibold ${driftToneClass(benchmarks.opsd.drift.status)}`}
              >
                {opsdPsi.toFixed(3)} ({opsdDriftShort})
              </strong>
            </span>
            <span>
              <span className="text-cobalt">Summer ECDF</span> vs{" "}
              <span className="text-ochre">Winter ECDF</span> (168h real)
            </span>
          </div>
        </div>
      </section>

      {/* Benchmark Ledger with Dumbbell Plots */}
      <OverviewLedger opsdRows={opsdRows} cvrpRows={cvrpRows} />

      {/* Architectural CLI Colophon */}
      <CliSnippet />
    </div>
  );
}
