"use client";

import { useEffect, useMemo, useState } from "react";
import type {
  CvrpInstanceKey,
  CvrpReportData,
  CvrpRouteDetail,
  MultiseedStatsData,
} from "@/lib/types";
import {
  buildBksRoutes,
  formatFleetUsageStatus,
  formatGapPct,
  formatNumber,
  formatStopCount,
} from "@/lib/metrics";
import { StatusBadge } from "./StatusBadge";
import { AnytimeConvergenceChart } from "./AnytimeConvergenceChart";

type CvrpSolverKey = "alns_mip" | "ortools" | "local_search" | "greedy" | "bks";
type OverlayKey = "none" | "ortools" | "greedy" | "bks";

const SET_A_KEYS: CvrpInstanceKey[] = ["A-n32-k5", "A-n45-k6", "A-n60-k9"];
const SET_X_KEYS: CvrpInstanceKey[] = ["X-n101-k25", "X-n115-k10"];
const INSTANCE_KEYS: CvrpInstanceKey[] = [...SET_A_KEYS, ...SET_X_KEYS];

const SOLVER_OPTIONS: { key: CvrpSolverKey; label: string }[] = [
  { key: "alns_mip", label: "ALNS-MIP" },
  { key: "ortools", label: "OR-Tools" },
  { key: "local_search", label: "Local Search" },
  { key: "greedy", label: "Greedy" },
  { key: "bks", label: "BKS" },
];

// High-contrast archival ink palette readable on #F6F3EC and #FFFFFF surfaces
const ROUTE_COLORS = [
  "#1D4ED8",
  "#15803D",
  "#B45309",
  "#B91C1C",
  "#6D28D9",
  "#0F766E",
  "#9D174D",
  "#0369A1",
  "#4D7C0F",
];

interface LogisticsWorkspaceProps {
  report: CvrpReportData;
  multiseedStats?: MultiseedStatsData | null;
}

interface LabelPlacement {
  x: number;
  y: number;
  textAnchor: "start" | "middle" | "end";
}

interface PinnedNodeLabel {
  nodeId: number;
  x: number;
  y: number;
}

function polylineLength(points: { x: number; y: number }[]): number {
  let total = 0;
  for (let i = 0; i < points.length - 1; i += 1) {
    total += Math.hypot(
      points[i + 1].x - points[i].x,
      points[i + 1].y - points[i].y
    );
  }
  return Math.ceil(total);
}

function formatStopSequence(nodeIds: number[], depotId: number): string {
  return nodeIds
    .map((id, idx) =>
      (idx === 0 || idx === nodeIds.length - 1) && id === depotId
        ? `Depot ${id}`
        : `${id}`
    )
    .join(" → ");
}

function pointToRectDistance(
  px: number,
  py: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number
): number {
  const dx = Math.max(x0 - px, 0, px - x1);
  const dy = Math.max(y0 - py, 0, py - y1);
  return Math.hypot(dx, dy);
}

function pointToSegmentDistance(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number
): number {
  const abx = bx - ax;
  const aby = by - ay;
  const lenSq = abx * abx + aby * aby;
  if (lenSq < 1e-6) return Math.hypot(px - ax, py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * abx + (py - ay) * aby) / lenSq));
  const projX = ax + t * abx;
  const projY = ay + t * aby;
  return Math.hypot(px - projX, py - projY);
}

const RADIAL_ANGLES = [
  -Math.PI / 4,
  (-3 * Math.PI) / 4,
  Math.PI / 4,
  (3 * Math.PI) / 4,
  -Math.PI / 2,
  Math.PI / 2,
  Math.PI,
  0,
];

function computeRadialNodeLabel(
  pt: { x: number; y: number },
  radius: number,
  incidentSegments: { a: { x: number; y: number }; b: { x: number; y: number } }[],
  otherPoints: { x: number; y: number }[],
  placedLabels: { x: number; y: number }[],
  plotMinX: number,
  plotMaxX: number,
  plotMinY: number,
  plotMaxY: number
): { x: number; y: number } {
  const offset = radius + 12;
  let best = { x: pt.x + offset, y: pt.y - offset };
  let bestScore = -Infinity;

  for (const angle of RADIAL_ANGLES) {
    const cx = pt.x + Math.cos(angle) * offset;
    const cy = pt.y + Math.sin(angle) * offset;
    const insidePlot =
      cx >= plotMinX && cx <= plotMaxX && cy >= plotMinY && cy <= plotMaxY;

    let minSegDist = Infinity;
    for (const seg of incidentSegments) {
      const d = pointToSegmentDistance(
        cx,
        cy,
        seg.a.x,
        seg.a.y,
        seg.b.x,
        seg.b.y
      );
      if (d < minSegDist) minSegDist = d;
    }

    let minNodeDist = Infinity;
    for (const other of otherPoints) {
      const d = Math.hypot(cx - other.x, cy - other.y);
      if (d < minNodeDist) minNodeDist = d;
    }

    let minLabelDist = Infinity;
    for (const lbl of placedLabels) {
      const d = Math.hypot(cx - lbl.x, cy - lbl.y);
      if (d < minLabelDist) minLabelDist = d;
    }

    const score =
      (insidePlot ? 1000 : 0) +
      Math.min(minSegDist, 24) * 4 +
      Math.min(minNodeDist, 24) * 2 +
      Math.min(minLabelDist, 24) * 2.5;

    if (score > bestScore) {
      bestScore = score;
      best = { x: cx, y: cy };
    }
  }

  return best;
}

