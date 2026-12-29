import Link from "next/link";
import { loadBenchmarks } from "@/lib/data";
import { formatEur, formatNumber } from "@/lib/metrics";
import { StatusBadge } from "@/components/StatusBadge";
import { CliSnippet } from "@/components/CliSnippet";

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

  const totalOpsdSavingsEur = opsdRows.reduce(
    (acc, row) => acc + (row.savings_eur ?? 0),
    0
  );
  const cvrpAvgOrtoolsGap =
    cvrpRows.reduce((acc, row) => acc + (row.ortools_gap_pct ?? 0), 0) /
    (cvrpRows.length || 1);

  return (
    <div className="space-y-6">
      {/* Compact Header */}
      <section className="rounded-sm border border-rule bg-panel p-5">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
          <div className="max-w-2xl space-y-2">
            <p className="font-mono text-[11px] uppercase tracking-[0.14em] text-signal">
              Optimization Reliability Suite
            </p>
            <h1 className="text-2xl font-semibold tracking-tight text-ink sm:text-3xl">
              OptiGuard
            </h1>
            <p className="text-sm leading-relaxed text-muted">
              OptiGuard audits optimization inputs before solvers run, benchmarks greedy heuristics against OR-Tools on public datasets, and tracks distribution and solution drift across runs. Every figure below comes directly from OPSD DE_LU time series and CVRPLIB Augerat Set A instances.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Link
              href="/logistics/"
              className="braun-switch inline-flex items-center gap-2 px-3.5 py-2 font-mono text-xs font-medium"
              data-active="signal"
            >
              <span className="h-1.5 w-1.5 rounded-full bg-white" aria-hidden="true" />
              INSPECT CVRP ROUTES
            </Link>
            <Link
              href="/energy/"
              className="braun-switch inline-flex items-center gap-2 px-3.5 py-2 font-mono text-xs font-medium"
            >
              INSPECT OPSD DISPATCH
            </Link>
          </div>
        </div>
      </section>

      {/* Three Numbered Functional Modules */}
      <section aria-label="Core pipeline stages" className="grid gap-4 md:grid-cols-3">
        <article className="flex flex-col justify-between rounded-sm border border-rule bg-panel p-4">
          <div className="space-y-2.5">
            <div className="flex items-center justify-between border-b border-rule pb-2">
              <span className="font-mono text-xs font-semibold tracking-wider text-signal">
                01
              </span>
              <StatusBadge status={failInstances > 0 ? "FAIL" : "PASS"} />
            </div>
            <h2 className="text-base font-semibold text-ink">
              Pre-Solve Data Gate
            </h2>
            <p className="text-xs leading-relaxed text-muted">
              Validates schemas, missing timestamps, negative market prices, and vehicle capacity bounds before solver allocation. Blocks invalid runs deterministically.
            </p>
          </div>
          <div className="mt-4 grid grid-cols-2 gap-2 border-t border-rule pt-3 font-mono text-xs tabular-nums">
            <div>
              <div className="text-[10px] uppercase text-muted">Audited</div>
              <div className="text-sm font-semibold text-ink">
                {passInstances}/{totalInstances} PASS
              </div>
            </div>
            <div>
              <div className="text-[10px] uppercase text-muted">Blocked</div>
              <div className="text-sm font-semibold text-fail">
                {failInstances} FAIL
              </div>
            </div>
          </div>
        </article>

        <article className="flex flex-col justify-between rounded-sm border border-rule bg-panel p-4">
          <div className="space-y-2.5">
            <div className="flex items-center justify-between border-b border-rule pb-2">
              <span className="font-mono text-xs font-semibold tracking-wider text-signal">
                02
              </span>
              <StatusBadge status="OPTIMAL" />
            </div>
            <h2 className="text-base font-semibold text-ink">
              Combinatorial Solvers
            </h2>
            <p className="text-xs leading-relaxed text-muted">
              Runs greedy baselines, local search, and Google OR-Tools side by side on identical inputs. Measures exact savings in EUR and distance gap to published BKS.
            </p>
          </div>
          <div className="mt-4 grid grid-cols-2 gap-2 border-t border-rule pt-3 font-mono text-xs tabular-nums">
            <div>
              <div className="text-[10px] uppercase text-muted">OPSD Savings</div>
              <div className="text-sm font-semibold text-pass">
                {formatEur(totalOpsdSavingsEur)}
              </div>
            </div>
            <div>
              <div className="text-[10px] uppercase text-muted">CVRP Avg Gap</div>
              <div className="text-sm font-semibold text-ink">
                {cvrpAvgOrtoolsGap.toFixed(2)}%
              </div>
            </div>
          </div>
        </article>

        <article className="flex flex-col justify-between rounded-sm border border-rule bg-panel p-4">
          <div className="space-y-2.5">
            <div className="flex items-center justify-between border-b border-rule pb-2">
              <span className="font-mono text-xs font-semibold tracking-wider text-signal">
                03
              </span>
              <StatusBadge status={benchmarks.opsd.drift.status} />
            </div>
            <h2 className="text-base font-semibold text-ink">
              Drift Monitor
            </h2>
            <p className="text-xs leading-relaxed text-muted">
              Compares baseline and target distributions using Population Stability Index (PSI), renewable share delta, cost shift, and solver optimality degradation.
            </p>
          </div>
          <div className="mt-4 grid grid-cols-2 gap-2 border-t border-rule pt-3 font-mono text-xs tabular-nums">
            <div>
              <div className="text-[10px] uppercase text-muted">OPSD PSI</div>
              <div className="text-sm font-semibold text-warn">
                {benchmarks.opsd.drift.data_drift.demand_psi.toFixed(3)}
              </div>
            </div>
            <div>
              <div className="text-[10px] uppercase text-muted">CVRP PSI</div>
              <div className="text-sm font-semibold text-warn">
                {benchmarks.cvrp.drift.data_drift.demand_psi.toFixed(3)}
              </div>
            </div>
          </div>
        </article>
      </section>

      {/* Real Benchmark Summary Table */}
      <section className="rounded-sm border border-rule bg-panel">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-rule px-4 py-3">
          <div>
            <p className="font-mono text-[11px] uppercase tracking-[0.12em] text-muted">
              Benchmark Ledger (benchmarks.json)
            </p>
            <h2 className="text-sm font-semibold text-ink">
              OPSD DE_LU and CVRPLIB Augerat Set A results
            </h2>
          </div>
          <Link
            href="/drift/"
            className="braun-switch px-3 py-1.5 font-mono text-xs text-ink"
          >
            OPEN DRIFT MONITOR
          </Link>
        </div>

        <div
          tabIndex={0}
          role="region"
          aria-labelledby="benchmark-table-caption"
          className="braun-table-region"
        >
          <table className="w-full border-collapse text-left text-xs">
            <caption id="benchmark-table-caption" className="sr-only">
              Benchmark summary across OPSD DE_LU energy dispatch and CVRPLIB Augerat Set A vehicle routing instances
            </caption>
            <thead>
              <tr className="border-b border-rule bg-canvas font-mono text-[11px] uppercase tracking-wider text-muted">
                <th scope="col" className="px-4 py-2.5 font-medium">Domain</th>
                <th scope="col" className="px-4 py-2.5 font-medium">Instance</th>
                <th scope="col" className="px-4 py-2.5 font-medium">Gate</th>
                <th scope="col" className="px-4 py-2.5 text-right font-medium">Greedy</th>
                <th scope="col" className="px-4 py-2.5 text-right font-medium">OR-Tools</th>
                <th scope="col" className="px-4 py-2.5 text-right font-medium">Delta / Gap</th>
                <th scope="col" className="px-4 py-2.5 text-right font-medium">View</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-rule bg-chart">
              {opsdRows.map((row) => (
                <tr key={row.instance} className="hover:bg-panel/80">
                  <td className="px-4 py-2.5 font-mono text-[11px] text-muted">
                    OPSD DE_LU
                  </td>
                  <th scope="row" className="px-4 py-2.5 font-mono font-medium text-ink">
                    {row.instance}
                  </th>
                  <td className="px-4 py-2.5">
                    <StatusBadge status={row.audit_status} />
                  </td>
                  <td className="px-4 py-2.5 text-right font-mono tabular-nums text-muted">
                    {formatEur(row.greedy_cost_eur)}
                  </td>
                  <td className="px-4 py-2.5 text-right font-mono font-medium tabular-nums text-ink">
                    {formatEur(row.ortools_cost_eur)}
                  </td>
                  <td className="px-4 py-2.5 text-right font-mono tabular-nums">
                    {row.savings_eur !== null && row.savings_pct !== null ? (
                      <span className="text-pass">
                        -{formatEur(row.savings_eur)} ({row.savings_pct.toFixed(2)}%)
                      </span>
                    ) : (
                      <span className="text-fail">
                        {row.error_count} ERR / {row.warning_count} WARN
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-2.5 text-right">
                    <Link
                      href={`/energy/?dataset=${row.instance}`}
                      className="font-mono text-[11px] font-medium text-signal hover:underline"
                    >
                      Energy -&gt;
                    </Link>
                  </td>
                </tr>
              ))}
              {cvrpRows.map((row) => (
                <tr key={row.instance} className="hover:bg-panel/80">
                  <td className="px-4 py-2.5 font-mono text-[11px] text-muted">
                    CVRPLIB Set A
                  </td>
                  <th scope="row" className="px-4 py-2.5 font-mono font-medium text-ink">
                    {row.instance}
                    <span className="ml-2 font-normal text-muted">
                      ({row.dimension}n / {row.num_vehicles}k)
                    </span>
                  </th>
                  <td className="px-4 py-2.5">
                    <StatusBadge status={row.audit_status} />
                  </td>
                  <td className="px-4 py-2.5 text-right font-mono tabular-nums text-muted">
                    {formatNumber(row.greedy_cost)}
                  </td>
                  <td className="px-4 py-2.5 text-right font-mono font-medium tabular-nums text-ink">
                    {formatNumber(row.ortools_cost)}
                  </td>
                  <td className="px-4 py-2.5 text-right font-mono tabular-nums">
                    <span
                      className={
                        row.ortools_gap_pct === 0 ? "text-pass" : "text-ink"
                      }
                    >
                      {row.ortools_gap_pct !== null
                        ? `${row.ortools_gap_pct.toFixed(2)}% vs BKS ${row.bks_cost}`
                        : "N/A"}
                    </span>
                  </td>
                  <td className="px-4 py-2.5 text-right">
                    <Link
                      href={`/logistics/?instance=${row.instance}`}
                      className="font-mono text-[11px] font-medium text-signal hover:underline"
                    >
                      Routes -&gt;
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* CLI Snippet */}
      <CliSnippet />
    </div>
  );
}
