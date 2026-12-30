# OptiGuard

[![CI](https://img.shields.io/github/actions/workflow/status/WalShinra/optiguard/ci.yml?branch=main&label=CI)](https://github.com/WalShinra/optiguard/actions/workflows/ci.yml)
[![Version](https://img.shields.io/badge/version-v1.0.0-blue)](https://github.com/WalShinra/optiguard)
[![Python](https://img.shields.io/badge/python-3.11%2B-blue)](https://www.python.org/)
[![License: MIT](https://img.shields.io/badge/license-MIT-green)](LICENSE)

**Live Demo:** [https://optiguard-eo9.pages.dev/](https://optiguard-eo9.pages.dev/)

OptiGuard is an open-source optimization verification pipeline (v1.0.0) covering pre-solve data validation, comparative energy dispatch and vehicle routing solvers, formal optimality/lower-bound checks, and empirical drift monitoring.

All datasets in this repository come from official public releases (OPSD Time Series 2020-10-06 and CVRPLIB Augerat Set A and Uchoa Set X). No synthetic datasets or artificial fault generators are committed.

## Architecture

OptiGuard is structured in two layers with verified cross-runtime gate parity:

1. **Python Engine (`src/optiguard/`)**
   - `gate.py`: Deterministic Pre-Solve Data Gate (9 OPSD rules, 10 CVRP rules) returning `PASS`, `WARN`, or `FAIL` (`BLOCKED`). Thermal capacity feasibility is checked against net load `max(0, load_mw - solar_mw - wind_mw)` rather than gross demand.
   - `solver.py`: Four OPSD dispatch regimes (`greedy`, `quantile_arb`, 24h Day-Ahead `rolling_mpc`, and 168h `ortools` GLOP or CBC+GLOP) reporting `cbc_status`, `glop_status`, and `lp_kkt_gap_eur` separately, plus CVRP benchmark orchestration across OR-Tools Routing (`GUIDED_LOCAL_SEARCH`, `SIMULATED_ANNEALING`, `TABU_SEARCH`) and `OPTIGUARD_ALNS_MIP`.
   - `alns.py`: Hybrid CVRP matheuristic (`OPTIGUARD_ALNS_MIP`: multi-gamma Clarke-Wright savings, O(1)-delta Granular VND, deterministic SplitMix64 ALNS, and CBC Set-Partitioning MILP route recombination) plus conservative lower bounds computed as `max(lb_held_karp, lb_radial)`.
   - `drift.py`: Population Stability Index (PSI), 1D Wasserstein-1 distance, mean-normalized shape Wasserstein-1, Jensen-Shannon divergence, two-sample Kolmogorov-Smirnov test with strictly positive lower-bound p-value formatting (`< 1e-6`), 24-hour block-bootstrap KS inference for autocorrelated OPSD time series, and Clark-Evans spatial clustering for CVRP.
   - `cli.py`: CLI entry point (`audit`, `solve`, `drift`, `benchmark`) exporting static JSON reports (`benchmarks.json`, `opsd_report.json`, `cvrp_report.json`, `provenance.json` with SHA-256 digests of all 15 public files) and optional Markdown summaries.

2. **Static Web Application (`web/`)**
   - Built with Next.js (`output: "export"`), TypeScript, Tailwind CSS, and native SVG charts for static hosting.
   - `web/src/lib/dataGate.ts` mirrors `src/optiguard/gate.py`; Python-to-TypeScript parity across findings and summaries is enforced in `tests/test_gate.py`.
   - Static routes: `/`, `/logistics/`, `/energy/`, `/drift/`, `/playground/`, and `/methodology/`.

## Public Data Sources

### Energy: Open Power System Data (OPSD)
- Source: [OPSD Time Series 2020-10-06](https://doi.org/10.25832/time_series/2020-10-06) ([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/))
- Extracts in `data/real/opsd/` (168 hourly records each):
  - `de_lu_summer_2020.json`: DE_LU, 2020-06-08 to 2020-06-14 (`PASS`).
  - `de_lu_winter_2020.json`: DE_LU, 2020-01-13 to 2020-01-19 (`PASS`).
  - `de_lu_spring_neg_2020.json`: DE_LU, 2020-04-20 to 2020-04-26 (`WARN`: 18 negative day-ahead prices down to -83.94 EUR/MWh; activates `CBC+GLOP`).
  - `dk_1_summer_2020.json`: DK_1, 2020-06-08 to 2020-06-14 (`PASS`).
  - `de_lu_raw_issues.json`: DE_LU, 2020-03-23 to 2020-03-29 (`FAIL` / `BLOCKED`: 2 missing prices on the DST transition and 8 negative prices).

### Logistics: CVRPLIB (Augerat Set A and Uchoa Set X)
- Source: [CVRPLIB PUC-Rio Catalog](https://galgos.inf.puc-rio.br/cvrplib/en/cvrp/instances)
- Instances and verified Best Known Solutions (`.vrp` and `.sol`) in `data/real/cvrplib/`:
  - `A-n32-k5` (BKS: 784, fixed fleet of 5 vehicles)
  - `A-n45-k6` (BKS: 944, fixed fleet of 6 vehicles)
  - `A-n60-k9` (BKS: 1,354, fixed fleet of 9 vehicles)
  - `X-n101-k25` (BKS: 27,591, 26 routes in BKS, free fleet)
  - `X-n115-k10` (BKS: 12,747, 10 routes in BKS, free fleet)

## Experimental Protocol

- **Data Provenance**: Every input file SHA-256 digest and library version is recorded in `web/public/data/provenance.json`.
- **OPSD Dispatch Formulation**: Each week spans 168 hourly intervals with fixed installed thermal capacity, battery power and energy limits, round-trip efficiency 0.90 (split as `sqrt(0.90)` on charge and discharge), and terminal state-of-charge restoration `soc[T] >= soc[0]`. When all hourly prices are non-negative, GLOP solves the convex LP directly and `lp_kkt_gap_eur` certifies global LP optimality. When negative prices occur, CBC solves the MILP with binary charge/discharge mutual-exclusion variables, and GLOP solves the continuous LP subproblem with those binary modes fixed to extract dual prices and `lp_kkt_gap_eur`. Overall status is marked `OPTIMAL` only when both `cbc_status` (when active) and `glop_status` equal `OPTIMAL`.
- **CVRP Single-Seed CI Benchmark (`web/public/data/benchmarks.json`)**: Runs 1 deterministic seed for `OPTIGUARD_ALNS_MIP` under a 1,400 ms cap alongside three Google OR-Tools Routing metaheuristics (`GUIDED_LOCAL_SEARCH`, `SIMULATED_ANNEALING`, `TABU_SEARCH`) under a 3,000 ms cap each, yielding 0.93% vs 4.62% mean gap to BKS across the 5 instances. Lower bounds combine Held-Karp k-forest Lagrangian ascent and the EUC_2D-adjusted Haimovich-Rinnooy Kan radial bound via `max(lb_held_karp, lb_radial)`.
- **CVRP 30-Seed Offline Stability Experiment (`web/public/data/multiseed_stats.json`)**: Separate stability experiment for `OPTIGUARD_ALNS_MIP` only, running 30 deterministic SplitMix64 seeds (`1..30`) sequentially in a single process across all 5 instances under a 3,000 ms wall-clock budget with `stop_on_bks=False` so search stops only on the time limit or proven lower bound (sample standard deviation uses `ddof=1`), yielding a 0.92% mean gap to BKS. This evaluates ALNS-MIP seed variance independently and is not an equal-budget multi-seed statistical comparison against 1-seed OR-Tools.
- **Drift Testing**: Two-sample KS p-values are bounded away from exact `0.0` (numeric floor `1e-6`, formatted as `< 1e-6`). For hourly OPSD series, a deterministic 24-hour non-overlapping block-bootstrap KS test (`B = 1000`, seed 42) is computed alongside explicit `autocorrelation_caveat` metadata.
- **Measured Environment**: Linux x86_64 (`Intel(R) Xeon(R) CPU @ 2.00GHz`, 4 logical cores, 15.64 GB RAM), Python 3.12.16, OR-Tools 9.15.6755, NumPy 2.6.0, Pydantic 2.14.3.

## Benchmark Results

Values below come from `web/public/data/benchmarks.json` and `web/public/data/multiseed_stats.json`.

### OPSD Energy Dispatch (168h)

| Instance | Region | Gate | Backend | CBC Status | GLOP Status | Greedy (EUR) | Quantile Arb (EUR) | 24h MPC (EUR) | 168h LP (EUR) | Savings (%) | VoPI (EUR) | LP KKT Gap (EUR) |
| :--- | :--- | :--- | :--- | :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `de_lu_summer_2020` | `DE_LU` | `PASS` | `GLOP` | `null` | `OPTIMAL` | 160,389,854.01 | 160,065,633.04 | 159,693,072.88 | 159,598,917.65 | 0.493% | 94,155.23 | 3.0e-08 |
| `de_lu_winter_2020` | `DE_LU` | `PASS` | `GLOP` | `null` | `OPTIMAL` | 207,116,310.91 | 206,671,029.67 | 206,235,978.95 | 206,043,841.77 | 0.518% | 192,137.18 | 3.0e-08 |
| `de_lu_spring_neg_2020` | `DE_LU` | `WARN` | `CBC+GLOP` | `OPTIMAL` | `OPTIMAL` | 80,809,274.20 | 79,145,563.74 | 78,367,049.89 | 78,341,047.52 | 3.054% | 26,002.37 | 1.0e-08 |
| `dk_1_summer_2020` | `DK_1` | `PASS` | `GLOP` | `null` | `OPTIMAL` | 5,188,146.48 | 5,165,496.83 | 5,135,977.35 | 5,131,233.72 | 1.097% | 4,743.63 | 0.0e+00 |
| `de_lu_raw_issues` | `DE_LU` | `FAIL` | `null` | `null` | `null` | BLOCKED | BLOCKED | BLOCKED | BLOCKED | N/A | N/A | N/A |

Reported OPSD cost savings (EUR 4,388,545 across the four 168h weeks) are historical backtesting results under simplified copperplate and price-taker model assumptions, not realized grid-operator savings.

### CVRPLIB Routing (1-Seed CI Snapshot: ALNS-MIP 1,400 ms Cap vs OR-Tools 3,000 ms Cap)

| Instance | Valid LB `max(HK, Radial)` | BKS | Greedy (Gap) | Local Search (Gap) | OR-Tools Best 3s (Gap) | OPTIGUARD_ALNS_MIP (Gap) | ALNS Time |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `A-n32-k5` | 564 | 784 | 1,145 (46.05%) | 969 (23.60%) | 784 (0.00%) | 784 (0.00%) | 699 ms |
| `A-n45-k6` | 655 | 944 | 1,485 (57.31%) | 1,073 (13.67%) | 970 (2.75%) | 968 (2.54%) | 1,073 ms |
| `A-n60-k9` | 927 | 1,354 | 1,837 (35.67%) | 1,539 (13.66%) | 1,462 (7.98%) | 1,358 (0.30%) | 1,206 ms |
| `X-n101-k25` | 22,070 | 27,591 | 41,944 (52.02%) | 31,377 (13.72%) | 29,768 (7.89%) | 27,630 (0.14%) | 1,113 ms |
| `X-n115-k10` | 9,066 | 12,747 | 19,330 (51.64%) | 14,851 (16.51%) | 13,321 (4.50%) | 12,958 (1.66%) | 1,128 ms |

Mean BKS gap across the 5 instances (1-seed CI snapshot): 0.93% for `OPTIGUARD_ALNS_MIP` (1,400 ms cap) versus 4.62% for Google OR-Tools Routing (3,000 ms cap).

### CVRPLIB Routing (Separate 30-Seed Offline ALNS-MIP Stability Experiment, 3,000 ms Budget, `stop_on_bks=False`)

| Instance | BKS | Valid LB | Mean Cost | Std Cost | Best Cost (Gap) | Worst Cost (Gap) | Mean Gap | Mean Runtime |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `A-n32-k5` | 784 | 564 | 784.00 | 0.00 | 784 (0.00%) | 784 (0.00%) | 0.00% | 2,619.6 ms |
| `A-n45-k6` | 944 | 655 | 959.30 | 9.78 | 944 (0.00%) | 985 (4.34%) | 1.62% | 2,641.0 ms |
| `A-n60-k9` | 1,354 | 927 | 1,356.57 | 3.96 | 1,354 (0.00%) | 1,365 (0.81%) | 0.19% | 2,854.9 ms |
| `X-n101-k25` | 27,591 | 22,070 | 27,920.30 | 202.71 | 27,595 (0.01%) | 28,174 (2.11%) | 1.19% | 2,956.9 ms |
| `X-n115-k10` | 12,747 | 9,066 | 12,950.43 | 97.38 | 12,756 (0.07%) | 13,095 (2.73%) | 1.60% | 2,671.7 ms |

Aggregate 30-seed `OPTIGUARD_ALNS_MIP` stability metrics (150 feasible runs, 3,000 ms budget): mean BKS gap 0.92%, best-seed mean gap 0.02%, worst-seed mean gap 2.00%, mean runtime 2,748.8 ms. Reported as a separate ALNS-MIP stability experiment, not as an equal-budget multi-seed statistical comparison against 1-seed OR-Tools.

### Drift Monitor Summary

| Domain | Comparison | Status | PSI | Wasserstein-1 | Shape W1 | KS D (IID p-val) | 24h Block-Bootstrap p-val | JSD | Clark-Evans R |
| :--- | :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: | :--- |
| OPSD Seasonal | `de_lu_summer_2020` -> `de_lu_winter_2020` | `HIGH_DRIFT` | 3.3251 | 12,168.95 MW | 0.0252 | 0.4464 (`< 1e-6`) | 0.0170 | 0.3658 | N/A |
| OPSD Cross-Country | `de_lu_summer_2020` -> `dk_1_summer_2020` | `HIGH_DRIFT` | 12.4059 | 46,422.78 MW | 0.0230 | 1.0000 (`< 1e-6`) | `< 1e-3` | 1.0000 | N/A |
| CVRPLIB Scale | `A-n32-k5` -> `A-n60-k9` | `HIGH_DRIFT` | 0.3336 | 1.50 units | 0.1138 | 0.1197 (`0.9155`) | N/A | 0.0256 | 1.052 -> 0.990 |
| CVRPLIB Topology | `A-n60-k9` -> `X-n101-k25` | `HIGH_DRIFT` | 4.3086 | 37.42 units | 0.1143 | 0.7261 (`< 1e-6`) | N/A | 0.4755 | 0.990 -> 0.937 |

## Reproduction Commands

### 1. Environment Setup

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -e ".[dev]"
```

### 2. Data Gate Audit

```bash
optiguard audit data/real/opsd/de_lu_summer_2020.json --strict
optiguard audit data/real/opsd/de_lu_spring_neg_2020.json --strict
optiguard audit data/real/opsd/de_lu_raw_issues.json --strict
optiguard audit data/real/cvrplib/A-n60-k9.vrp --strict
```

### 3. Single-Instance Solver Runs

```bash
# OPSD energy dispatch (greedy, quantile_arb, rolling_mpc, ortools)
optiguard solve data/real/opsd/de_lu_summer_2020.json --method ortools
optiguard solve data/real/opsd/de_lu_spring_neg_2020.json --method rolling_mpc
optiguard solve data/real/opsd/de_lu_spring_neg_2020.json --method ortools

# CVRP routing (greedy, local_search, alns_mip, ortools)
optiguard solve data/real/cvrplib/A-n60-k9.vrp --method alns_mip --time-limit 3.0
optiguard solve data/real/cvrplib/X-n101-k25.vrp --method ortools --time-limit 3.0
```

### 4. Drift Comparisons

```bash
optiguard drift data/real/opsd/de_lu_summer_2020.json data/real/opsd/de_lu_winter_2020.json --method ortools
optiguard drift data/real/opsd/de_lu_summer_2020.json data/real/opsd/dk_1_summer_2020.json --method ortools
optiguard drift data/real/cvrplib/A-n32-k5.vrp data/real/cvrplib/A-n60-k9.vrp --method ortools
optiguard drift data/real/cvrplib/A-n60-k9.vrp data/real/cvrplib/X-n101-k25.vrp --method alns_mip
```

### 5. Full Single-Seed Benchmark Export (CI Protocol)

```bash
optiguard benchmark --out web/public/data/ --time-limit 3.0 --summary-md /tmp/summary.md
```

### 6. Offline 30-Seed CVRP Benchmark

```bash
python3 scripts/run_multiseed_cvrp.py --seeds 30 --time-limit 3.0 --out web/public/data/multiseed_stats.json
```

### 7. Test Suite and Static Frontend Verification

```bash
pytest -v

cd web
npm ci
npm test
npm run lint
npm run build
```

## Limitations

- **OPSD Grid Model**: The dispatch LP/MILP represents a single-node copperplate bidding zone without transmission constraints, generator ramp limits, minimum up/down times, or start-up costs. Battery arbitrage assumes price-taker behavior against historical day-ahead prices, so reported cost savings (EUR 4,388,545 across the four 168h weeks) are historical backtesting results rather than realized grid-operator savings.
- **CBC+GLOP KKT Scope**: When negative prices trigger `CBC+GLOP`, `lp_kkt_gap_eur` certifies strong duality for the continuous LP subproblem with CBC binary modes fixed. If CBC terminates at `FEASIBLE` due to a time limit, global MILP optimality is not certified and overall status is reported as `FEASIBLE`.
- **CVRP Lower Bound Tightness**: `max(lb_held_karp, lb_radial)` is mathematically valid (`<= BKS` on all instances) but leaves a 20% to 32% relaxation gap on the benchmark set because capacity-cut separation (rounded capacity inequalities) is not implemented. The bound is suitable for sanity verification rather than proving optimality on medium-to-large instances.
- **CVRP Heuristic Scope and Hardware Sensitivity**: Both OR-Tools Routing and `OPTIGUARD_ALNS_MIP` are wall-clock budgeted metaheuristics. Solution quality depends on CPU single-thread throughput, and `OPTIGUARD_ALNS_MIP` is implemented in pure Python rather than compiled C++, so iteration counts per second vary across machines.
- **Time-Series Block Bootstrap Resolution**: Each OPSD benchmark covers 168 hours (7 non-overlapping 24-hour blocks per series). While the 24-hour block bootstrap respects diurnal autocorrelation, 7 blocks per sample limit statistical resolution relative to multi-month series.
- **TSPLIB Edge Weight Scope**: CVRP parsers and radial capacity lower bounds assume TSPLIB `EUC_2D` rounded Euclidean distances; non-Euclidean edge weight types are not supported.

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

## License

- **Code**: Released under the [MIT License](LICENSE) (Copyright (c) 2026 Walid Benzineb).
- **OPSD Data**: Open Power System Data Time Series (version 2020-10-06) extracts in `data/real/opsd/` are licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
