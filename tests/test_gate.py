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
    # Inject negative load and net-load capacity overflow
    mutated.records[0].load_mw = -50.0
    ren_1 = (mutated.records[1].solar_mw or 0.0) + (mutated.records[1].wind_mw or 0.0)
    mutated.records[1].load_mw = (
        mutated.system.installed_thermal_capacity_mw + ren_1 + 5000.0
    )

    report = audit_opsd(mutated)
    assert report.status == "FAIL"
    codes = {f.code for f in report.findings}
    assert "OPSD_TIMESTAMP_GAP" in codes
    assert "OPSD_NEGATIVE_LOAD" in codes
    assert "OPSD_CAPACITY_EXCEEDED" in codes


def test_opsd_thermal_capacity_uses_net_load_accounting_for_renewables() -> None:
    inst = load_opsd_instance(DATA_DIR / "opsd" / "de_lu_summer_2020.json")
    # Pick an hour with significant solar + wind generation
    peak_ren_idx = max(
        range(len(inst.records)),
        key=lambda i: (inst.records[i].solar_mw or 0.0) + (inst.records[i].wind_mw or 0.0),
    )
    rec = inst.records[peak_ren_idx]
    assert rec.load_mw is not None and rec.solar_mw is not None and rec.wind_mw is not None
    renewable_mw = rec.solar_mw + rec.wind_mw
    assert renewable_mw > 1000.0

    # Set installed thermal capacity above peak net load across all hours,
    # but strictly below gross load at peak_ren_idx.
    max_net_load = max(
        max(0.0, (r.load_mw or 0.0) - (r.solar_mw or 0.0) - (r.wind_mw or 0.0))
        for r in inst.records
    )
    feasible_inst = copy.deepcopy(inst)
    feasible_inst.records[peak_ren_idx].load_mw = max_net_load + renewable_mw - 100.0
    feasible_inst.system.installed_thermal_capacity_mw = max_net_load + 50.0
    assert (
        feasible_inst.records[peak_ren_idx].load_mw
        > feasible_inst.system.installed_thermal_capacity_mw
    )

    pass_report = audit_opsd(feasible_inst)
    assert pass_report.status == "PASS"
    assert pass_report.error_count == 0
    assert pass_report.summary["peak_net_load_mw"] is not None
    assert (
        pass_report.summary["peak_net_load_mw"]
        <= feasible_inst.system.installed_thermal_capacity_mw
    )

    # Now lower thermal capacity below max_net_load -> must FAIL with OPSD_CAPACITY_EXCEEDED
    infeasible_inst = copy.deepcopy(inst)
    infeasible_inst.system.installed_thermal_capacity_mw = max_net_load - 500.0
    fail_report = audit_opsd(infeasible_inst)
    assert fail_report.status == "FAIL"
    assert any(f.code == "OPSD_CAPACITY_EXCEEDED" for f in fail_report.findings)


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


def test_opsd_real_spring_negative_prices_returns_warn() -> None:
    inst = load_opsd_instance(DATA_DIR / "opsd" / "de_lu_spring_neg_2020.json")
    report = audit_opsd(inst)
    assert report.status == "WARN"
    assert report.error_count == 0
    assert report.warning_count == 1
    assert report.findings[0].code == "OPSD_NEGATIVE_PRICE"
    assert report.summary["missing_cells"] == 0
    assert report.summary["negative_price_hours"] == 18
    assert report.summary["min_price_eur_mwh"] == -83.94


def test_cvrp_detects_duplicates_over_capacity_fleet_limit_and_bad_depot() -> None:
    inst = load_cvrp_instance(DATA_DIR / "cvrplib" / "A-n32-k5.vrp")

    # Case 1: duplicate node & coords, over-capacity customer, nonzero depot demand, fleet overflow
    bad = copy.deepcopy(inst)
    bad.nodes.append(
        CvrpNode(node_id=2, x=bad.nodes[1].x, y=bad.nodes[1].y, demand=10)
    )
    bad.nodes[0].demand = 5  # Depot demand != 0
    bad.nodes[1].demand = bad.capacity + 25  # Customer > capacity
    bad.num_vehicles = 2  # Fleet capacity 200 < total demand

    report = audit_cvrp(bad)
    assert report.status == "FAIL"
    codes = {f.code for f in report.findings}
    assert "CVRP_DUPLICATE_NODE" in codes
    assert "CVRP_DUPLICATE_COORDINATES" in codes
    assert "CVRP_DIMENSION_MISMATCH" in codes
    assert "CVRP_NONZERO_DEPOT_DEMAND" in codes
    assert "CVRP_DEMAND_EXCEEDS_CAPACITY" in codes
    assert "CVRP_FLEET_CAPACITY_EXCEEDED" in codes

    # Case 2: missing depot
    no_depot = copy.deepcopy(inst)
    no_depot.depot_id = 999
    report2 = audit_cvrp(no_depot)
    assert report2.status == "FAIL"
    assert any(f.code == "CVRP_MISSING_DEPOT" for f in report2.findings)


