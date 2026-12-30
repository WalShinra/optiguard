"""Pre-solve Data Quality Gate for OPSD energy and CVRPLIB logistics instances."""

from __future__ import annotations

import math
from collections import Counter
from datetime import datetime, timedelta

from optiguard.schemas import (
    AuditFinding,
    AuditReport,
    CvrpInstance,
    EnergyDispatchInstance,
)


def _is_missing(value: float | None) -> bool:
    return value is None or math.isnan(value) or math.isinf(value)


def _parse_iso_timestamp(ts: str) -> datetime:
    normalized = ts.replace("Z", "+00:00")
    return datetime.fromisoformat(normalized)


def audit_opsd(instance: EnergyDispatchInstance) -> AuditReport:
    """Validate an OPSD hourly time series before economic dispatch."""
    findings: list[AuditFinding] = []
    records = instance.records

    if not records:
        findings.append(
            AuditFinding(
                code="OPSD_EMPTY_SERIES",
                severity="ERROR",
                field="records",
                message="Time series contains zero hourly records.",
            )
        )
        return AuditReport(
            domain="opsd",
            instance_name=instance.name,
            status="FAIL",
            error_count=1,
            warning_count=0,
            findings=findings,
            summary={"hours": 0},
        )

    # 1. Missing / NaN values per numeric field
    for field_name in ("load_mw", "solar_mw", "wind_mw", "price_eur_mwh"):
        missing_ts = [
            rec.timestamp
            for rec in records
            if _is_missing(getattr(rec, field_name))
        ]
        if missing_ts:
            findings.append(
                AuditFinding(
                    code="OPSD_MISSING_VALUE",
                    severity="ERROR",
                    field=field_name,
                    message=(
                        f"Found {len(missing_ts)} missing or non-finite values in "
                        f"'{field_name}'."
                    ),
                    count=len(missing_ts),
                    samples=missing_ts[:5],
                )
            )

    # 2. Hourly timestamp continuity (step must equal exactly 1 hour)
    gap_samples: list[str] = []
    order_samples: list[str] = []
    parsed_times: list[datetime | None] = []
    for rec in records:
        try:
            parsed_times.append(_parse_iso_timestamp(rec.timestamp))
        except ValueError:
            parsed_times.append(None)
            findings.append(
                AuditFinding(
                    code="OPSD_INVALID_TIMESTAMP",
                    severity="ERROR",
                    field="timestamp",
                    message=f"Unparseable ISO-8601 timestamp: {rec.timestamp}",
                    samples=[rec.timestamp],
                )
            )

    for idx in range(1, len(parsed_times)):
        prev_t = parsed_times[idx - 1]
        curr_t = parsed_times[idx]
        if prev_t is None or curr_t is None:
            continue
        delta = curr_t - prev_t
        if delta <= timedelta(0):
            order_samples.append(f"{records[idx - 1].timestamp} -> {records[idx].timestamp}")
        elif delta != timedelta(hours=1):
            gap_samples.append(
                f"{records[idx - 1].timestamp} -> {records[idx].timestamp} "
                f"({delta.total_seconds() / 3600:.2f}h)"
            )

    if order_samples:
        findings.append(
            AuditFinding(
                code="OPSD_TIMESTAMP_ORDER",
                severity="ERROR",
                field="timestamp",
                message=(
                    f"Found {len(order_samples)} duplicate or out-of-order timestamps."
                ),
                count=len(order_samples),
                samples=order_samples[:5],
            )
        )

    if gap_samples:
        findings.append(
            AuditFinding(
                code="OPSD_TIMESTAMP_GAP",
                severity="ERROR",
                field="timestamp",
                message=(
                    f"Hourly continuity broken at {len(gap_samples)} step(s) "
                    f"(expected exactly 1 hour)."
                ),
                count=len(gap_samples),
                samples=gap_samples[:5],
            )
        )

    # 3. Negative loads and negative renewable generation
    neg_loads = [
        f"{rec.timestamp} ({rec.load_mw} MW)"
        for rec in records
        if not _is_missing(rec.load_mw) and rec.load_mw < 0  # type: ignore[operator]
    ]
    if neg_loads:
        findings.append(
            AuditFinding(
                code="OPSD_NEGATIVE_LOAD",
                severity="ERROR",
                field="load_mw",
                message=f"Found {len(neg_loads)} negative load values.",
                count=len(neg_loads),
                samples=neg_loads[:5],
            )
        )

    for gen_field in ("solar_mw", "wind_mw"):
        neg_gen = [
            f"{rec.timestamp} ({getattr(rec, gen_field)} MW)"
            for rec in records
            if not _is_missing(getattr(rec, gen_field))
            and getattr(rec, gen_field) < 0
        ]
        if neg_gen:
            findings.append(
                AuditFinding(
                    code="OPSD_NEGATIVE_GENERATION",
                    severity="ERROR",
                    field=gen_field,
                    message=f"Found {len(neg_gen)} negative values in '{gen_field}'.",
                    count=len(neg_gen),
                    samples=neg_gen[:5],
                )
            )

    # 4. Negative day-ahead prices (real phenomenon in DE_LU -> WARNING)
    neg_prices = [
        f"{rec.timestamp} ({rec.price_eur_mwh:.2f} EUR/MWh)"
        for rec in records
        if not _is_missing(rec.price_eur_mwh) and rec.price_eur_mwh < 0  # type: ignore[operator]
    ]
    if neg_prices:
        findings.append(
            AuditFinding(
                code="OPSD_NEGATIVE_PRICE",
                severity="WARNING",
                field="price_eur_mwh",
                message=(
                    f"Observed {len(neg_prices)} negative day-ahead market prices. "
                    "Solver can run, but battery charging incentives shift."
                ),
                count=len(neg_prices),
                samples=neg_prices[:5],
            )
        )

    # 5. Peak net demand exceeding installed thermal capacity
    cap = instance.system.installed_thermal_capacity_mw
    peak_violations: list[str] = []
    valid_loads = [
        rec.load_mw for rec in records if not _is_missing(rec.load_mw)
    ]
    valid_net_loads: list[float] = []
    for rec in records:
        if (
            _is_missing(rec.load_mw)
            or _is_missing(rec.solar_mw)
            or _is_missing(rec.wind_mw)
        ):
            continue
        assert rec.load_mw is not None
        assert rec.solar_mw is not None
        assert rec.wind_mw is not None
        renewable_mw = max(0.0, rec.solar_mw) + max(0.0, rec.wind_mw)
        net_load_mw = max(0.0, rec.load_mw - renewable_mw)
        valid_net_loads.append(net_load_mw)
        if net_load_mw > cap:
            peak_violations.append(
                f"{rec.timestamp} (net {net_load_mw:.1f} MW > {cap:.1f} MW)"
            )
    if peak_violations:
        findings.append(
            AuditFinding(
                code="OPSD_CAPACITY_EXCEEDED",
                severity="ERROR",
                field="load_mw",
                message=(
                    f"Peak net load exceeds installed thermal capacity ({cap:.1f} MW) in "
                    f"{len(peak_violations)} hour(s)."
                ),
                count=len(peak_violations),
                samples=peak_violations[:5],
            )
        )

    error_count = sum(1 for f in findings if f.severity == "ERROR")
    warning_count = sum(1 for f in findings if f.severity == "WARNING")
    status = "FAIL" if error_count > 0 else ("WARN" if warning_count > 0 else "PASS")

    valid_prices = [
        rec.price_eur_mwh for rec in records if not _is_missing(rec.price_eur_mwh)
    ]
    summary = {
        "hours": len(records),
        "missing_cells": sum(
            1
            for rec in records
            for field in ("load_mw", "solar_mw", "wind_mw", "price_eur_mwh")
            if _is_missing(getattr(rec, field))
        ),
        "negative_price_hours": len(neg_prices),
        "peak_load_mw": round(max(valid_loads), 2) if valid_loads else None,
        "peak_net_load_mw": round(max(valid_net_loads), 2) if valid_net_loads else None,
        "installed_capacity_mw": cap,
        "min_price_eur_mwh": round(min(valid_prices), 2) if valid_prices else None,
        "max_price_eur_mwh": round(max(valid_prices), 2) if valid_prices else None,
    }

    return AuditReport(
        domain="opsd",
        instance_name=instance.name,
        status=status,
        error_count=error_count,
        warning_count=warning_count,
        findings=findings,
        summary=summary,
    )


