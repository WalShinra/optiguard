"use client";

import { useEffect, useMemo, useState } from "react";
import type {
  CvrpInstanceKey,
  CvrpReportData,
  CvrpRouteDetail,
} from "@/lib/types";
import {
  buildBksRoutes,
  formatGapPct,
  formatNumber,
  formatStopCount,
} from "@/lib/metrics";
import { StatusBadge } from "./StatusBadge";

type CvrpSolverKey = "greedy" | "local_search" | "ortools" | "bks";
type OverlayKey = "none" | "greedy" | "bks";

const INSTANCE_KEYS: CvrpInstanceKey[] = ["A-n32-k5", "A-n45-k6", "A-n60-k9"];

const SOLVER_OPTIONS: { key: CvrpSolverKey; label: string }[] = [
  { key: "greedy", label: "Greedy" },
  { key: "local_search", label: "Local Search" },
  { key: "ortools", label: "OR-Tools" },
  { key: "bks", label: "BKS" },
];

// High-contrast Swiss route palette on pure white canvas
const ROUTE_COLORS = [
  "#0052CC",
  "#0F1115",
  "#15803D",
  "#B45309",
  "#B91C1C",
  "#0369A1",
  "#475569",
  "#0F766E",
  "#7C2D12",
];

interface LogisticsWorkspaceProps {
  report: CvrpReportData;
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
    .map((id, idx) => (idx === 0 && id === depotId ? `Depot ${id}` : `${id}`))
    .join(" -> ");
}

