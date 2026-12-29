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
  { href: "/", label: "Overview" },
  { href: "/logistics/", label: "Logistics CVRP" },
  { href: "/energy/", label: "Energy OPSD" },
  { href: "/drift/", label: "Drift Monitor" },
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
    <header className="sticky top-0 z-30 border-b border-rule bg-canvas">
      <div className="mx-auto flex w-full max-w-[1360px] flex-wrap items-center justify-between gap-x-6 gap-y-2 px-4 sm:px-6 lg:px-8">
        <div className="flex flex-wrap items-center gap-x-8 gap-y-1">
          <Link
            href="/"
            className="flex items-center gap-2.5 py-3.5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          >
            <span
              className="inline-block h-3 w-3 border-2 border-ink bg-accent"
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
                  className={`nav-link relative inline-flex items-center px-3 py-3.5 text-sm transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
                    isActive
                      ? "font-semibold text-ink"
                      : "font-normal text-slate hover:text-ink"
                  }`}
                >
                  <span>{item.label}</span>
                  {isActive && (
                    <span
                      className="absolute inset-x-3 bottom-0 h-[2px] bg-accent"
                      aria-hidden="true"
                    />
                  )}
                </Link>
              );
            })}
          </nav>
        </div>

        <div
          className="flex items-center divide-x divide-rule py-2 font-mono text-[11px] tabular-nums"
          title={`Benchmark snapshot generated at ${generatedAt}`}
        >
          <span className="pr-3 font-medium text-pass">{passCount} PASS</span>
          <span className="px-3 font-medium text-fail">{failCount} FAIL</span>
          <span className="pl-3 font-medium text-warn">{driftAlerts} DRIFT</span>
        </div>
      </div>
    </header>
  );
}