def audit_cvrp(instance: CvrpInstance) -> AuditReport:
    """Validate a CVRPLIB routing instance before solving."""
    findings: list[AuditFinding] = []
    nodes = instance.nodes

    # 1. Vehicle capacity check
    if instance.capacity <= 0:
        findings.append(
            AuditFinding(
                code="CVRP_INVALID_CAPACITY",
                severity="ERROR",
                field="capacity",
                message=f"Vehicle capacity must be positive, got {instance.capacity}.",
            )
        )

    # 2. Duplicate node IDs
    id_counts = Counter(node.node_id for node in nodes)
    duplicates = [str(nid) for nid, cnt in id_counts.items() if cnt > 1]
    if duplicates:
        findings.append(
            AuditFinding(
                code="CVRP_DUPLICATE_NODE",
                severity="ERROR",
                field="nodes",
                message=f"Duplicate node IDs detected: {', '.join(duplicates[:5])}.",
                count=len(duplicates),
                samples=duplicates[:5],
            )
        )

    # 2b. Duplicate (x, y) coordinates across coordinate rows
    coord_groups: dict[str, list[int]] = {}
    for node in nodes:
        x_str = f"{int(node.x)}" if float(node.x).is_integer() else f"{node.x:g}"
        y_str = f"{int(node.y)}" if float(node.y).is_integer() else f"{node.y:g}"
        coord_key = f"{x_str},{y_str}"
        coord_groups.setdefault(coord_key, []).append(node.node_id)
    dup_coord_samples = [
        f"{' & '.join(f'node {nid}' for nid in nids)} at ({ckey})"
        for ckey, nids in coord_groups.items()
        if len(nids) > 1
    ]
    if dup_coord_samples:
        findings.append(
            AuditFinding(
                code="CVRP_DUPLICATE_COORDINATES",
                severity="ERROR",
                field="coordinates",
                message=(
                    f"Found {len(dup_coord_samples)} duplicate (x, y) coordinate "
                    "location(s) in NODE_COORD_SECTION."
                ),
                count=len(dup_coord_samples),
                samples=dup_coord_samples[:5],
            )
        )

    # 3. Dimension consistency
    if len(nodes) != instance.dimension:
        findings.append(
            AuditFinding(
                code="CVRP_DIMENSION_MISMATCH",
                severity="ERROR",
                field="dimension",
                message=(
                    f"Declared DIMENSION={instance.dimension} does not match "
                    f"parsed node count ({len(nodes)})."
                ),
                samples=[f"declared={instance.dimension}, parsed={len(nodes)}"],
            )
        )

    # 4. Depot presence and zero demand
    node_by_id = {node.node_id: node for node in nodes}
    if instance.depot_id is None or instance.depot_id not in node_by_id:
        findings.append(
            AuditFinding(
                code="CVRP_MISSING_DEPOT",
                severity="ERROR",
                field="depot_id",
                message=(
                    f"Depot node '{instance.depot_id}' is missing from node coordinates."
                ),
                samples=[str(instance.depot_id)],
            )
        )
    else:
        depot_node = node_by_id[instance.depot_id]
        if depot_node.demand is None or depot_node.demand != 0:
            findings.append(
                AuditFinding(
                    code="CVRP_NONZERO_DEPOT_DEMAND",
                    severity="ERROR",
                    field="demand",
                    message=(
                        f"Depot node {instance.depot_id} must have demand 0, "
                        f"got {depot_node.demand}."
                    ),
                    samples=[f"node {instance.depot_id} (demand={depot_node.demand})"],
                )
            )

    # 5. Missing demands, negative demands, and customer demand > vehicle capacity
    missing_demands = [str(n.node_id) for n in nodes if n.demand is None]
    if missing_demands:
        findings.append(
            AuditFinding(
                code="CVRP_MISSING_DEMAND",
                severity="ERROR",
                field="demand",
                message=f"Missing demand entry for {len(missing_demands)} node(s).",
                count=len(missing_demands),
                samples=missing_demands[:5],
            )
        )

    negative_demands = [
        f"node {n.node_id} (demand={n.demand})"
        for n in nodes
        if n.demand is not None and n.demand < 0
    ]
    if negative_demands:
        findings.append(
            AuditFinding(
                code="CVRP_NEGATIVE_DEMAND",
                severity="ERROR",
                field="demand",
                message=f"Found {len(negative_demands)} node(s) with negative demand.",
                count=len(negative_demands),
                samples=negative_demands[:5],
            )
        )

    over_cap = [
        f"node {n.node_id} (demand={n.demand} > capacity={instance.capacity})"
        for n in nodes
        if n.node_id != instance.depot_id
        and n.demand is not None
        and instance.capacity > 0
        and n.demand > instance.capacity
    ]
    if over_cap:
        findings.append(
            AuditFinding(
                code="CVRP_DEMAND_EXCEEDS_CAPACITY",
                severity="ERROR",
                field="demand",
                message=(
                    f"{len(over_cap)} customer(s) have demand above vehicle capacity "
                    f"({instance.capacity})."
                ),
                count=len(over_cap),
                samples=over_cap[:5],
            )
        )

    # 6. Total demand vs fleet capacity when k vehicles are fixed
    customer_demands = [
        n.demand
        for n in nodes
        if n.node_id != instance.depot_id and n.demand is not None and n.demand >= 0
    ]
    total_demand = sum(customer_demands)
    if instance.num_vehicles is not None and instance.capacity > 0:
        fleet_capacity = instance.num_vehicles * instance.capacity
        if total_demand > fleet_capacity:
            findings.append(
                AuditFinding(
                    code="CVRP_FLEET_CAPACITY_EXCEEDED",
                    severity="ERROR",
                    field="num_vehicles",
                    message=(
                        f"Total customer demand ({total_demand}) exceeds fixed fleet "
                        f"capacity ({instance.num_vehicles} x {instance.capacity} = "
                        f"{fleet_capacity})."
                    ),
                    samples=[
                        f"total_demand={total_demand}, fleet_capacity={fleet_capacity}"
                    ],
                )
            )

    error_count = sum(1 for f in findings if f.severity == "ERROR")
    warning_count = sum(1 for f in findings if f.severity == "WARNING")
    status = "FAIL" if error_count > 0 else ("WARN" if warning_count > 0 else "PASS")

    fleet_capacity_val = (
        instance.num_vehicles * instance.capacity
        if instance.num_vehicles is not None
        else None
    )
    summary = {
        "dimension": instance.dimension,
        "customers": max(0, len(nodes) - (1 if instance.depot_id in node_by_id else 0)),
        "vehicle_capacity": instance.capacity,
        "num_vehicles": instance.num_vehicles,
        "total_demand": total_demand,
        "fleet_capacity": fleet_capacity_val,
        "fleet_utilization_lower_bound_pct": (
            round(100.0 * total_demand / fleet_capacity_val, 2)
            if fleet_capacity_val
            else None
        ),
        "bks_cost": instance.bks.cost if instance.bks else None,
    }

    return AuditReport(
        domain="cvrp",
        instance_name=instance.name,
        status=status,
        error_count=error_count,
        warning_count=warning_count,
        findings=findings,
        summary=summary,
    )


def audit_instance(instance: EnergyDispatchInstance | CvrpInstance) -> AuditReport:
    """Dispatch audit to the matching domain gate."""
    if isinstance(instance, EnergyDispatchInstance):
        return audit_opsd(instance)
    return audit_cvrp(instance)
