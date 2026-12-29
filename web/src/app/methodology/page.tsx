import type { Metadata } from "next";
import Link from "next/link";
import { StatusBadge } from "@/components/StatusBadge";

export const metadata: Metadata = {
  title: "Methodology | OptiGuard",
  description:
    "Formal mathematical models for OPSD LP economic dispatch, CVRP routing, PSI distribution drift thresholds, pre-solve gate architecture, and dataset citations.",
};

const OPSD_RULES = [
  {
    code: "OPSD_EMPTY_SERIES",
    severity: "ERROR",
    condition: "Record count equals 0",
    impact: "Halts solver; no balance constraints can be built.",
  },
  {
    code: "OPSD_MISSING_VALUE",
    severity: "ERROR",
    condition: "Null, NaN, or non-finite load, solar, wind, or price cell",
    impact: "Halts solver; prevents invalid LP coefficients or RHS bounds.",
  },
  {
    code: "OPSD_INVALID_TIMESTAMP",
    severity: "ERROR",
    condition: "Non-ISO-8601 timestamp string",
    impact: "Halts solver; breaks chronological battery SoC indexing.",
  },
  {
    code: "OPSD_TIMESTAMP_ORDER",
    severity: "ERROR",
    condition: "Consecutive timestamp delta <= 0",
    impact: "Halts solver; duplicate or reversed hours break SoC recursion.",
  },
  {
    code: "OPSD_TIMESTAMP_GAP",
    severity: "ERROR",
    condition: "Consecutive timestamp delta != 1 hour",
    impact: "Halts solver; violates 1h MW-to-MWh storage integration.",
  },
  {
    code: "OPSD_NEGATIVE_LOAD",
    severity: "ERROR",
    condition: "load_mw < 0",
    impact: "Halts solver; violates physical demand lower bound.",
  },
  {
    code: "OPSD_NEGATIVE_GENERATION",
    severity: "ERROR",
    condition: "solar_mw < 0 or wind_mw < 0",
    impact: "Halts solver; distorts net load balance.",
  },
  {
    code: "OPSD_CAPACITY_EXCEEDED",
    severity: "ERROR",
    condition: "load_mw > installed_thermal_capacity_mw",
    impact: "Halts solver; peak demand exceeds installed thermal fleet.",
  },
  {
    code: "OPSD_NEGATIVE_PRICE",
    severity: "WARNING",
    condition: "price_eur_mwh < 0",
    impact:
      "Solver allowed; activates CBC binary charge/discharge mutual exclusion before GLOP dual extraction.",
  },
];

const CVRP_RULES = [
  {
    code: "CVRP_INVALID_CAPACITY",
    severity: "ERROR",
    condition: "Vehicle capacity Q <= 0",
    impact: "Halts solver; every customer demand exceeds capacity.",
  },
  {
    code: "CVRP_DUPLICATE_NODE",
    severity: "ERROR",
    condition: "Repeated node_id in NODE_COORD_SECTION",
    impact: "Halts solver; corrupts distance matrix indexing.",
  },
  {
    code: "CVRP_DUPLICATE_COORDINATES",
    severity: "ERROR",
    condition: "Identical (x, y) coordinates on multiple node rows",
    impact: "Halts solver; flags duplicated customer records and zero-length edges.",
  },
  {
    code: "CVRP_DIMENSION_MISMATCH",
    severity: "ERROR",
    condition: "Header DIMENSION != parsed node row count",
    impact: "Halts solver; indicates truncated or duplicated coordinate rows.",
  },
  {
    code: "CVRP_MISSING_DEPOT",
    severity: "ERROR",
    condition: "depot_id missing or absent from node coordinates",
    impact: "Halts solver; OR-Tools RoutingIndexManager requires a valid depot.",
  },
  {
    code: "CVRP_NONZERO_DEPOT_DEMAND",
    severity: "ERROR",
    condition: "Depot demand != 0 or missing",
    impact: "Halts solver; depot cannot consume vehicle capacity.",
  },
  {
    code: "CVRP_MISSING_DEMAND",
    severity: "ERROR",
    condition: "One or more nodes lack a demand value",
    impact: "Halts solver; capacity callback cannot be evaluated.",
  },
  {
    code: "CVRP_NEGATIVE_DEMAND",
    severity: "ERROR",
    condition: "Any node demand < 0",
    impact: "Halts solver; breaks monotonic capacity accumulation.",
  },
  {
    code: "CVRP_DEMAND_EXCEEDS_CAPACITY",
    severity: "ERROR",
    condition: "Customer demand q_i > vehicle capacity Q",
    impact: "Halts solver; single-visit CVRP is mathematically infeasible.",
  },
  {
    code: "CVRP_FLEET_CAPACITY_EXCEEDED",
    severity: "ERROR",
    condition: "Sum of customer demands > k * Q",
    impact: "Halts solver; total load exceeds fixed fleet capacity.",
  },
];

