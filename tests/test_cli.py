"""Tests for the optiguard CLI subcommands."""

from __future__ import annotations

import json
from pathlib import Path

from optiguard.cli import main

DATA_DIR = Path(__file__).resolve().parent.parent / "data" / "real"


def test_cli_audit_opsd_and_cvrp(capsys) -> None:
    rc = main(["audit", str(DATA_DIR / "opsd" / "de_lu_raw_issues.json")])
    assert rc == 0
    payload = json.loads(capsys.readouterr().out)
    assert payload["status"] == "FAIL"
    assert payload["error_count"] == 1
    assert payload["warning_count"] == 1

    rc_strict = main(
        ["audit", str(DATA_DIR / "opsd" / "de_lu_raw_issues.json"), "--strict"]
    )
    assert rc_strict == 1
    capsys.readouterr()

    rc_cvrp = main(["audit", str(DATA_DIR / "cvrplib" / "A-n32-k5.vrp")])
    assert rc_cvrp == 0
    cvrp_payload = json.loads(capsys.readouterr().out)
    assert cvrp_payload["status"] == "PASS"


def test_cli_solve_subcommand(capsys) -> None:
    rc = main(
        [
            "solve",
            str(DATA_DIR / "cvrplib" / "A-n32-k5.vrp"),
            "--method",
            "local_search",
        ]
    )
    assert rc == 0
    payload = json.loads(capsys.readouterr().out)
    assert payload["domain"] == "cvrp"
    assert payload["method"] == "local_search"
    assert payload["feasible"] is True
    assert payload["bks_cost"] == 784.0


def test_cli_drift_subcommand(capsys) -> None:
    rc = main(
        [
            "drift",
            str(DATA_DIR / "opsd" / "de_lu_summer_2020.json"),
            str(DATA_DIR / "opsd" / "de_lu_winter_2020.json"),
            "--method",
            "greedy",
        ]
    )
    assert rc == 0
    payload = json.loads(capsys.readouterr().out)
    assert payload["domain"] == "opsd"
    assert payload["status"] == "HIGH_DRIFT"


def test_cli_benchmark_writes_expected_reports(tmp_path: Path, capsys) -> None:
    summary_md = tmp_path / "step_summary.md"
    rc = main(
        [
            "benchmark",
            "--out",
            str(tmp_path),
            "--data-dir",
            str(DATA_DIR),
            "--time-limit",
            "0.4",
            "--summary-md",
            str(summary_md),
        ]
    )
    assert rc == 0
    written = json.loads(capsys.readouterr().out)
    assert set(written.keys()) == {
        "benchmarks",
        "opsd_report",
        "cvrp_report",
        "provenance",
        "summary_md",
    }

    benchmarks = json.loads((tmp_path / "benchmarks.json").read_text(encoding="utf-8"))
    opsd_report = json.loads((tmp_path / "opsd_report.json").read_text(encoding="utf-8"))
    cvrp_report = json.loads((tmp_path / "cvrp_report.json").read_text(encoding="utf-8"))
    provenance = json.loads((tmp_path / "provenance.json").read_text(encoding="utf-8"))
    md_text = summary_md.read_text(encoding="utf-8")

    assert len(benchmarks["opsd"]["summary"]) == 5
    assert len(benchmarks["cvrp"]["summary"]) == 5
    assert "de_lu_spring_neg_2020" in opsd_report["instances"]
    assert opsd_report["instances"]["de_lu_spring_neg_2020"]["audit"]["status"] == "WARN"
    assert (
        opsd_report["instances"]["de_lu_spring_neg_2020"]["solvers"]["ortools"]["metrics"][
            "solver_backend"
        ]
        == "CBC+GLOP"
    )
    assert provenance["gate_specification"]["opsd_rules"] == 9
    assert provenance["gate_specification"]["cvrp_rules"] == 10
    assert provenance["gate_specification"]["synthetic_data_used"] is False
    assert len(provenance["dataset_checksums"]) == 15
    assert "OptiGuard ALNS-MIP" in md_text
    assert "24h MPC (EUR)" in md_text

    for opsd_key in (
        "de_lu_summer_2020",
        "de_lu_winter_2020",
        "de_lu_spring_neg_2020",
        "dk_1_summer_2020",
    ):
        solvers = opsd_report["instances"][opsd_key]["solvers"]
        assert set(solvers.keys()) == {"greedy", "quantile_arb", "rolling_mpc", "ortools"}
        schedule = solvers["ortools"]["schedule"]
        assert len(schedule) == 168
        assert all(step["shadow_price_eur_mwh"] is not None for step in schedule)

    expected_cvrp = ["A-n32-k5", "A-n45-k6", "A-n60-k9", "X-n101-k25", "X-n115-k10"]
    expected_metas = {
        "GUIDED_LOCAL_SEARCH",
        "SIMULATED_ANNEALING",
        "TABU_SEARCH",
        "OPTIGUARD_ALNS_MIP",
    }
    ortools_metas = {"GUIDED_LOCAL_SEARCH", "SIMULATED_ANNEALING", "TABU_SEARCH"}
    assert set(benchmarks["cvrp"]["convergence_profiles"].keys()) == set(expected_cvrp)
    for name in expected_cvrp:
        entry = cvrp_report["instances"][name]
        assert set(entry["solvers"].keys()) == {
            "greedy",
            "local_search",
            "ortools",
            "alns_mip",
        }
        assert entry["held_karp_lb"] <= entry["bks"]["cost"]
        profile = benchmarks["cvrp"]["convergence_profiles"][name]
        assert set(profile["metaheuristics"].keys()) == expected_metas
        assert profile["best_metaheuristic"] in expected_metas
        assert profile["best_ortools_metaheuristic"] in ortools_metas
        best_or_cost = min(
            profile["metaheuristics"][m]["final_cost"]
            for m in ortools_metas
            if profile["metaheuristics"][m]["feasible"]
        )
        assert entry["solvers"]["ortools"]["objective_value"] == best_or_cost
        assert (
            entry["solvers"]["alns_mip"]["objective_value"]
            == profile["metaheuristics"]["OPTIGUARD_ALNS_MIP"]["final_cost"]
        )
