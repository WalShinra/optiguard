"""Command-line interface and benchmark report generator for OptiGuard."""

from __future__ import annotations

import argparse
import json
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from optiguard.drift import compare_instances
from optiguard.gate import audit_cvrp, audit_instance, audit_opsd
from optiguard.parsers import load_cvrp_instance, load_instance, load_opsd_instance
from optiguard.solver import (
    solve_cvrp,
    solve_cvrp_metaheuristics,
    solve_instance,
    solve_opsd,
)


def run_benchmarks(
    out_dir: str | Path,
    data_dir: str | Path = Path("data/real"),
    cvrp_time_limit_s: float = 3.0,
) -> dict[str, Path]:
    """Run OPSD and CVRPLIB audits, solvers, and drift monitors and export JSON reports."""
    out_path = Path(out_dir)
    out_path.mkdir(parents=True, exist_ok=True)
    data_root = Path(data_dir)

    generated_at = datetime.now(timezone.utc).replace(microsecond=0).isoformat()

    # 1. OPSD Energy Domain (DE_LU + DK_1)
    opsd_dir = data_root / "opsd"
    opsd_names = [
        "de_lu_summer_2020",
        "de_lu_winter_2020",
        "de_lu_raw_issues",
        "dk_1_summer_2020",
    ]
    opsd_instances = {
        name: load_opsd_instance(opsd_dir / f"{name}.json") for name in opsd_names
    }
    opsd_audits = {name: audit_opsd(inst) for name, inst in opsd_instances.items()}

    opsd_results: dict[str, dict[str, Any]] = {}
    opsd_ortools_results = {}
    for name, inst in opsd_instances.items():
        greedy_res = solve_opsd(inst, method="greedy", enforce_gate=True)
        ortools_res = solve_opsd(inst, method="ortools", enforce_gate=True)
        opsd_ortools_results[name] = ortools_res

        savings_eur: float | None = None
        savings_pct: float | None = None
        if (
            greedy_res.feasible
            and ortools_res.feasible
            and greedy_res.objective_value is not None
            and ortools_res.objective_value is not None
        ):
            savings_eur = round(
                greedy_res.objective_value - ortools_res.objective_value, 2
            )
            if abs(greedy_res.objective_value) > 1e-9:
                savings_pct = round(
                    100.0 * savings_eur / abs(greedy_res.objective_value), 3
                )

        opsd_results[name] = {
            "region": inst.region,
            "metadata": inst.metadata.model_dump(),
            "system": inst.system.model_dump(),
            "audit": opsd_audits[name].model_dump(),
            "solvers": {
                "greedy": greedy_res.model_dump(),
                "ortools": ortools_res.model_dump(),
            },
            "comparison": {
                "savings_eur": savings_eur,
                "savings_pct": savings_pct,
            },
        }

    opsd_drift = compare_instances(
        opsd_instances["de_lu_summer_2020"],
        opsd_instances["de_lu_winter_2020"],
        method="ortools",
        baseline_result=opsd_ortools_results["de_lu_summer_2020"],
        target_result=opsd_ortools_results["de_lu_winter_2020"],
    )

    opsd_cross_country_drift = compare_instances(
        opsd_instances["de_lu_summer_2020"],
        opsd_instances["dk_1_summer_2020"],
        method="ortools",
        baseline_result=opsd_ortools_results["de_lu_summer_2020"],
        target_result=opsd_ortools_results["dk_1_summer_2020"],
    )

    opsd_report = {
        "generated_at": generated_at,
        "domain": "opsd",
        "source": "Open Power System Data (OPSD) 2020-10-06, CC BY 4.0 (DE_LU & DK_1)",
        "instances": opsd_results,
        "drift": opsd_drift.model_dump(),
        "cross_country_drift": opsd_cross_country_drift.model_dump(),
    }

    # 2. CVRPLIB Logistics Domain (Augerat Set A + Uchoa Set X)
    cvrp_dir = data_root / "cvrplib"
    cvrp_names = [
        "A-n32-k5",
        "A-n45-k6",
        "A-n60-k9",
        "X-n101-k25",
        "X-n115-k10",
    ]
    cvrp_instances = {
        name: load_cvrp_instance(cvrp_dir / f"{name}.vrp") for name in cvrp_names
    }
    cvrp_audits = {name: audit_cvrp(inst) for name, inst in cvrp_instances.items()}

    cvrp_results: dict[str, dict[str, Any]] = {}
    cvrp_ortools_results = {}
    cvrp_convergence_profiles: dict[str, dict[str, Any]] = {}
    for name, inst in cvrp_instances.items():
        greedy_res = solve_cvrp(inst, method="greedy", enforce_gate=True)
        local_res = solve_cvrp(inst, method="local_search", enforce_gate=True)
        ortools_res, conv_profile = solve_cvrp_metaheuristics(
            inst,
            time_limit_s=cvrp_time_limit_s,
            enforce_gate=True,
        )
        cvrp_ortools_results[name] = ortools_res
        conv_dump = conv_profile.model_dump()
        cvrp_convergence_profiles[name] = conv_dump

        cvrp_results[name] = {
            "name": inst.name,
            "comment": inst.comment,
            "dimension": inst.dimension,
            "capacity": inst.capacity,
            "num_vehicles": inst.num_vehicles,
            "depot_id": inst.depot_id,
            "nodes": [n.model_dump() for n in inst.nodes],
            "bks": inst.bks.model_dump() if inst.bks else None,
            "audit": cvrp_audits[name].model_dump(),
            "solvers": {
                "greedy": greedy_res.model_dump(exclude={"convergence_profile"}),
                "local_search": local_res.model_dump(exclude={"convergence_profile"}),
                "ortools": ortools_res.model_dump(exclude={"convergence_profile"}),
            },
            "convergence_profile": conv_dump,
        }

    cvrp_drift = compare_instances(
        cvrp_instances["A-n32-k5"],
        cvrp_instances["A-n60-k9"],
        method="ortools",
        baseline_result=cvrp_ortools_results["A-n32-k5"],
        target_result=cvrp_ortools_results["A-n60-k9"],
    )

    cvrp_report = {
        "generated_at": generated_at,
        "domain": "cvrp",
        "source": "CVRPLIB Augerat Set A & Uchoa Set X (PUC-Rio)",
        "instances": cvrp_results,
        "drift": cvrp_drift.model_dump(),
    }

    # 3. Consolidated Summary (benchmarks.json)
    opsd_summary_rows = []
    for name in opsd_names:
        entry = opsd_results[name]
        opsd_summary_rows.append(
            {
                "instance": name,
                "region": entry["region"],
                "audit_status": entry["audit"]["status"],
                "error_count": entry["audit"]["error_count"],
                "warning_count": entry["audit"]["warning_count"],
                "greedy_cost_eur": entry["solvers"]["greedy"]["objective_value"],
                "ortools_cost_eur": entry["solvers"]["ortools"]["objective_value"],
                "savings_eur": entry["comparison"]["savings_eur"],
                "savings_pct": entry["comparison"]["savings_pct"],
                "greedy_time_ms": entry["solvers"]["greedy"]["solve_time_ms"],
                "ortools_time_ms": entry["solvers"]["ortools"]["solve_time_ms"],
                "battery_cycles": entry["solvers"]["ortools"]["metrics"].get(
                    "battery_cycles"
                ),
            }
        )

    cvrp_summary_rows = []
    for name in cvrp_names:
        entry = cvrp_results[name]
        cvrp_summary_rows.append(
            {
                "instance": name,
                "dimension": entry["dimension"],
                "capacity": entry["capacity"],
                "num_vehicles": entry["num_vehicles"],
                "audit_status": entry["audit"]["status"],
                "bks_cost": entry["bks"]["cost"] if entry["bks"] else None,
                "greedy_cost": entry["solvers"]["greedy"]["objective_value"],
                "greedy_gap_pct": entry["solvers"]["greedy"]["gap_to_bks_pct"],
                "greedy_time_ms": entry["solvers"]["greedy"]["solve_time_ms"],
                "local_search_cost": entry["solvers"]["local_search"]["objective_value"],
                "local_search_gap_pct": entry["solvers"]["local_search"]["gap_to_bks_pct"],
                "local_search_time_ms": entry["solvers"]["local_search"]["solve_time_ms"],
                "ortools_cost": entry["solvers"]["ortools"]["objective_value"],
                "ortools_gap_pct": entry["solvers"]["ortools"]["gap_to_bks_pct"],
                "ortools_time_ms": entry["solvers"]["ortools"]["solve_time_ms"],
                "best_metaheuristic": entry["convergence_profile"]["best_metaheuristic"],
            }
        )

    benchmarks_summary = {
        "generated_at": generated_at,
        "opsd": {
            "summary": opsd_summary_rows,
            "drift": opsd_drift.model_dump(),
            "cross_country_drift": opsd_cross_country_drift.model_dump(),
        },
        "cvrp": {
            "summary": cvrp_summary_rows,
            "convergence_profiles": cvrp_convergence_profiles,
            "drift": cvrp_drift.model_dump(),
        },
    }

    written = {
        "benchmarks": out_path / "benchmarks.json",
        "opsd_report": out_path / "opsd_report.json",
        "cvrp_report": out_path / "cvrp_report.json",
    }
    written["benchmarks"].write_text(
        json.dumps(benchmarks_summary, indent=2) + "\n", encoding="utf-8"
    )
    written["opsd_report"].write_text(
        json.dumps(opsd_report, indent=2) + "\n", encoding="utf-8"
    )
    written["cvrp_report"].write_text(
        json.dumps(cvrp_report, indent=2) + "\n", encoding="utf-8"
    )
    return written


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="optiguard",
        description="Pre-solve Data Quality Gate, OR-Tools solvers, and Drift Monitor.",
    )
    sub = parser.add_subparsers(dest="command", required=True)

    audit_p = sub.add_parser("audit", help="Run the pre-solve Data Quality Gate.")
    audit_p.add_argument("file", type=Path, help="Path to an OPSD .json or CVRPLIB .vrp file.")
    audit_p.add_argument(
        "--strict",
        action="store_true",
        help="Exit with code 1 when audit status is FAIL.",
    )

    solve_p = sub.add_parser("solve", help="Solve an OPSD or CVRPLIB instance.")
    solve_p.add_argument("file", type=Path, help="Path to an OPSD .json or CVRPLIB .vrp file.")
    solve_p.add_argument(
        "--method",
        choices=["greedy", "local_search", "ortools"],
        default="ortools",
        help="Solver strategy (default: ortools).",
    )
    solve_p.add_argument(
        "--time-limit",
        type=float,
        default=5.0,
        help="Time limit in seconds for OR-Tools (default: 5.0).",
    )

    drift_p = sub.add_parser(
        "drift", help="Compare baseline and target instances for data and solution drift."
    )
    drift_p.add_argument("baseline", type=Path, help="Baseline instance file.")
    drift_p.add_argument("target", type=Path, help="Target instance file.")
    drift_p.add_argument(
        "--method",
        choices=["greedy", "local_search", "ortools"],
        default="ortools",
        help="Solver strategy used for solution drift (default: ortools).",
    )
    drift_p.add_argument(
        "--time-limit",
        type=float,
        default=5.0,
        help="Time limit in seconds for OR-Tools (default: 5.0).",
    )

    bench_p = sub.add_parser(
        "benchmark", help="Run full OPSD and CVRPLIB benchmarks and export JSON reports."
    )
    bench_p.add_argument(
        "--out",
        type=Path,
        default=Path("web/public/data"),
        help="Output directory for JSON benchmark reports.",
    )
    bench_p.add_argument(
        "--data-dir",
        type=Path,
        default=Path("data/real"),
        help="Directory holding opsd/ and cvrplib/ real datasets.",
    )
    bench_p.add_argument(
        "--time-limit",
        type=float,
        default=3.0,
        help="Time limit in seconds per CVRP OR-Tools run (default: 3.0).",
    )

    return parser


def main(argv: list[str] | None = None) -> int:
    parser = _build_parser()
    args = parser.parse_args(argv)

    if args.command == "audit":
        instance = load_instance(args.file)
        report = audit_instance(instance)
        print(report.model_dump_json(indent=2))
        if args.strict and report.status == "FAIL":
            return 1
        return 0

    if args.command == "solve":
        instance = load_instance(args.file)
        result = solve_instance(
            instance, method=args.method, time_limit_s=args.time_limit
        )
        print(result.model_dump_json(indent=2))
        return 0

    if args.command == "drift":
        baseline = load_instance(args.baseline)
        target = load_instance(args.target)
        report = compare_instances(
            baseline, target, method=args.method, time_limit_s=args.time_limit
        )
        print(report.model_dump_json(indent=2))
        return 0

    if args.command == "benchmark":
        written = run_benchmarks(
            out_dir=args.out,
            data_dir=args.data_dir,
            cvrp_time_limit_s=args.time_limit,
        )
        output = {k: str(v) for k, v in written.items()}
        print(json.dumps(output, indent=2))
        return 0

    return 1


if __name__ == "__main__":
    sys.exit(main())
