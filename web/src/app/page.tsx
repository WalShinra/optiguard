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
  const a32Row = cvrpRows.find((row) => row.instance === "A-n32-k5") ?? cvrpRows[0];

  return (
    <div className="space-y-8">
      {/* Direct Editorial Opening */}
      <section className="space-y-6">
        <div className="flex flex-col gap-4 border-b-2 border-rule-heavy pb-5 lg:flex-row lg:items-end lg:justify-between">
          <div className="max-w-2xl space-y-2">
            <h1 className="font-serif text-4xl font-medium tracking-tight text-ink sm:text-5xl">
              OptiGuard
            </h1>
            <p className="text-sm leading-relaxed text-slate sm:text-base">
              Pre-solve data checks, OR-Tools benchmarks, and distribution drift tracking on OPSD DE_LU electricity dispatch and CVRPLIB Augerat Set A routing.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Link
              href="/logistics/"
              className="lab-control inline-flex items-center px-4 py-2 font-mono text-xs font-semibold"
              data-active="accent"
            >
              INSPECT CVRP ROUTES
            </Link>
            <Link
              href="/energy/"
              className="lab-control inline-flex items-center px-4 py-2 font-mono text-xs font-semibold"
            >
              INSPECT OPSD DISPATCH
            </Link>
          </div>
        </div>

        {/* Open Typographic Metric Band (no boxed cards) */}
        <div className="grid grid-cols-1 gap-y-6 border-b border-rule pb-6 md:grid-cols-[1.35fr_1fr_0.9fr] md:divide-x md:divide-rule">
          <div className="md:pr-8">
            <div className="font-mono text-[11px] font-medium uppercase tracking-[0.1em] text-slate">
              OPSD Savings (Summer + Winter)
            </div>
            <div className="mt-2 font-mono text-[40px] font-semibold leading-none tracking-tight tabular-nums text-ink sm:text-[52px]">
              {formatEur(totalOpsdSavingsEur)}
            </div>
            <p className="mt-2.5 font-mono text-xs text-slate tabular-nums">
              OR-Tools LP vs greedy dispatch across two 168h weeks
            </p>
          </div>

          <div className="md:px-8">
            <div className="font-mono text-[11px] font-medium uppercase tracking-[0.1em] text-slate">
              A-n32-k5 Gap to BKS
            </div>
            <div className="mt-2 font-mono text-[40px] font-semibold leading-none tracking-tight tabular-nums text-pass sm:text-[52px]">
              {formatGapPct(a32Row?.ortools_gap_pct)}
            </div>
            <p className="mt-2.5 font-mono text-xs text-slate tabular-nums">
              OR-Tools distance {formatNumber(a32Row?.ortools_cost)} matches BKS{" "}
              {formatNumber(a32Row?.bks_cost)}
            </p>
          </div>

          <div className="flex flex-col justify-between md:pl-8">
            <div className="font-mono text-[11px] font-medium uppercase tracking-[0.1em] text-slate">
              Gate &amp; Drift State
            </div>
            <dl className="mt-2 space-y-1.5 font-mono text-xs tabular-nums">
              <div className="flex items-baseline justify-between gap-4">
                <dt className="text-slate">Pre-solve gate</dt>
                <dd className="font-semibold text-ink">
                  <span className="text-pass">{passInstances}/{totalInstances} PASS</span>
                  {" / "}
                  <span className="text-fail">{failInstances} BLOCKED</span>
                </dd>
              </div>
              <div className="flex items-baseline justify-between gap-4">
                <dt className="text-slate">OPSD demand PSI</dt>
                <dd className="font-semibold text-fail">
                  {benchmarks.opsd.drift.data_drift.demand_psi.toFixed(3)} (HIGH)
                </dd>
              </div>
              <div className="flex items-baseline justify-between gap-4">
                <dt className="text-slate">CVRP demand PSI</dt>
                <dd className="font-semibold text-fail">
                  {benchmarks.cvrp.drift.data_drift.demand_psi.toFixed(3)} (HIGH)
                </dd>
              </div>
            </dl>
          </div>
        </div>
      </section>

      {/* Immediate Interactive Benchmark Preview */}
      <OverviewLedger opsdRows={opsdRows} cvrpRows={cvrpRows} />

      {/* Compact CLI Block */}
      <CliSnippet />
    </div>
  );
}
