import type { Metadata } from "next";
import { IBM_Plex_Sans, JetBrains_Mono, Newsreader } from "next/font/google";
import "./globals.css";
import { loadBenchmarks } from "@/lib/data";
import { TopNav } from "@/components/TopNav";

const newsreader = Newsreader({
  subsets: ["latin"],
  weight: ["400", "500", "600"],
  variable: "--font-newsreader",
  display: "swap",
});

const ibmPlexSans = IBM_Plex_Sans({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
  variable: "--font-ibm-plex-sans",
  display: "swap",
});

const jetBrainsMono = JetBrains_Mono({
  subsets: ["latin"],
  weight: ["400", "500", "600"],
  variable: "--font-jetbrains-mono",
  display: "swap",
});

export const metadata: Metadata = {
  title: "OptiGuard | Pre-Solve Data Gate, Solvers, and Drift Monitor",
  description:
    "Optimization telemetry across OPSD DE_LU energy dispatch and CVRPLIB Augerat Set A vehicle routing.",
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
  const driftAlerts = [benchmarks.opsd.drift, benchmarks.cvrp.drift].filter(
    (d) => d.status !== "STABLE"
  ).length;

  return (
    <html
      lang="en"
      className={`${newsreader.variable} ${ibmPlexSans.variable} ${jetBrainsMono.variable}`}
    >
      <body className="min-h-screen bg-canvas font-sans text-ink antialiased">
        <div className="flex min-h-screen flex-col">
          <TopNav
            passCount={passCount}
            failCount={failCount}
            driftAlerts={driftAlerts}
            generatedAt={benchmarks.generated_at}
          />
          <main className="mx-auto w-full max-w-[1360px] flex-1 px-4 py-6 sm:px-6 lg:px-8">
            {children}
          </main>
          <footer className="border-t border-rule bg-canvas">
            <div className="mx-auto flex w-full max-w-[1360px] flex-col gap-2 px-4 py-4 text-xs text-slate sm:flex-row sm:items-center sm:justify-between sm:px-6 lg:px-8">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-mono tabular-nums">
                <span className="font-semibold text-ink">OPTIGUARD v0.1.0</span>
                <span>OPSD DE_LU (CC BY 4.0)</span>
                <span>CVRPLIB Augerat Set A</span>
              </div>
              <div className="font-mono tabular-nums">
                Snapshot UTC: {benchmarks.generated_at.replace("T", " ").replace("+00:00", "Z")}
              </div>
            </div>
          </footer>
        </div>
      </body>
    </html>
  );
}
