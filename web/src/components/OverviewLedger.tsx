"use client";

import Link from "next/link";
import { useState } from "react";
import type { CvrpSummaryRow, OpsdSummaryRow } from "@/lib/types";
import { formatEur, formatGapPct, formatNumber } from "@/lib/metrics";
import { StatusBadge } from "./StatusBadge";

type DomainFilter = "all" | "opsd" | "cvrp";

interface OverviewLedgerProps {
  opsdRows: OpsdSummaryRow[];
  cvrpRows: CvrpSummaryRow[];
}

export function OverviewLedger({ opsdRows, cvrpRows }: OverviewLedgerProps) {
  const [domain, setDomain] = useState<DomainFilter>("all");

  const showOpsd = domain === "all" || domain === "opsd";
  const showCvrp = domain === "all" || domain === "cvrp";

  return (
    <section aria-label="Interactive benchmark ledger" className="border-t-2 border-rule-heavy pt-5">
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="font-serif text-xl font-medium text-ink">
            Benchmark Ledger
          </h2>
          <p className="mt-0.5 text-sm text-slate">
            Direct comparison of greedy baselines and OR-Tools across public datasets.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-1" role="group" aria-label="Filter benchmark domain">
            {(
              [
                { key: "all", label: "All (6)" },
                { key: "opsd", label: "Energy OPSD (3)" },
                { key: "cvrp", label: "Logistics CVRP (3)" },
              ] as const
            ).map((tab) => {
              const active = domain === tab.key;
              return (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => setDomain(tab.key)}
                  className="lab-control px-3 py-1.5 font-mono text-xs font-medium"
                  data-active={active ? "accent" : "false"}
                  aria-pressed={active}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>
          <Link
            href="/drift/"
            className="lab-control px-3 py-1.5 font-mono text-xs font-medium text-ink"
          >
            DRIFT MONITOR -&gt;
          </Link>
        </div>
      </div>

      <div
        tabIndex={0}
        role="region"
        aria-labelledby="overview-benchmark-caption"
        className="lab-table-region border-y border-rule"
      >
        <table className="w-full border-collapse text-left text-xs">
          <caption id="overview-benchmark-caption" className="sr-only">
            Benchmark summary across OPSD DE_LU energy dispatch and CVRPLIB Augerat Set A vehicle routing instances
          </caption>
          <thead>
            <tr className="border-b border-rule-heavy bg-surface font-mono text-[11px] uppercase tracking-wider text-slate">
              <th scope="col" className="px-3 py-2.5 font-semibold">Domain</th>
              <th scope="col" className="px-3 py-2.5 font-semibold">Instance</th>
              <th scope="col" className="px-3 py-2.5 font-semibold">Data Gate</th>
              <th scope="col" className="px-3 py-2.5 text-right font-semibold">Greedy</th>
              <th scope="col" className="px-3 py-2.5 text-right font-semibold">OR-Tools</th>
              <th scope="col" className="px-3 py-2.5 text-right font-semibold">Delta / BKS Gap</th>
              <th scope="col" className="px-3 py-2.5 text-right font-semibold">Inspect</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-rule bg-canvas">
            {showOpsd &&
              opsdRows.map((row) => (
                <tr key={row.instance} className="hover:bg-surface">
                  <td className="whitespace-nowrap px-3 py-3 font-mono text-[11px] text-slate">
                    OPSD DE_LU
                  </td>
                  <th
                    scope="row"
                    className="whitespace-nowrap px-3 py-3 font-mono font-semibold text-ink"
                  >
                    {row.instance}
                  </th>
                  <td className="whitespace-nowrap px-3 py-3">
                    <StatusBadge status={row.audit_status} />
                  </td>
                  <td className="whitespace-nowrap px-3 py-3 text-right font-mono tabular-nums text-slate">
                    {formatEur(row.greedy_cost_eur)}
                  </td>
                  <td className="whitespace-nowrap px-3 py-3 text-right font-mono font-semibold tabular-nums text-ink">
                    {formatEur(row.ortools_cost_eur)}
                  </td>
                  <td className="whitespace-nowrap px-3 py-3 text-right font-mono tabular-nums">
                    {row.savings_eur !== null && row.savings_pct !== null ? (
                      <span className="font-medium text-pass">
                        -{formatEur(row.savings_eur)} ({row.savings_pct.toFixed(2)}%)
                      </span>
                    ) : (
                      <span className="font-medium text-fail">
                        {row.error_count} ERR / {row.warning_count} WARN
                      </span>
                    )}
                  </td>
                  <td className="whitespace-nowrap px-3 py-3 text-right">
                    <Link
                      href={`/energy/?dataset=${row.instance}`}
                      className="font-mono text-xs font-semibold text-accent hover:underline"
                    >
                      Energy -&gt;
                    </Link>
                  </td>
                </tr>
              ))}
            {showCvrp &&
              cvrpRows.map((row) => (
                <tr key={row.instance} className="hover:bg-surface">
                  <td className="whitespace-nowrap px-3 py-3 font-mono text-[11px] text-slate">
                    CVRPLIB Set A
                  </td>
                  <th
                    scope="row"
                    className="whitespace-nowrap px-3 py-3 font-mono font-semibold text-ink"
                  >
                    {row.instance}
                    <span className="ml-2 font-normal text-slate">
                      {row.dimension}n / {row.num_vehicles}k
                    </span>
                  </th>
                  <td className="whitespace-nowrap px-3 py-3">
                    <StatusBadge status={row.audit_status} />
                  </td>
                  <td className="whitespace-nowrap px-3 py-3 text-right font-mono tabular-nums text-slate">
                    {formatNumber(row.greedy_cost)}
                  </td>
                  <td className="whitespace-nowrap px-3 py-3 text-right font-mono font-semibold tabular-nums text-ink">
                    {formatNumber(row.ortools_cost)}
                  </td>
                  <td className="whitespace-nowrap px-3 py-3 text-right font-mono tabular-nums">
                    <span
                      className={
                        row.ortools_gap_pct === 0
                          ? "font-semibold text-pass"
                          : "font-medium text-ink"
                      }
                    >
                      {formatGapPct(row.ortools_gap_pct)} vs BKS{" "}
                      {formatNumber(row.bks_cost)}
                    </span>
                  </td>
                  <td className="whitespace-nowrap px-3 py-3 text-right">
                    <Link
                      href={`/logistics/?instance=${row.instance}`}
                      className="font-mono text-xs font-semibold text-accent hover:underline"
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
  );
}
