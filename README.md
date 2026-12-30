# OptiGuard

OptiGuard is an open-source pipeline for combinatorial optimization reliability. It validates input telemetry ahead of solver execution, compares multi-regime heuristics and custom hybrid matheuristics against Google OR-Tools, verifies mathematical lower bounds and primal-dual KKT certificates, and monitors empirical distribution and spatial topology drift.

Every dataset in this repository comes from official public benchmark releases. No synthetic data, simulations, or artificial fault mutators are used.

## Architecture

OptiGuard splits into two layers:

1. **Python Engine (`src/optiguard/`)**
   - `gate.py`: Deterministic Pre-Solve Data Gate (9 OPSD rules, 10 CVRP rules) returning `PASS`, `WARN`, or `FAIL` (`BLOCKED`).
   - `alns.py`: Custom CVRP hybrid matheuristic (`OPTIGUARD_ALNS_MIP`: Multi-gamma Clarke-Wright Parallel Savings + O(1)-delta Granular VND [2-opt, Or-opt-1/2/3, Swap-(1,1), 2-opt*] + SplitMix64 deterministic ALNS [Shaw, Worst-Arc, Radial destroy + Regret-2/3 repair] + CBC exact Set-Partitioning MILP route-pool recombination) plus Held-Karp k-forest Lagrangian and Haimovich-Rinnooy Kan radial lower bounds.
   - `solver.py`: Four OPSD dispatch regimes (`greedy`, `quantile_arb`, 24h Day-Ahead `rolling_mpc`, and 168h `ortools` GLOP/CBC+GLOP LP) with Value of Perfect Information (`VoPI`) and primal-dual KKT strong duality verification, plus CVRP benchmarks across OR-Tools (`GUIDED_LOCAL_SEARCH`, `SIMULATED_ANNEALING`, `TABU_SEARCH`) and `OPTIGUARD_ALNS_MIP`.
   - `drift.py`: 1D Wasserstein-1 distance, scale-invariant shape Wasserstein-1, exact two-sample Kolmogorov-Smirnov test, Jensen-Shannon divergence, Population Stability Index (PSI), and Clark-Evans nearest-neighbor spatial clustering with depot eccentricity.
   - `cli.py`: Command-line interface (`audit`, `solve`, `drift`, `benchmark`) exporting `benchmarks.json`, `opsd_report.json`, `cvrp_report.json`, `provenance.json` (SHA-256 digests of all 15 input files), and Markdown tables (`--summary-md`) for GitHub Actions `$GITHUB_STEP_SUMMARY`.

2. **Static Web Application (`web/`)**
   - Built with Next.js (`output: "export"`), TypeScript, Tailwind CSS, and native SVG charts for zero-server deployment on Cloudflare Pages.
   - Six static views:
     - `/` (`Overview`): Pipeline audit counts, Empirical CDF + Wasserstein-1/KS shift diagram, solver summary ledger, and CLI quick-reference.
     - `/logistics/` (`Logistics CVRP`): 2D SVG route map across Augerat Set A and Uchoa Set X (`A-n32-k5`, `A-n45-k6`, `A-n60-k9`, `X-n101-k25`, `X-n115-k10`), 4-trajectory anytime convergence chart, ALNS operator/MIP telemetry, and Held-Karp lower bounds.
     - `/energy/` (`Energy OPSD`): 168-hour load, solar, wind, price, and GLOP shadow price chart across 5 real OPSD weeks, 4-regime cost hierarchy (`Greedy > Quantile > 24h MPC > 168h LP`), `VoPI`, KKT gap, and `BLOCKED` inspection on `de_lu_raw_issues.json`.
     - `/drift/` (`Drift Monitor`): Four real comparisons (DE_LU Seasonal, DE_LU vs DK_1 Cross-Country, CVRP Set A Scale, and Set A vs Set X Spatial Topology) with Empirical ECDF + KS supremum plots.
     - `/playground/` (`Data Gate Playground`): Zero-backend browser audit on 6 real public presets (`PASS`, `WARN`, `BLOCKED`) or uploaded `.vrp`/`.json` files, paired with an in-browser Web Worker solver (CVRP ALNS + Granular VND and OPSD 161-state Bellman Dynamic Programming).
     - `/methodology/` (`Methodology`): Mathematical formulations, gate rules, official citations, and SHA-256 dataset provenance table.

