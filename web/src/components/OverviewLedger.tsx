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

function formatMillionsEur(value: number): string {
  return `€${(value / 1_000_000).toFixed(2)}M`;
}

function getCvrpGapTone(gapPct: number | null): {
  dot: string;
  text: string;
} {
  if (gapPct !== null && gapPct <= 0.005) {
    return { dot: "bg-forest", text: "text-forest" };
  }
  if (gapPct !== null && gapPct <= 10) {
    return { dot: "bg-cobalt", text: "text-cobalt" };
  }
  return { dot: "bg-ochre", text: "text-ochre" };
}

function computeCvrpDotLeftPct(row: CvrpSummaryRow): number {
  if (
    row.bks_cost === null ||
    row.ortools_cost === null ||
    row.greedy_cost === null
  ) {
    return 16;
  }
  const span = row.greedy_cost - row.bks_cost;
  if (span <= 0) return 12;
  const ratio = Math.max(0, Math.min(1, (row.ortools_cost - row.bks_cost) / span));
  return 12 + ratio * 66;
}

function computeOpsdDotLeftPct(savingsPct: number | null): number {
  if (savingsPct === null || !Number.isFinite(savingsPct)) return 18;
  const clamped = Math.max(0, Math.min(2, savingsPct));
  return 22 - clamped * 8;
}

function DumbbellRange({
  leftLabel,
  rightLabel,
  leftPct,
  dotColorClass,
}: {
  leftLabel: string;
  rightLabel: string;
  leftPct: number;
  dotColorClass: string;
}) {
  const safeLeft = Math.max(8, Math.min(76, leftPct));
  const rightPct = 88;

  return (
    <div className="min-w-[210px] max-w-[300px] py-0.5">
      <div className="flex items-baseline justify-between font-mono text-[11px] tabular-nums text-graphite">
        <span>{leftLabel}</span>
        <span>{rightLabel}</span>
      </div>
      <div className="relative mt-2 flex h-3 items-center">
        <div className="h-px w-full bg-ink/20" aria-hidden="true" />
        <span
          className={`absolute h-[10px] w-[10px] -translate-x-1/2 rounded-full ${dotColorClass}`}
          style={{ left: `${safeLeft}%` }}
          title={`OR-Tools: ${leftLabel}`}
          aria-hidden="true"
        />
        <span
          className="absolute h-[8px] w-[8px] -translate-x-1/2 rounded-full border border-ink bg-paper"
          style={{ left: `${rightPct}%` }}
          title={`Greedy: ${rightLabel}`}
          aria-hidden="true"
        />
      </div>
    </div>
  );
}

