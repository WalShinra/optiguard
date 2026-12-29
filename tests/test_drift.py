"""Tests for the Data and Solution Drift monitor."""

from __future__ import annotations

from pathlib import Path

import pytest

from optiguard.drift import compare_instances, compute_psi
from optiguard.parsers import load_cvrp_instance, load_opsd_instance

DATA_DIR = Path(__file__).resolve().parent.parent / "data" / "real"


def test_psi_identical_distribution_is_zero() -> None:
    values = [10.0, 20.0, 30.0, 40.0, 50.0, 60.0, 70.0, 80.0, 90.0, 100.0]
    assert compute_psi(values, values) == 0.0


def test_opsd_self_comparison_is_stable() -> None:
    summer = load_opsd_instance(DATA_DIR / "opsd" / "de_lu_summer_2020.json")
    report = compare_instances(summer, summer, method="greedy")
    assert report.status == "STABLE"
    assert report.data_drift.demand_psi == 0.0
    assert report.data_drift.mean_demand_delta_pct == 0.0
    assert report.solution_drift is not None
    assert report.solution_drift.objective_delta_pct == 0.0


def test_opsd_summer_vs_winter_detects_high_drift() -> None:
    summer = load_opsd_instance(DATA_DIR / "opsd" / "de_lu_summer_2020.json")
    winter = load_opsd_instance(DATA_DIR / "opsd" / "de_lu_winter_2020.json")
    report = compare_instances(summer, winter, method="ortools")

    assert report.domain == "opsd"
    assert report.status == "HIGH_DRIFT"
    assert report.data_drift.demand_psi >= 0.25
    assert report.data_drift.mean_demand_delta_pct > 15.0
    assert report.data_drift.renewable_share_delta_pct_pts is not None
    assert report.solution_drift is not None
    assert report.solution_drift.objective_delta_pct is not None
    assert len(report.alerts) >= 2


def test_cvrp_small_vs_large_detects_drift() -> None:
    base = load_cvrp_instance(DATA_DIR / "cvrplib" / "A-n32-k5.vrp")
    tgt = load_cvrp_instance(DATA_DIR / "cvrplib" / "A-n60-k9.vrp")
    report = compare_instances(base, tgt, method="local_search")

    assert report.domain == "cvrp"
    assert report.status == "HIGH_DRIFT"
    assert report.data_drift.demand_psi > 0.0
    assert report.solution_drift is not None
    assert report.solution_drift.objective_delta_pct is not None
    assert report.solution_drift.objective_delta_pct > 25.0


def test_opsd_cross_country_de_lu_vs_dk_1_detects_high_drift() -> None:
    de_lu = load_opsd_instance(DATA_DIR / "opsd" / "de_lu_summer_2020.json")
    dk_1 = load_opsd_instance(DATA_DIR / "opsd" / "dk_1_summer_2020.json")
    report = compare_instances(de_lu, dk_1, method="ortools")

    assert report.domain == "opsd"
    assert report.baseline_name == "de_lu_summer_2020"
    assert report.target_name == "dk_1_summer_2020"
    assert report.status == "HIGH_DRIFT"
    assert report.data_drift.demand_psi >= 0.25
    assert report.data_drift.renewable_share_target is not None
    assert report.data_drift.renewable_share_baseline is not None
    assert report.data_drift.renewable_share_target > report.data_drift.renewable_share_baseline
    assert report.solution_drift is not None
    assert report.solution_drift.objective_delta_pct is not None


def test_drift_rejects_mismatched_domains() -> None:
    opsd = load_opsd_instance(DATA_DIR / "opsd" / "de_lu_summer_2020.json")
    cvrp = load_cvrp_instance(DATA_DIR / "cvrplib" / "A-n32-k5.vrp")
    with pytest.raises(ValueError, match="different domains"):
        compare_instances(opsd, cvrp)
