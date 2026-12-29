"""Run full OptiGuard benchmarks on real OPSD and CVRPLIB datasets."""

from __future__ import annotations

import argparse
import json
from pathlib import Path

from optiguard.cli import run_benchmarks


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Generate JSON benchmark reports for OPSD and CVRPLIB."
    )
    parser.add_argument(
        "--out",
        type=Path,
        default=Path("web/public/data"),
        help="Output directory for generated JSON reports (default: web/public/data).",
    )
    parser.add_argument(
        "--data-dir",
        type=Path,
        default=Path("data/real"),
        help="Root directory of real datasets (default: data/real).",
    )
    parser.add_argument(
        "--time-limit",
        type=float,
        default=3.0,
        help="Time limit in seconds for each CVRP OR-Tools run (default: 3.0).",
    )
    args = parser.parse_args()

    written = run_benchmarks(
        out_dir=args.out,
        data_dir=args.data_dir,
        cvrp_time_limit_s=args.time_limit,
    )
    print(json.dumps({k: str(v) for k, v in written.items()}, indent=2))


if __name__ == "__main__":
    main()