export default function MethodologyPage() {
  return (
    <div className="space-y-14">
      {/* Editorial Header */}
      <header className="space-y-6 border-b border-ink/20 pb-8">
        <div className="space-y-2">
          <div className="font-mono text-[10px] font-medium uppercase tracking-[0.14em] text-cobalt">
            TECHNICAL SPECIFICATION · FORMULATIONS, GATE RULES &amp; PROVENANCE
          </div>
          <h1 className="font-serif text-4xl font-normal tracking-[-0.02em] text-ink sm:text-5xl">
            Methodology
          </h1>
          <p className="max-w-[68ch] text-[15px] leading-relaxed text-graphite">
            Formal mathematical models for OPSD economic dispatch and CVRPLIB
            vehicle routing, exact Population Stability Index (PSI) drift
            definitions, pre-solve data gate architecture, and public dataset
            citations.
          </p>
        </div>

        <nav
          aria-label="Methodology sections"
          className="flex flex-wrap items-center gap-x-6 gap-y-2 border-t border-ink/15 pt-4 font-mono text-xs text-graphite"
        >
          <a href="#gate-architecture" className="hover:text-cobalt">
            01 · Gate Architecture
          </a>
          <a href="#opsd-model" className="hover:text-cobalt">
            02 · OPSD LP Dispatch
          </a>
          <a href="#cvrp-model" className="hover:text-cobalt">
            03 · CVRP Formulation
          </a>
          <a href="#drift-psi" className="hover:text-cobalt">
            04 · PSI &amp; Drift Thresholds
          </a>
          <a href="#citations" className="hover:text-cobalt">
            05 · Official Citations
          </a>
        </nav>
      </header>

      {/* 01: Pre-Solve Data Gate Architecture */}
      <section id="gate-architecture" className="space-y-6 scroll-mt-24">
        <div className="border-b border-ink/80 pb-3">
          <div className="font-mono text-[10px] font-medium uppercase tracking-[0.14em] text-cobalt">
            SECTION 01
          </div>
          <h2 className="mt-1 font-serif text-3xl font-normal text-ink">
            Pre-Solve Data Gate Architecture
          </h2>
        </div>

        <p className="max-w-[74ch] text-sm leading-relaxed text-graphite">
          Optimization solvers silently degrade or fail when upstream telemetry
          contains DST NaN timestamps, capacity overflows, or duplicate node
          rows. OptiGuard places a deterministic validation gate directly ahead
          of every solver invocation. Instances with zero ERROR findings proceed
          to OR-Tools and downstream drift monitoring; instances with any ERROR
          finding are halted immediately with exit status 1 and structured
          remediation metadata.
        </p>

        {/* Clean Tufte-style SVG Architecture Flow */}
        <div className="atlas-canvas border-y border-ink/15 py-4">
          <svg
            viewBox="0 0 920 180"
            role="img"
            aria-label="OptiGuard pipeline architecture diagram: Raw dataset enters Parser, then Deterministic Pre-Solve Gate. PASS or WARN flows to OR-Tools Solver and Drift Monitor; FAIL halts execution as BLOCKED."
            className="h-auto w-full"
          >
            {/* Stage 1: Raw Input */}
            <rect
              x="16"
              y="46"
              width="150"
              height="68"
              fill="#FAF8F4"
              stroke="#151412"
              strokeWidth="1.2"
            />
            <text
              x="91"
              y="72"
              textAnchor="middle"
              className="fill-graphite font-mono text-[9px] uppercase tracking-[0.1em]"
            >
              01 · INPUT
            </text>
            <text
              x="91"
              y="91"
              textAnchor="middle"
              className="fill-ink font-mono text-[11px] font-semibold"
            >
              OPSD .json / .vrp
            </text>

            <line x1="166" y1="80" x2="210" y2="80" stroke="#151412" strokeWidth="1.2" />
            <polygon points="210,76 218,80 210,84" fill="#151412" />

            {/* Stage 2: Parser */}
            <rect
              x="218"
              y="46"
              width="150"
              height="68"
              fill="#FAF8F4"
              stroke="#151412"
              strokeWidth="1.2"
            />
            <text
              x="293"
              y="72"
              textAnchor="middle"
              className="fill-graphite font-mono text-[9px] uppercase tracking-[0.1em]"
            >
              02 · PARSER
            </text>
            <text
              x="293"
              y="91"
              textAnchor="middle"
              className="fill-ink font-mono text-[11px] font-semibold"
            >
              Typed Schema
            </text>

            <line x1="368" y1="80" x2="412" y2="80" stroke="#151412" strokeWidth="1.2" />
            <polygon points="412,76 420,80 412,84" fill="#151412" />

            {/* Stage 3: Pre-Solve Gate */}
            <rect
              x="420"
              y="38"
              width="174"
              height="84"
              fill="#FFFFFF"
              stroke="#1D4ED8"
              strokeWidth="1.8"
            />
            <text
              x="507"
              y="66"
              textAnchor="middle"
              className="fill-cobalt font-mono text-[9px] font-semibold uppercase tracking-[0.1em]"
            >
              03 · PRE-SOLVE GATE
            </text>
            <text
              x="507"
              y="85"
              textAnchor="middle"
              className="fill-ink font-mono text-[11px] font-semibold"
            >
              Deterministic Rules
            </text>
            <text
              x="507"
              y="104"
              textAnchor="middle"
              className="fill-graphite font-mono text-[9px]"
            >
              9 OPSD · 10 CVRP checks
            </text>

            {/* PASS / WARN Branch (upper) */}
            <path
              d="M 594 64 L 644 64 L 644 44 L 676 44"
              fill="none"
              stroke="#15803D"
              strokeWidth="1.4"
            />
            <polygon points="676,40 684,44 676,48" fill="#15803D" />
            <text
              x="644"
              y="34"
              textAnchor="middle"
              className="fill-forest font-mono text-[9px] font-semibold"
            >
              PASS / WARN
            </text>

            <rect
              x="684"
              y="14"
              width="218"
              height="60"
              fill="#FAF8F4"
              stroke="#15803D"
              strokeWidth="1.4"
            />
            <text
              x="793"
              y="38"
              textAnchor="middle"
              className="fill-forest font-mono text-[9px] font-semibold uppercase tracking-[0.1em]"
            >
              04 · SOLVER &amp; DRIFT
            </text>
            <text
              x="793"
              y="56"
              textAnchor="middle"
              className="fill-ink font-mono text-[11px] font-semibold"
            >
              OR-Tools + PSI Monitor
            </text>

            {/* FAIL Branch (lower) */}
            <path
              d="M 594 98 L 644 98 L 644 134 L 676 134"
              fill="none"
              stroke="#B91C1C"
              strokeWidth="1.4"
              strokeDasharray="4 3"
            />
            <polygon points="676,130 684,134 676,138" fill="#B91C1C" />
            <text
              x="644"
              y="152"
              textAnchor="middle"
              className="fill-vermilion font-mono text-[9px] font-semibold"
            >
              ERROR &gt; 0
            </text>

            <rect
              x="684"
              y="104"
              width="218"
              height="60"
              fill="rgba(185,28,28,0.04)"
              stroke="#B91C1C"
              strokeWidth="1.4"
            />
            <text
              x="793"
              y="128"
              textAnchor="middle"
              className="fill-vermilion font-mono text-[9px] font-semibold uppercase tracking-[0.1em]"
            >
              BLOCKED · EXIT CODE 1
            </text>
            <text
              x="793"
              y="146"
              textAnchor="middle"
              className="fill-ink font-mono text-[11px] font-semibold"
            >
              Solver Halted + Audit JSON
            </text>
          </svg>
        </div>

        <div className="grid gap-8 lg:grid-cols-2">
          {/* OPSD Rule Table */}
          <div className="space-y-3">
            <h3 className="font-mono text-xs font-semibold uppercase tracking-[0.1em] text-ink">
              OPSD Energy Gate Rules
            </h3>
            <div tabIndex={0} role="region" aria-label="OPSD gate rules" className="atlas-table-region">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-ink/20 font-mono text-[10px] uppercase tracking-[0.1em] text-graphite">
                    <th scope="col" className="py-2 pr-3 font-medium">
                      Code
                    </th>
                    <th scope="col" className="px-2 py-2 font-medium">
                      Level
                    </th>
                    <th scope="col" className="py-2 pl-2 font-medium">
                      Condition &amp; Impact
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-ink/15">
                  {OPSD_RULES.map((rule) => (
                    <tr key={rule.code}>
                      <th
                        scope="row"
                        className="whitespace-nowrap py-2.5 pr-3 align-top font-mono text-[11px] font-semibold text-ink"
                      >
                        {rule.code}
                      </th>
                      <td className="whitespace-nowrap px-2 py-2.5 align-top">
                        <StatusBadge status={rule.severity} />
                      </td>
                      <td className="py-2.5 pl-2 align-top text-xs leading-relaxed text-graphite">
                        <span className="font-medium text-ink">
                          {rule.condition}.
                        </span>{" "}
                        {rule.impact}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* CVRP Rule Table */}
          <div className="space-y-3">
            <h3 className="font-mono text-xs font-semibold uppercase tracking-[0.1em] text-ink">
              CVRPLIB Routing Gate Rules
            </h3>
            <div tabIndex={0} role="region" aria-label="CVRP gate rules" className="atlas-table-region">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-ink/20 font-mono text-[10px] uppercase tracking-[0.1em] text-graphite">
                    <th scope="col" className="py-2 pr-3 font-medium">
                      Code
                    </th>
                    <th scope="col" className="px-2 py-2 font-medium">
                      Level
                    </th>
                    <th scope="col" className="py-2 pl-2 font-medium">
                      Condition &amp; Impact
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-ink/15">
                  {CVRP_RULES.map((rule) => (
                    <tr key={rule.code}>
                      <th
                        scope="row"
                        className="whitespace-nowrap py-2.5 pr-3 align-top font-mono text-[11px] font-semibold text-ink"
                      >
                        {rule.code}
                      </th>
                      <td className="whitespace-nowrap px-2 py-2.5 align-top">
                        <StatusBadge status={rule.severity} />
                      </td>
                      <td className="py-2.5 pl-2 align-top text-xs leading-relaxed text-graphite">
                        <span className="font-medium text-ink">
                          {rule.condition}.
                        </span>{" "}
                        {rule.impact}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>

        <p className="font-mono text-xs text-graphite">
          Test all 19 rules live in the browser without a backend server on the{" "}
          <Link href="/playground/" className="text-cobalt hover:underline">
            Data Gate Playground →
          </Link>
        </p>
      </section>

      {/* 02: OPSD LP Dispatch Formulation */}
      <section id="opsd-model" className="space-y-6 scroll-mt-24">
        <div className="border-b border-ink/80 pb-3">
          <div className="font-mono text-[10px] font-medium uppercase tracking-[0.14em] text-cobalt">
            SECTION 02
          </div>
          <h2 className="mt-1 font-serif text-3xl font-normal text-ink">
            OPSD Economic Dispatch &amp; Battery Storage LP
          </h2>
        </div>

        <p className="max-w-[74ch] text-sm leading-relaxed text-graphite">
          Each 168-hour bidding zone week is formulated as a linear program
          solved with Google OR-Tools GLOP. The model schedules hourly thermal
          generation and grid-scale battery storage to minimize total dispatch
          cost against real ENTSO-E load, solar, wind, and day-ahead prices.
        </p>

        <div className="grid gap-8 lg:grid-cols-12">
          <div className="space-y-4 border-l-2 border-cobalt pl-5 font-mono text-xs leading-loose text-ink lg:col-span-7">
            <div>
              <div className="text-[10px] uppercase tracking-[0.12em] text-graphite">
                Objective Function
              </div>
              <div className="mt-1 text-sm font-semibold">
                minimize &nbsp; Σ<sub>t=0..T-1</sub> &nbsp; π<sub>t</sub> · g
                <sub>t</sub>
              </div>
            </div>

            <div>
              <div className="text-[10px] uppercase tracking-[0.12em] text-graphite">
                Hourly Power Balance (Dual Variable λ<sub>t</sub> = LP Shadow Price)
              </div>
              <div className="mt-1 text-sm">
                g<sub>t</sub> + d<sub>t</sub> - c<sub>t</sub> - r<sub>t</sub> = L
                <sub>t</sub> - S<sub>t</sub> - W<sub>t</sub> &nbsp;&nbsp; ∀ t ∈
                &#123;0, …, T-1&#125;
              </div>
            </div>

            <div>
              <div className="text-[10px] uppercase tracking-[0.12em] text-graphite">
                Battery State-of-Charge Conservation
              </div>
              <div className="mt-1 text-sm">
                s<sub>t+1</sub> = s<sub>t</sub> + √η · c<sub>t</sub> - (1 / √η)
                · d<sub>t</sub> &nbsp;&nbsp; ∀ t ∈ &#123;0, …, T-1&#125;
              </div>
              <div className="text-sm">
                s<sub>0</sub> = E<sub>init</sub> , &nbsp;&nbsp; s<sub>T</sub> ≥
                E<sub>init</sub> , &nbsp;&nbsp; 0 ≤ s<sub>t</sub> ≤ E
                <sub>max</sub>
              </div>
            </div>

            <div>
              <div className="text-[10px] uppercase tracking-[0.12em] text-graphite">
                Physical Capacity &amp; Curtailment Bounds
              </div>
              <div className="mt-1 text-sm">
                0 ≤ g<sub>t</sub> ≤ C<sub>th</sub> , &nbsp; 0 ≤ c<sub>t</sub>, d
                <sub>t</sub> ≤ P<sub>max</sub> , &nbsp; 0 ≤ r<sub>t</sub> ≤
                max(0, -(L<sub>t</sub> - S<sub>t</sub> - W<sub>t</sub>))
              </div>
            </div>

            <div className="border-t border-ink/15 pt-3">
              <div className="text-[10px] uppercase tracking-[0.12em] text-graphite">
                Negative-Price Anti-Simultaneous Guard (CBC + GLOP)
              </div>
              <div className="mt-1 text-xs text-graphite">
                When any π<sub>t</sub> &lt; 0, binary mode variables z
                <sub>t</sub> ∈ &#123;0, 1&#125; enforce c<sub>t</sub> ≤ P
                <sub>max</sub> · z<sub>t</sub> and d<sub>t</sub> ≤ P
                <sub>max</sub> · (1 - z<sub>t</sub>) in CBC before fixing modes
                in GLOP to extract exact continuous shadow prices λ<sub>t</sub>.
              </div>
            </div>
          </div>

          <div className="space-y-3 lg:col-span-5">
            <h3 className="font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-graphite">
              Symbols &amp; Economic Interpretation
            </h3>
            <dl className="divide-y divide-ink/15 border-y border-ink/15 font-mono text-xs">
              <div className="flex justify-between gap-4 py-2">
                <dt className="font-semibold text-ink">
                  π<sub>t</sub> (EUR/MWh)
                </dt>
                <dd className="text-right text-graphite">
                  Day-ahead market price in hour t
                </dd>
              </div>
              <div className="flex justify-between gap-4 py-2">
                <dt className="font-semibold text-ink">
                  g<sub>t</sub>, r<sub>t</sub> (MW)
                </dt>
                <dd className="text-right text-graphite">
                  Thermal dispatch and renewable curtailment
                </dd>
              </div>
              <div className="flex justify-between gap-4 py-2">
                <dt className="font-semibold text-ink">
                  c<sub>t</sub>, d<sub>t</sub> (MW)
                </dt>
                <dd className="text-right text-graphite">
                  Battery charging and discharging power
                </dd>
              </div>
              <div className="flex justify-between gap-4 py-2">
                <dt className="font-semibold text-ink">
                  s<sub>t</sub> (MWh), η
                </dt>
                <dd className="text-right text-graphite">
                  Battery state of charge and round-trip efficiency (0.90)
                </dd>
              </div>
              <div className="flex justify-between gap-4 py-2">
                <dt className="font-semibold text-cobalt">
                  λ<sub>t</sub> (EUR/MWh)
                </dt>
                <dd className="text-right text-graphite">
                  Power balance dual (marginal cost of +1 MW load). Drops to
                  €0.00 when renewable surplus is curtailed (e.g. DK_1).
                </dd>
              </div>
            </dl>
          </div>
        </div>
      </section>

      {/* 03: CVRP Formulation */}
      <section id="cvrp-model" className="space-y-6 scroll-mt-24">
        <div className="border-b border-ink/80 pb-3">
          <div className="font-mono text-[10px] font-medium uppercase tracking-[0.14em] text-cobalt">
            SECTION 03
          </div>
          <h2 className="mt-1 font-serif text-3xl font-normal text-ink">
            Capacitated Vehicle Routing Problem (CVRP)
          </h2>
        </div>

        <p className="max-w-[74ch] text-sm leading-relaxed text-graphite">
          CVRP instances follow the standard TSPLIB/CVRPLIB specification on an
          undirected complete graph G = (V, E) with depot 0 ∈ V and customer set
          V<sub>c</sub> = V \ &#123;0&#125;. Every customer i ∈ V<sub>c</sub>{" "}
          has integer demand q<sub>i</sub> &gt; 0 and must be visited once by a
          vehicle of capacity Q.
        </p>

        <div className="grid gap-8 lg:grid-cols-12">
          <div className="space-y-4 border-l-2 border-ink pl-5 font-mono text-xs leading-loose text-ink lg:col-span-7">
            <div>
              <div className="text-[10px] uppercase tracking-[0.12em] text-graphite">
                TSPLIB EUC_2D Integer Metric
              </div>
              <div className="mt-1 text-sm">
                d<sub>ij</sub> = ⌊ √((x<sub>i</sub> - x<sub>j</sub>)² + (y
                <sub>i</sub> - y<sub>j</sub>)²) + 0.5 ⌋
              </div>
            </div>

            <div>
              <div className="text-[10px] uppercase tracking-[0.12em] text-graphite">
                Objective Function
              </div>
              <div className="mt-1 text-sm font-semibold">
                minimize &nbsp; Σ<sub>k=1..K</sub> Σ<sub>i ∈ V</sub> Σ
                <sub>j ∈ V, j ≠ i</sub> &nbsp; d<sub>ij</sub> · x<sub>ijk</sub>
              </div>
            </div>

            <div>
              <div className="text-[10px] uppercase tracking-[0.12em] text-graphite">
                Visit, Flow Conservation &amp; Capacity Constraints
              </div>
              <div className="mt-1 text-sm">
                Σ<sub>k=1..K</sub> Σ<sub>j ∈ V, j ≠ i</sub> x<sub>ijk</sub> = 1
                &nbsp;&nbsp; ∀ i ∈ V<sub>c</sub>
              </div>
              <div className="text-sm">
                Σ<sub>i ∈ V, i ≠ h</sub> x<sub>ihk</sub> - Σ
                <sub>j ∈ V, j ≠ h</sub> x<sub>hjk</sub> = 0 &nbsp;&nbsp; ∀ h ∈
                V, k ∈ &#123;1..K&#125;
              </div>
              <div className="text-sm">
                Σ<sub>i ∈ V_c</sub> q<sub>i</sub> · (Σ<sub>j ∈ V, j ≠ i</sub> x
                <sub>ijk</sub>) ≤ Q &nbsp;&nbsp; ∀ k ∈ &#123;1..K&#125;
              </div>
            </div>

            <div>
              <div className="text-[10px] uppercase tracking-[0.12em] text-graphite">
                Relative Optimality Gap to Published BKS
              </div>
              <div className="mt-1 text-sm">
                Gap (%) = 100 · (z - z<sub>BKS</sub>) / z<sub>BKS</sub>
              </div>
            </div>
          </div>

          <div className="space-y-4 lg:col-span-5">
            <h3 className="font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-graphite">
              Metaheuristic Convergence Protocol
            </h3>
            <p className="text-xs leading-relaxed text-graphite">
              For each Augerat Set A and Uchoa Set X instance, OptiGuard runs
              three OR-Tools Routing local search metaheuristics independently
              under an identical 3,000 ms wall-clock budget:
            </p>
            <ul className="space-y-2 border-y border-ink/15 py-3 font-mono text-xs text-ink">
              <li>
                <span className="font-semibold text-cobalt">
                  GUIDED_LOCAL_SEARCH
                </span>{" "}
                <span className="text-graphite">
                  (penalizes long recurring arcs to escape local minima)
                </span>
              </li>
              <li>
                <span className="font-semibold text-ochre">
                  SIMULATED_ANNEALING
                </span>{" "}
                <span className="text-graphite">
                  (probabilistic acceptance of uphill moves with cooling)
                </span>
              </li>
              <li>
                <span className="font-semibold text-forest">TABU_SEARCH</span>{" "}
                <span className="text-graphite">
                  (short-term move prohibition memory for neighborhood escape)
                </span>
              </li>
            </ul>
            <p className="text-xs leading-relaxed text-graphite">
              An OR-Tools solution callback records every strict incumbent
              improvement with elapsed wall-clock milliseconds, and the best
              feasible trajectory is selected as the reported OR-Tools solution.
            </p>
          </div>
        </div>
      </section>

      {/* 04: PSI & Drift Thresholds */}
      <section id="drift-psi" className="space-y-6 scroll-mt-24">
        <div className="border-b border-ink/80 pb-3">
          <div className="font-mono text-[10px] font-medium uppercase tracking-[0.14em] text-cobalt">
            SECTION 04
          </div>
          <h2 className="mt-1 font-serif text-3xl font-normal text-ink">
            Population Stability Index (PSI) &amp; Drift Thresholds
          </h2>
        </div>

        <p className="max-w-[74ch] text-sm leading-relaxed text-graphite">
          OptiGuard tracks both input distribution drift (demand, load, prices,
          renewable share) and downstream solver outcome drift (objective cost,
          runtime, utilization, BKS gap) across seasonal pairs (DE_LU Summer vs
          Winter), cross-country pairs (DE_LU vs DK_1), and routing scale shifts
          (A-n32-k5 vs A-n60-k9).
        </p>

        <div className="grid gap-8 lg:grid-cols-12">
          <div className="space-y-4 border-l-2 border-ochre pl-5 font-mono text-xs leading-loose text-ink lg:col-span-6">
            <div>
              <div className="text-[10px] uppercase tracking-[0.12em] text-graphite">
                Exact Population Stability Index Formula
              </div>
              <div className="mt-1 text-sm font-semibold">
                PSI = Σ<sub>b=1..B</sub> &nbsp; (p<sub>b</sub>
                <sup>target</sup> - p<sub>b</sub>
                <sup>base</sup>) · ln(p<sub>b</sub>
                <sup>target</sup> / p<sub>b</sub>
                <sup>base</sup>)
              </div>
            </div>
            <p className="font-sans text-xs leading-relaxed text-graphite">
              Bin edges are computed from B = 10 empirical quantiles of the
              baseline sample with (-∞, +∞) outer boundaries so out-of-range
              target observations are always captured. Empty bin proportions are
              clipped to ε = 10<sup>-6</sup> to guarantee finite logarithms.
            </p>
          </div>

          <div className="lg:col-span-6">
            <div tabIndex={0} role="region" aria-label="PSI threshold classification" className="atlas-table-region">
              <table className="w-full border-collapse text-left font-mono text-xs tabular-nums">
                <thead>
                  <tr className="border-b border-ink/20 text-[10px] uppercase tracking-[0.1em] text-graphite">
                    <th scope="col" className="py-2 pr-4 font-medium">
                      PSI Range
                    </th>
                    <th scope="col" className="px-4 py-2 font-medium">
                      Classification
                    </th>
                    <th scope="col" className="py-2 pl-4 font-medium">
                      Operational Action
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-ink/15">
                  <tr>
                    <th scope="row" className="py-3 pr-4 font-semibold text-ink">
                      PSI &lt; 0.10
                    </th>
                    <td className="px-4 py-3">
                      <StatusBadge status="STABLE" />
                    </td>
                    <td className="py-3 pl-4 font-sans text-graphite">
                      No meaningful input shift; baseline solver parameters hold.
                    </td>
                  </tr>
                  <tr>
                    <th scope="row" className="py-3 pr-4 font-semibold text-ink">
                      0.10 ≤ PSI &lt; 0.25
                    </th>
                    <td className="px-4 py-3">
                      <StatusBadge status="MODERATE_DRIFT" />
                    </td>
                    <td className="py-3 pl-4 font-sans text-graphite">
                      Noticeable demand shift; audit runtime and gap trends.
                    </td>
                  </tr>
                  <tr>
                    <th scope="row" className="py-3 pr-4 font-semibold text-ink">
                      PSI ≥ 0.25
                    </th>
                    <td className="px-4 py-3">
                      <StatusBadge status="HIGH_DRIFT" />
                    </td>
                    <td className="py-3 pl-4 font-sans text-graphite">
                      Structural regime shift; re-tune solver budgets and review
                      capacity bounds.
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        </div>

        <div className="border-t border-ink/15 pt-4 font-mono text-xs text-graphite">
          Secondary escalation triggers: Mean demand shift ≥ 10% (moderate) or ≥
          20% (high); Renewable share shift ≥ 5 pts (moderate) or ≥ 15 pts
          (high); Optimal objective shift ≥ 10% (moderate) or ≥ 25% (high); BKS
          gap shift ≥ 0.50 pts (moderate) or ≥ 2.00 pts (high); Any increase in
          missing-cell rate triggers HIGH_DRIFT.
        </div>
      </section>

      {/* 05: Official Dataset Citations */}
      <section id="citations" className="space-y-6 scroll-mt-24">
        <div className="border-b border-ink/80 pb-3">
          <div className="font-mono text-[10px] font-medium uppercase tracking-[0.14em] text-cobalt">
            SECTION 05
          </div>
          <h2 className="mt-1 font-serif text-3xl font-normal text-ink">
            Official Dataset Citations &amp; Provenance
          </h2>
        </div>

        <div className="grid gap-8 lg:grid-cols-2">
          <article className="space-y-3 border-t border-ink/20 pt-4">
            <div className="flex items-center justify-between gap-2 font-mono text-[10px] uppercase tracking-[0.12em]">
              <span className="font-semibold text-cobalt">
                ENERGY DISPATCH DATASET
              </span>
              <span className="text-graphite">LICENSE: CC BY 4.0</span>
            </div>
            <h3 className="font-serif text-2xl font-normal text-ink">
              Open Power System Data (OPSD)
            </h3>
            <p className="text-xs leading-relaxed text-graphite">
              Hourly ENTSO-E Transparency electricity load, solar generation,
              wind generation, and day-ahead market prices for bidding zones
              DE_LU (Germany and Luxembourg) and DK_1 (Western Denmark),
              including real DST missing-price observations in March 2020.
            </p>
            <div className="border-l-2 border-ink/30 pl-3 font-mono text-[11px] leading-relaxed text-ink">
              Open Power System Data. 2020. Data Package Time series. Version
              2020-10-06.{" "}
              <a
                href="https://doi.org/10.25832/time_series/2020-10-06"
                target="_blank"
                rel="noreferrer"
                className="text-cobalt hover:underline"
              >
                https://doi.org/10.25832/time_series/2020-10-06
              </a>
            </div>
          </article>

          <article className="space-y-3 border-t border-ink/20 pt-4">
            <div className="flex items-center justify-between gap-2 font-mono text-[10px] uppercase tracking-[0.12em]">
              <span className="font-semibold text-cobalt">
                VEHICLE ROUTING BENCHMARKS
              </span>
              <span className="text-graphite">HOST: PUC-RIO</span>
            </div>
            <h3 className="font-serif text-2xl font-normal text-ink">
              CVRPLIB (PUC-Rio)
            </h3>
            <p className="text-xs leading-relaxed text-graphite">
              Standard Capacitated Vehicle Routing Problem benchmark instances
              and verified Best Known Solutions (.vrp and .sol files) spanning
              Augerat Set A (A-n32-k5, A-n45-k6, A-n60-k9) and Uchoa Set X
              (X-n101-k25, X-n115-k10).
            </p>
            <div className="space-y-2 border-l-2 border-ink/30 pl-3 font-mono text-[11px] leading-relaxed text-ink">
              <div>
                Augerat, P. et al. (1995). Computational results with a branch
                and cut code for the capacitated vehicle routing problem.
                Set A instances.
              </div>
              <div>
                Uchoa, E., Pecin, D., Pessoa, A., Poggi, M., Vidal, T., and
                Subramanian, A. (2017). New benchmark instances for the
                Capacitated Vehicle Routing Problem. European Journal of
                Operational Research, 257(3), 845-858. Set X instances.
              </div>
              <div>
                Catalog:{" "}
                <a
                  href="https://galgos.inf.puc-rio.br/cvrplib/en/cvrp/instances"
                  target="_blank"
                  rel="noreferrer"
                  className="text-cobalt hover:underline"
                >
                  https://galgos.inf.puc-rio.br/cvrplib/en/cvrp/instances
                </a>
              </div>
            </div>
          </article>
        </div>
      </section>
    </div>
  );
}
