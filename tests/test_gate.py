"""Tests for the pre-solve Data Quality Gate on clean and anomalous instances."""

from __future__ import annotations

import copy
from pathlib import Path

from optiguard.gate import audit_cvrp, audit_opsd
from optiguard.parsers import load_cvrp_instance, load_opsd_instance
from optiguard.schemas import CvrpNode

DATA_DIR = Path(__file__).resolve().parent.parent / "data" / "real"


def test_opsd_clean_weeks_pass() -> None:
    for name in (
        "de_lu_summer_2020.json",
        "de_lu_winter_2020.json",
        "dk_1_summer_2020.json",
    ):
        inst = load_opsd_instance(DATA_DIR / "opsd" / name)
        report = audit_opsd(inst)
        assert report.status == "PASS"
        assert report.error_count == 0
        assert report.warning_count == 0


def test_opsd_real_raw_issues_catches_missing_and_negative_prices() -> None:
    inst = load_opsd_instance(DATA_DIR / "opsd" / "de_lu_raw_issues.json")
    report = audit_opsd(inst)

    assert report.status == "FAIL"
    codes = {f.code: f.severity for f in report.findings}
    assert codes["OPSD_MISSING_VALUE"] == "ERROR"
    assert codes["OPSD_NEGATIVE_PRICE"] == "WARNING"
    assert report.summary["missing_cells"] == 2
    assert report.summary["negative_price_hours"] == 8


def test_opsd_negative_price_only_returns_warn() -> None:
    inst = load_opsd_instance(DATA_DIR / "opsd" / "de_lu_raw_issues.json")
    # Fill the two real DST missing prices while keeping real negative prices
    for rec in inst.records:
        if rec.price_eur_mwh is None:
            rec.price_eur_mwh = 10.0

    report = audit_opsd(inst)
    assert report.status == "WARN"
    assert report.error_count == 0
    assert report.warning_count == 1
    assert report.findings[0].code == "OPSD_NEGATIVE_PRICE"


def test_opsd_detects_timestamp_gap_negative_load_and_capacity_exceeded() -> None:
    inst = load_opsd_instance(DATA_DIR / "opsd" / "de_lu_summer_2020.json")
    mutated = copy.deepcopy(inst)
    # Remove one hour to break 1h continuity
    mutated.records.pop(10)
    # Inject negative load and capacity overflow
    mutated.records[0].load_mw = -50.0
    mutated.records[1].load_mw = mutated.system.installed_thermal_capacity_mw + 5000.0

    report = audit_opsd(mutated)
    assert report.status == "FAIL"
    codes = {f.code for f in report.findings}
    assert "OPSD_TIMESTAMP_GAP" in codes
    assert "OPSD_NEGATIVE_LOAD" in codes
    assert "OPSD_CAPACITY_EXCEEDED" in codes


def test_cvrp_real_instances_pass() -> None:
    for name in (
        "A-n32-k5.vrp",
        "A-n45-k6.vrp",
        "A-n60-k9.vrp",
        "X-n101-k25.vrp",
        "X-n115-k10.vrp",
    ):
        inst = load_cvrp_instance(DATA_DIR / "cvrplib" / name)
        report = audit_cvrp(inst)
        assert report.status == "PASS"
        assert report.error_count == 0


def test_cvrp_detects_duplicates_over_capacity_fleet_limit_and_bad_depot() -> None:
    inst = load_cvrp_instance(DATA_DIR / "cvrplib" / "A-n32-k5.vrp")

    # Case 1: duplicate node, over-capacity customer, nonzero depot demand, fleet overflow
    bad = copy.deepcopy(inst)
    bad.nodes.append(CvrpNode(node_id=2, x=10.0, y=10.0, demand=10))
    bad.nodes[0].demand = 5  # Depot demand != 0
    bad.nodes[1].demand = bad.capacity + 25  # Customer > capacity
    bad.num_vehicles = 2  # Fleet capacity 200 < total demand

    report = audit_cvrp(bad)
    assert report.status == "FAIL"
    codes = {f.code for f in report.findings}
    assert "CVRP_DUPLICATE_NODE" in codes
    assert "CVRP_NONZERO_DEPOT_DEMAND" in codes
    assert "CVRP_DEMAND_EXCEEDS_CAPACITY" in codes
    assert "CVRP_FLEET_CAPACITY_EXCEEDED" in codes

    # Case 2: missing depot
    no_depot = copy.deepcopy(inst)
    no_depot.depot_id = 999
    report2 = audit_cvrp(no_depot)
    assert report2.status == "FAIL"
    assert any(f.code == "CVRP_MISSING_DEPOT" for f in report2.findings)
