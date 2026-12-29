"use client";

import { useEffect, useMemo, useState } from "react";
import type {
  CvrpInstanceKey,
  CvrpReportData,
  CvrpRouteDetail,
} from "@/lib/types";
import { buildBksRoutes } from "@/lib/metrics";
import { AnimatedNumber } from "./AnimatedNumber";
import { StatusBadge } from "./StatusBadge";

type CvrpSolverKey = "greedy" | "local_search" | "ortools" | "bks";
type OverlayKey = "none" | "greedy" | "bks";

const INSTANCE_KEYS: CvrpInstanceKey[] = ["A-n32-k5", "A-n45-k6", "A-n60-k9"];

const SOLVER_OPTIONS: { key: CvrpSolverKey; label: string }[] = [
  { key: "greedy", label: "Greedy" },
  { key: "local_search", label: "Local Search" },
  { key: "ortools", label: "OR-Tools" },
  { key: "bks", label: "BKS Optimal" },
];

// High-contrast muted industrial route palette aligned with Braun functionalism
const ROUTE_COLORS = [
  "#E05A1E",
  "#18191B",
  "#166534",
  "#B45309",
  "#335C67",
  "#7C3F2C",
  "#4B5563",
  "#991B1B",
  "#2D6A4F",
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
  const activeRouteIdx = hoveredRouteIdx ?? pinnedRouteIdx;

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

  // Compute SVG viewport projection with crisp margins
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

  const SVG_W = 760;
  const SVG_H = 540;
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

  return (
    <div className="space-y-4">
      {/* Control Strip */}
      <section className="rounded-sm border border-rule bg-panel p-4">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <p className="font-mono text-[11px] uppercase tracking-[0.12em] text-signal">
              01 Logistics CVRP / Augerat Set A
            </p>
            <h1 className="text-xl font-semibold text-ink">
              Capacitated Vehicle Routing Visualizer
            </h1>
          </div>

          <div className="flex flex-wrap items-center gap-4">
            {/* Instance Selector */}
            <div className="space-y-1">
              <div className="font-mono text-[10px] uppercase tracking-wider text-muted">
                Instance
              </div>
              <div className="flex flex-wrap gap-1" role="group" aria-label="CVRP instance">
                {INSTANCE_KEYS.map((key) => {
                  const active = key === instanceKey;
                  return (
                    <button
                      key={key}
                      type="button"
                      onClick={() => handleInstanceChange(key)}
                      className="braun-switch inline-flex items-center gap-1.5 px-2.5 py-1.5 font-mono text-xs"
                      data-active={active ? "true" : "false"}
                    >
                      <span
                        className={`h-1.5 w-1.5 rounded-full ${
                          active ? "bg-signal" : "bg-rule-strong"
                        }`}
                        aria-hidden="true"
                      />
                      {key}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Solver Selector */}
            <div className="space-y-1">
              <div className="font-mono text-[10px] uppercase tracking-wider text-muted">
                Active Solver
              </div>
              <div className="flex flex-wrap gap-1" role="group" aria-label="CVRP solver">
                {SOLVER_OPTIONS.map((opt) => {
                  const active = opt.key === solverKey;
                  const activeMode =
                    active && opt.key === "ortools"
                      ? "signal"
                      : active
                        ? "true"
                        : "false";
                  return (
                    <button
                      key={opt.key}
                      type="button"
                      onClick={() => handleSolverChange(opt.key)}
                      className="braun-switch inline-flex items-center gap-1.5 px-2.5 py-1.5 font-mono text-xs"
                      data-active={activeMode}
                    >
                      <span
                        className={`h-1.5 w-1.5 rounded-full ${
                          activeMode === "signal"
                            ? "bg-white"
                            : activeMode === "true"
                              ? "bg-signal"
                              : "bg-rule-strong"
                        }`}
                        aria-hidden="true"
                      />
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Compare Overlay Toggle */}
            <div className="space-y-1">
              <div className="font-mono text-[10px] uppercase tracking-wider text-muted">
                Compare Overlay
              </div>
              <div className="flex gap-1" role="group" aria-label="Compare overlay">
                {(["none", "greedy", "bks"] as OverlayKey[]).map((key) => {
                  const active = key === overlayKey;
                  const label =
                    key === "none" ? "Off" : key === "greedy" ? "Greedy" : "BKS";
                  return (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setOverlayKey(key)}
                      className="braun-switch px-2.5 py-1.5 font-mono text-xs"
                      data-active={active ? "true" : "false"}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Main Grid: 2D SVG Map + Side Telemetry Panel */}
      <div className="grid gap-4 lg:grid-cols-12">
        {/* SVG Visualizer */}
        <section className="flex flex-col rounded-sm border border-rule bg-panel lg:col-span-8">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-rule px-4 py-2.5">
            <div className="flex items-center gap-3 font-mono text-xs">
              <span className="font-semibold text-ink">{instance.name}</span>
              <span className="text-muted">
                {instance.dimension - 1} customers / capacity {instance.capacity} / target{" "}
                {instance.num_vehicles} trucks
              </span>
            </div>
            <div className="flex items-center gap-3 font-mono text-[11px] text-muted">
              {overlaySolution && (
                <span>
                  Overlay: <strong className="text-ink">{overlaySolution.label}</strong> (
                  {overlaySolution.cost})
                </span>
              )}
              {pinnedRouteIdx !== null && (
                <button
                  type="button"
                  onClick={() => setPinnedRouteIdx(null)}
                  className="text-signal hover:underline"
                >
                  Clear lock
                </button>
              )}
            </div>
          </div>

          <div className="relative bg-chart p-3">
            <svg
              viewBox={`0 0 ${SVG_W} ${SVG_H}`}
              role="img"
              aria-label={`2D vehicle routes for ${instance.name} solved with ${activeSolution.label}`}
              className="h-auto w-full select-none"
            >
              {/* Crisp Euclidean coordinate grid */}
              {Array.from({ length: 5 }, (_, i) => {
                const frac = i / 4;
                const x = PAD + frac * (SVG_W - PAD * 2);
                const y = PAD + frac * (SVG_H - PAD * 2);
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
                      stroke="#E9E7E0"
                      strokeWidth={1}
                    />
                    <line
                      x1={PAD}
                      y1={y}
                      x2={SVG_W - PAD}
                      y2={y}
                      stroke="#E9E7E0"
                      strokeWidth={1}
                    />
                    <text
                      x={x}
                      y={SVG_H - 14}
                      textAnchor="middle"
                      className="fill-muted font-mono text-[10px]"
                    >
                      {xVal}
                    </text>
                    <text
                      x={14}
                      y={y + 3}
                      textAnchor="middle"
                      className="fill-muted font-mono text-[10px]"
                    >
                      {yVal}
                    </text>
                  </g>
                );
              })}

              <rect
                x={PAD}
                y={PAD}
                width={SVG_W - PAD * 2}
                height={SVG_H - PAD * 2}
                fill="none"
                stroke="#CFCDC6"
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
                        stroke="#7D7A72"
                        strokeWidth={1.6}
                        strokeDasharray="5 4"
                        opacity={activeRouteIdx !== null ? 0.22 : 0.65}
                      />
                    );
                  })}
                </g>
              )}

              {/* Active Solution Routes with stroke-dashoffset redraw animation */}
              <g key={`${instanceKey}-${solverKey}`}>
                {activeSolution.routes.map((route, idx) => {
                  const { d, length } = buildPathData(route);
                  const color = ROUTE_COLORS[idx % ROUTE_COLORS.length];
                  const isFocused = activeRouteIdx === idx;
                  const isDimmed = activeRouteIdx !== null && activeRouteIdx !== idx;

                  return (
                    <g key={`route-${route.vehicle_id}-${idx}`}>
                      {/* Wide invisible hit target for easy hover and click */}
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
                        opacity={isDimmed ? 0.14 : 0.95}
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
                      : "#5C5F66";
                  const radius = Math.min(7, 3.2 + node.demand / 14);

                  return (
                    <g
                      key={node.node_id}
                      opacity={isInFocused ? 1 : 0.2}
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
                        strokeWidth={1.75}
                      />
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
                    x={depotPoint.x - 8}
                    y={depotPoint.y - 8}
                    width={16}
                    height={16}
                    fill="#E05A1E"
                    stroke="#18191B"
                    strokeWidth={1.75}
                  />
                  <rect
                    x={depotPoint.x - 3}
                    y={depotPoint.y - 3}
                    width={6}
                    height={6}
                    fill="#FFFFFF"
                  />
                  <text
                    x={depotPoint.x + 12}
                    y={depotPoint.y + 4}
                    className="fill-ink font-mono text-[11px] font-semibold"
                  >
                    DEPOT
                  </text>
                </g>
              )}
            </svg>
          </div>

          {/* Hover / Active Route Readout Strip */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-rule bg-panel px-4 py-2.5 font-mono text-xs tabular-nums">
            {activeRouteDetail ? (
              <>
                <div className="flex items-center gap-2">
                  <span
                    className="inline-block h-2.5 w-2.5 rounded-sm"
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
                  <span className="text-muted">
                    ({activeRouteDetail.node_ids.length - 2} stops)
                  </span>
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
                      {activeRouteDetail.distance}
                    </strong>
                  </span>
                </div>
              </>
            ) : (
              <span className="text-muted">
                Hover or click any route on the map or truck list to isolate load and stop sequence.
              </span>
            )}
          </div>
        </section>

        {/* Right Telemetry Panel */}
        <aside className="flex flex-col gap-4 lg:col-span-4">
          {/* KPI Readouts */}
          <section className="rounded-sm border border-rule bg-panel p-4">
            <div className="mb-3 flex items-center justify-between border-b border-rule pb-2">
              <span className="font-mono text-[11px] uppercase tracking-wider text-muted">
                Solver Telemetry
              </span>
              <StatusBadge status={instance.audit.status} />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="rounded-sm border border-rule bg-chart p-3">
                <div className="font-mono text-[10px] uppercase text-muted">
                  Total Distance
                </div>
                <div className="mt-1 text-xl font-semibold text-ink">
                  <AnimatedNumber value={activeSolution.cost} decimals={0} />
                </div>
                <div className="mt-0.5 font-mono text-[11px] text-muted">
                  BKS: {instance.bks?.cost ?? "N/A"}
                </div>
              </div>

              <div className="rounded-sm border border-rule bg-chart p-3">
                <div className="font-mono text-[10px] uppercase text-muted">
                  Gap to BKS
                </div>
                <div
                  className={`mt-1 text-xl font-semibold ${
                    activeSolution.gapPct === 0 ? "text-pass" : "text-ink"
                  }`}
                >
                  <AnimatedNumber
                    value={activeSolution.gapPct}
                    decimals={2}
                    suffix="%"
                  />
                </div>
                <div className="mt-0.5 font-mono text-[11px] text-muted">
                  {activeSolution.gapPct === 0 ? "Matches BKS" : "Above BKS"}
                </div>
              </div>

              <div className="rounded-sm border border-rule bg-chart p-3">
                <div className="font-mono text-[10px] uppercase text-muted">
                  Solve Time
                </div>
                <div className="mt-1 text-lg font-semibold text-ink">
                  <AnimatedNumber
                    value={activeSolution.timeMs}
                    decimals={activeSolution.timeMs !== null && activeSolution.timeMs < 10 ? 2 : 1}
                    suffix=" ms"
                    fallback="REF"
                  />
                </div>
                <div className="mt-0.5 font-mono text-[11px] text-muted">
                  {activeSolution.label}
                </div>
              </div>

              <div className="rounded-sm border border-rule bg-chart p-3">
                <div className="font-mono text-[10px] uppercase text-muted">
                  Fleet Usage
                </div>
                <div
                  className={`mt-1 font-mono text-lg font-semibold tabular-nums ${
                    activeSolution.withinFleetLimit ? "text-ink" : "text-warn"
                  }`}
                >
                  {activeSolution.vehiclesUsed} / {instance.num_vehicles}
                </div>
                <div className="mt-0.5 font-mono text-[11px] text-muted">
                  {activeSolution.withinFleetLimit
                    ? "Within limit"
                    : "Exceeds target fleet"}
                </div>
              </div>
            </div>

            {overlaySolution && overlaySolution.cost !== null && activeSolution.cost !== null && (
              <div className="mt-3 rounded-sm border border-rule bg-canvas px-3 py-2 font-mono text-xs tabular-nums">
                <span className="text-muted">vs {overlaySolution.label}: </span>
                <strong
                  className={
                    activeSolution.cost <= overlaySolution.cost
                      ? "text-pass"
                      : "text-fail"
                  }
                >
                  {activeSolution.cost - overlaySolution.cost > 0 ? "+" : ""}
                  {activeSolution.cost - overlaySolution.cost} dist
                </strong>
              </div>
            )}
          </section>

          {/* Truck Load Distribution Bars */}
          <section className="flex-1 rounded-sm border border-rule bg-panel p-4">
            <div className="mb-3 flex items-center justify-between border-b border-rule pb-2">
              <span className="font-mono text-[11px] uppercase tracking-wider text-muted">
                Load Distribution by Truck
              </span>
              <span className="font-mono text-[11px] text-muted tabular-nums">
                Max {instance.capacity}
              </span>
            </div>

            <div className="space-y-2">
              {activeSolution.routes.map((route, idx) => {
                const pct = Math.min(100, (100 * route.load) / instance.capacity);
                const color = ROUTE_COLORS[idx % ROUTE_COLORS.length];
                const isSelected = activeRouteIdx === idx;
                return (
                  <button
                    key={`bar-${route.vehicle_id}-${idx}`}
                    type="button"
                    onMouseEnter={() => setHoveredRouteIdx(idx)}
                    onMouseLeave={() => setHoveredRouteIdx(null)}
                    onClick={() =>
                      setPinnedRouteIdx((prev) => (prev === idx ? null : idx))
                    }
                    className={`block w-full rounded-sm border px-2.5 py-2 text-left transition-colors ${
                      isSelected
                        ? "border-ink bg-chart"
                        : "border-rule bg-panel hover:bg-chart"
                    }`}
                  >
                    <div className="mb-1 flex items-center justify-between font-mono text-[11px] tabular-nums">
                      <span className="inline-flex items-center gap-2 font-medium text-ink">
                        <span
                          className="h-2 w-2 rounded-sm"
                          style={{ backgroundColor: color }}
                          aria-hidden="true"
                        />
                        T{route.vehicle_id}
                        <span className="font-normal text-muted">
                          ({route.node_ids.length - 2} stops)
                        </span>
                      </span>
                      <span className="text-ink">
                        {route.load}/{instance.capacity}
                        <span className="ml-2 text-muted">d={route.distance}</span>
                      </span>
                    </div>
                    <div className="h-2 w-full overflow-hidden rounded-sm bg-canvas">
                      <div
                        className="braun-bar h-full"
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
