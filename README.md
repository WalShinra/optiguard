# OptiGuard

OptiGuard is an open-source Python engine for combinatorial optimization pipelines. It combines three stages into one workflow:

1. **Data Gate (`gate.py`)**: validates inputs before any solver runs and emits a structured `PASS`, `WARN`, or `FAIL` audit report.
2. **Solvers (`solver.py`)**: compares greedy baselines, pure Python local search, and Google OR-Tools models on the same instances.
3. **Drift Monitor (`drift.py`)**: tracks distribution shifts (PSI, mean/max deltas, missing rates, renewable share) and solver shifts (cost, runtime, utilization, gap to BKS) across runs.

Every dataset in this repository comes from a public source. No synthetic data is used.

## Real Public Datasets

### 1. Energy: Open Power System Data (OPSD)
- Source: `https://data.open-power-system-data.org/time_series/2020-10-06/time_series_60min_singleindex.csv`
- License: CC BY 4.0
- Bidding zone: `DE_LU` (Germany and Luxembourg)
- Extracts in `data/real/opsd/`:
  - `de_lu_summer_2020.json`: 168 hourly records from 2020-06-08 to 2020-06-14 (clean summer week).
  - `de_lu_winter_2020.json`: 168 hourly records from 2020-01-13 to 2020-01-19 (clean winter week).
  - `de_lu_raw_issues.json`: 168 hourly records from 2020-03-23 to 2020-03-29 (contains two real missing day-ahead prices on the 2020-03-29 DST change and eight real negative prices).

### 2. Logistics: CVRPLIB (Augerat Set A)
- Source: `https://galgos.inf.puc-rio.br/cvrplib/en/cvrp/instances`
- Instances in `data/real/cvrplib/`:
  - `A-n32-k5.vrp` and `A-n32-k5.sol` (BKS: 784)
  - `A-n45-k6.vrp` and `A-n45-k6.sol` (BKS: 944)
  - `A-n60-k9.vrp` and `A-n60-k9.sol` (BKS: 1354)
- Exact download URLs and SHA-256 checksums live in `data/real/cvrplib/sources.json`.

## Setup

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -e .
```

To re-download the public datasets from their upstream sources:

```bash
python scripts/fetch_real_data.py
```

## CLI Usage

Audit an instance before solving:

```bash
optiguard audit data/real/opsd/de_lu_raw_issues.json
optiguard audit data/real/cvrplib/A-n32-k5.vrp
```

Solve an instance with a selected strategy:

```bash
optiguard solve data/real/opsd/de_lu_summer_2020.json --method ortools
optiguard solve data/real/cvrplib/A-n32-k5.vrp --method greedy
optiguard solve data/real/cvrplib/A-n32-k5.vrp --method local_search
optiguard solve data/real/cvrplib/A-n32-k5.vrp --method ortools
```

Measure data and solution drift between two instances:

```bash
optiguard drift data/real/opsd/de_lu_summer_2020.json data/real/opsd/de_lu_winter_2020.json
optiguard drift data/real/cvrplib/A-n32-k5.vrp data/real/cvrplib/A-n60-k9.vrp
```

Generate the JSON benchmark bundle for the web UI:

```bash
optiguard benchmark --out web/public/data/
```

## Tests

```bash
pytest
```