export function OverviewLedger({ opsdRows, cvrpRows }: OverviewLedgerProps) {
  const [domain, setDomain] = useState<DomainFilter>("all");

  const totalCount = opsdRows.length + cvrpRows.length;
  const showOpsd = domain === "all" || domain === "opsd";
  const showCvrp = domain === "all" || domain === "cvrp";
  const setARows = cvrpRows.filter((row) => !row.instance.startsWith("X-"));
  const setXRows = cvrpRows.filter((row) => row.instance.startsWith("X-"));

  function renderCvrpRow(row: CvrpSummaryRow) {
    const tone = getCvrpGapTone(row.ortools_gap_pct);
    return (
      <tr
        key={row.instance}
        className="transition-colors hover:bg-ink/[0.025]"
      >
        <td className="whitespace-nowrap py-4 pr-4 font-mono text-[11px] text-graphite">
          {row.instance.startsWith("X-") ? "CVRPLIB Set X" : "CVRPLIB Set A"}
        </td>
        <th
          scope="row"
          className="whitespace-nowrap px-4 py-4 font-mono text-xs font-medium text-ink"
        >
          {row.instance}
          <span className="ml-2 font-normal text-graphite">
            {row.dimension}n / {row.num_vehicles}k
          </span>
        </th>
        <td className="whitespace-nowrap px-4 py-4">
          <StatusBadge status={row.audit_status} />
        </td>
        <td className="px-4 py-4">
          {row.ortools_cost !== null && row.greedy_cost !== null ? (
            <DumbbellRange
              leftLabel={`OR: ${formatNumber(row.ortools_cost)}`}
              rightLabel={`Greedy: ${formatNumber(row.greedy_cost)}`}
              leftPct={computeCvrpDotLeftPct(row)}
              dotColorClass={tone.dot}
            />
          ) : (
            <span className="font-mono text-xs text-vermilion">
              Solver halted by pre-solve gate
            </span>
          )}
        </td>
        <td className="whitespace-nowrap px-4 py-4 text-right font-mono text-xs tabular-nums">
          <span className={`font-medium ${tone.text}`}>
            {formatGapPct(row.ortools_gap_pct)} vs BKS{" "}
            {formatNumber(row.bks_cost)}
          </span>
        </td>
        <td className="whitespace-nowrap py-4 pl-4 text-right">
          <Link
            href={`/logistics/?instance=${row.instance}`}
            className="font-mono text-xs font-medium text-cobalt hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cobalt"
          >
            Routes →
          </Link>
        </td>
      </tr>
    );
  }

  return (
    <section aria-label="Interactive benchmark ledger" className="pt-2">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-ink/80 pb-4">
        <div>
          <h2 className="font-serif text-[28px] font-normal tracking-tight text-ink sm:text-3xl">
            Benchmark Ledger
          </h2>
          <p className="mt-1 text-sm text-graphite">
            Greedy baseline vs OR-Tools solver across OPSD DE_LU and DK_1 weeks
            and CVRPLIB Set A and Set X instances, plotted against BKS.
          </p>
        </div>

        <div
          className="flex flex-wrap items-center gap-6"
          role="group"
          aria-label="Filter benchmark domain"
        >
          {(
            [
              { key: "all", label: `All (${totalCount})` },
              { key: "opsd", label: `Energy OPSD (${opsdRows.length})` },
              { key: "cvrp", label: `Logistics CVRP (${cvrpRows.length})` },
            ] as const
          ).map((tab) => {
            const active = domain === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                onClick={() => setDomain(tab.key)}
                aria-pressed={active}
                className={`relative pb-1.5 font-mono text-xs transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-cobalt ${
                  active
                    ? "font-semibold text-ink"
                    : "font-normal text-graphite hover:text-ink"
                }`}
              >
                {tab.label}
                {active && (
                  <span
                    className="absolute inset-x-0 bottom-0 h-[2px] bg-cobalt"
                    aria-hidden="true"
                  />
                )}
              </button>
            );
          })}
        </div>
      </div>

      <div
        tabIndex={0}
        role="region"
        aria-labelledby="overview-benchmark-caption"
        className="atlas-table-region"
      >
        <table className="w-full border-collapse text-left text-xs">
          <caption id="overview-benchmark-caption" className="sr-only">
            Benchmark summary across OPSD DE_LU and DK_1 energy dispatch and
            CVRPLIB Augerat Set A and Uchoa Set X vehicle routing instances
          </caption>
          <thead>
            <tr className="border-b border-ink/15 font-mono text-[10px] font-medium uppercase tracking-[0.12em] text-graphite">
              <th scope="col" className="py-3.5 pr-4 font-medium">
                Domain
              </th>
              <th scope="col" className="px-4 py-3.5 font-medium">
                Instance
              </th>
              <th scope="col" className="px-4 py-3.5 font-medium">
                Gate
              </th>
              <th scope="col" className="px-4 py-3.5 font-medium">
                Greedy vs OR-Tools Range
              </th>
              <th scope="col" className="px-4 py-3.5 text-right font-medium">
                Delta / BKS Gap
              </th>
              <th scope="col" className="py-3.5 pl-4 text-right font-medium">
                Inspect
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-ink/15">
            {showOpsd && (
              <tr className="bg-ink/[0.025]">
                <th
                  colSpan={6}
                  scope="colgroup"
                  className="py-2 pr-4 font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-graphite"
                >
                  Energy Dispatch · OPSD DE_LU &amp; DK_1 ({opsdRows.length} weeks)
                </th>
              </tr>
            )}
            {showOpsd &&
              opsdRows.map((row) => {
                const isFailed = row.audit_status === "FAIL";
                return (
                  <tr
                    key={row.instance}
                    className={
                      isFailed
                        ? "bg-[rgba(185,28,28,0.04)]"
                        : "transition-colors hover:bg-ink/[0.025]"
                    }
                  >
                    <td className="whitespace-nowrap py-4 pr-4 font-mono text-[11px] text-graphite">
                      OPSD {row.region ?? "DE_LU"}
                    </td>
                    <th
                      scope="row"
                      className="whitespace-nowrap px-4 py-4 font-mono text-xs font-medium text-ink"
                    >
                      {row.instance}
                    </th>
                    <td className="whitespace-nowrap px-4 py-4">
                      <StatusBadge status={row.audit_status} />
                    </td>
                    <td className="px-4 py-4">
                      {row.ortools_cost_eur !== null &&
                      row.greedy_cost_eur !== null ? (
                        <DumbbellRange
                          leftLabel={formatMillionsEur(row.ortools_cost_eur)}
                          rightLabel={formatMillionsEur(row.greedy_cost_eur)}
                          leftPct={computeOpsdDotLeftPct(row.savings_pct)}
                          dotColorClass="bg-forest"
                        />
                      ) : (
                        <span className="font-mono text-xs text-vermilion">
                          Solver halted by pre-solve gate
                        </span>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-4 py-4 text-right font-mono text-xs tabular-nums">
                      {row.savings_eur !== null && row.savings_pct !== null ? (
                        <span className="font-medium text-forest">
                          -{formatEur(row.savings_eur)} (
                          {row.savings_pct.toFixed(2)}%)
                        </span>
                      ) : (
                        <span className="font-medium text-vermilion">
                          {row.error_count} ERR / {row.warning_count} WARN
                        </span>
                      )}
                    </td>
                    <td className="whitespace-nowrap py-4 pl-4 text-right">
                      <Link
                        href={`/energy/?dataset=${row.instance}`}
                        className="font-mono text-xs font-medium text-cobalt hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cobalt"
                      >
                        Energy →
                      </Link>
                    </td>
                  </tr>
                );
              })}

            {showCvrp && setARows.length > 0 && (
              <>
                <tr className="bg-ink/[0.025]">
                  <th
                    colSpan={6}
                    scope="colgroup"
                    className="py-2 pr-4 font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-graphite"
                  >
                    Logistics Routing · CVRPLIB Augerat Set A ({setARows.length}{" "}
                    instances)
                  </th>
                </tr>
                {setARows.map(renderCvrpRow)}
              </>
            )}

            {showCvrp && setXRows.length > 0 && (
              <>
                <tr className="bg-ink/[0.025]">
                  <th
                    colSpan={6}
                    scope="colgroup"
                    className="py-2 pr-4 font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-graphite"
                  >
                    Logistics Routing · CVRPLIB Uchoa Set X ({setXRows.length}{" "}
                    large-scale instances)
                  </th>
                </tr>
                {setXRows.map(renderCvrpRow)}
              </>
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}
