"""Fetch real public datasets from Open Power System Data (OPSD) and CVRPLIB.

Sources:
- OPSD Time Series (2020-10-06, CC BY 4.0):
  https://data.open-power-system-data.org/time_series/2020-10-06/time_series_60min_singleindex.csv
- CVRPLIB Augerat Set A (PUC-Rio):
  https://galgos.inf.puc-rio.br/cvrplib/en/cvrp/instances
"""

from __future__ import annotations

import argparse
import csv
import hashlib
import io
import json
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

OPSD_URL = (
    "https://data.open-power-system-data.org/time_series/2020-10-06/"
    "time_series_60min_singleindex.csv"
)
OPSD_LICENSE = "CC BY 4.0"
OPSD_CITATION = (
    "Open Power System Data. 2020. Data Package Time series. Version 2020-10-06. "
    "https://doi.org/10.25832/time_series/2020-10-06"
)

OPSD_ZONE_COLUMNS: dict[str, dict[str, str]] = {
    "DE_LU": {
        "timestamp": "utc_timestamp",
        "load_mw": "DE_LU_load_actual_entsoe_transparency",
        "solar_mw": "DE_LU_solar_generation_actual",
        "wind_mw": "DE_LU_wind_generation_actual",
        "price_eur_mwh": "DE_LU_price_day_ahead",
    },
    "DK_1": {
        "timestamp": "utc_timestamp",
        "load_mw": "DK_1_load_actual_entsoe_transparency",
        "solar_mw": "DK_1_solar_generation_actual",
        "wind_mw": "DK_1_wind_generation_actual",
        "price_eur_mwh": "DK_1_price_day_ahead",
    },
}

OPSD_ZONE_SYSTEMS: dict[str, dict[str, float]] = {
    "DE_LU": {
        "installed_thermal_capacity_mw": 85000.0,
        "battery_capacity_mwh": 8000.0,
        "battery_max_power_mw": 2000.0,
        "battery_efficiency": 0.90,
        "battery_initial_soc_mwh": 4000.0,
    },
    "DK_1": {
        "installed_thermal_capacity_mw": 4000.0,
        "battery_capacity_mwh": 400.0,
        "battery_max_power_mw": 100.0,
        "battery_efficiency": 0.90,
        "battery_initial_soc_mwh": 200.0,
    },
}

OPSD_WINDOWS: dict[str, dict[str, str]] = {
    "de_lu_summer_2020": {
        "region": "DE_LU",
        "start": "2020-06-08T00:00:00Z",
        "end": "2020-06-14T23:00:00Z",
        "description": "One full summer week (168h) in DE_LU bidding zone, June 2020.",
    },
    "de_lu_winter_2020": {
        "region": "DE_LU",
        "start": "2020-01-13T00:00:00Z",
        "end": "2020-01-19T23:00:00Z",
        "description": "One full winter week (168h) in DE_LU bidding zone, January 2020.",
    },
    "de_lu_spring_neg_2020": {
        "region": "DE_LU",
        "start": "2020-04-20T00:00:00Z",
        "end": "2020-04-26T23:00:00Z",
        "description": (
            "One full spring week (168h) in DE_LU bidding zone, April 2020, with zero "
            "missing values and 18 real negative day-ahead prices down to -83.94 EUR/MWh."
        ),
    },
    "de_lu_raw_issues": {
        "region": "DE_LU",
        "start": "2020-03-23T00:00:00Z",
        "end": "2020-03-29T23:00:00Z",
        "description": (
            "Raw DE_LU week (168h) containing real missing day-ahead prices on the "
            "2020-03-29 DST switch and real negative prices observed in OPSD."
        ),
    },
    "dk_1_summer_2020": {
        "region": "DK_1",
        "start": "2020-06-08T00:00:00Z",
        "end": "2020-06-14T23:00:00Z",
        "description": (
            "One full summer week (168h) in DK_1 (Western Denmark) bidding zone, "
            "June 2020, with complete real ENTSO-E load, solar, wind, and day-ahead prices."
        ),
    },
}