export function LogisticsWorkspace({ report }: LogisticsWorkspaceProps) {
  const [instanceKey, setInstanceKey] = useState<CvrpInstanceKey>("A-n32-k5");
  const [solverKey, setSolverKey] = useState<CvrpSolverKey>("ortools");
  const [overlayKey, setOverlayKey] = useState<OverlayKey>("none");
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
        withinFleetLimit: bksRoutes.length <= instance.num_vehicles,
      };
    }
    const res = instance.solvers[solverKey];
    const vehiclesUsed = Number(res.metrics.vehicles_used ?? res.routes.length);
    const withinFleetLimit = Boolean(
      res.metrics.within_fleet_limit ?? vehiclesUsed <= instance.num_vehicles
    );
    return {
      label:
        solverKey === "greedy"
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
  }, [instance, solverKey, bksRoutes]);

  const overlaySolution = useMemo(() => {
    if (overlayKey === "none") return null;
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
    const padX = Math.max(4, (maxX - minX) * 0.08);
    const padY = Math.max(4, (maxY - minY) * 0.08);
    return {
      minX: minX - padX,
      maxX: maxX + padX,
      minY: minY - padY,
      maxY: maxY + padY,
    };
  }, [instance.nodes]);

  const SVG_W = 800;
  const SVG_H = 560;
  const PAD = 38;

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

  const activeRouteDetail =
    activeRouteIdx !== null ? activeSolution.routes[activeRouteIdx] ?? null : null;

  const telemetryStatus = !activeSolution.withinFleetLimit
    ? "WARN"
    : instance.audit.status;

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

  return (
    <div className="space-y-5">
      {/* Compact Header + Open Typographic Strip */}
      <header className="space-y-4 border-b-2 border-rule-heavy pb-4">
        <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-2">
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <h1 className="font-serif text-3xl font-medium tracking-tight text-ink">
              Logistics CVRP
            </h1>
            <span className="font-mono text-xs text-slate">
              CVRPLIB Augerat Set A / {instance.name}
            </span>
          </div>
          <div className="flex items-center gap-3 font-mono text-xs text-slate tabular-nums">
            <span>{instance.dimension - 1} customers</span>
            <span aria-hidden="true">/</span>
            <span>cap {instance.capacity}</span>
            <span aria-hidden="true">/</span>
            <span>target {instance.num_vehicles} trucks</span>
            <StatusBadge status={telemetryStatus} />
          </div>
        </div>

        <div className="grid grid-cols-2 gap-y-3 border-t border-rule pt-4 md:grid-cols-4 md:divide-x md:divide-rule">
          <div className="pr-4">
            <div className="font-mono text-[10px] font-medium uppercase tracking-[0.1em] text-slate">
              Total Distance
            </div>
            <div className="mt-1 font-mono text-4xl font-semibold leading-none tracking-tight tabular-nums text-ink">
              {formatNumber(activeSolution.cost)}
            </div>
            <div className="mt-1.5 font-mono text-xs text-slate tabular-nums">
              BKS {formatNumber(instance.bks?.cost)}
            </div>
          </div>

          <div className="md:px-6">
            <div className="font-mono text-[10px] font-medium uppercase tracking-[0.1em] text-slate">
              Gap to BKS
            </div>
            <div
              className={`mt-1 font-mono text-4xl font-semibold leading-none tracking-tight tabular-nums ${
                activeSolution.gapPct === 0 ? "text-pass" : "text-ink"
              }`}
            >
              {formatGapPct(activeSolution.gapPct)}
            </div>
            <div className="mt-1.5 font-mono text-xs text-slate">
              {activeSolution.gapPct === 0 ? "Matches published BKS" : "Above BKS"}
            </div>
          </div>

          <div className="pr-4 md:px-6">
            <div className="font-mono text-[10px] font-medium uppercase tracking-[0.1em] text-slate">
              Fleet Usage
            </div>
            <div
              className={`mt-1 font-mono text-4xl font-semibold leading-none tracking-tight tabular-nums ${
                activeSolution.withinFleetLimit ? "text-ink" : "text-warn"
              }`}
            >
              {activeSolution.vehiclesUsed}/{instance.num_vehicles}
            </div>
            <div
              className={`mt-1.5 font-mono text-xs ${
                activeSolution.withinFleetLimit ? "text-slate" : "font-semibold text-warn"
              }`}
            >
              {activeSolution.withinFleetLimit
                ? "Within target fleet"
                : "Exceeds target fleet"}
            </div>
          </div>

          <div className="md:pl-6">
            <div className="font-mono text-[10px] font-medium uppercase tracking-[0.1em] text-slate">
              Solve Time
            </div>
            <div className="mt-1 font-mono text-4xl font-semibold leading-none tracking-tight tabular-nums text-ink">
              {solveTimeText}
            </div>
            <div className="mt-1.5 font-mono text-xs text-slate">
              {activeSolution.label}
            </div>
          </div>
        </div>
      </header>

      {/* Canvas-First Asymmetric Split: 2/3 SVG Graph + 1/3 Controls & Truck Loads */}
      <div className="grid gap-6 lg:grid-cols-12">
        {/* Left 2/3: Large Route Canvas + Isolated Stop Sequence */}
        <section className="flex flex-col lg:col-span-8">
          <div className="flex flex-wrap items-center justify-between gap-2 border-y border-rule py-2 font-mono text-xs">
            <div className="flex items-center gap-3">
              <span className="font-semibold text-ink">{activeSolution.label}</span>
              {overlaySolution && (
                <span className="text-slate">
                  Overlay: <strong className="text-ink">{overlaySolution.label}</strong> (
                  {formatNumber(overlaySolution.cost)})
                </span>
              )}
            </div>
            <div className="flex items-center gap-3 text-[11px] text-slate">
              {pinnedRouteIdx !== null ? (
                <button
                  type="button"
                  onClick={() => setPinnedRouteIdx(null)}
                  className="font-semibold text-accent hover:underline"
                >
                  Clear truck isolation
                </button>
              ) : (
                <span>Click a route or truck bar to isolate stops</span>
              )}
            </div>
          </div>

          <div className="lab-graph-paper border-b border-rule p-2 sm:p-3">
            <svg
              viewBox={`0 0 ${SVG_W} ${SVG_H}`}
              role="img"
              aria-label={`2D vehicle routes for ${instance.name} solved with ${activeSolution.label}`}
              className="h-auto w-full select-none"
            >
              {/* Fine engineering gridlines */}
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
                      stroke={isMajor ? "#E2E8F0" : "#F1F5F9"}
                      strokeWidth={1}
                    />
                    <line
                      x1={PAD}
                      y1={y}
                      x2={SVG_W - PAD}
                      y2={y}
                      stroke={isMajor ? "#E2E8F0" : "#F1F5F9"}
                      strokeWidth={1}
                    />
                    {isMajor && (
                      <>
                        <text
                          x={x}
                          y={SVG_H - 14}
                          textAnchor="middle"
                          className="fill-slate font-mono text-[10px]"
                        >
                          {xVal}
                        </text>
                        <text
                          x={14}
                          y={y + 3}
                          textAnchor="middle"
                          className="fill-slate font-mono text-[10px]"
                        >
                          {yVal}
                        </text>
                      </>
                    )}
                  </g>
                );
              })}

              <rect
                x={PAD}
                y={PAD}
                width={SVG_W - PAD * 2}
                height={SVG_H - PAD * 2}
                fill="none"
                stroke="#CBD5E1"
                strokeWidth={1}
              />

              {/* Dashed Comparison Overlay */}
              {overlaySolution && (
                <g aria-label="Comparison overlay routes">
                  {overlaySolution.routes.map((route, idx) => {
                    const { d } = buildPathData(route);
                    return (
                      <path
                        key={`overlay-${overlayKey}-${idx}`}
                        d={d}
                        fill="none"
                        stroke="#94A3B8"
                        strokeWidth={1.6}
                        strokeDasharray="5 4"
                        opacity={activeRouteIdx !== null ? 0.2 : 0.7}
                      />
                    );
                  })}
                </g>
              )}

              {/* Active Solution Routes with stroke-dashoffset redraw on solver change */}
              <g key={`${instanceKey}-${solverKey}`}>
                {activeSolution.routes.map((route, idx) => {
                  const { d, length } = buildPathData(route);
                  const color = ROUTE_COLORS[idx % ROUTE_COLORS.length];
                  const isFocused = activeRouteIdx === idx;
                  const isDimmed = activeRouteIdx !== null && activeRouteIdx !== idx;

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
                          setPinnedRouteIdx((prev) => (prev === idx ? null : idx))
                        }
                      />
                      <path
                        d={d}
                        fill="none"
                        stroke={color}
                        strokeWidth={isFocused ? 3.2 : 2}
                        strokeLinecap="square"
                        strokeLinejoin="miter"
                        opacity={isDimmed ? 0.14 : 0.96}
                        className="cvrp-route-path pointer-events-none"
                        style={
                          {
                            "--path-length": `${length}`,
                            "--route-delay": `${idx * 30}ms`,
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
                      : "#475569";
                  const radius = Math.min(7.5, 3.2 + node.demand / 14);
                  const showNodeLabel = activeRouteIdx !== null && routeIdx === activeRouteIdx;

                  return (
                    <g
                      key={node.node_id}
                      opacity={isInFocused ? 1 : 0.18}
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
                      {showNodeLabel && (
                        <text
                          x={pt.x + radius + 4}
                          y={pt.y + 3}
                          stroke="#FFFFFF"
                          strokeWidth={3}
                          paintOrder="stroke"
                          className="fill-ink font-mono text-[10px] font-semibold"
                        >
                          {node.node_id}
                        </text>
                      )}
                      <title>
                        Node #{node.node_id} | Demand: {node.demand} | Coords: ({node.x},{" "}
                        {node.y})
                      </title>
                    </g>
                  );
                })}

              {/* Depot Marker */}
              {depotPoint && (
                <g aria-label="Depot location">
                  <rect
                    x={depotPoint.x - 7}
                    y={depotPoint.y - 7}
                    width={14}
                    height={14}
                    fill="#0F1115"
                    stroke="#0F1115"
                    strokeWidth={1.5}
                  />
                  <rect
                    x={depotPoint.x - 3}
                    y={depotPoint.y - 3}
                    width={6}
                    height={6}
                    fill="#FFFFFF"
                  />
                  <text
                    x={depotPoint.x + 11}
                    y={depotPoint.y + 4}
                    className="fill-ink font-mono text-[11px] font-semibold"
                  >
                    DEPOT {instance.depot_id}
                  </text>
                </g>
              )}
            </svg>
          </div>

          {/* Isolated Truck Readout with Ordered Stop Sequence */}
          <div className="border-b border-rule py-3 font-mono text-xs tabular-nums">
            {activeRouteDetail ? (
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5">
                    <span
                      className="inline-block h-3 w-3"
                      style={{
                        backgroundColor:
                          ROUTE_COLORS[
                            (activeRouteIdx ?? 0) % ROUTE_COLORS.length
                          ],
                      }}
                    />
                    <span className="font-semibold text-ink">
                      Truck #{activeRouteDetail.vehicle_id}
                    </span>
                    <span className="text-slate">
                      ({formatStopCount(activeRouteDetail.node_ids.length - 2)})
                    </span>
                    {pinnedRouteIdx === activeRouteIdx && (
                      <span className="border border-accent px-1.5 py-0.5 text-[10px] font-semibold text-accent">
                        ISOLATED
                      </span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-4">
                    <span>
                      Load:{" "}
                      <strong className="text-ink">
                        {activeRouteDetail.load} / {instance.capacity}
                      </strong>{" "}
                      ({Math.round((100 * activeRouteDetail.load) / instance.capacity)}%)
                    </span>
                    <span>
                      Distance:{" "}
                      <strong className="text-ink">
                        {formatNumber(activeRouteDetail.distance)}
                      </strong>
                    </span>
                  </div>
                </div>
                <div className="bg-surface px-3 py-2 text-[11px] leading-relaxed text-ink">
                  <span className="mr-2 font-semibold uppercase text-slate">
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
              <p className="text-slate">
                Hover or click any route on the graph or truck bar on the right to inspect its ordered stop sequence.
              </p>
            )}
          </div>
        </section>

        {/* Right 1/3: Compact Controls + Truck Load Distribution */}
        <aside className="flex flex-col gap-5 lg:col-span-4 lg:border-l lg:border-rule lg:pl-6">
          {/* Compact Control Stack */}
          <section aria-label="Solver controls" className="space-y-4 border-b border-rule pb-5">
            <div className="space-y-1.5">
              <div className="font-mono text-[10px] font-semibold uppercase tracking-[0.1em] text-slate">
                Instance
              </div>
              <div className="grid grid-cols-3 gap-1" role="group" aria-label="CVRP instance">
                {INSTANCE_KEYS.map((key) => {
                  const active = key === instanceKey;
                  return (
                    <button
                      key={key}
                      type="button"
                      onClick={() => handleInstanceChange(key)}
                      className="lab-control px-2 py-1.5 font-mono text-xs font-medium"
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
              <div className="font-mono text-[10px] font-semibold uppercase tracking-[0.1em] text-slate">
                Active Solver
              </div>
              <div className="grid grid-cols-2 gap-1" role="group" aria-label="CVRP solver">
                {SOLVER_OPTIONS.map((opt) => {
                  const active = opt.key === solverKey;
                  const activeMode =
                    active && opt.key === "ortools"
                      ? "accent"
                      : active
                        ? "true"
                        : "false";
                  return (
                    <button
                      key={opt.key}
                      type="button"
                      onClick={() => handleSolverChange(opt.key)}
                      className="lab-control px-2.5 py-1.5 font-mono text-xs font-medium"
                      data-active={activeMode}
                      aria-pressed={active}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="font-mono text-[10px] font-semibold uppercase tracking-[0.1em] text-slate">
                Compare Overlay
              </div>
              <div className="grid grid-cols-3 gap-1" role="group" aria-label="Compare overlay">
                {(["none", "greedy", "bks"] as OverlayKey[]).map((key) => {
                  const active = key === overlayKey;
                  const label =
                    key === "none" ? "Off" : key === "greedy" ? "Greedy" : "BKS";
                  return (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setOverlayKey(key)}
                      className="lab-control px-2 py-1.5 font-mono text-xs font-medium"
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
                <div className="border-t border-rule pt-3 font-mono text-xs tabular-nums">
                  <span className="text-slate">Delta vs {overlaySolution.label}: </span>
                  <strong
                    className={
                      activeSolution.cost <= overlaySolution.cost
                        ? "text-pass"
                        : "text-fail"
                    }
                  >
                    {activeSolution.cost - overlaySolution.cost > 0 ? "+" : ""}
                    {formatNumber(activeSolution.cost - overlaySolution.cost)} dist
                  </strong>
                </div>
              )}
          </section>

          {/* Truck Load Distribution */}
          <section aria-label="Truck load distribution" className="flex-1 space-y-3">
            <div className="flex items-baseline justify-between border-b border-rule pb-2">
              <h2 className="font-mono text-[11px] font-semibold uppercase tracking-[0.1em] text-ink">
                Truck Loads ({activeSolution.routes.length})
              </h2>
              <span className="font-mono text-[11px] text-slate tabular-nums">
                Cap {instance.capacity}
              </span>
            </div>

            <div className="divide-y divide-rule border-b border-rule">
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
                    className={`block w-full px-2 py-2.5 text-left transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
                      isSelected
                        ? "border-l-2 border-l-accent bg-surface pl-2.5"
                        : "hover:bg-surface"
                    }`}
                  >
                    <div className="mb-1.5 flex items-center justify-between font-mono text-[11px] tabular-nums">
                      <span className="inline-flex items-center gap-2 font-semibold text-ink">
                        <span
                          className="h-2.5 w-2.5"
                          style={{ backgroundColor: color }}
                          aria-hidden="true"
                        />
                        T{route.vehicle_id}
                        <span className="font-normal text-slate">
                          ({formatStopCount(stopCount)})
                        </span>
                      </span>
                      <span className="text-ink">
                        {route.load}/{instance.capacity}
                        <span className="ml-2 text-slate">
                          d={formatNumber(route.distance)}
                        </span>
                      </span>
                    </div>
                    <div className="h-1.5 w-full bg-gridline">
                      <div
                        className="lab-bar h-full"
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
    </div>
  );
}
