"""Tests for OPSD JSON and CVRPLIB .vrp/.sol parsers."""

from __future__ import annotations

from pathlib import Path

import pytest

from optiguard.parsers import (
    euc_2d_distance,
    load_cvrp_instance,
    load_instance,
    load_opsd_instance,
)

DATA_DIR = Path(__file__).resolve().parent.parent / "data" / "real"


@pytest.mark.parametrize(
    "name,expected_dim,expected_cap,expected_k,expected_bks_routes,expected_bks",
    [
        ("A-n32-k5", 32, 100, 5, 5, 784),
        ("A-n45-k6", 45, 100, 6, 6, 944),
        ("A-n60-k9", 60, 100, 9, 9, 1354),
        ("X-n101-k25", 101, 206, 25, 26, 27591),
        ("X-n115-k10", 115, 169, 10, 10, 12747),
    ],
)
def test_parse_real_cvrplib_instances_and_verify_bks(
    name: str,
    expected_dim: int,
    expected_cap: int,
    expected_k: int,
    expected_bks_routes: int,
    expected_bks: int,
) -> None:
    inst = load_cvrp_instance(DATA_DIR / "cvrplib" / f"{name}.vrp")

    assert inst.name == name
    assert inst.dimension == expected_dim
    assert inst.capacity == expected_cap
    assert inst.num_vehicles == expected_k
    assert inst.depot_id == 1
    assert len(inst.nodes) == expected_dim
    assert inst.bks is not None
    assert inst.bks.cost == expected_bks
    assert len(inst.bks.routes) == expected_bks_routes

    # Recompute exact TSPLIB EUC_2D cost from parsed .sol routes and confirm match with BKS
    node_map = {n.node_id: n for n in inst.nodes}
    depot = node_map[inst.depot_id]
    recomputed = 0
    seen_customers: set[int] = set()
    for route in inst.bks.routes:
        load = sum(node_map[nid].demand or 0 for nid in route)
        assert load <= inst.capacity
        seq = [depot] + [node_map[nid] for nid in route] + [depot]
        for a, b in zip(seq, seq[1:]):
            recomputed += euc_2d_distance(a, b)
        seen_customers.update(route)

    assert recomputed == expected_bks
    expected_customers = {n.node_id for n in inst.nodes if n.node_id != inst.depot_id}
    assert seen_customers == expected_customers


@pytest.mark.parametrize(
    "filename,expected_region",
    [
        ("de_lu_summer_2020.json", "DE_LU"),
        ("de_lu_winter_2020.json", "DE_LU"),
        ("de_lu_spring_neg_2020.json", "DE_LU"),
        ("de_lu_raw_issues.json", "DE_LU"),
        ("dk_1_summer_2020.json", "DK_1"),
    ],
)
def test_parse_real_opsd_instances(filename: str, expected_region: str) -> None:
    inst = load_opsd_instance(DATA_DIR / "opsd" / filename)
    assert inst.domain == "opsd"
    assert inst.region == expected_region
    assert len(inst.records) == 168
    assert inst.metadata.license == "CC BY 4.0"
    assert "open-power-system-data.org" in inst.metadata.source_url


def test_load_instance_autodetect_and_error(tmp_path: Path) -> None:
    opsd = load_instance(DATA_DIR / "opsd" / "de_lu_summer_2020.json")
    assert opsd.domain == "opsd"

    cvrp = load_instance(DATA_DIR / "cvrplib" / "A-n32-k5.vrp")
    assert cvrp.domain == "cvrp"

    bad = tmp_path / "unsupported.txt"
    bad.write_text("hello", encoding="utf-8")
    with pytest.raises(ValueError, match="Unsupported"):
        load_instance(bad)
