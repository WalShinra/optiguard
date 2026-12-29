"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

interface TopNavProps {
  passCount: number;
  failCount: number;
  driftAlerts: number;
  generatedAt: string;
}

const NAV_ITEMS = [
  { href: "/", label: "Overview", code: "00" },
  { href: "/logistics/", label: "Logistics CVRP", code: "01" },
  { href: "/energy/", label: "Energy OPSD", code: "02" },
  { href: "/drift/", label: "Drift Monitor", code: "03" },
];

export function TopNav({
  passCount,
  failCount,
  driftAlerts,
  generatedAt,
}: TopNavProps) {
  const pathname = usePathname() || "/";
  const normalized = pathname.endsWith("/") ? pathname : `${pathname}/`;

  return (
    <header className="sticky top-0 z-30 border-b border-rule bg-panel">
      <div className="mx-auto flex w-full max-w-[1320px] flex-wrap items-center justify-between gap-3 px-4 py-2.5 sm:px-6 lg:px-8">
        <div className="flex items-center gap-6">
          <Link
            href="/"
            className="flex items-center gap-2.5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-signal"
          >
            <span
              className="inline-block h-2.5 w-2.5 rounded-full bg-signal"
              aria-hidden="true"
            />
            <span className="font-mono text-sm font-semibold tracking-[0.14em] text-ink">
              OPTIGUARD
            </span>
          </Link>

          <nav aria-label="Primary navigation" className="flex flex-wrap items-center gap-1">
            {NAV_ITEMS.map((item) => {
              const isActive =
                item.href === "/"
                  ? normalized === "/"
                  : normalized.startsWith(item.href);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  aria-current={isActive ? "page" : undefined}
                  className={`braun-switch inline-flex items-center gap-2 px-2.5 py-1.5 text-xs font-medium ${
                    isActive ? "" : "text-muted"
                  }`}
                  data-active={isActive ? "true" : "false"}
                >
                  <span
                    className={`inline-block h-1.5 w-1.5 rounded-full ${
                      isActive ? "bg-signal" : "bg-rule-strong"
                    }`}
                    aria-hidden="true"
                  />
                  <span className="font-mono text-[10px] opacity-70">{item.code}</span>
                  <span>{item.label}</span>
                </Link>
              );
            })}
          </nav>
        </div>

        <div
          className="flex items-center gap-3 border border-rule bg-canvas px-2.5 py-1 font-mono text-[11px] tabular-nums"
          title={`Benchmark snapshot generated at ${generatedAt}`}
        >
          <span className="inline-flex items-center gap-1.5 text-pass">
            <span className="h-1.5 w-1.5 rounded-full bg-pass" aria-hidden="true" />
            {passCount} PASS
          </span>
          <span className="text-rule-strong" aria-hidden="true">|</span>
          <span className="inline-flex items-center gap-1.5 text-fail">
            <span className="h-1.5 w-1.5 rounded-full bg-fail" aria-hidden="true" />
            {failCount} FAIL
          </span>
          <span className="text-rule-strong" aria-hidden="true">|</span>
          <span className="inline-flex items-center gap-1.5 text-warn">
            <span className="h-1.5 w-1.5 rounded-full bg-warn" aria-hidden="true" />
            {driftAlerts} DRIFT
          </span>
        </div>
      </div>
    </header>
  );
}