CVRPLIB_INSTANCES: dict[str, dict[str, str]] = {
    "A-n32-k5": {
        "set": "Augerat et al. (1995) Set A",
        "vrp_url": "https://galgos.inf.puc-rio.br/cvrplib/en/download/instance/4",
        "sol_url": "https://galgos.inf.puc-rio.br/cvrplib/en/download/bks/4",
    },
    "A-n45-k6": {
        "set": "Augerat et al. (1995) Set A",
        "vrp_url": "https://galgos.inf.puc-rio.br/cvrplib/en/download/instance/16",
        "sol_url": "https://galgos.inf.puc-rio.br/cvrplib/en/download/bks/16",
    },
    "A-n60-k9": {
        "set": "Augerat et al. (1995) Set A",
        "vrp_url": "https://galgos.inf.puc-rio.br/cvrplib/en/download/instance/23",
        "sol_url": "https://galgos.inf.puc-rio.br/cvrplib/en/download/bks/23",
    },
    "X-n101-k25": {
        "set": "Uchoa et al. (2017) Set X",
        "vrp_url": "https://galgos.inf.puc-rio.br/cvrplib/en/download/instance/158",
        "sol_url": "https://galgos.inf.puc-rio.br/cvrplib/en/download/bks/158",
    },
    "X-n115-k10": {
        "set": "Uchoa et al. (2017) Set X",
        "vrp_url": "https://galgos.inf.puc-rio.br/cvrplib/en/download/instance/161",
        "sol_url": "https://galgos.inf.puc-rio.br/cvrplib/en/download/bks/161",
    },
}


def _download_bytes(url: str, timeout: int = 60) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": "optiguard/0.1"})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read()


def _parse_optional_float(raw: str | None) -> float | None:
    if raw is None:
        return None
    stripped = raw.strip()
    if not stripped:
        return None
    return float(stripped)


def fetch_opsd(output_dir: Path, csv_path: Path | None = None) -> dict[str, Path]:
    """Download OPSD 60-minute CSV and write real weekly JSON extracts (DE_LU and DK_1)."""
    output_dir.mkdir(parents=True, exist_ok=True)
    buckets: dict[str, list[dict[str, Any]]] = {name: [] for name in OPSD_WINDOWS}

    if csv_path is not None and csv_path.exists():
        stream_ctx = csv_path.open("r", encoding="utf-8", newline="")
    else:
        req = urllib.request.Request(OPSD_URL, headers={"User-Agent": "optiguard/0.1"})
        resp = urllib.request.urlopen(req, timeout=120)
        stream_ctx = io.TextIOWrapper(resp, encoding="utf-8", newline="")

    with stream_ctx as handle:
        reader = csv.DictReader(handle)
        for row in reader:
            ts = row["utc_timestamp"]
            if not ts.startswith("2020-"):
                continue
            for name, window in OPSD_WINDOWS.items():
                if window["start"] <= ts <= window["end"]:
                    cols = OPSD_ZONE_COLUMNS[window["region"]]
                    buckets[name].append(
                        {
                            "timestamp": ts,
                            "load_mw": _parse_optional_float(row[cols["load_mw"]]),
                            "solar_mw": _parse_optional_float(row[cols["solar_mw"]]),
                            "wind_mw": _parse_optional_float(row[cols["wind_mw"]]),
                            "price_eur_mwh": _parse_optional_float(
                                row[cols["price_eur_mwh"]]
                            ),
                        }
                    )

    written: dict[str, Path] = {}
    fetched_at = datetime.now(timezone.utc).replace(microsecond=0).isoformat()

    for name, window in OPSD_WINDOWS.items():
        region = window["region"]
        records = sorted(buckets[name], key=lambda item: item["timestamp"])
        if len(records) != 168:
            raise RuntimeError(
                f"Expected 168 hourly records for {name}, got {len(records)}."
            )
        payload = {
            "name": name,
            "region": region,
            "metadata": {
                "source": "Open Power System Data (OPSD)",
                "source_url": OPSD_URL,
                "license": OPSD_LICENSE,
                "citation": OPSD_CITATION,
                "dataset_version": "2020-10-06",
                "description": window["description"],
                "start_timestamp": window["start"],
                "end_timestamp": window["end"],
                "fetched_at": fetched_at,
                "columns": OPSD_ZONE_COLUMNS[region],
            },
            "system": OPSD_ZONE_SYSTEMS[region],
            "records": records,
        }
        target = output_dir / f"{name}.json"
        target.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")
        written[name] = target

    return written


