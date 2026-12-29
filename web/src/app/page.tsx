import Link from "next/link";
import { loadBenchmarks } from "@/lib/data";
import {
  computeTotalOpsdSavingsEur,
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
  const opsdRows = benchmarks.opsd.summary;
  const cvrpRows = benchmarks.cvrp.summary;

  const totalInstances = opsdRows.length + cvrpRows.length;
  const passInstances = [...opsdRows, ...cvrpRows].filter(
    (r) => r.audit_status === "PASS"
  ).length;
  const failInstances = [...opsdRows, ...cvrpRows].filter(
    (r) => r.audit_status === "FAIL"
  ).length;

  const totalOpsdSavingsEur = computeTotalOpsdSavingsEur(opsdRows);
  const summerRow = opsdRows.find((row) => row.instance === "de_lu_summer_2020");
  const winterRow = opsdRows.find((row) => row.instance === "de_lu_winter_2020");
  const a32Row = cvrpRows.find((row) => row.instance === "A-n32-k5") ?? cvrpRows[0];

  const opsdPsi = benchmarks.opsd.drift.data_drift.demand_psi;
  const cvrpPsi = benchmarks.cvrp.drift.data_drift.demand_psi;
  const opsdDriftShort = shortDriftLabel(benchmarks.opsd.drift.status);
  const cvrpDriftShort = shortDriftLabel(benchmarks.cvrp.drift.status);
  const a32Gap = a32Row?.ortools_gap_pct ?? null;
  const a32GapClass =
    a32Gap !== null && a32Gap <= 0.005
      ? "text-forest"
      : a32Gap !== null && a32Gap <= 10
        ? "text-cobalt"
        : "text-ochre";

  return (
    <div className="space-y-12">
      {/* Hero Broadsheet: 7 / 5 asymmetric grid */}
      <section className="grid grid-cols-1 gap-8 border-b border-ink/20 pb-12 pt-4 lg:grid-cols-12 lg:items-end">
        <div className="space-y-5 lg:col-span-7">
          <div className="font-mono text-[11px] font-medium uppercase tracking-[0.14em] text-cobalt">
            RESEARCH LEDGER · PRE-SOLVE INTEGRITY &amp; BENCHMARKS
          </div>
          <h1 className="font-serif text-5xl font-normal leading-[1.06] tracking-[-0.02em] text-ink sm:text-6xl">
            Verified optimization,
            <br />
            <em className="italic">before</em> the solver runs.
          </h1>
          <p className="max-w-[54ch] text-[15px] leading-relaxed text-graphite">
            Pre-solve data checks, OR-Tools benchmarks, and distribution drift
            tracking on OPSD DE_LU &amp; DK_1 electricity dispatch and CVRPLIB
            Augerat Set A &amp; Set X vehicle routing.
          </p>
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
              href="/energy/"
              className="inline-flex items-center border border-ink bg-paper-bright px-5 py-3 font-mono text-[11px] font-medium uppercase tracking-[0.12em] text-ink transition-colors hover:bg-ink/[0.04] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cobalt"
            >
              INSPECT OPSD DISPATCH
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
            <span className="font-semibold text-vermilion">
              {failInstances} BLOCKED
            </span>
          </div>
        </div>
      </section>

      {/* Metrics Band + Distribution Drift Atlas (4 / 3 / 5 columns) */}
      <section
        aria-label="Key benchmark metrics and drift atlas"
        className="grid grid-cols-1 gap-y-8 lg:grid-cols-12"
      >
        {/* Col 1: OPSD Savings */}
        <div className="flex flex-col justify-between lg:col-span-4 lg:border-r lg:border-ink/15 lg:pr-8">
          <div>
            <div className="font-mono text-[10px] font-medium uppercase tracking-[0.12em] text-graphite">
              OPSD SAVINGS (VALID 168H WEEKS)
            </div>
            <div className="mt-3 font-serif text-5xl font-normal leading-none tracking-[-0.02em] tabular-nums text-ink">
              {formatEur(totalOpsdSavingsEur)}
            </div>
          </div>
          <p className="mt-6 text-xs leading-relaxed text-graphite tabular-nums">
            OR-Tools GLOP LP vs greedy dispatch across{" "}
            {opsdRows.filter((row) => row.savings_eur !== null).length} 168h weeks
            {summerRow?.savings_eur !== null &&
            summerRow?.savings_eur !== undefined &&
            winterRow?.savings_eur !== null &&
            winterRow?.savings_eur !== undefined ? (
              <>
                {" "}
                (DE_LU Summer -{formatEur(Math.round(summerRow.savings_eur))} ·
                DE_LU Winter -{formatEur(Math.round(winterRow.savings_eur))}
                {(() => {
                  const dk1Row = opsdRows.find(
                    (row) => row.instance === "dk_1_summer_2020"
                  );
                  return dk1Row?.savings_eur !== null &&
                    dk1Row?.savings_eur !== undefined
                    ? ` · DK_1 Summer -${formatEur(Math.round(dk1Row.savings_eur))}`
                    : "";
                })()}
                ).
              </>
            ) : (
              "."
            )}
          </p>
        </div>

        {/* Col 2: A-n32-k5 Gap to BKS */}
        <div className="flex flex-col justify-between lg:col-span-3 lg:border-r lg:border-ink/15 lg:px-8">
          <div>
            <div className="font-mono text-[10px] font-medium uppercase tracking-[0.12em] text-graphite">
              {(a32Row?.instance ?? "A-n32-k5").toUpperCase()} GAP TO BKS
            </div>
            <div
              className={`mt-3 font-serif text-5xl font-normal leading-none tracking-[-0.02em] tabular-nums ${a32GapClass}`}
            >
              {formatGapPct(a32Row?.ortools_gap_pct)}
            </div>
          </div>
          <p className="mt-6 text-xs leading-relaxed text-graphite tabular-nums">
            OR-Tools distance{" "}
            <strong className="font-medium text-ink">
              {formatNumber(a32Row?.ortools_cost)}
            </strong>{" "}
            {a32Gap !== null && a32Gap <= 0.005 ? "matches" : "vs"} Best Known
            Solution{" "}
            <strong className="font-medium text-ink">
              {formatNumber(a32Row?.bks_cost)}
            </strong>
            .
          </p>
        </div>

        {/* Col 3: Distribution Drift Atlas SVG */}
        <div className="flex flex-col justify-between lg:col-span-5 lg:pl-8">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <Link
              href="/drift/"
              className="font-mono text-[10px] font-medium uppercase tracking-[0.12em] text-graphite transition-colors hover:text-cobalt"
            >
              DISTRIBUTION DRIFT ATLAS (PSI)
            </Link>
            <span className="font-mono text-[11px] font-medium tabular-nums text-ochre">
              OPSD {opsdPsi.toFixed(3)} · CVRP {cvrpPsi.toFixed(3)}
            </span>
          </div>

          <div className="my-2">
            <svg
              viewBox="0 0 420 120"
              role="img"
              aria-label={`Distribution drift density plot showing baseline and shifted demand curves. OPSD PSI ${opsdPsi.toFixed(3)}, CVRP PSI ${cvrpPsi.toFixed(3)}.`}
              className="h-auto w-full"
            >
              {/* Horizontal baseline axis */}
              <line
                x1="20"
                y1="105"
                x2="400"
                y2="105"
                stroke="#151412"
                strokeOpacity="0.25"
                strokeWidth="1"
              />

              {/* Baseline Gaussian curve (left) */}
              <path
                d="M 45 105 C 88 105 110 34 145 34 C 180 34 202 105 245 105 Z"
                fill="rgba(29, 78, 216, 0.08)"
              />
              <path
                d="M 45 105 C 88 105 110 34 145 34 C 180 34 202 105 245 105"
                fill="none"
                stroke="#1D4ED8"
                strokeWidth="1.6"
                strokeDasharray="4 3"
              />
              <text
                x="145"
                y="24"
                textAnchor="middle"
                fill="#1D4ED8"
                className="font-mono text-[10px]"
              >
                Baseline
              </text>

              {/* Shifted Gaussian curve (right) */}
              <path
                d="M 165 105 C 215 105 242 28 280 28 C 318 28 345 105 395 105 Z"
                fill="rgba(180, 83, 9, 0.12)"
              />
              <path
                d="M 165 105 C 215 105 242 28 280 28 C 318 28 345 105 395 105"
                fill="none"
                stroke="#B45309"
                strokeWidth="2"
              />
              <text
                x="280"
                y="18"
                textAnchor="middle"
                fill="#B45309"
                className="font-mono text-[10px] font-medium"
              >
                Shifted ({opsdDriftShort})
              </text>
            </svg>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] tabular-nums text-graphite">
            <span>
              OPSD demand PSI:{" "}
              <strong
                className={`font-semibold ${driftToneClass(benchmarks.opsd.drift.status)}`}
              >
                {opsdPsi.toFixed(3)} ({opsdDriftShort})
              </strong>
            </span>
            <span>
              CVRP demand PSI:{" "}
              <strong
                className={`font-semibold ${driftToneClass(benchmarks.cvrp.drift.status)}`}
              >
                {cvrpPsi.toFixed(3)} ({cvrpDriftShort})
              </strong>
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
