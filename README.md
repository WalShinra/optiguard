# OptiGuard

OptiGuard is an open-source pipeline for combinatorial optimization reliability. It validates input data before solver execution, compares baseline heuristics against Google OR-Tools, and tracks input and solution drift across runs.

Every benchmark in this repository runs on public datasets. No synthetic data is used.

## Architecture

OptiGuard splits into two layers:

1. **Python Engine (`src/optiguard/`)**
   - `gate.py`: Pre-solve Data Quality Gate returning `PASS`, `WARN`, or `FAIL` with structured findings.
   - `solver.py`: Economic dispatch with battery storage (Greedy vs OR-Tools LP) and vehicle routing (Greedy, 2-opt/relocate Local Search, OR-Tools Routing).
   - `drift.py`: Data drift (demand PSI, mean/max deltas, missing rates, renewable share) and solution drift (cost, runtime, utilization, gap to BKS).
   - `cli.py`: Command-line interface (`audit`, `solve`, `drift`, `benchmark`) exporting static JSON reports into `web/public/data/`.

2. **Interactive Static UI (`web/`)**
   - Built with Next.js (`output: "export"`), TypeScript, Tailwind CSS, and native SVG visualizations.
   - Consumes the generated JSON reports in `web/public/data/` directly at build time.
   - Four static views:
     - `/` (`Overview`): Pipeline status, summary ledger across both domains, and copyable CLI commands.
     - `/logistics/` (`Logistics CVRP`): 2D SVG route visualizer for `A-n32-k5`, `A-n45-k6`, and `A-n60-k9` with route redraw animation, dashed overlay comparison (`Greedy` or `BKS`), and per-truck load bars.
     - `/energy/` (`Energy OPSD`): 168-hour load, solar, wind, net load, and day-ahead price chart with hour scrubbing, battery state of charge, and Data Gate blocking on `de_lu_raw_issues.json`.
     - `/drift/` (`Drift Monitor`): Side-by-side shift analysis for `Summer 2020` vs `Winter 2020` (OPSD) and `A-n32-k5` vs `A-n60-k9` (CVRPLIB).

## Public Data Sources

### Energy: Open Power System Data (OPSD)
- Source: [OPSD Time Series 2020-10-06](https://data.open-power-system-data.org/time_series/2020-10-06/time_series_60min_singleindex.csv)
- License: [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)
- Bidding zone: `DE_LU` (Germany and Luxembourg)
- Local extracts in `data/real/opsd/`:
  - `de_lu_summer_2020.json`: 168 hourly records from 2020-06-08 to 2020-06-14.
  - `de_lu_winter_2020.json`: 168 hourly records from 2020-01-13 to 2020-01-19.
  - `de_lu_raw_issues.json`: 168 hourly records from 2020-03-23 to 2020-03-29 with two missing day-ahead prices on the 2020-03-29 DST change and eight negative prices down to -15.80 EUR/MWh.

### Logistics: CVRPLIB (Augerat Set A)
- Source: [CVRPLIB PUC-Rio Catalog](https://galgos.inf.puc-rio.br/cvrplib/en/cvrp/instances)
- Instances in `data/real/cvrplib/`:
  - `A-n32-k5.vrp` and `A-n32-k5.sol` (BKS: 784)
  - `A-n45-k6.vrp` and `A-n45-k6.sol` (BKS: 944)
  - `A-n60-k9.vrp` and `A-n60-k9.sol` (BKS: 1354)
- Download URLs and SHA-256 checksums are recorded in `data/real/cvrplib/sources.json`.

## Benchmark Results

Numbers below come directly from `web/public/data/benchmarks.json`.

### OPSD DE_LU Energy Dispatch (168h, 8 GWh / 2 GW Battery)

| Instance | Data Gate | Greedy Cost (EUR) | OR-Tools Cost (EUR) | Savings (EUR) | Savings (%) | OR-Tools Time |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: |
| `de_lu_summer_2020` | `PASS` | 160,389,854.01 | 159,598,917.65 | 790,936.36 | 0.493% | 83.06 ms |
| `de_lu_winter_2020` | `PASS` | 207,116,310.91 | 206,043,841.77 | 1,072,469.14 | 0.518% | 66.12 ms |
| `de_lu_raw_issues` | `FAIL` | BLOCKED | BLOCKED | N/A | N/A | 0.00 ms |

### CVRPLIB Augerat Set A (3s OR-Tools Time Limit)

| Instance | Gate | BKS | Greedy (Gap) | Local Search (Gap) | OR-Tools (Gap) |
| :--- | :--- | ---: | ---: | ---: | ---: |
| `A-n32-k5` | `PASS` | 784 | 1,145 (46.05%) | 969 (23.60%) | 784 (0.00%) |
| `A-n45-k6` | `PASS` | 944 | 1,485 (57.31%) | 1,073 (13.67%) | 1,073 (13.67%) |
| `A-n60-k9` | `PASS` | 1,354 | 1,837 (35.67%) | 1,539 (13.66%) | 1,439 (6.28%) |

Note: On `A-n45-k6`, Greedy and Local Search need 7 trucks (above the 6-truck limit), while OR-Tools routes all 44 customers within the 6-truck limit.

### Drift Monitor Summary

| Domain | Comparison | Status | Demand PSI | Mean Demand Delta | Cost Shift |
| :--- | :--- | :--- | ---: | ---: | ---: |
| OPSD DE_LU | `de_lu_summer_2020` -> `de_lu_winter_2020` | `HIGH_DRIFT` | 3.3251 | +25.01% | +29.10% |
| CVRPLIB Set A | `A-n32-k5` -> `A-n60-k9` | `HIGH_DRIFT` | 0.3336 | +6.24% | +83.55% |

## CLI Setup and Usage

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -e .
```

Run the Data Gate, solvers, drift monitor, and full benchmark export:

```bash
optiguard audit data/real/opsd/de_lu_raw_issues.json --strict
optiguard solve data/real/opsd/de_lu_summer_2020.json --method ortools
optiguard solve data/real/cvrplib/A-n32-k5.vrp --method ortools
optiguard drift data/real/opsd/de_lu_summer_2020.json data/real/opsd/de_lu_winter_2020.json
optiguard benchmark --out web/public/data/
```

Run Python tests:

```bash
pytest
```

## Web UI Local Development

```bash
cd web
npm ci
npm run dev
```

Build the static export (`web/out/`):

```bash
cd web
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
4. Deploy. Static routes resolve cleanly at `/`, `/logistics/`, `/energy/`, and `/drift/`.
