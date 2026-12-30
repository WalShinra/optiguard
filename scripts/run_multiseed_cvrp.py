"""Run an offline 30-seed CVRP benchmark for OPTIGUARD_ALNS_MIP under a 3-second budget.

This script is intended for offline statistical evaluation and is kept out of GitHub Actions CI
so continuous integration stays fast on a single deterministic seed.
"""

from __future__ import annotations

import argparse
import json
import os
import platform
import statistics
import subprocess
from datetime import datetime, timezone
from importlib.metadata import PackageNotFoundError, version
from pathlib import Path
from typing import Any

from optiguard.alns import compute_held_karp_cvrp_lb, run_optiguard_alns_mip
from optiguard.parsers import load_cvrp_instance
from optiguard.solver import _build_distance_matrix, _resolve_ortools_cvrp_setup, _route_distance

CVRP_INSTANCES: tuple[str, ...] = (
    "A-n32-k5",
    "A-n45-k6",
    "A-n60-k9",
    "X-n101-k25",
    "X-n115-k10",
)


def _pkg_version(pkg_name: str) -> str:
    try:
        return version(pkg_name)
    except PackageNotFoundError:
        return "unknown"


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


def _detect_hardware_info() -> dict[str, Any]:
    cpu_model = platform.processor() or "unknown"
    cpuinfo = Path("/proc/cpuinfo")
    if cpuinfo.exists():
        for line in cpuinfo.read_text(encoding="utf-8", errors="ignore").splitlines():
            if line.lower().startswith("model name"):
                _, _, val = line.partition(":")
                if val.strip():
                    cpu_model = val.strip()
                    break

    memory_gb: float | None = None
    meminfo = Path("/proc/meminfo")
    if meminfo.exists():
        for line in meminfo.read_text(encoding="utf-8", errors="ignore").splitlines():
            if line.startswith("MemTotal:"):
                parts = line.split()
                if len(parts) >= 2 and parts[1].isdigit():
                    memory_gb = round(int(parts[1]) / (1024.0 * 1024.0), 2)
                break

    return {
        "cpu_model": cpu_model,
        "logical_cores": os.cpu_count(),
        "memory_gb": memory_gb,
        "system": platform.system(),
        "machine": platform.machine(),
        "platform": platform.platform(),
    }


def _verify_routes(
    routes: list[list[int]],
    depot_idx: int,
    demands: list[int],
    capacity: int,
    dist: list[list[int]],
    expected_cost: int,
) -> bool:
    visited: list[int] = []
    total_dist = 0
    for r in routes:
        if not r:
            return False
        if sum(demands[c] for c in r) > capacity:
            return False
        total_dist += _route_distance(r, depot_idx, dist)
        visited.extend(r)
    expected_customers = {i for i in range(len(demands)) if i != depot_idx}
    return (
        len(visited) == len(expected_customers)
        and set(visited) == expected_customers
        and total_dist == expected_cost
    )