## Public Data Sources

### Energy: Open Power System Data (OPSD)
- Source: [OPSD Time Series 2020-10-06](https://doi.org/10.25832/time_series/2020-10-06)
- License: [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)
- Extracts in `data/real/opsd/` (168 hourly records each):
  - `de_lu_summer_2020.json`: DE_LU, 2020-06-08 to 2020-06-14 (`PASS`).
  - `de_lu_winter_2020.json`: DE_LU, 2020-01-13 to 2020-01-19 (`PASS`).
  - `de_lu_spring_neg_2020.json`: DE_LU, 2020-04-20 to 2020-04-26 (`WARN`: 0 missing cells, 18 real negative prices down to -83.94 EUR/MWh, activating `CBC+GLOP`).
  - `dk_1_summer_2020.json`: DK_1 (Western Denmark), 2020-06-08 to 2020-06-14 (`PASS`).
  - `de_lu_raw_issues.json`: DE_LU, 2020-03-23 to 2020-03-29 (`FAIL` / `BLOCKED`: 2 missing day-ahead prices on the 2020-03-29 DST spring-forward transition and 8 negative prices).

### Logistics: CVRPLIB (Augerat Set A and Uchoa Set X)
- Source: [CVRPLIB PUC-Rio Catalog](https://galgos.inf.puc-rio.br/cvrplib/en/cvrp/instances)
- Instances and verified Best Known Solutions in `data/real/cvrplib/`:
  - `A-n32-k5.vrp` and `A-n32-k5.sol` (BKS: 784, fixed 5 trucks)
  - `A-n45-k6.vrp` and `A-n45-k6.sol` (BKS: 944, fixed 6 trucks)
  - `A-n60-k9.vrp` and `A-n60-k9.sol` (BKS: 1,354, fixed 9 trucks)
  - `X-n101-k25.vrp` and `X-n101-k25.sol` (BKS: 27,591, 26 routes in BKS, Set X free fleet)
  - `X-n115-k10.vrp` and `X-n115-k10.sol` (BKS: 12,747, 10 routes in BKS, Set X free fleet)

## Benchmark Results

Numbers below come directly from `web/public/data/benchmarks.json`.

### OPSD Energy Dispatch (168h, Four Dispatch Regimes)

| Instance | Region | Gate | Backend | Greedy (EUR) | Quantile Arb (EUR) | 24h MPC (EUR) | 168h LP (EUR) | Savings (%) | VoPI (EUR) | KKT Gap |
| :--- | :--- | :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `de_lu_summer_2020` | `DE_LU` | `PASS` | `GLOP` | 160,389,854.01 | 160,065,633.04 | 159,693,072.88 | 159,598,917.65 | 0.493% | 94,155.23 | <= 3e-8 |
| `de_lu_winter_2020` | `DE_LU` | `PASS` | `GLOP` | 207,116,310.91 | 206,671,029.67 | 206,235,978.95 | 206,043,841.77 | 0.518% | 192,137.18 | <= 3e-8 |
| `de_lu_spring_neg_2020` | `DE_LU` | `WARN` | `CBC+GLOP` | 80,809,274.20 | 79,145,563.74 | 78,367,049.89 | 78,341,047.52 | 3.054% | 26,002.37 | <= 1e-8 |
| `dk_1_summer_2020` | `DK_1` | `PASS` | `GLOP` | 5,188,146.48 | 5,165,496.83 | 5,135,977.35 | 5,131,233.72 | 1.097% | 4,743.63 | 0.00 |
| `de_lu_raw_issues` | `DE_LU` | `FAIL` | `BLOCKED` | BLOCKED | BLOCKED | BLOCKED | BLOCKED | N/A | N/A | N/A |

### CVRPLIB Routing (OR-Tools 3s Suite vs OptiGuard ALNS + Set-Partitioning MILP)

| Instance | HK+Radial LB | BKS | Greedy (Gap) | Local Search (Gap) | OR-Tools Best 3s (Gap) | OptiGuard ALNS-MIP (Gap) | ALNS Time |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `A-n32-k5` | 564 | 784 | 1,145 (46.05%) | 969 (23.60%) | 784 (0.00%) | **784 (0.00%)** | 742 ms |
| `A-n45-k6` | 655 | 944 | 1,485 (57.31%) | 1,073 (13.67%) | 970 (2.75%) | **968 (2.54%)** | 1,075 ms |
| `A-n60-k9` | 927 | 1,354 | 1,837 (35.67%) | 1,539 (13.66%) | 1,462 (7.98%) | **1,358 (0.30%)** | 1,213 ms |
| `X-n101-k25` | 22,070 | 27,591 | 41,944 (52.02%) | 31,377 (13.72%) | 29,768 (7.89%) | **28,154 (2.04%)** | 1,447 ms |
| `X-n115-k10` | 9,066 | 12,747 | 19,330 (51.64%) | 14,851 (16.51%) | 13,334 (4.61%) | **13,095 (2.73%)** | 1,253 ms |

Mean BKS optimality gap across the 5 benchmarks: **1.52%** for `OPTIGUARD_ALNS_MIP` versus **4.65%** for Google OR-Tools Routing.

### Drift Monitor Summary

| Domain | Comparison | Status | PSI | Wasserstein-1 | Shape W1 | KS D (p-val) | JSD | Clark-Evans R |
| :--- | :--- | :--- | ---: | ---: | ---: | ---: | ---: | :--- |
| OPSD Seasonal | `de_lu_summer_2020` -> `de_lu_winter_2020` | `HIGH_DRIFT` | 3.3251 | 12,168.95 MW | 0.0252 | 0.4464 (0.0000) | 0.3658 | N/A |
| OPSD Cross-Country | `de_lu_summer_2020` -> `dk_1_summer_2020` | `HIGH_DRIFT` | 12.4059 | 46,422.78 MW | 0.0230 | 1.0000 (0.0000) | 1.0000 | N/A |
| CVRPLIB Scale | `A-n32-k5` -> `A-n60-k9` | `HIGH_DRIFT` | 0.3336 | 1.50 units | 0.1138 | 0.1197 (0.9155) | 0.0256 | 1.052 -> 0.990 |
| CVRPLIB Topology | `A-n60-k9` -> `X-n101-k25` | `HIGH_DRIFT` | 4.3086 | 37.42 units | 0.1143 | 0.7261 (0.0000) | 0.4755 | 0.990 -> 0.937 |

## CLI Setup and Usage

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -e .
```

Run the Data Gate, solvers, drift monitor, and static benchmark export:

```bash
optiguard audit data/real/opsd/de_lu_raw_issues.json --strict
optiguard solve data/real/opsd/de_lu_spring_neg_2020.json --method rolling_mpc
optiguard solve data/real/cvrplib/A-n60-k9.vrp --method alns_mip
optiguard drift data/real/cvrplib/A-n60-k9.vrp data/real/cvrplib/X-n101-k25.vrp --method alns_mip
optiguard benchmark --out web/public/data/ --summary-md /tmp/summary.md
```

Run the Python test suite (including cross-runtime Python and TypeScript gate parity):

```bash
pytest -v
```

## Web UI Local Development and Static Build

```bash
cd web
npm ci
npm test
npm run lint
npm run build
```

## Deploying to Cloudflare Pages

The frontend exports static HTML, CSS, JS, and JSON assets with no server runtime required.

1. Connect the GitHub repository in the Cloudflare Pages dashboard.
2. Set the build configuration:
   - **Framework preset**: None (or Next.js Static HTML Export)
   - **Root directory**: `web`
   - **Build command**: `npm ci && npm run build`
   - **Build output directory**: `out`
3. Add environment variable `NODE_VERSION=22`.
4. Deploy. Static routes resolve at `/`, `/logistics/`, `/energy/`, `/drift/`, `/playground/`, and `/methodology/`.
