import type { Metadata } from "next";
import "@fontsource/newsreader/400.css";
import "@fontsource/newsreader/500.css";
import "@fontsource/newsreader/600.css";
import "@fontsource/newsreader/400-italic.css";
import "@fontsource/newsreader/500-italic.css";
import "@fontsource/plus-jakarta-sans/400.css";
import "@fontsource/plus-jakarta-sans/500.css";
import "@fontsource/plus-jakarta-sans/600.css";
import "@fontsource/jetbrains-mono/400.css";
import "@fontsource/jetbrains-mono/500.css";
import "@fontsource/jetbrains-mono/600.css";
import "./globals.css";
import { loadBenchmarks } from "@/lib/data";
import { TopNav } from "@/components/TopNav";

export const metadata: Metadata = {
  title: "OptiGuard | Pre-Solve Data Gate, Benchmarks, and Drift Atlas",
  description:
    "Pre-solve data checks, OR-Tools benchmarks, and distribution drift tracking on OPSD DE_LU & DK_1 electricity dispatch and CVRPLIB Augerat Set A & Set X routing.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const benchmarks = loadBenchmarks();
  const allSummaries = [...benchmarks.opsd.summary, ...benchmarks.cvrp.summary];
  const passCount = allSummaries.filter((row) => row.audit_status === "PASS").length;
  const failCount = allSummaries.filter((row) => row.audit_status === "FAIL").length;
  const driftReports = [
    benchmarks.opsd.drift,
    ...(benchmarks.opsd.cross_country_drift
      ? [benchmarks.opsd.cross_country_drift]
      : []),
    benchmarks.cvrp.drift,
  ];
  const driftAlerts = driftReports.filter((d) => d.status !== "STABLE").length;
  const snapshotUtc = benchmarks.generated_at
    .replace("T", " ")
    .replace("+00:00", "Z");

  return (
    <html lang="en">
      <body className="min-h-screen bg-paper font-sans text-ink antialiased">
        <div className="flex min-h-screen flex-col">
          <TopNav
            passCount={passCount}
            failCount={failCount}
            driftAlerts={driftAlerts}
            generatedAt={benchmarks.generated_at}
          />
          <main className="mx-auto w-full max-w-[1280px] flex-1 px-4 py-8 sm:px-6 lg:px-8">
            {children}
          </main>
          <footer className="border-t border-ink/15 bg-paper print:hidden">
            <div className="mx-auto flex w-full max-w-[1280px] flex-col gap-2 px-4 py-5 font-mono text-[11px] tabular-nums text-graphite sm:flex-row sm:items-center sm:justify-between sm:px-6 lg:px-8">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="font-semibold text-ink">OPTIGUARD v0.1.0</span>
                <span aria-hidden="true" className="text-ink/30">
                  ·
                </span>
                <span>OPSD DE_LU &amp; DK_1 (CC BY 4.0)</span>
                <span aria-hidden="true" className="text-ink/30">
                  ·
                </span>
                <span>CVRPLIB Augerat Set A &amp; Set X (PUC-Rio)</span>
              </div>
              <div>Snapshot UTC: {snapshotUtc}</div>
            </div>
          </footer>
        </div>
      </body>
    </html>
  );
}