def _has_vrp_name_header(vrp_text: str, expected_name: str) -> bool:
    for line in vrp_text.splitlines()[:10]:
        if ":" in line:
            key, val = line.split(":", 1)
            if key.strip().upper() == "NAME" and val.strip() == expected_name:
                return True
    return False


def fetch_cvrplib(output_dir: Path) -> dict[str, dict[str, str]]:
    """Download Augerat Set A and Uchoa Set X .vrp and .sol files from CVRPLIB."""
    output_dir.mkdir(parents=True, exist_ok=True)
    fetched_at = datetime.now(timezone.utc).replace(microsecond=0).isoformat()
    manifest: dict[str, Any] = {
        "source": "CVRPLIB (Capacitated Vehicle Routing Problem Library, PUC-Rio)",
        "catalog_url": "https://galgos.inf.puc-rio.br/cvrplib/en/cvrp/instances",
        "sets": [
            "Augerat et al. (1995) Set A",
            "Uchoa et al. (2017) Set X",
        ],
        "fetched_at": fetched_at,
        "instances": {},
    }

    for name, meta in CVRPLIB_INSTANCES.items():
        vrp_bytes = _download_bytes(meta["vrp_url"])
        sol_bytes = _download_bytes(meta["sol_url"])

        vrp_text = vrp_bytes.decode("utf-8").strip() + "\n"
        sol_text = sol_bytes.decode("utf-8").strip() + "\n"

        if not _has_vrp_name_header(vrp_text, name):
            raise RuntimeError(f"Unexpected VRP payload downloaded for {name}.")
        if "Cost" not in sol_text:
            raise RuntimeError(f"Unexpected SOL payload downloaded for {name}.")

        vrp_path = output_dir / f"{name}.vrp"
        sol_path = output_dir / f"{name}.sol"
        vrp_path.write_text(vrp_text, encoding="utf-8")
        sol_path.write_text(sol_text, encoding="utf-8")

        manifest["instances"][name] = {
            "set": meta["set"],
            "vrp_file": vrp_path.name,
            "sol_file": sol_path.name,
            "vrp_url": meta["vrp_url"],
            "sol_url": meta["sol_url"],
            "vrp_sha256": hashlib.sha256(vrp_text.encode("utf-8")).hexdigest(),
            "sol_sha256": hashlib.sha256(sol_text.encode("utf-8")).hexdigest(),
        }

    (output_dir / "sources.json").write_text(
        json.dumps(manifest, indent=2) + "\n", encoding="utf-8"
    )
    return manifest["instances"]


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Fetch real OPSD and CVRPLIB datasets into data/real/."
    )
    parser.add_argument(
        "--out",
        type=Path,
        default=Path("data/real"),
        help="Target directory for real datasets (default: data/real).",
    )
    parser.add_argument(
        "--opsd-csv",
        type=Path,
        default=None,
        help="Optional path to a pre-downloaded OPSD time_series_60min_singleindex.csv.",
    )
    args = parser.parse_args()

    opsd_files = fetch_opsd(args.out / "opsd", csv_path=args.opsd_csv)
    for name, path in opsd_files.items():
        print(f"[OPSD] wrote {name} -> {path}")

    cvrp_files = fetch_cvrplib(args.out / "cvrplib")
    for name, info in cvrp_files.items():
        print(f"[CVRPLIB] wrote {name} -> {info['vrp_file']}, {info['sol_file']}")


if __name__ == "__main__":
    main()