function computeDepotLabelPlacement(
  depot: { x: number; y: number },
  otherPoints: { x: number; y: number }[],
  plotMinX: number,
  plotMaxX: number,
  plotMinY: number,
  plotMaxY: number
): LabelPlacement {
  const labelW = 66;
  const labelH = 14;
  const candidates: {
    x: number;
    y: number;
    textAnchor: "start" | "middle" | "end";
    rx0: number;
    ry0: number;
    rx1: number;
    ry1: number;
  }[] = [
    {
      x: depot.x,
      y: depot.y - 14,
      textAnchor: "middle",
      rx0: depot.x - labelW / 2,
      ry0: depot.y - 14 - labelH,
      rx1: depot.x + labelW / 2,
      ry1: depot.y - 12,
    },
    {
      x: depot.x,
      y: depot.y + 23,
      textAnchor: "middle",
      rx0: depot.x - labelW / 2,
      ry0: depot.y + 11,
      rx1: depot.x + labelW / 2,
      ry1: depot.y + 25,
    },
    {
      x: depot.x - 13,
      y: depot.y + 4,
      textAnchor: "end",
      rx0: depot.x - 13 - labelW,
      ry0: depot.y - 8,
      rx1: depot.x - 11,
      ry1: depot.y + 6,
    },
    {
      x: depot.x + 13,
      y: depot.y + 4,
      textAnchor: "start",
      rx0: depot.x + 11,
      ry0: depot.y - 8,
      rx1: depot.x + 13 + labelW,
      ry1: depot.y + 6,
    },
    {
      x: depot.x - 12,
      y: depot.y - 13,
      textAnchor: "end",
      rx0: depot.x - 12 - labelW,
      ry0: depot.y - 13 - labelH,
      rx1: depot.x - 10,
      ry1: depot.y - 11,
    },
    {
      x: depot.x + 12,
      y: depot.y - 13,
      textAnchor: "start",
      rx0: depot.x + 10,
      ry0: depot.y - 13 - labelH,
      rx1: depot.x + 12 + labelW,
      ry1: depot.y - 11,
    },
    {
      x: depot.x - 12,
      y: depot.y + 21,
      textAnchor: "end",
      rx0: depot.x - 12 - labelW,
      ry0: depot.y + 9,
      rx1: depot.x - 10,
      ry1: depot.y + 23,
    },
    {
      x: depot.x + 12,
      y: depot.y + 21,
      textAnchor: "start",
      rx0: depot.x + 10,
      ry0: depot.y + 9,
      rx1: depot.x + 12 + labelW,
      ry1: depot.y + 23,
    },
  ];

  let best = candidates[0];
  let bestScore = -Infinity;

  for (const cand of candidates) {
    const insidePlot =
      cand.rx0 >= plotMinX &&
      cand.rx1 <= plotMaxX &&
      cand.ry0 >= plotMinY &&
      cand.ry1 <= plotMaxY;

    let minDist = Infinity;
    for (const pt of otherPoints) {
      const dist = pointToRectDistance(
        pt.x,
        pt.y,
        cand.rx0,
        cand.ry0,
        cand.rx1,
        cand.ry1
      );
      if (dist < minDist) minDist = dist;
    }

    const score = (insidePlot ? 1000 : 0) + minDist;
    if (score > bestScore) {
      bestScore = score;
      best = cand;
    }
  }

  return { x: best.x, y: best.y, textAnchor: best.textAnchor };
}

