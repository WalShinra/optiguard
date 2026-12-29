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
    rc = main(
        [
            "benchmark",
            "--out",
            str(tmp_path),
            "--data-dir",
            str(DATA_DIR),
            "--time-limit",
            "0.5",
        ]
    )
    assert rc == 0
    written = json.loads(capsys.readouterr().out)
    assert set(written.keys()) == {"benchmarks", "opsd_report", "cvrp_report"}

    benchmarks = json.loads((tmp_path / "benchmarks.json").read_text(encoding="utf-8"))
    opsd_report = json.loads((tmp_path / "opsd_report.json").read_text(encoding="utf-8"))
    cvrp_report = json.loads((tmp_path / "cvrp_report.json").read_text(encoding="utf-8"))

    assert len(benchmarks["opsd"]["summary"]) == 3
    assert len(benchmarks["cvrp"]["summary"]) == 3
    assert "de_lu_summer_2020" in opsd_report["instances"]
    assert "A-n32-k5" in cvrp_report["instances"]
    assert len(cvrp_report["instances"]["A-n32-k5"]["nodes"]) == 32
    assert len(cvrp_report["instances"]["A-n32-k5"]["solvers"]["ortools"]["routes"]) > 0