def test_python_and_typescript_gate_parity() -> None:
    """Verify 100% finding and summary parity between Python gate.py and TypeScript dataGate.ts."""
    import json
    import shutil
    import subprocess

    import pytest

    if shutil.which("node") is None:
        pytest.skip("Node.js runtime not installed")

    repo_root = DATA_DIR.parent.parent
    files = [
        DATA_DIR / "opsd" / "de_lu_summer_2020.json",
        DATA_DIR / "opsd" / "de_lu_winter_2020.json",
        DATA_DIR / "opsd" / "de_lu_spring_neg_2020.json",
        DATA_DIR / "opsd" / "de_lu_raw_issues.json",
        DATA_DIR / "opsd" / "dk_1_summer_2020.json",
        DATA_DIR / "cvrplib" / "A-n32-k5.vrp",
        DATA_DIR / "cvrplib" / "A-n45-k6.vrp",
        DATA_DIR / "cvrplib" / "A-n60-k9.vrp",
        DATA_DIR / "cvrplib" / "X-n101-k25.vrp",
        DATA_DIR / "cvrplib" / "X-n115-k10.vrp",
    ]

    node_script = """
import fs from "node:fs";
import { auditGateInstance, parseUploadedFile, auditCvrp, auditOpsd, parseVrpText, parseOpsdJson } from "./web/src/lib/dataGate.ts";
const paths = JSON.parse(process.argv[1]);
const out = {};
for (const p of paths) {
  const raw = fs.readFileSync(p, "utf-8");
  const inst = parseUploadedFile(p, raw);
  out[p] = auditGateInstance(inst);
}
const rawA32 = fs.readFileSync(paths.find((p) => p.endsWith("A-n32-k5.vrp")), "utf-8");
const dupInst = parseVrpText(rawA32, "A-n32-k5.vrp");
dupInst.nodes.push({ ...dupInst.nodes[1] });
out["__dup_cvrp__"] = auditCvrp(dupInst);

const rawSummer = fs.readFileSync(paths.find((p) => p.endsWith("de_lu_summer_2020.json")), "utf-8");
const netFailInst = parseOpsdJson(rawSummer, "net_fail");
netFailInst.system.installed_thermal_capacity_mw = 40000;
out["__net_fail_opsd__"] = auditOpsd(netFailInst);
console.log(JSON.stringify(out));
"""
    proc = subprocess.run(
        ["node", "--input-type=module", "-e", node_script, json.dumps([str(f) for f in files])],
        cwd=repo_root,
        capture_output=True,
        text=True,
        check=True,
    )
    ts_reports = json.loads(proc.stdout)

    for path in files:
        py_inst = (
            load_opsd_instance(path)
            if path.suffix == ".json"
            else load_cvrp_instance(path)
        )
        if hasattr(py_inst, "bks"):
            py_inst.bks = None  # parseUploadedFile parses .vrp alone without .sol
        py_rep = (
            audit_opsd(py_inst)  # type: ignore[arg-type]
            if path.suffix == ".json"
            else audit_cvrp(py_inst)  # type: ignore[arg-type]
        ).model_dump()
        ts_rep = ts_reports[str(path)]
        assert ts_rep["status"] == py_rep["status"], f"Status mismatch on {path.name}"
        assert ts_rep["error_count"] == py_rep["error_count"]
        assert ts_rep["warning_count"] == py_rep["warning_count"]
        assert ts_rep["findings"] == py_rep["findings"], f"Findings mismatch on {path.name}"
        assert ts_rep["summary"] == py_rep["summary"], f"Summary mismatch on {path.name}"

    dup_py = load_cvrp_instance(DATA_DIR / "cvrplib" / "A-n32-k5.vrp")
    dup_py.bks = None
    dup_py.nodes.append(copy.deepcopy(dup_py.nodes[1]))
    assert ts_reports["__dup_cvrp__"]["findings"] == audit_cvrp(dup_py).model_dump()["findings"]

    net_fail_py = load_opsd_instance(DATA_DIR / "opsd" / "de_lu_summer_2020.json")
    net_fail_py.system.installed_thermal_capacity_mw = 40000.0
    net_fail_py_rep = audit_opsd(net_fail_py).model_dump()
    assert ts_reports["__net_fail_opsd__"]["status"] == net_fail_py_rep["status"] == "FAIL"
    assert ts_reports["__net_fail_opsd__"]["findings"] == net_fail_py_rep["findings"]
    assert ts_reports["__net_fail_opsd__"]["summary"] == net_fail_py_rep["summary"]