def run_multiseed_cvrp(
    data_dir: Path,
    out_path: Path,
    num_seeds: int = 30,
    time_limit_s: float = 3.0,
) -> dict[str, Any]:
    time_limit_ms = max(250, int(round(time_limit_s * 1000)))
    mip_reserve_ms = min(400, max(120, int(time_limit_ms * 0.25)))
    seeds = list(range(1, num_seeds + 1))

    instances_out: list[dict[str, Any]] = []
    total_runs = 0
    feasible_runs = 0

    for name in CVRP_INSTANCES:
        inst = load_cvrp_instance(data_dir / f"{name}.vrp")
        nodes = sorted(inst.nodes, key=lambda n: n.node_id)
        depot_idx = next(i for i, n in enumerate(nodes) if n.node_id == inst.depot_id)
        demands = [n.demand or 0 for n in nodes]
        dist = _build_distance_matrix(nodes)
        target_vehicles, fixed_fleet, _, _ = _resolve_ortools_cvrp_setup(inst, demands)
        lb = compute_held_karp_cvrp_lb(
            depot_idx=depot_idx,
            demands=demands,
            capacity=inst.capacity,
            dist=dist,
            fixed_vehicles=target_vehicles if fixed_fleet else None,
            nodes=nodes,
        )
        bks_cost = int(inst.bks.cost) if inst.bks is not None else None

        seed_costs: list[int] = []
        seed_gaps: list[float] = []
        seed_runtimes: list[float] = []
        within_fleet_count = 0

        for seed in seeds:
            total_runs += 1
            routes, profile = run_optiguard_alns_mip(
                instance=inst,
                nodes=nodes,
                depot_idx=depot_idx,
                demands=demands,
                dist=dist,
                fixed_fleet=fixed_fleet,
                target_vehicles=target_vehicles,
                held_karp_lb=lb,
                time_limit_ms=time_limit_ms,
                seed=seed,
                max_budget_ms=time_limit_ms,
                stop_on_bks=False,
            )
            if routes is None or not profile.feasible or profile.final_cost is None:
                raise RuntimeError(f"OPTIGUARD_ALNS_MIP failed on {name} seed={seed}")

            cost_int = int(round(profile.final_cost))
            if not _verify_routes(routes, depot_idx, demands, inst.capacity, dist, cost_int):
                raise RuntimeError(
                    f"Feasibility check failed on {name} seed={seed} cost={cost_int}"
                )
            if bks_cost is not None and cost_int < bks_cost:
                raise RuntimeError(
                    f"Cost {cost_int} below BKS {bks_cost} on {name} seed={seed}"
                )

            feasible_runs += 1
            if profile.within_fleet_limit:
                within_fleet_count += 1
            seed_costs.append(cost_int)
            seed_runtimes.append(round(float(profile.runtime_ms), 2))
            if bks_cost is not None and bks_cost > 0:
                seed_gaps.append(100.0 * (cost_int - bks_cost) / bks_cost)

        mean_cost = statistics.fmean(seed_costs)
        std_cost = statistics.stdev(seed_costs) if len(seed_costs) > 1 else 0.0
        best_cost = min(seed_costs)
        worst_cost = max(seed_costs)
        mean_runtime = statistics.fmean(seed_runtimes)
        std_runtime = statistics.stdev(seed_runtimes) if len(seed_runtimes) > 1 else 0.0

        mean_gap = statistics.fmean(seed_gaps) if seed_gaps else None
        std_gap = (
            statistics.stdev(seed_gaps)
            if len(seed_gaps) > 1
            else (0.0 if seed_gaps else None)
        )
        best_gap = min(seed_gaps) if seed_gaps else None
        worst_gap = max(seed_gaps) if seed_gaps else None

        row = {
            "instance": name,
            "dimension": inst.dimension,
            "capacity": inst.capacity,
            "num_vehicles": inst.num_vehicles,
            "fixed_fleet": fixed_fleet,
            "bks_cost": bks_cost,
            "lower_bound": lb,
            "num_seeds": num_seeds,
            "feasible_seeds": len(seed_costs),
            "within_fleet_limit_seeds": within_fleet_count,
            "mean_cost": round(mean_cost, 3),
            "std_cost": round(std_cost, 3),
            "best_cost": best_cost,
            "worst_cost": worst_cost,
            "mean_gap_to_bks_pct": round(mean_gap, 3) if mean_gap is not None else None,
            "std_gap_to_bks_pct": round(std_gap, 3) if std_gap is not None else None,
            "best_gap_to_bks_pct": round(best_gap, 3) if best_gap is not None else None,
            "worst_gap_to_bks_pct": round(worst_gap, 3) if worst_gap is not None else None,
            "mean_runtime_ms": round(mean_runtime, 2),
            "std_runtime_ms": round(std_runtime, 2),
            "seed_costs": seed_costs,
            "seed_runtimes_ms": seed_runtimes,
        }
        instances_out.append(row)
        print(
            f"[{name}] mean={row['mean_cost']:.2f} (std={row['std_cost']:.2f}), "
            f"best={best_cost} ({row['best_gap_to_bks_pct']:.2f}%), "
            f"worst={worst_cost} ({row['worst_gap_to_bks_pct']:.2f}%), "
            f"mean_time={row['mean_runtime_ms']:.1f} ms",
            flush=True,
        )

    mean_gaps = [r["mean_gap_to_bks_pct"] for r in instances_out if r["mean_gap_to_bks_pct"] is not None]
    best_gaps = [r["best_gap_to_bks_pct"] for r in instances_out if r["best_gap_to_bks_pct"] is not None]
    worst_gaps = [r["worst_gap_to_bks_pct"] for r in instances_out if r["worst_gap_to_bks_pct"] is not None]
    mean_runtimes = [r["mean_runtime_ms"] for r in instances_out]

    repo_root = Path(__file__).resolve().parent.parent
    payload: dict[str, Any] = {
        "generated_at": datetime.now(timezone.utc).replace(microsecond=0).isoformat(),
        "git_commit": _detect_git_commit(repo_root),
        "protocol": {
            "description": (
                "Offline 30-seed evaluation of OPTIGUARD_ALNS_MIP across all 5 CVRPLIB "
                "Set A and Set X instances under the same 3-second budget used for OR-Tools. "
                "BKS early stopping is disabled (stop_on_bks=False) so search stops only on "
                "time budget or proven lower bound."
            ),
            "std_definition": "sample standard deviation (ddof=1)",
            "execution_mode": "sequential_single_process",
        },
        "hardware": _detect_hardware_info(),
        "environment": {
            "optiguard_version": _pkg_version("optiguard"),
            "python_version": platform.python_version(),
            "ortools_version": _pkg_version("ortools"),
            "numpy_version": _pkg_version("numpy"),
            "pydantic_version": _pkg_version("pydantic"),
        },
        "solver_parameters": {
            "method": "OPTIGUARD_ALNS_MIP",
            "time_limit_ms": time_limit_ms,
            "mip_reserve_ms": mip_reserve_ms,
            "num_seeds": num_seeds,
            "seeds": seeds,
            "rng_algorithm": "SplitMix64",
            "stop_on_bks": False,
            "cw_gammas": [1.0, 1.15, 0.85, 1.30, 0.70, 1.45],
            "granular_k_max": 24,
            "destroy_operators": ["shaw", "worst_arc", "radial_zone"],
            "repair_operators": ["regret_2", "regret_3_perturbed"],
            "vnd_neighborhoods": ["2-opt", "Or-opt-1/2/3", "Swap-(1,1)", "2-opt*"],
            "set_partitioning_pool_cap": 650,
            "set_partitioning_backend": "CBC",
        },
        "aggregate": {
            "instances_evaluated": len(instances_out),
            "total_runs": total_runs,
            "feasible_runs": feasible_runs,
            "mean_gap_to_bks_pct": round(statistics.fmean(mean_gaps), 3) if mean_gaps else None,
            "best_gap_to_bks_pct": round(statistics.fmean(best_gaps), 3) if best_gaps else None,
            "worst_gap_to_bks_pct": round(statistics.fmean(worst_gaps), 3) if worst_gaps else None,
            "mean_runtime_ms": round(statistics.fmean(mean_runtimes), 2) if mean_runtimes else None,
        },
        "instances": instances_out,
    }

    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")
    return payload


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Run 30 deterministic seeds of OPTIGUARD_ALNS_MIP across all 5 CVRPLIB instances."
    )
    parser.add_argument(
        "--data-dir",
        type=Path,
        default=Path("data/real/cvrplib"),
        help="Directory containing CVRPLIB .vrp and .sol files (default: data/real/cvrplib).",
    )
    parser.add_argument(
        "--out",
        type=Path,
        default=Path("web/public/data/multiseed_stats.json"),
        help="Output JSON path (default: web/public/data/multiseed_stats.json).",
    )
    parser.add_argument(
        "--seeds",
        type=int,
        default=30,
        help="Number of deterministic seeds per instance (default: 30).",
    )
    parser.add_argument(
        "--time-limit",
        type=float,
        default=3.0,
        help="Wall-clock budget in seconds per run (default: 3.0).",
    )
    args = parser.parse_args()
    run_multiseed_cvrp(
        data_dir=args.data_dir,
        out_path=args.out,
        num_seeds=args.seeds,
        time_limit_s=args.time_limit,
    )


if __name__ == "__main__":
    main()
