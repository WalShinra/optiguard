"""Parsers for OPSD JSON extracts and TSPLIB/CVRPLIB .vrp and .sol files."""

from __future__ import annotations

import json
import math
import re
from pathlib import Path

from optiguard.schemas import (
    CvrpInstance,
    CvrpNode,
    CvrpSolution,
    EnergyDispatchInstance,
)

_TRUCKS_RE = re.compile(r"No\s+of\s+trucks\s*:\s*(\d+)", re.IGNORECASE)
_NAME_K_RE = re.compile(r"-k(\d+)\b", re.IGNORECASE)


def euc_2d_distance(a: CvrpNode, b: CvrpNode) -> int:
    """Compute TSPLIB EUC_2D rounded Euclidean distance between two nodes."""
    return int(math.hypot(a.x - b.x, a.y - b.y) + 0.5)


def parse_sol_file(
    sol_path: str | Path,
    depot_id: int = 1,
    customer_id_offset: int = 1,
) -> CvrpSolution:
    """Parse a CVRPLIB .sol file containing routes and BKS cost.

    In CVRPLIB Augerat Set A .sol files, customers are numbered 1..(N-1) while
    the .vrp file assigns node 1 to the depot and 2..N to customers. Adding
    customer_id_offset=1 maps each customer back to its .vrp node ID.
    """
    path = Path(sol_path)
    routes: list[list[int]] = []
    cost: int | None = None

    for raw_line in path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line:
            continue
        if line.lower().startswith("route"):
            _, rhs = line.split(":", 1)
            raw_nodes = [int(tok) for tok in rhs.split()]
            mapped = [node + customer_id_offset for node in raw_nodes]
            routes.append(mapped)
        elif line.lower().startswith("cost"):
            parts = line.split()
            cost = int(round(float(parts[1])))

    if cost is None:
        raise ValueError(f"Missing 'Cost' line in solution file: {path}")

    return CvrpSolution(
        routes=routes,
        cost=cost,
        source_path=str(path),
    )


def parse_vrp_file(
    vrp_path: str | Path,
    sol_path: str | Path | None = None,
) -> CvrpInstance:
    """Parse a TSPLIB/CVRPLIB .vrp file and optionally load its matching .sol file."""
    path = Path(vrp_path)
    lines = path.read_text(encoding="utf-8").splitlines()

    headers: dict[str, str] = {}
    coord_entries: list[tuple[int, float, float]] = []
    demand_entries: list[tuple[int, int]] = []
    depots: list[int] = []

    section: str | None = None
    for raw_line in lines:
        line = raw_line.strip()
        if not line:
            continue
        upper = line.upper()
        if upper in (
            "NODE_COORD_SECTION",
            "DEMAND_SECTION",
            "DEPOT_SECTION",
            "EOF",
        ):
            section = upper
            if section == "EOF":
                break
            continue

        if section is None:
            if ":" in line:
                key, val = line.split(":", 1)
                headers[key.strip().upper()] = val.strip()
        elif section == "NODE_COORD_SECTION":
            parts = line.split()
            if len(parts) >= 3:
                coord_entries.append((int(parts[0]), float(parts[1]), float(parts[2])))
        elif section == "DEMAND_SECTION":
            parts = line.split()
            if len(parts) >= 2:
                demand_entries.append((int(parts[0]), int(parts[1])))
        elif section == "DEPOT_SECTION":
            val = int(line.split()[0])
            if val == -1:
                section = None
            else:
                depots.append(val)

    name = headers.get("NAME", path.stem)
    comment = headers.get("COMMENT", "")
    dimension = int(headers.get("DIMENSION", len(coord_entries)))
    capacity = int(headers.get("CAPACITY", 0))
    edge_weight_type = headers.get("EDGE_WEIGHT_TYPE", "EUC_2D")

    num_vehicles: int | None = None
    trucks_match = _TRUCKS_RE.search(comment)
    if trucks_match:
        num_vehicles = int(trucks_match.group(1))
    else:
        name_match = _NAME_K_RE.search(name)
        if name_match:
            num_vehicles = int(name_match.group(1))

    depot_id = depots[0] if depots else None

    demand_map: dict[int, int] = {}
    for node_id, dem in demand_entries:
        demand_map[node_id] = dem

    nodes: list[CvrpNode] = []
    for node_id, x, y in coord_entries:
        nodes.append(
            CvrpNode(
                node_id=node_id,
                x=x,
                y=y,
                demand=demand_map.get(node_id),
            )
        )

    resolved_sol: Path | None = None
    if sol_path is not None:
        resolved_sol = Path(sol_path)
    else:
        candidate = path.with_suffix(".sol")
        if candidate.exists():
            resolved_sol = candidate

    bks: CvrpSolution | None = None
    if resolved_sol is not None and resolved_sol.exists():
        # Detect if .sol indices are 1..N-1 (shifted by 1 from .vrp depot=1)
        node_ids = {n.node_id for n in nodes}
        raw_sol_lines = resolved_sol.read_text(encoding="utf-8").splitlines()
        sol_ids: list[int] = []
        for sline in raw_sol_lines:
            if sline.strip().lower().startswith("route"):
                _, rhs = sline.split(":", 1)
                sol_ids.extend(int(t) for t in rhs.split())
        offset = 1 if (depot_id == 1 and 1 in sol_ids and (max(sol_ids, default=0) + 1) in node_ids) else 0
        bks = parse_sol_file(resolved_sol, depot_id=depot_id or 1, customer_id_offset=offset)

    return CvrpInstance(
        name=name,
        comment=comment,
        dimension=dimension,
        edge_weight_type=edge_weight_type,
        capacity=capacity,
        num_vehicles=num_vehicles,
        depot_id=depot_id,
        nodes=nodes,
        bks=bks,
        source_path=str(path),
    )


def load_cvrp_instance(
    vrp_path: str | Path,
    sol_path: str | Path | None = None,
) -> CvrpInstance:
    """Load a CVRPLIB instance from a .vrp file."""
    return parse_vrp_file(vrp_path, sol_path=sol_path)


def load_opsd_instance(json_path: str | Path) -> EnergyDispatchInstance:
    """Load an OPSD hourly energy dispatch instance from JSON."""
    path = Path(json_path)
    payload = json.loads(path.read_text(encoding="utf-8"))
    return EnergyDispatchInstance.model_validate(payload)


def load_instance(path: str | Path) -> EnergyDispatchInstance | CvrpInstance:
    """Auto-detect file format (.json for OPSD, .vrp for CVRPLIB) and load it."""
    file_path = Path(path)
    suffix = file_path.suffix.lower()
    if suffix == ".vrp":
        return load_cvrp_instance(file_path)
    if suffix == ".json":
        return load_opsd_instance(file_path)
    raise ValueError(f"Unsupported instance file format: {file_path.suffix}")
