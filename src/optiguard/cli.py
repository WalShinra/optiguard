"""Command-line interface, cryptographic provenance recorder, and benchmark exporter for OptiGuard."""

from __future__ import annotations

import argparse
import hashlib
import json
import platform
import subprocess
import sys
from datetime import datetime, timezone
from importlib.metadata import PackageNotFoundError, version
from pathlib import Path
from typing import Any

from optiguard.drift import compare_instances
from optiguard.gate import audit_cvrp, audit_instance, audit_opsd
from optiguard.parsers import load_cvrp_instance, load_instance, load_opsd_instance
from optiguard.solver import (
    solve_cvrp,
    solve_cvrp_benchmark_suite,
    solve_instance,
    solve_opsd,
)


def _sha256_file(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def _detect_git_commit(repo_dir: Path) -> str | None:
    try:
        proc = subprocess.run(
            ["git", "rev-parse", "--short=12", "HEAD"],
            cwd=repo_dir,
            capture_output=True,
            text=True,
            timeout=3,
            check=False,
        )
        if proc.returncode == 0:
            sha = proc.stdout.strip()
            return sha or None
    except OSError:
        return None
    return None


def _pkg_version(pkg_name: str) -> str:
    try:
        return version(pkg_name)
    except PackageNotFoundError:
        return "unknown"


def _build_provenance(
    data_root: Path,
    opsd_names: list[str],
    cvrp_names: list[str],
    generated_at: str,
) -> dict[str, Any]:
    datasets: list[dict[str, Any]] = []
    for name in opsd_names:
        fpath = data_root / "opsd" / f"{name}.json"
        if fpath.exists():
            datasets.append(
                {
                    "domain": "opsd",
                    "name": name,
                    "file": f"data/real/opsd/{fpath.name}",
                    "bytes": fpath.stat().st_size,
                    "sha256": _sha256_file(fpath),
                }
            )
    for name in cvrp_names:
        for ext in (".vrp", ".sol"):
            fpath = data_root / "cvrplib" / f"{name}{ext}"
            if fpath.exists():
                datasets.append(
                    {
                        "domain": "cvrp",
                        "name": f"{name}{ext}",
                        "file": f"data/real/cvrplib/{fpath.name}",
                        "bytes": fpath.stat().st_size,
                        "sha256": _sha256_file(fpath),
                    }
                )

    return {
        "generated_at": generated_at,
        "git_commit": _detect_git_commit(data_root.parent),
        "environment": {
            "python_version": platform.python_version(),
            "ortools_version": _pkg_version("ortools"),
            "numpy_version": _pkg_version("numpy"),
            "pydantic_version": _pkg_version("pydantic"),
            "platform": f"{platform.system()} {platform.machine()}",
        },
        "gate_specification": {
            "opsd_rules": 9,
            "cvrp_rules": 10,
            "synthetic_data_used": False,
        },
        "dataset_checksums": datasets,
    }


def format_github_step_summary(
    benchmarks_summary: dict[str, Any],
    provenance: dict[str, Any],
) -> str:
    """Format a plain technical Markdown summary for GitHub Actions $GITHUB_STEP_SUMMARY."""
    env = provenance["environment"]
    commit = provenance.get("git_commit") or "local"
    lines = [
        "## OptiGuard Benchmark & Gate Verification",
        "",
        (
            f"Snapshot: `{benchmarks_summary['generated_at']}` | Commit: `{commit}` | "
            f"Python `{env['python_version']}` | OR-Tools `{env['ortools_version']}` | "
            f"Verified real files: `{len(provenance['dataset_checksums'])}`"
        ),
        "",
        "### OPSD Electricity Dispatch (168h Real ENTSO-E Telemetry)",
        "",
        "| Instance | Zone | Gate | Greedy (EUR) | Quantile Arb (EUR) | 24h MPC (EUR) | 168h LP (EUR) | Savings (EUR) | VoPI (EUR) | KKT Gap |",
        "| :--- | :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
    ]
    for row in benchmarks_summary["opsd"]["summary"]:
        if row["ortools_cost_eur"] is None:
            lines.append(
                f"| `{row['instance']}` | `{row.get('region', 'DE_LU')}` | `{row['audit_status']}` | "
                "BLOCKED | BLOCKED | BLOCKED | BLOCKED | N/A | N/A | N/A |"
            )
        else:
            lines.append(
                f"| `{row['instance']}` | `{row.get('region', 'DE_LU')}` | `{row['audit_status']}` | "
                f"{row['greedy_cost_eur']:,.2f} | {row['quantile_cost_eur']:,.2f} | "
                f"{row['rolling_mpc_cost_eur']:,.2f} | {row['ortools_cost_eur']:,.2f} | "
                f"{row['savings_eur']:,.2f} ({row['savings_pct']:.3f}%) | "
                f"{row['vopi_eur']:,.2f} | {row['duality_gap_eur']:.2e} |"
            )

    lines.extend(
        [
            "",
            "### CVRPLIB Vehicle Routing (Augerat Set A & Uchoa Set X)",
            "",
            "| Instance | Gate | Held-Karp LB | BKS | Local Search (Gap) | OR-Tools 3s (Gap) | OptiGuard ALNS-MIP (Gap) | Best Solver |",
            "| :--- | :--- | ---: | ---: | ---: | ---: | ---: | :--- |",
        ]
    )
    for row in benchmarks_summary["cvrp"]["summary"]:
        lines.append(
            f"| `{row['instance']}` | `{row['audit_status']}` | "
            f"{int(row['held_karp_lb']):,d} | {int(row['bks_cost']):,d} | "
            f"{int(row['local_search_cost']):,d} ({row['local_search_gap_pct']:.2f}%) | "
            f"{int(row['ortools_cost']):,d} ({row['ortools_gap_pct']:.2f}%) | "
            f"{int(row['alns_mip_cost']):,d} ({row['alns_mip_gap_pct']:.2f}%) | "
            f"`{row['best_metaheuristic']}` |"
        )
    lines.append("")
    return "\n".join(lines)


def run_benchmarks(
    out_dir: str | Path,
    data_dir: str | Path = Path("data/real"),
    cvrp_time_limit_s: float = 3.0,
    summary_md_path: str | Path | None = None,
) -> dict[str, Path]:
    """Run OPSD and CVRPLIB audits, solvers, drift monitors, and export static JSON reports."""
    out_path = Path(out_dir)
    out_path.mkdir(parents=True, exist_ok=True)
    data_root = Path(data_dir)

    generated_at = datetime.now(timezone.utc).replace(microsecond=0).isoformat()

    # 1. OPSD Energy Domain (DE_LU + DK_1, covering PASS, WARN, and FAIL)
    opsd_dir = data_root / "opsd"
    opsd_names = [
        "de_lu_summer_2020",
        "de_lu_winter_2020",
        "de_lu_spring_neg_2020",
        "dk_1_summer_2020",
        "de_lu_raw_issues",
    ]
    opsd_instances = {
        name: load_opsd_instance(opsd_dir / f"{name}.json")
        for name in opsd_names
        if (opsd_dir / f"{name}.json").exists()
    }
    active_opsd_names = list(opsd_instances.keys())
    opsd_audits = {name: audit_opsd(inst) for name, inst in opsd_instances.items()}

    opsd_results: dict[str, dict[str, Any]] = {}
    opsd_ortools_results = {}
    for name, inst in opsd_instances.items():
        greedy_res = solve_opsd(inst, method="greedy", enforce_gate=True)
        quantile_res = solve_opsd(inst, method="quantile_arb", enforce_gate=True)
        mpc_res = solve_opsd(inst, method="rolling_mpc", enforce_gate=True)
        ortools_res = solve_opsd(inst, method="ortools", enforce_gate=True)
        opsd_ortools_results[name] = ortools_res

        savings_eur: float | None = None
        savings_pct: float | None = None
        mpc_savings_eur: float | None = None
        vopi_eur: float | None = None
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
            if mpc_res.feasible and mpc_res.objective_value is not None:
                mpc_savings_eur = round(
                    greedy_res.objective_value - mpc_res.objective_value, 2
                )
                vopi_eur = round(
                    mpc_res.objective_value - ortools_res.objective_value, 2
                )

        entry_payload: dict[str, Any] = {
            "region": inst.region,
            "metadata": inst.metadata.model_dump(),
            "system": inst.system.model_dump(),
            "audit": opsd_audits[name].model_dump(),
            "solvers": {
                "greedy": greedy_res.model_dump(),
                "quantile_arb": quantile_res.model_dump(),
                "rolling_mpc": mpc_res.model_dump(),
                "ortools": ortools_res.model_dump(),
            },
            "comparison": {
                "savings_eur": savings_eur,
                "savings_pct": savings_pct,
                "mpc_savings_eur": mpc_savings_eur,
                "vopi_eur": vopi_eur,
            },
        }
        if opsd_audits[name].status == "FAIL":
            entry_payload["raw_records"] = [r.model_dump() for r in inst.records]
        opsd_results[name] = entry_payload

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
    cvrp_alns_results = {}
    cvrp_convergence_profiles: dict[str, dict[str, Any]] = {}
    for name, inst in cvrp_instances.items():
        greedy_res = solve_cvrp(inst, method="greedy", enforce_gate=True)
        local_res = solve_cvrp(inst, method="local_search", enforce_gate=True)
        ortools_res, alns_res, conv_profile = solve_cvrp_benchmark_suite(
            inst,
            time_limit_s=cvrp_time_limit_s,
            enforce_gate=True,
        )
        cvrp_ortools_results[name] = ortools_res
        cvrp_alns_results[name] = alns_res
        conv_dump = conv_profile.model_dump()
        cvrp_convergence_profiles[name] = conv_dump

        cvrp_results[name] = {
            "name": inst.name,
            "comment": inst.comment,
            "dimension": inst.dimension,
            "capacity": inst.capacity,
            "num_vehicles": inst.num_vehicles,
            "depot_id": inst.depot_id,
            "held_karp_lb": conv_profile.held_karp_lb,
            "nodes": [n.model_dump() for n in inst.nodes],
            "bks": inst.bks.model_dump() if inst.bks else None,
            "audit": cvrp_audits[name].model_dump(),
            "solvers": {
                "greedy": greedy_res.model_dump(exclude={"convergence_profile"}),
                "local_search": local_res.model_dump(exclude={"convergence_profile"}),
                "ortools": ortools_res.model_dump(exclude={"convergence_profile"}),
                "alns_mip": alns_res.model_dump(exclude={"convergence_profile"}),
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

    cvrp_topology_drift = compare_instances(
        cvrp_instances["A-n60-k9"],
        cvrp_instances["X-n101-k25"],
        method="alns_mip",
        baseline_result=cvrp_alns_results["A-n60-k9"],
        target_result=cvrp_alns_results["X-n101-k25"],
    )

    cvrp_report = {
        "generated_at": generated_at,
        "domain": "cvrp",
        "source": "CVRPLIB Augerat Set A & Uchoa Set X (PUC-Rio)",
        "instances": cvrp_results,
        "drift": cvrp_drift.model_dump(),
        "topology_drift": cvrp_topology_drift.model_dump(),
    }

    # 3. Consolidated Summary (benchmarks.json) & Provenance (provenance.json)
    opsd_summary_rows = []
    for name in active_opsd_names:
        entry = opsd_results[name]
        or_metrics = entry["solvers"]["ortools"]["metrics"]
        opsd_summary_rows.append(
            {
                "instance": name,
                "region": entry["region"],
                "audit_status": entry["audit"]["status"],
                "error_count": entry["audit"]["error_count"],
                "warning_count": entry["audit"]["warning_count"],
                "greedy_cost_eur": entry["solvers"]["greedy"]["objective_value"],
                "quantile_cost_eur": entry["solvers"]["quantile_arb"]["objective_value"],
                "rolling_mpc_cost_eur": entry["solvers"]["rolling_mpc"]["objective_value"],
                "ortools_cost_eur": entry["solvers"]["ortools"]["objective_value"],
                "savings_eur": entry["comparison"]["savings_eur"],
                "savings_pct": entry["comparison"]["savings_pct"],
                "vopi_eur": entry["comparison"]["vopi_eur"],
                "greedy_time_ms": entry["solvers"]["greedy"]["solve_time_ms"],
                "quantile_time_ms": entry["solvers"]["quantile_arb"]["solve_time_ms"],
                "rolling_mpc_time_ms": entry["solvers"]["rolling_mpc"]["solve_time_ms"],
                "ortools_time_ms": entry["solvers"]["ortools"]["solve_time_ms"],
                "battery_cycles": or_metrics.get("battery_cycles"),
                "solver_backend": or_metrics.get("solver_backend"),
                "cbc_status": or_metrics.get("cbc_status"),
                "glop_status": or_metrics.get("glop_status"),
                "lp_kkt_gap_eur": or_metrics.get("lp_kkt_gap_eur"),
                "duality_gap_eur": or_metrics.get("duality_gap_eur"),
                "kkt_certified": or_metrics.get("kkt_certified"),
                "kkt_scope": or_metrics.get("kkt_scope"),
                "milp_globally_optimal": or_metrics.get("milp_globally_optimal"),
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
                "held_karp_lb": entry["held_karp_lb"],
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
                "alns_mip_cost": entry["solvers"]["alns_mip"]["objective_value"],
                "alns_mip_gap_pct": entry["solvers"]["alns_mip"]["gap_to_bks_pct"],
                "alns_mip_time_ms": entry["solvers"]["alns_mip"]["solve_time_ms"],
                "best_metaheuristic": entry["convergence_profile"]["best_metaheuristic"],
                "best_ortools_metaheuristic": entry["convergence_profile"][
                    "best_ortools_metaheuristic"
                ],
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
            "topology_drift": cvrp_topology_drift.model_dump(),
        },
    }

    provenance = _build_provenance(
        data_root=data_root,
        opsd_names=active_opsd_names,
        cvrp_names=cvrp_names,
        generated_at=generated_at,
    )

    written = {
        "benchmarks": out_path / "benchmarks.json",
        "opsd_report": out_path / "opsd_report.json",
        "cvrp_report": out_path / "cvrp_report.json",
        "provenance": out_path / "provenance.json",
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
    written["provenance"].write_text(
        json.dumps(provenance, indent=2) + "\n", encoding="utf-8"
    )

    if summary_md_path is not None:
        md_file = Path(summary_md_path)
        md_file.parent.mkdir(parents=True, exist_ok=True)
        md_file.write_text(
            format_github_step_summary(benchmarks_summary, provenance),
            encoding="utf-8",
        )
        written["summary_md"] = md_file

    return written


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="optiguard",
        description="Pre-solve Data Quality Gate, OR-Tools/ALNS solvers, and Drift Monitor.",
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
        choices=["greedy", "quantile_arb", "rolling_mpc", "local_search", "alns_mip", "ortools"],
        default="ortools",
        help="Solver strategy (default: ortools).",
    )
    solve_p.add_argument(
        "--time-limit",
        type=float,
        default=5.0,
        help="Time limit in seconds for OR-Tools or ALNS-MIP (default: 5.0).",
    )

    drift_p = sub.add_parser(
        "drift", help="Compare baseline and target instances for data, spatial, and solution drift."
    )
    drift_p.add_argument("baseline", type=Path, help="Baseline instance file.")
    drift_p.add_argument("target", type=Path, help="Target instance file.")
    drift_p.add_argument(
        "--method",
        choices=["greedy", "quantile_arb", "rolling_mpc", "local_search", "alns_mip", "ortools"],
        default="ortools",
        help="Solver strategy used for solution drift (default: ortools).",
    )
    drift_p.add_argument(
        "--time-limit",
        type=float,
        default=5.0,
        help="Time limit in seconds for OR-Tools or ALNS-MIP (default: 5.0).",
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
        help="Time limit in seconds per CVRP metaheuristic run (default: 3.0).",
    )
    bench_p.add_argument(
        "--summary-md",
        type=Path,
        default=None,
        help="Optional path to write a Markdown benchmark report (e.g. $GITHUB_STEP_SUMMARY).",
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
            summary_md_path=args.summary_md,
        )
        output = {k: str(v) for k, v in written.items()}
        print(json.dumps(output, indent=2))
        return 0

    return 1


if __name__ == "__main__":
    sys.exit(main())
