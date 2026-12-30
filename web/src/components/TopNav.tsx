"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

interface TopNavProps {
  passCount: number;
  warnCount: number;
  failCount: number;
  driftAlerts: number;
  generatedAt: string;
}

const NAV_ITEMS = [
  { href: "/", label: "Overview" },
  { href: "/logistics/", label: "Logistics CVRP" },
  { href: "/energy/", label: "Energy OPSD" },
  { href: "/drift/", label: "Drift Monitor" },
  { href: "/playground/", label: "Playground" },
  { href: "/methodology/", label: "Methodology" },
];

export function TopNav({
  passCount,
  warnCount,
  failCount,
  driftAlerts,
  generatedAt,
}: TopNavProps) {
  const pathname = usePathname() || "/";
  const normalized = pathname.endsWith("/") ? pathname : `${pathname}/`;

  return (
    <header className="sticky top-0 z-30 border-b border-ink/15 bg-paper print:hidden">
      <div className="mx-auto flex w-full max-w-[1280px] flex-wrap items-center justify-between gap-x-5 gap-y-2 px-4 py-4 sm:px-6 lg:px-8">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
          <Link
            href="/"
            className="font-mono text-[13px] font-semibold tracking-[0.2em] text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-cobalt"
          >
            OPTIGUARD
          </Link>

          <span
            className="hidden h-4 w-px bg-ink/20 sm:inline-block"
            aria-hidden="true"
          />

          <nav
            aria-label="Primary navigation"
            className="flex flex-wrap items-center gap-x-5 gap-y-1"
          >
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
                  className={`nav-link relative inline-flex items-center whitespace-nowrap py-1 text-[13px] transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-cobalt ${
                    isActive
                      ? "font-medium text-ink"
                      : "font-normal text-graphite hover:text-ink"
                  }`}
                >
                  <span>{item.label}</span>
                  {isActive && (
                    <span
                      className="absolute inset-x-0 -bottom-1 h-[2px] bg-cobalt"
                      aria-hidden="true"
                    />
                  )}
                </Link>
              );
            })}
          </nav>
        </div>

        <div className="flex items-center gap-x-4">
          <div
            className="flex items-center gap-x-2 whitespace-nowrap font-mono text-[11px] font-medium uppercase tracking-[0.06em] tabular-nums"
            title={`Benchmark snapshot generated at ${generatedAt}`}
          >
            <span className="text-forest">{passCount} PASS</span>
            {warnCount > 0 && (
              <>
                <span className="text-ink/25" aria-hidden="true">
                  /
                </span>
                <span className="text-ochre">{warnCount} WARN</span>
              </>
            )}
            <span className="text-ink/25" aria-hidden="true">
              /
            </span>
            <span className="text-vermilion">{failCount} FAIL</span>
            <span className="text-ink/25" aria-hidden="true">
              /
            </span>
            <span className="text-cobalt">{driftAlerts} DRIFT</span>
          </div>

          <span
            className="hidden h-4 w-px bg-ink/20 sm:inline-block"
            aria-hidden="true"
          />

          <a
            href="https://github.com/WalShinra/optiguard"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 whitespace-nowrap border border-ink/25 px-2.5 py-1 font-mono text-[11px] font-medium text-ink transition-colors hover:border-ink hover:bg-ink/[0.04] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cobalt"
          >
            <span>GitHub</span>
            <span aria-hidden="true" className="text-graphite">
              ↗
            </span>
          </a>
        </div>
      </div>
    </header>
  );
}