export function LogisticsWorkspace({
  report,
  multiseedStats,
}: LogisticsWorkspaceProps) {
  const [instanceKey, setInstanceKey] = useState<CvrpInstanceKey>("A-n60-k9");
  const [solverKey, setSolverKey] = useState<CvrpSolverKey>("alns_mip");
  const [overlayKey, setOverlayKey] = useState<OverlayKey>("ortools");
  const [hoveredRouteIdx, setHoveredRouteIdx] = useState<number | null>(null);
  const [pinnedRouteIdx, setPinnedRouteIdx] = useState<number | null>(null);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const paramInstance = params.get("instance") as CvrpInstanceKey | null;
    if (paramInstance && INSTANCE_KEYS.includes(paramInstance)) {
      setInstanceKey(paramInstance);
    }
  }, []);

  const instance = report.instances[instanceKey];
  const isFixedFleet = !instance.name.toUpperCase().startsWith("X-");
  const activeRouteIdx = pinnedRouteIdx ?? hoveredRouteIdx;

  const bksRoutes = useMemo(() => buildBksRoutes(instance), [instance]);

  const activeSolution = useMemo(() => {
    if (solverKey === "bks") {
      return {
        label: "BKS Optimal",
        routes: bksRoutes,
        cost: instance.bks?.cost ?? null,
        gapPct: 0,
        timeMs: null as number | null,
        status: "OPTIMAL" as const,
        vehiclesUsed: bksRoutes.length,
        withinFleetLimit:
          !isFixedFleet || bksRoutes.length <= instance.num_vehicles,
      };
    }
    const res =
      solverKey === "alns_mip"
        ? instance.solvers.alns_mip ?? instance.solvers.ortools
        : instance.solvers[solverKey];
    const vehiclesUsed = Number(res.metrics.vehicles_used ?? res.routes.length);
    const withinFleetLimit =
      !isFixedFleet || vehiclesUsed <= instance.num_vehicles;
    return {
      label:
        solverKey === "alns_mip"
          ? "OptiGuard ALNS-MIP"
          : solverKey === "greedy"
            ? "Greedy"
            : solverKey === "local_search"
              ? "Local Search"
              : "OR-Tools",
      routes: res.routes,
      cost: res.objective_value,
      gapPct: res.gap_to_bks_pct ?? 0,
      timeMs: res.solve_time_ms,
      status: res.status,
      vehiclesUsed,
      withinFleetLimit,
    };
  }, [instance, solverKey, bksRoutes, isFixedFleet]);

  const overlaySolution = useMemo(() => {
    if (overlayKey === "none") return null;
    if (overlayKey === "ortools") {
      return {
        label: "OR-Tools",
        routes: instance.solvers.ortools.routes,
        cost: instance.solvers.ortools.objective_value,
      };
    }
    if (overlayKey === "greedy") {
      return {
        label: "Greedy",
        routes: instance.solvers.greedy.routes,
        cost: instance.solvers.greedy.objective_value,
      };
    }
    return {
      label: "BKS Optimal",
      routes: bksRoutes,
      cost: instance.bks?.cost ?? null,
    };
  }, [overlayKey, instance, bksRoutes]);

  const nodeMap = useMemo(
    () => new Map(instance.nodes.map((n) => [n.node_id, n])),
    [instance.nodes]
  );

  const bounds = useMemo(() => {
    const xs = instance.nodes.map((n) => n.x);
    const ys = instance.nodes.map((n) => n.y);
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    const minY = Math.min(...ys);
    const maxY = Math.max(...ys);
    const padX = Math.max(5, (maxX - minX) * 0.09);
    const padY = Math.max(5, (maxY - minY) * 0.09);
    return {
      minX: minX - padX,
      maxX: maxX + padX,
      minY: minY - padY,
      maxY: maxY + padY,
    };
  }, [instance.nodes]);

  const SVG_W = 800;
  const SVG_H = 560;
  const PAD = 40;

  const project = (x: number, y: number) => {
    const px =
      PAD +
      ((x - bounds.minX) / (bounds.maxX - bounds.minX || 1)) * (SVG_W - PAD * 2);
    const py =
      SVG_H -
      PAD -
      ((y - bounds.minY) / (bounds.maxY - bounds.minY || 1)) * (SVG_H - PAD * 2);
    return { x: px, y: py };
  };

  const buildPathData = (route: CvrpRouteDetail) => {
    const pts = route.node_ids
      .map((id) => nodeMap.get(id))
      .filter((n): n is NonNullable<typeof n> => Boolean(n))
      .map((n) => project(n.x, n.y));
    const d = pts
      .map((p, i) => `${i === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`)
      .join(" ");
    return { d, length: polylineLength(pts) };
  };

  const depotNode = nodeMap.get(instance.depot_id);
  const depotPoint = depotNode ? project(depotNode.x, depotNode.y) : null;

  const depotLabelPlacement = useMemo(() => {
    if (!depotPoint) return null;
    const customerPts = instance.nodes
      .filter((n) => n.node_id !== instance.depot_id)
      .map((n) => project(n.x, n.y));
    return computeDepotLabelPlacement(
      depotPoint,
      customerPts,
      PAD + 6,
      SVG_W - PAD - 6,
      PAD + 6,
      SVG_H - PAD - 6
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [instance, bounds]);

  const activeRouteDetail =
    activeRouteIdx !== null ? activeSolution.routes[activeRouteIdx] ?? null : null;

  const pinnedNodeLabels: PinnedNodeLabel[] = useMemo(() => {
    if (!activeRouteDetail) return [];
    const allPts = instance.nodes.map((n) => project(n.x, n.y));
    const placed: { x: number; y: number }[] = [];
    if (depotPoint) placed.push(depotPoint);
    if (depotLabelPlacement) {
      placed.push({ x: depotLabelPlacement.x, y: depotLabelPlacement.y });
    }

    const result: PinnedNodeLabel[] = [];
    const ids = activeRouteDetail.node_ids;
    for (let i = 0; i < ids.length; i += 1) {
      const nodeId = ids[i];
      if (nodeId === instance.depot_id) continue;
      const node = nodeMap.get(nodeId);
      if (!node) continue;
      const pt = project(node.x, node.y);
      const radius = Math.min(7.5, 3.3 + node.demand / 14);
      const incidentSegments: {
        a: { x: number; y: number };
        b: { x: number; y: number };
      }[] = [];
      if (i > 0) {
        const prevNode = nodeMap.get(ids[i - 1]);
        if (prevNode) incidentSegments.push({ a: project(prevNode.x, prevNode.y), b: pt });
      }
      if (i < ids.length - 1) {
        const nextNode = nodeMap.get(ids[i + 1]);
        if (nextNode) incidentSegments.push({ a: pt, b: project(nextNode.x, nextNode.y) });
      }

      const otherPts = allPts.filter(
        (p) => Math.hypot(p.x - pt.x, p.y - pt.y) > 0.5
      );
      const pos = computeRadialNodeLabel(
        pt,
        radius,
        incidentSegments,
        otherPts,
        placed,
        PAD + 14,
        SVG_W - PAD - 14,
        PAD + 12,
        SVG_H - PAD - 12
      );
      placed.push(pos);
      result.push({ nodeId, x: pos.x, y: pos.y });
    }
    return result;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeRouteDetail, instance, bounds, depotLabelPlacement]);

  const telemetryStatus = !activeSolution.withinFleetLimit
    ? "WARN"
    : instance.audit.status;

  const printVerdict =
    instance.audit.status === "FAIL"
      ? "BLOCKED"
      : telemetryStatus === "WARN"
        ? "WARN"
        : "PASS";

  function handleInstanceChange(next: CvrpInstanceKey) {
    setInstanceKey(next);
    setHoveredRouteIdx(null);
    setPinnedRouteIdx(null);
  }

  function handleSolverChange(next: CvrpSolverKey) {
    setSolverKey(next);
    setHoveredRouteIdx(null);
    setPinnedRouteIdx(null);
  }

  const solveTimeText =
    activeSolution.timeMs === null
      ? "REF"
      : `${formatNumber(activeSolution.timeMs, activeSolution.timeMs < 10 ? 2 : 1)} ms`;

  const gapToneClass =
    activeSolution.gapPct <= 0.005
      ? "text-forest"
      : activeSolution.gapPct <= 10
        ? "text-cobalt"
        : "text-ochre";

  return (
    <div className="space-y-8">
      {/* Formal A4 Print-Only Audit Header */}
      <div className="hidden print:block border-b-2 border-ink pb-4">
        <div className="flex items-start justify-between gap-4">
          <div>
            <div className="font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-graphite">
              OPTIGUARD PRE-SOLVE &amp; ROUTING AUDIT REPORT
            </div>
            <h2 className="mt-1 font-serif text-3xl font-normal text-ink">
              CVRPLIB {instance.name} ({activeSolution.label})
            </h2>
            <p className="mt-1 font-mono text-[11px] text-graphite">
              {instance.name.startsWith("X-")
                ? "Uchoa et al. (2017) Set X"
                : "Augerat et al. (1995) Set A"}{" "}
              · {instance.dimension - 1} customers · Capacity {instance.capacity} ·
              Snapshot {report.generated_at}
            </p>
          </div>
          <div
            className={`border-2 px-4 py-2 text-center font-mono ${
              printVerdict === "BLOCKED"
                ? "border-vermilion text-vermilion"
                : printVerdict === "WARN"
                  ? "border-ochre text-ochre"
                  : "border-forest text-forest"
            }`}
          >
            <div className="text-[9px] uppercase tracking-[0.14em]">
              GATE VERDICT
            </div>
            <div className="text-lg font-semibold tracking-[0.1em]">
              {printVerdict}
            </div>
          </div>
        </div>
      </div>

      {/* Editorial Header + Open Metric Band */}
      <header className="space-y-6 border-b border-ink/20 pb-8">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
          <div className="space-y-1.5 print:hidden">
            <div className="font-mono text-[10px] font-medium uppercase tracking-[0.14em] text-cobalt">
              CVRPLIB {instance.name.startsWith("X-") ? "UCHOA SET X" : "AUGERAT SET A"} · {instance.name}
            </div>
            <h1 className="font-serif text-4xl font-normal tracking-[-0.02em] text-ink sm:text-5xl">
              Logistics CVRP
            </h1>
          </div>

          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 font-mono text-xs tabular-nums text-graphite print:hidden">
            <span>{instance.dimension - 1} customers</span>
            <span aria-hidden="true" className="text-ink/25">
              ·
            </span>
            <span>cap {instance.capacity}</span>
            <span aria-hidden="true" className="text-ink/25">
              ·
            </span>
            <span>target {instance.num_vehicles} trucks</span>
            <span aria-hidden="true" className="text-ink/25">
              ·
            </span>
            <StatusBadge status={telemetryStatus} />
            <button
              type="button"
              onClick={() => window.print()}
              className="atlas-btn ml-1 px-3 py-1.5 font-mono text-[11px] font-medium text-ink"
            >
              Print / Export Audit PDF
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-y-6 border-t border-ink/15 pt-6 md:grid-cols-4 md:divide-x md:divide-ink/15">
          <div className="pr-4">
            <div className="font-mono text-[10px] font-medium uppercase tracking-[0.12em] text-graphite">
              Total Distance
            </div>
            <div className="mt-2 font-serif text-4xl font-normal leading-none tracking-[-0.02em] tabular-nums text-ink sm:text-5xl">
              {formatNumber(activeSolution.cost)}
            </div>
            <div className="mt-2 font-mono text-xs tabular-nums text-graphite">
              BKS {formatNumber(instance.bks?.cost)}
              {instance.held_karp_lb !== null &&
              instance.held_karp_lb !== undefined
                ? ` · HK LB ${formatNumber(instance.held_karp_lb)}`
                : ""}
            </div>
          </div>

          <div className="md:px-6">
            <div className="font-mono text-[10px] font-medium uppercase tracking-[0.12em] text-graphite">
              Gap to BKS
            </div>
            <div
              className={`mt-2 font-serif text-4xl font-normal leading-none tracking-[-0.02em] tabular-nums sm:text-5xl ${gapToneClass}`}
            >
              {formatGapPct(activeSolution.gapPct)}
            </div>
            <div className="mt-2 font-mono text-xs text-graphite">
              {activeSolution.gapPct <= 0.005
                ? "Matches published BKS"
                : "Above published BKS"}
            </div>
          </div>

          <div className="pr-4 md:px-6">
            <div className="font-mono text-[10px] font-medium uppercase tracking-[0.12em] text-graphite">
              Fleet Usage
            </div>
            {(() => {
              const fleetStatus = formatFleetUsageStatus(
                activeSolution.vehiclesUsed,
                instance.num_vehicles,
                isFixedFleet
              );
              return (
                <>
                  <div
                    className={`mt-2 font-serif text-4xl font-normal leading-none tracking-[-0.02em] tabular-nums sm:text-5xl ${
                      fleetStatus.withinTarget ? "text-ink" : "text-ochre"
                    }`}
                  >
                    {activeSolution.vehiclesUsed}/{instance.num_vehicles}
                  </div>
                  <div
                    className={`mt-2 font-mono text-xs ${
                      fleetStatus.withinTarget
                        ? "text-graphite"
                        : "font-semibold text-ochre"
                    }`}
                  >
                    {fleetStatus.label}
                  </div>
                </>
              );
            })()}
          </div>

          <div className="md:pl-6">
            <div className="font-mono text-[10px] font-medium uppercase tracking-[0.12em] text-graphite">
              Solve Time
            </div>
            <div className="mt-2 font-serif text-4xl font-normal leading-none tracking-[-0.02em] tabular-nums text-ink sm:text-5xl">
              {solveTimeText}
            </div>
            <div className="mt-2 font-mono text-xs text-graphite">
              {activeSolution.label}
            </div>
          </div>
        </div>
      </header>

      {/* Main 12-Col Layout: 8 cols SVG Atlas + 4 cols Controls & Truck Loads */}
      <div className="grid gap-8 lg:grid-cols-12">
        {/* Left 8 cols: 2D Route Atlas + Ordered Stop Sequence */}
        <section className="flex flex-col lg:col-span-8">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-ink/20 pb-2.5 font-mono text-xs">
            <div className="flex flex-wrap items-center gap-3">
              <span className="font-semibold text-ink">
                {activeSolution.label}
              </span>
              {overlaySolution && (
                <span className="text-graphite">
                  Overlay:{" "}
                  <strong className="font-medium text-ink">
                    {overlaySolution.label}
                  </strong>{" "}
                  ({formatNumber(overlaySolution.cost)})
                </span>
              )}
            </div>
            <div className="flex items-center gap-3 text-[11px] text-graphite">
              {pinnedRouteIdx !== null ? (
                <button
                  type="button"
                  onClick={() => setPinnedRouteIdx(null)}
                  className="font-medium text-cobalt hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cobalt"
                >
                  Clear truck selection
                </button>
              ) : (
                <span>Click a route or truck bar to inspect stops</span>
              )}
            </div>
          </div>

          <div className="atlas-canvas border-b border-ink/15 py-2">
            <svg
              viewBox={`0 0 ${SVG_W} ${SVG_H}`}
              role="img"
              aria-label={`2D vehicle routes for ${instance.name} solved with ${activeSolution.label}`}
              className="h-auto w-full select-none"
            >
              {/* Fine archival coordinate hairlines */}
              {Array.from({ length: 9 }, (_, i) => {
                const frac = i / 8;
                const x = PAD + frac * (SVG_W - PAD * 2);
                const y = PAD + frac * (SVG_H - PAD * 2);
                const isMajor = i % 2 === 0;
                const xVal = Math.round(
                  bounds.minX + frac * (bounds.maxX - bounds.minX)
                );
                const yVal = Math.round(
                  bounds.maxY - frac * (bounds.maxY - bounds.minY)
                );
                return (
                  <g key={i}>
                    <line
                      x1={x}
                      y1={PAD}
                      x2={x}
                      y2={SVG_H - PAD}
                      stroke="#151412"
                      strokeOpacity={isMajor ? 0.1 : 0.04}
                      strokeWidth={1}
                    />
                    <line
                      x1={PAD}
                      y1={y}
                      x2={SVG_W - PAD}
                      y2={y}
                      stroke="#151412"
                      strokeOpacity={isMajor ? 0.1 : 0.04}
                      strokeWidth={1}
                    />
                    {isMajor && (
                      <>
                        <text
                          x={x}
                          y={SVG_H - 15}
                          textAnchor="middle"
                          className="fill-graphite font-mono text-[10px]"
                        >
                          {xVal}
                        </text>
                        <text
                          x={16}
                          y={y + 3}
                          textAnchor="middle"
                          className="fill-graphite font-mono text-[10px]"
                        >
                          {yVal}
                        </text>
                      </>
                    )}
                  </g>
                );
              })}

              {/* Plot frame rule */}
              <rect
                x={PAD}
                y={PAD}
                width={SVG_W - PAD * 2}
                height={SVG_H - PAD * 2}
                fill="none"
                stroke="#151412"
                strokeOpacity={0.22}
                strokeWidth={1}
              />

              {/* Optional dashed comparison overlay */}
              {overlaySolution && (
                <g aria-label="Comparison overlay routes">
                  {overlaySolution.routes.map((route, idx) => {
                    const { d } = buildPathData(route);
                    return (
                      <path
                        key={`overlay-${overlayKey}-${idx}`}
                        d={d}
                        fill="none"
                        stroke="#5C5852"
                        strokeWidth={1.5}
                        strokeDasharray="5 4"
                        opacity={activeRouteIdx !== null ? 0.15 : 0.45}
                      />
                    );
                  })}
                </g>
              )}

              {/* Distinct colored routes per truck with stroke-dashoffset animation */}
              <g key={`${instanceKey}-${solverKey}`}>
                {activeSolution.routes.map((route, idx) => {
                  const { d, length } = buildPathData(route);
                  const color = ROUTE_COLORS[idx % ROUTE_COLORS.length];
                  const isFocused = activeRouteIdx === idx;
                  const isDimmed =
                    activeRouteIdx !== null && activeRouteIdx !== idx;

                  return (
                    <g key={`route-${route.vehicle_id}-${idx}`}>
                      <path
                        d={d}
                        fill="none"
                        stroke="transparent"
                        strokeWidth={14}
                        className="cursor-pointer"
                        onMouseEnter={() => setHoveredRouteIdx(idx)}
                        onMouseLeave={() => setHoveredRouteIdx(null)}
                        onClick={() =>
                          setPinnedRouteIdx((prev) =>
                            prev === idx ? null : idx
                          )
                        }
                      />
                      <path
                        d={d}
                        fill="none"
                        stroke={color}
                        strokeWidth={isFocused ? 3.2 : 2.1}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        opacity={isDimmed ? 0.14 : 0.94}
                        className="cvrp-route-path pointer-events-none"
                        style={
                          {
                            "--path-length": `${length}`,
                            "--route-delay": `${idx * 35}ms`,
                          } as React.CSSProperties
                        }
                      />
                    </g>
                  );
                })}
              </g>

              {/* Customer Nodes */}
              {instance.nodes
                .filter((n) => n.node_id !== instance.depot_id)
                .map((node) => {
                  const pt = project(node.x, node.y);
                  const routeIdx = activeSolution.routes.findIndex((r) =>
                    r.node_ids.includes(node.node_id)
                  );
                  const isInFocused =
                    activeRouteIdx === null || routeIdx === activeRouteIdx;
                  const color =
                    routeIdx >= 0
                      ? ROUTE_COLORS[routeIdx % ROUTE_COLORS.length]
                      : "#5C5852";
                  const radius = Math.min(7.5, 3.3 + node.demand / 14);
                  const showNodeLabel =
                    activeRouteIdx !== null && routeIdx === activeRouteIdx;

                  return (
                    <g
                      key={node.node_id}
                      opacity={isInFocused ? 1 : 0.16}
                      className="cursor-pointer"
                      onMouseEnter={() => {
                        if (routeIdx >= 0) setHoveredRouteIdx(routeIdx);
                      }}
                      onMouseLeave={() => setHoveredRouteIdx(null)}
                      onClick={() => {
                        if (routeIdx >= 0) {
                          setPinnedRouteIdx((prev) =>
                            prev === routeIdx ? null : routeIdx
                          );
                        }
                      }}
                    >
                      <circle
                        cx={pt.x}
                        cy={pt.y}
                        r={radius}
                        fill="#FFFFFF"
                        stroke={color}
                        strokeWidth={showNodeLabel ? 2.2 : 1.75}
                      />
                      <title>
                        {`Node #${node.node_id} | Demand: ${node.demand} | Coords: (${node.x}, ${node.y})`}
                      </title>
                    </g>
                  );
                })}

              {/* Depot Marker with collision-free label placement */}
              {depotPoint && depotLabelPlacement && (
                <g aria-label={`Depot ${instance.depot_id} location`}>
                  <rect
                    x={depotPoint.x - 7}
                    y={depotPoint.y - 7}
                    width={14}
                    height={14}
                    fill="#151412"
                    stroke="#FFFFFF"
                    strokeWidth={1.5}
                  />
                  <rect
                    x={depotPoint.x - 2.5}
                    y={depotPoint.y - 2.5}
                    width={5}
                    height={5}
                    fill="#F6F3EC"
                  />
                  <text
                    x={depotLabelPlacement.x}
                    y={depotLabelPlacement.y}
                    textAnchor={depotLabelPlacement.textAnchor}
                    stroke="#F6F3EC"
                    strokeWidth={5}
                    strokeLinejoin="round"
                    paintOrder="stroke"
                    className="fill-ink font-mono text-[11px] font-semibold tracking-[0.04em]"
                  >
                    DEPOT {instance.depot_id}
                  </text>
                </g>
              )}

              {/* Top Layer: Collision-free radial pinned node labels with #F6F3EC halo */}
              {pinnedNodeLabels.length > 0 && (
                <g
                  aria-label="Focused route node labels"
                  className="pointer-events-none"
                >
                  {pinnedNodeLabels.map((lbl) => (
                    <text
                      key={`pinned-lbl-${lbl.nodeId}`}
                      x={lbl.x}
                      y={lbl.y}
                      textAnchor="middle"
                      dominantBaseline="central"
                      stroke="#F6F3EC"
                      strokeWidth={5.5}
                      strokeLinejoin="round"
                      paintOrder="stroke"
                      className="fill-ink font-mono text-[10px] font-semibold"
                    >
                      {lbl.nodeId}
                    </text>
                  ))}
                </g>
              )}
            </svg>
          </div>

          {/* Isolated Truck Stop Sequence Readout */}
          <div className="border-b border-ink/15 py-4 font-mono text-xs tabular-nums">
            {activeRouteDetail ? (
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5">
                    <span
                      className="inline-block h-2.5 w-2.5 rounded-full"
                      style={{
                        backgroundColor:
                          ROUTE_COLORS[
                            (activeRouteIdx ?? 0) % ROUTE_COLORS.length
                          ],
                      }}
                      aria-hidden="true"
                    />
                    <span className="font-semibold text-ink">
                      Truck #{activeRouteDetail.vehicle_id}
                    </span>
                    <span className="text-graphite">
                      ({formatStopCount(activeRouteDetail.node_ids.length - 2)})
                    </span>
                    {pinnedRouteIdx === activeRouteIdx && (
                      <span className="font-semibold uppercase tracking-[0.08em] text-cobalt">
                        · PINNED
                      </span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-5 text-graphite">
                    <span>
                      Load:{" "}
                      <strong className="font-semibold text-ink">
                        {activeRouteDetail.load} / {instance.capacity}
                      </strong>{" "}
                      (
                      {Math.round(
                        (100 * activeRouteDetail.load) / instance.capacity
                      )}
                      %)
                    </span>
                    <span>
                      Distance:{" "}
                      <strong className="font-semibold text-ink">
                        {formatNumber(activeRouteDetail.distance)}
                      </strong>
                    </span>
                  </div>
                </div>
                <div className="border-l-2 border-cobalt pl-3 text-[11px] leading-relaxed text-ink">
                  <span className="mr-2 font-semibold uppercase tracking-[0.08em] text-graphite">
                    Stop Sequence:
                  </span>
                  <span>
                    {formatStopSequence(
                      activeRouteDetail.node_ids,
                      instance.depot_id
                    )}
                  </span>
                </div>
              </div>
            ) : (
              <p className="text-graphite print:hidden">
                Click any colored route on the map or a truck row on the right
                to inspect its ordered stop sequence.
              </p>
            )}
          </div>
        </section>

        {/* Right 4 cols: Editorial Controls + Truck Load Distribution */}
        <aside className="flex flex-col gap-6 lg:col-span-4 lg:border-l lg:border-ink/15 lg:pl-6 print:border-l-0 print:pl-0">
          <section
            aria-label="Solver controls"
            className="space-y-5 border-b border-ink/15 pb-6 print:hidden"
          >
            <div className="space-y-3">
              <div className="font-mono text-[10px] font-medium uppercase tracking-[0.12em] text-graphite">
                Instance
              </div>

              <div className="space-y-1.5">
                <div className="font-mono text-[10px] uppercase tracking-[0.08em] text-graphite">
                  Augerat Set A (Fixed Fleet)
                </div>
                <div
                  className="grid grid-cols-3 gap-1.5"
                  role="group"
                  aria-label="CVRPLIB Augerat Set A instances"
                >
                  {SET_A_KEYS.map((key) => {
                    const active = key === instanceKey;
                    return (
                      <button
                        key={key}
                        type="button"
                        onClick={() => handleInstanceChange(key)}
                        className="atlas-btn px-2 py-2 font-mono text-xs font-medium"
                        data-active={active ? "true" : "false"}
                        aria-pressed={active}
                      >
                        {key}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="font-mono text-[10px] uppercase tracking-[0.08em] text-graphite">
                  Uchoa Set X (Large Scale)
                </div>
                <div
                  className="grid grid-cols-2 gap-1.5"
                  role="group"
                  aria-label="CVRPLIB Uchoa Set X instances"
                >
                  {SET_X_KEYS.map((key) => {
                    const active = key === instanceKey;
                    return (
                      <button
                        key={key}
                        type="button"
                        onClick={() => handleInstanceChange(key)}
                        className="atlas-btn px-2 py-2 font-mono text-xs font-medium"
                        data-active={active ? "true" : "false"}
                        aria-pressed={active}
                      >
                        {key}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            <div className="space-y-2">
              <div className="font-mono text-[10px] font-medium uppercase tracking-[0.12em] text-graphite">
                Active Solver
              </div>
              <div
                className="grid grid-cols-2 gap-1.5"
                role="group"
                aria-label="CVRP solver"
              >
                {SOLVER_OPTIONS.map((opt) => {
                  const active = opt.key === solverKey;
                  const activeMode =
                    active && opt.key === "ortools"
                      ? "cobalt"
                      : active
                        ? "true"
                        : "false";
                  return (
                    <button
                      key={opt.key}
                      type="button"
                      onClick={() => handleSolverChange(opt.key)}
                      className="atlas-btn px-2.5 py-2 font-mono text-xs font-medium"
                      data-active={activeMode}
                      aria-pressed={active}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-2">
              <div className="font-mono text-[10px] font-medium uppercase tracking-[0.12em] text-graphite">
                Compare Overlay
              </div>
              <div
                className="grid grid-cols-2 gap-1.5"
                role="group"
                aria-label="Compare overlay"
              >
                {(
                  ["none", "ortools", "bks", "greedy"] as OverlayKey[]
                ).map((key) => {
                  const active = key === overlayKey;
                  const label =
                    key === "none"
                      ? "Off"
                      : key === "ortools"
                        ? "OR-Tools"
                        : key === "greedy"
                          ? "Greedy"
                          : "BKS";
                  return (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setOverlayKey(key)}
                      className="atlas-btn px-2 py-2 font-mono text-xs font-medium"
                      data-active={active ? "true" : "false"}
                      aria-pressed={active}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
            </div>

            {overlaySolution &&
              overlaySolution.cost !== null &&
              activeSolution.cost !== null && (
                <div className="border-t border-ink/15 pt-3 font-mono text-xs tabular-nums">
                  <span className="text-graphite">
                    Delta vs {overlaySolution.label}:{" "}
                  </span>
                  <strong
                    className={
                      activeSolution.cost <= overlaySolution.cost
                        ? "text-forest"
                        : "text-vermilion"
                    }
                  >
                    {activeSolution.cost - overlaySolution.cost > 0 ? "+" : ""}
                    {formatNumber(activeSolution.cost - overlaySolution.cost)}{" "}
                    dist
                  </strong>
                </div>
              )}
          </section>

          {/* Truck Load Distribution */}
          <section aria-label="Truck load distribution" className="flex-1 space-y-3">
            <div className="flex items-baseline justify-between border-b border-ink/20 pb-2">
              <h2 className="font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-ink">
                Truck Loads ({activeSolution.routes.length})
              </h2>
              <span className="font-mono text-[11px] tabular-nums text-graphite">
                Cap {instance.capacity}
              </span>
            </div>

            <div className="max-h-[480px] divide-y divide-ink/15 overflow-y-auto border-b border-ink/15 pr-1 print:max-h-none print:overflow-visible">
              {activeSolution.routes.map((route, idx) => {
                const pct = Math.min(100, (100 * route.load) / instance.capacity);
                const color = ROUTE_COLORS[idx % ROUTE_COLORS.length];
                const isSelected = activeRouteIdx === idx;
                const isPinned = pinnedRouteIdx === idx;
                const stopCount = route.node_ids.length - 2;
                return (
                  <button
                    key={`bar-${route.vehicle_id}-${idx}`}
                    type="button"
                    onMouseEnter={() => setHoveredRouteIdx(idx)}
                    onMouseLeave={() => setHoveredRouteIdx(null)}
                    onClick={() =>
                      setPinnedRouteIdx((prev) => (prev === idx ? null : idx))
                    }
                    aria-pressed={isPinned}
                    className={`block w-full py-2.5 text-left transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cobalt ${
                      isSelected
                        ? "border-l-2 border-l-cobalt bg-ink/[0.03] pl-2.5 pr-1"
                        : "px-1 hover:bg-ink/[0.025]"
                    }`}
                  >
                    <div className="mb-1.5 flex items-center justify-between font-mono text-[11px] tabular-nums">
                      <span className="inline-flex items-center gap-2 font-semibold text-ink">
                        <span
                          className="h-2.5 w-2.5 rounded-full"
                          style={{ backgroundColor: color }}
                          aria-hidden="true"
                        />
                        T{route.vehicle_id}
                        <span className="font-normal text-graphite">
                          ({formatStopCount(stopCount)})
                        </span>
                      </span>
                      <span className="text-ink">
                        {route.load}/{instance.capacity}
                        <span className="ml-2 text-graphite">
                          d={formatNumber(route.distance)}
                        </span>
                      </span>
                    </div>
                    <div className="h-1 w-full bg-ink/10">
                      <div
                        className="atlas-bar h-full"
                        style={{
                          width: `${pct}%`,
                          backgroundColor: color,
                        }}
                      />
                    </div>
                  </button>
                );
              })}
            </div>
          </section>
        </aside>
      </div>

      {/* Tufte-style Anytime Convergence Profile */}
      {instance.convergence_profile && (
        <AnytimeConvergenceChart profile={instance.convergence_profile} />
      )}

      {/* 30-Seed Experimental Summary Table (multiseed_stats.json) */}
      {multiseedStats && (
        <section
          aria-label="30-seed offline CVRP experimental summary"
          className="space-y-5 border-t border-ink/80 pt-6"
        >
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div className="space-y-1">
              <div className="font-mono text-[10px] font-medium uppercase tracking-[0.14em] text-cobalt">
                OFFLINE ALNS-MIP STABILITY EXPERIMENT · {multiseedStats.solver_parameters.num_seeds} SEEDS ({multiseedStats.solver_parameters.rng_algorithm})
              </div>
              <h2 className="font-serif text-[26px] font-normal text-ink sm:text-3xl">
                30-Seed ALNS-MIP Stability Summary
              </h2>
              <p className="max-w-[76ch] text-xs leading-relaxed text-graphite">
                Separate offline stability experiment for{" "}
                <code className="font-mono text-[11px] text-ink">
                  OPTIGUARD_ALNS_MIP
                </code>{" "}
                only across {multiseedStats.solver_parameters.num_seeds}{" "}
                deterministic {multiseedStats.solver_parameters.rng_algorithm}{" "}
                seeds under a{" "}
                {formatNumber(multiseedStats.solver_parameters.time_limit_ms)}{" "}
                ms budget (
                <code className="font-mono text-[11px] text-ink">
                  stop_on_bks=False
                </code>
                ; {formatGapPct(multiseedStats.aggregate.mean_gap_to_bks_pct)}{" "}
                mean gap to BKS). This measures ALNS-MIP seed variance
                independently of the 1-seed CI snapshot (1,400 ms ALNS-MIP cap
                vs 3,000 ms OR-Tools cap, 0.93% vs 4.62% mean gap) and is not
                an equal-budget multi-seed statistical comparison against
                OR-Tools.
              </p>
            </div>
            <div className="font-mono text-xs tabular-nums text-graphite">
              <span>
                Aggregate ({multiseedStats.aggregate.feasible_runs}/
                {multiseedStats.aggregate.total_runs} feasible):{" "}
              </span>
              <strong className="font-semibold text-forest">
                {formatGapPct(multiseedStats.aggregate.mean_gap_to_bks_pct)} mean gap
              </strong>
              <span>
                {" "}
                · {formatNumber(multiseedStats.aggregate.mean_runtime_ms, 1)} ms avg
              </span>
            </div>
          </div>

          <div
            tabIndex={0}
            role="region"
            aria-labelledby="multiseed-summary-caption"
            className="atlas-table-region"
          >
            <table className="w-full border-collapse text-left font-mono text-xs tabular-nums">
              <caption id="multiseed-summary-caption" className="sr-only">
                30-seed OPTIGUARD_ALNS_MIP experimental statistics across 5
                CVRPLIB instances showing mean cost, sample standard deviation,
                best cost, worst cost, mean gap to BKS, and mean runtime
              </caption>
              <thead>
                <tr className="border-b border-ink/15 text-[10px] font-medium uppercase tracking-[0.12em] text-graphite">
                  <th scope="col" className="py-2.5 pr-4 font-medium">
                    Instance
                  </th>
                  <th scope="col" className="px-3 py-2.5 text-right font-medium">
                    BKS / LB
                  </th>
                  <th scope="col" className="px-3 py-2.5 text-right font-medium">
                    Mean Cost
                  </th>
                  <th scope="col" className="px-3 py-2.5 text-right font-medium">
                    Std (ddof=1)
                  </th>
                  <th scope="col" className="px-3 py-2.5 text-right font-medium">
                    Best (Gap)
                  </th>
                  <th scope="col" className="px-3 py-2.5 text-right font-medium">
                    Worst (Gap)
                  </th>
                  <th scope="col" className="px-3 py-2.5 text-right font-medium">
                    Mean Gap
                  </th>
                  <th scope="col" className="py-2.5 pl-3 text-right font-medium">
                    Mean Runtime
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-ink/15">
                {multiseedStats.instances.map((row) => {
                  const isCurrent = row.instance === instanceKey;
                  return (
                    <tr
                      key={row.instance}
                      className={
                        isCurrent
                          ? "bg-ink/[0.035]"
                          : "transition-colors hover:bg-ink/[0.02]"
                      }
                    >
                      <th
                        scope="row"
                        className="whitespace-nowrap py-2.5 pr-4 font-semibold text-ink"
                      >
                        <button
                          type="button"
                          onClick={() =>
                            handleInstanceChange(row.instance as CvrpInstanceKey)
                          }
                          className="text-left hover:text-cobalt hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cobalt"
                        >
                          {row.instance}
                        </button>
                        <span className="ml-2 text-[10px] font-normal text-graphite">
                          {row.fixed_fleet ? "fixed k" : "free k"}
                        </span>
                      </th>
                      <td className="whitespace-nowrap px-3 py-2.5 text-right text-graphite">
                        <span className="text-ink">
                          {formatNumber(row.bks_cost)}
                        </span>{" "}
                        / {formatNumber(row.lower_bound)}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-right font-semibold text-ink">
                        {formatNumber(row.mean_cost, 2)}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-right text-graphite">
                        {formatNumber(row.std_cost, 2)}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-right text-forest">
                        {formatNumber(row.best_cost)}{" "}
                        <span className="text-[10px]">
                          ({formatGapPct(row.best_gap_to_bks_pct)})
                        </span>
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-right text-graphite">
                        {formatNumber(row.worst_cost)}{" "}
                        <span className="text-[10px]">
                          ({formatGapPct(row.worst_gap_to_bks_pct)})
                        </span>
                      </td>
                      <td
                        className={`whitespace-nowrap px-3 py-2.5 text-right font-semibold ${
                          (row.mean_gap_to_bks_pct ?? 99) <= 0.5
                            ? "text-forest"
                            : "text-cobalt"
                        }`}
                      >
                        {formatGapPct(row.mean_gap_to_bks_pct)}
                      </td>
                      <td className="whitespace-nowrap py-2.5 pl-3 text-right text-graphite">
                        {formatNumber(row.mean_runtime_ms, 1)} ms{" "}
                        <span className="text-[10px]">
                          (±{formatNumber(row.std_runtime_ms, 1)})
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Hardware & Solver Experimental Conditions */}
          <div className="grid grid-cols-1 gap-4 border-t border-ink/15 pt-4 font-mono text-[11px] tabular-nums text-graphite md:grid-cols-3 md:divide-x md:divide-ink/15">
            <div className="space-y-1 md:pr-4">
              <div className="text-[10px] font-semibold uppercase tracking-[0.1em] text-ink">
                Hardware Conditions
              </div>
              <div>{multiseedStats.hardware.cpu_model}</div>
              <div>
                {multiseedStats.hardware.logical_cores} logical cores ·{" "}
                {multiseedStats.hardware.memory_gb} GB RAM ·{" "}
                {multiseedStats.hardware.system} {multiseedStats.hardware.machine}
              </div>
            </div>

            <div className="space-y-1 md:px-4">
              <div className="text-[10px] font-semibold uppercase tracking-[0.1em] text-ink">
                Solver Conditions
              </div>
              <div>
                {multiseedStats.solver_parameters.method} ·{" "}
                {formatNumber(multiseedStats.solver_parameters.time_limit_ms)} ms
                budget ({multiseedStats.solver_parameters.mip_reserve_ms} ms{" "}
                {multiseedStats.solver_parameters.set_partitioning_backend} MIP
                reserve)
              </div>
              <div>
                stop_on_bks={String(multiseedStats.solver_parameters.stop_on_bks)}{" "}
                · pool cap{" "}
                {multiseedStats.solver_parameters.set_partitioning_pool_cap} ·
                sequential single-process
              </div>
            </div>

            <div className="space-y-1 md:pl-4">
              <div className="text-[10px] font-semibold uppercase tracking-[0.1em] text-ink">
                Runtime Environment
              </div>
              <div>
                OptiGuard v{multiseedStats.environment.optiguard_version} ·
                Python {multiseedStats.environment.python_version} · OR-Tools{" "}
                {multiseedStats.environment.ortools_version}
              </div>
              <div>
                Seeds 1 to {multiseedStats.solver_parameters.num_seeds} ·{" "}
                {multiseedStats.protocol.std_definition}
              </div>
            </div>
          </div>
        </section>
      )}

      {/* Print-Only Pre-Solve Audit Summary */}
      <section className="hidden print:block border-t border-ink pt-4 font-mono text-[11px]">
        <div className="font-semibold uppercase tracking-[0.12em] text-ink">
          Pre-Solve Data Gate Summary
        </div>
        <div className="mt-2 grid grid-cols-4 gap-4 tabular-nums">
          <div>
            <span className="text-graphite">Status: </span>
            <strong className="text-ink">{instance.audit.status}</strong>
          </div>
          <div>
            <span className="text-graphite">Errors / Warnings: </span>
            <strong className="text-ink">
              {instance.audit.error_count} / {instance.audit.warning_count}
            </strong>
          </div>
          <div>
            <span className="text-graphite">Total Demand: </span>
            <strong className="text-ink">
              {formatNumber(Number(instance.audit.summary.total_demand ?? 0))}
            </strong>
          </div>
          <div>
            <span className="text-graphite">Source: </span>
            <strong className="text-ink">CVRPLIB (PUC-Rio)</strong>
          </div>
        </div>
      </section>
    </div>
  );
}
