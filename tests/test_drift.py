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


def test_opsd_cross_country_de_lu_vs_dk_1_separates_scale_and_shape_drift() -> None:
    de_lu = load_opsd_instance(DATA_DIR / "opsd" / "de_lu_summer_2020.json")
    dk_1 = load_opsd_instance(DATA_DIR / "opsd" / "dk_1_summer_2020.json")
    report = compare_instances(de_lu, dk_1, method="ortools")

    assert report.domain == "opsd"
    assert report.baseline_name == "de_lu_summer_2020"
    assert report.target_name == "dk_1_summer_2020"
    assert report.status == "HIGH_DRIFT"
    assert report.data_drift.demand_psi >= 0.25
    # Raw W1 captures ~46 GW scale delta while mean-normalized shape W1 remains small (< 0.15)
    assert report.data_drift.wasserstein_1 > 40000.0
    assert 0.0 <= report.data_drift.normalized_shape_w1 < 0.15
    assert report.data_drift.ks_statistic == 1.0
    assert report.data_drift.ks_p_value < 1e-4
    assert 0.0 < report.data_drift.jensen_shannon_div <= 1.0
    assert report.data_drift.renewable_share_target is not None
    assert report.data_drift.renewable_share_baseline is not None
    assert report.data_drift.renewable_share_target > report.data_drift.renewable_share_baseline
    assert report.solution_drift is not None
    assert report.solution_drift.objective_delta_pct is not None


def test_cvrp_set_a_vs_set_x_spatial_topology_metrics() -> None:
    set_a = load_cvrp_instance(DATA_DIR / "cvrplib" / "A-n60-k9.vrp")
    set_x = load_cvrp_instance(DATA_DIR / "cvrplib" / "X-n101-k25.vrp")
    report = compare_instances(set_a, set_x, include_solution_drift=False)

    assert report.data_drift.clark_evans_baseline is not None
    assert report.data_drift.clark_evans_target is not None
    assert report.data_drift.depot_eccentricity_baseline is not None
    assert report.data_drift.depot_eccentricity_target is not None
    assert report.data_drift.radial_wasserstein_1 is not None
    assert report.data_drift.clark_evans_baseline > 0.0
    assert report.data_drift.clark_evans_target > 0.0


def test_drift_rejects_mismatched_domains() -> None:
    opsd = load_opsd_instance(DATA_DIR / "opsd" / "de_lu_summer_2020.json")
    cvrp = load_cvrp_instance(DATA_DIR / "cvrplib" / "A-n32-k5.vrp")
    with pytest.raises(ValueError, match="different domains"):
        compare_instances(opsd, cvrp)


def test_ks_p_value_never_zero_and_opsd_uses_block_bootstrap() -> None:
    from optiguard.drift import (
        KS_P_VALUE_FLOOR,
        compute_block_bootstrap_ks_p_value,
        compute_ks_two_sample_with_format,
    )

    # Disjoint large samples produce extreme KS D=1.0; p-value must never be 0.0
    d_stat, p_num, p_fmt = compute_ks_two_sample_with_format(
        [float(i) for i in range(200)],
        [float(i + 1000) for i in range(200)],
    )
    assert d_stat == 1.0
    assert p_num >= KS_P_VALUE_FLOOR > 0.0
    assert p_fmt == "< 1e-6"

    # Real OPSD seasonal and cross-country comparisons include 24h block-bootstrap and caveat
    summer = load_opsd_instance(DATA_DIR / "opsd" / "de_lu_summer_2020.json")
    winter = load_opsd_instance(DATA_DIR / "opsd" / "de_lu_winter_2020.json")
    dk1 = load_opsd_instance(DATA_DIR / "opsd" / "dk_1_summer_2020.json")

    for target in (winter, dk1):
        rep = compare_instances(summer, target, include_solution_drift=False)
        dd = rep.data_drift
        assert dd.ks_p_value > 0.0
        assert dd.ks_p_value_formatted == "< 1e-6"
        assert dd.ks_block_bootstrap_p_value is not None
        assert 0.0 < dd.ks_block_bootstrap_p_value <= 1.0
        assert dd.ks_block_bootstrap_p_value_formatted is not None
        assert dd.ks_block_size_hours == 24
        assert dd.ks_bootstrap_replicates == 1000
        assert dd.autocorrelation_caveat is not None
        assert "autocorrelation" in dd.autocorrelation_caveat.lower()
        assert all("p=0.0000" not in alert for alert in rep.alerts)

    # Self-comparison gives block-bootstrap p == 1.0
    p_self, p_self_fmt = compute_block_bootstrap_ks_p_value(
        [r.load_mw for r in summer.records if r.load_mw is not None],
        [r.load_mw for r in summer.records if r.load_mw is not None],
    )
    assert p_self == 1.0
    assert p_self_fmt == "1.0000"

    # CVRP topology shift has strictly positive ks_p_value and no time-series caveat
    set_a = load_cvrp_instance(DATA_DIR / "cvrplib" / "A-n60-k9.vrp")
    set_x = load_cvrp_instance(DATA_DIR / "cvrplib" / "X-n101-k25.vrp")
    cvrp_rep = compare_instances(set_a, set_x, include_solution_drift=False)
    assert cvrp_rep.data_drift.ks_p_value > 0.0
    assert cvrp_rep.data_drift.ks_p_value_formatted == "< 1e-6"
    assert cvrp_rep.data_drift.ks_block_bootstrap_p_value is None
    assert cvrp_rep.data_drift.autocorrelation_caveat is None
