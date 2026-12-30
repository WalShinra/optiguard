"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { PlaygroundPreset, PlaygroundPresetKey } from "@/lib/data";
import {
  auditGateInstance,
  getGateVerdict,
  getSolverImpact,
  parseUploadedFile,
  type CvrpGateInstance,
  type GateInstance,
} from "@/lib/dataGate";
import {
  type BrowserCvrpCheckpoint,
  type BrowserSolveOutput,
} from "@/lib/browserSolver";
import { runBrowserSolverAsync } from "@/lib/solverRunner";
import { formatEur, formatGapPct, formatNumber } from "@/lib/metrics";
import { StatusBadge } from "./StatusBadge";

interface PlaygroundWorkspaceProps {
  presets: Record<PlaygroundPresetKey, PlaygroundPreset>;
}

const PRESET_ORDER: PlaygroundPresetKey[] = [
  "de_lu_summer_2020",
  "de_lu_spring_neg_2020",
  "de_lu_raw_issues",
  "A-n32-k5",
  "A-n60-k9",
  "X-n101-k25",
];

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

function cloneInstance<T extends GateInstance>(inst: T): T {
  if (inst.domain === "opsd") {
    return {
      ...inst,
      system: { ...inst.system },
      records: inst.records.map((r) => ({ ...r })),
    } as T;
  }
  return {
    ...inst,
    nodes: inst.nodes.map((n) => ({ ...n })),
  } as T;
}

export function PlaygroundWorkspace({ presets }: PlaygroundWorkspaceProps) {
  const [selectedPreset, setSelectedPreset] = useState<
    PlaygroundPresetKey | "upload"
  >("A-n32-k5");
  const [activeInstance, setActiveInstance] = useState<GateInstance>(() =>
    cloneInstance(presets["A-n32-k5"].instance)
  );
  const [uploadedFilename, setUploadedFilename] = useState<string | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [solverError, setSolverError] = useState<string | null>(null);
  const [budgetMs, setBudgetMs] = useState<number>(1000);
  const [isSolving, setIsSolving] = useState<boolean>(false);
  const [liveCheckpoint, setLiveCheckpoint] =
    useState<BrowserCvrpCheckpoint | null>(null);
  const [solveResult, setSolveResult] = useState<BrowserSolveOutput | null>(
    null
  );
  const cancelSolverRef = useRef<(() => void) | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    return () => {
      if (cancelSolverRef.current) {
        cancelSolverRef.current();
      }
    };
  }, []);

  const report = useMemo(
    () => auditGateInstance(activeInstance),
    [activeInstance]
  );
  const verdict = getGateVerdict(report);
  const canSolve = verdict !== "BLOCKED";

  function stopRunningSolver() {
    if (cancelSolverRef.current) {
      cancelSolverRef.current();
      cancelSolverRef.current = null;
    }
    setIsSolving(false);
  }

  function selectPreset(key: PlaygroundPresetKey) {
    stopRunningSolver();
    const fresh = cloneInstance(presets[key].instance);
    setSelectedPreset(key);
    setActiveInstance(fresh);
    setUploadedFilename(null);
    setUploadError(null);
    setSolverError(null);
    setLiveCheckpoint(null);
    setSolveResult(null);
  }

  async function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    stopRunningSolver();
    try {
      const text = await file.text();
      const parsed = parseUploadedFile(file.name, text);
      setSelectedPreset("upload");
      setUploadedFilename(file.name);
      setActiveInstance(cloneInstance(parsed));
      setUploadError(null);
      setSolverError(null);
      setLiveCheckpoint(null);
      setSolveResult(null);
    } catch (err) {
      setUploadError(
        err instanceof Error ? err.message : "Could not parse uploaded file."
      );
    } finally {
      if (fileInputRef.current) {
        fileInputRef.current.value = "";
      }
    }
  }

  function handleRunBrowserSolver() {
    if (!canSolve || isSolving) return;
    setIsSolving(true);
    setSolverError(null);
    setLiveCheckpoint(null);
    setSolveResult(null);

    const handle = runBrowserSolverAsync(activeInstance, budgetMs, (cp) => {
      setLiveCheckpoint(cp);
    });
    cancelSolverRef.current = handle.cancel;
    handle.promise
      .then((res) => {
        setSolveResult(res);
        setIsSolving(false);
        cancelSolverRef.current = null;
      })
      .catch((err: unknown) => {
        const msg =
          err instanceof Error
            ? err.message
            : typeof err === "string"
              ? err
              : "Web Worker solver failed unexpectedly.";
        setSolverError(msg);
        setIsSolving(false);
        cancelSolverRef.current = null;
      });
  }

  const opsdPreviewRows = useMemo(() => {
    if (activeInstance.domain !== "opsd") return [];
    const cap = activeInstance.system.installed_thermal_capacity_mw;
    const flagged = activeInstance.records.map((rec, idx) => {
      const missingPrice =
        rec.price_eur_mwh === null || Number.isNaN(rec.price_eur_mwh);
      const missingLoad = rec.load_mw === null || Number.isNaN(rec.load_mw);
      const missingSolar =
        rec.solar_mw === null || Number.isNaN(rec.solar_mw);
      const missingWind = rec.wind_mw === null || Number.isNaN(rec.wind_mw);
      const negPrice =
        rec.price_eur_mwh !== null && rec.price_eur_mwh < 0;
      const negLoad = rec.load_mw !== null && rec.load_mw < 0;
      const overCap = rec.load_mw !== null && rec.load_mw > cap;
      const hasIssue =
        missingPrice ||
        missingLoad ||
        missingSolar ||
        missingWind ||
        negPrice ||
        negLoad ||
        overCap;
      return {
        hour: idx + 1,
        rec,
        hasIssue,
        missingPrice,
        negPrice,
        negLoad,
        overCap,
      };
    });

    const onlyFlagged = flagged.filter((r) => r.hasIssue);
    return (onlyFlagged.length > 0 ? onlyFlagged : flagged).slice(0, 10);
  }, [activeInstance]);

  const cvrpPreviewRows = useMemo(() => {
    if (activeInstance.domain !== "cvrp") return [];
    const idCounts = new Map<number, number>();
    const coordCounts = new Map<string, number>();
    for (const node of activeInstance.nodes) {
      idCounts.set(node.node_id, (idCounts.get(node.node_id) ?? 0) + 1);
      const ck = `${node.x},${node.y}`;
      coordCounts.set(ck, (coordCounts.get(ck) ?? 0) + 1);
    }

    const flagged = activeInstance.nodes.map((node, idx) => {
      const dupId = (idCounts.get(node.node_id) ?? 0) > 1;
      const dupCoord = (coordCounts.get(`${node.x},${node.y}`) ?? 0) > 1;
      const isDepot = node.node_id === activeInstance.depot_id;
      const overCap =
        !isDepot &&
        node.demand !== null &&
        activeInstance.capacity > 0 &&
        node.demand > activeInstance.capacity;
      const badDepot = isDepot && (node.demand === null || node.demand !== 0);
      const badDemand = node.demand === null || node.demand < 0;
      const hasIssue = dupId || dupCoord || overCap || badDepot || badDemand;
      return {
        rowNum: idx + 1,
        node,
        isDepot,
        dupId,
        dupCoord,
        overCap,
        badDepot,
        badDemand,
        hasIssue,
      };
    });

    const onlyFlagged = flagged.filter((r) => r.hasIssue);
    return (onlyFlagged.length > 0 ? onlyFlagged : flagged).slice(0, 10);
  }, [activeInstance]);

  const verdictBorderClass =
    verdict === "BLOCKED"
      ? "border-t-2 border-vermilion bg-[rgba(185,28,28,0.04)]"
      : verdict === "WARN"
        ? "border-t-2 border-ochre bg-[rgba(180,83,9,0.04)]"
        : "border-t-2 border-forest bg-[rgba(21,128,61,0.03)]";

  const verdictTextClass =
    verdict === "BLOCKED"
      ? "text-vermilion"
      : verdict === "WARN"
        ? "text-ochre"
        : "text-forest";

  const activeCvrpRoutes =
    solveResult?.domain === "cvrp"
      ? solveResult.routes
      : liveCheckpoint?.routes ?? null;
  const activeCvrpCost =
    solveResult?.domain === "cvrp"
      ? solveResult.cost
      : liveCheckpoint?.cost ?? null;
  const activeCvrpTrajectory =
    solveResult?.domain === "cvrp"
      ? solveResult.trajectory
      : liveCheckpoint?.trajectory ?? [];
  const activeCvrpElapsedMs =
    solveResult?.domain === "cvrp"
      ? solveResult.runtimeMs
      : liveCheckpoint?.elapsedMs ?? 0;

  return (
    <div className="space-y-10">
      {/* Editorial Header */}
      <header className="space-y-4 border-b border-ink/20 pb-8">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
          <div className="space-y-1.5">
            <div className="font-mono text-[10px] font-medium uppercase tracking-[0.14em] text-cobalt">
              CLIENT-SIDE PRE-SOLVE GATE &amp; WEB WORKER SOLVER · ZERO SERVER
            </div>
            <h1 className="font-serif text-4xl font-normal tracking-[-0.02em] text-ink sm:text-5xl">
              Live Gate &amp; Browser Solver
            </h1>
            <p className="max-w-[68ch] text-sm leading-relaxed text-graphite">
              Audit and solve real OPSD electricity series and TSPLIB/CVRPLIB
              routing files directly in the browser. Files that pass the 19
              deterministic gate checks can be solved live in a background Web
              Worker using ALNS + Granular VND (CVRP) or Bellman Dynamic
              Programming (OPSD).
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <label
              htmlFor="playground-file-upload"
              className="atlas-btn inline-flex cursor-pointer items-center px-4 py-2.5 font-mono text-xs font-medium"
            >
              Upload Real .json or .vrp
            </label>
            <input
              ref={fileInputRef}
              id="playground-file-upload"
              type="file"
              accept=".json,.vrp,application/json,text/plain"
              onChange={handleFileChange}
              className="sr-only"
            />
          </div>
        </div>

        {/* Brief Guided-Demo Strip */}
        <div
          aria-label="Guided demo walkthrough"
          className="flex flex-col gap-2 border-t border-ink/15 pt-4 text-xs text-graphite lg:flex-row lg:items-center lg:justify-between"
        >
          <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-cobalt">
            Guided Demo
          </span>
          <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:gap-x-6 sm:gap-y-1.5">
            <span className="inline-flex flex-wrap items-center gap-1.5">
              <span className="font-mono text-[10px] font-semibold text-ink">
                01.
              </span>
              <span>Click</span>
              <button
                type="button"
                onClick={() => selectPreset("de_lu_raw_issues")}
                className={`border-b font-mono text-[11px] font-semibold transition-colors ${
                  selectedPreset === "de_lu_raw_issues"
                    ? "border-vermilion text-vermilion"
                    : "border-ink/40 text-ink hover:border-vermilion hover:text-vermilion"
                }`}
              >
                de_lu_raw_issues
              </button>
              <span>to inspect a real blocked DST failure.</span>
            </span>
            <span className="inline-flex flex-wrap items-center gap-1.5">
              <span className="font-mono text-[10px] font-semibold text-ink">
                02.
              </span>
              <span>Switch to</span>
              <button
                type="button"
                onClick={() => selectPreset("A-n32-k5")}
                className={`border-b font-mono text-[11px] font-semibold transition-colors ${
                  selectedPreset === "A-n32-k5"
                    ? "border-cobalt text-cobalt"
                    : "border-ink/40 text-ink hover:border-cobalt hover:text-cobalt"
                }`}
              >
                A-n32-k5
              </button>
              <span>to run the live browser solver.</span>
            </span>
          </div>
        </div>

        {uploadError && (
          <div
            role="alert"
            className="border-l-2 border-vermilion bg-[rgba(185,28,28,0.04)] px-4 py-3 font-mono text-xs text-vermilion"
          >
            Parse error: {uploadError}
          </div>
        )}
      </header>

      {/* Real Public Presets + Web Worker Solver Execution Controls */}
      <section
        aria-label="Real public dataset presets and Web Worker solver controls"
        className="grid grid-cols-1 gap-8 border-b border-ink/20 pb-8 lg:grid-cols-12"
      >
        <div className="space-y-3 lg:col-span-7 lg:border-r lg:border-ink/15 lg:pr-8">
          <div className="flex items-baseline justify-between">
            <h2 className="font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-graphite">
              1. Select Real Public Dataset (Unmodified Archives)
            </h2>
            {uploadedFilename && (
              <span className="font-mono text-[11px] text-cobalt">
                Uploaded: {uploadedFilename}
              </span>
            )}
          </div>
          <div
            className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3"
            role="group"
            aria-label="Real dataset presets"
          >
            {PRESET_ORDER.map((key) => {
              const preset = presets[key];
              const isActive = selectedPreset === key;
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => selectPreset(key)}
                  aria-pressed={isActive}
                  data-active={isActive ? "true" : "false"}
                  className="atlas-btn flex flex-col items-start gap-0.5 px-3 py-2.5 text-left"
                >
                  <span className="font-mono text-xs font-semibold">
                    {preset.label}
                  </span>
                  <span
                    className={`font-mono text-[10px] ${
                      isActive ? "text-paper/80" : "text-graphite"
                    }`}
                  >
                    {preset.subtitle}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex flex-col justify-between space-y-4 lg:col-span-5">
          <div className="space-y-3">
            <div className="flex items-baseline justify-between">
              <h2 className="font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-graphite">
                2. Execute Client-Side Web Worker Solver
              </h2>
              <span className="font-mono text-[11px] text-graphite">
                {activeInstance.domain === "cvrp"
                  ? "Clarke-Wright + VND + ALNS"
                  : "161-State Bellman DP"}
              </span>
            </div>

            {activeInstance.domain === "cvrp" && (
              <div className="flex items-center gap-2 font-mono text-xs">
                <span className="text-[11px] text-graphite">Search budget:</span>
                {[400, 1000, 2200].map((ms) => (
                  <button
                    key={ms}
                    type="button"
                    onClick={() => setBudgetMs(ms)}
                    aria-pressed={budgetMs === ms}
                    data-active={budgetMs === ms ? "true" : "false"}
                    className="atlas-btn px-2.5 py-1 text-[11px]"
                  >
                    {ms} ms
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              disabled={!canSolve || isSolving}
              onClick={handleRunBrowserSolver}
              className={`border px-5 py-3 font-mono text-xs font-semibold uppercase tracking-[0.1em] transition-colors ${
                !canSolve
                  ? "cursor-not-allowed border-vermilion/40 bg-vermilion/5 text-vermilion"
                  : isSolving
                    ? "cursor-wait border-cobalt bg-cobalt text-paper"
                    : "border-ink bg-ink text-paper hover:bg-ink/90"
              }`}
            >
              {!canSolve
                ? "LOCKED BY PRE-SOLVE GATE"
                : isSolving
                  ? "SOLVING IN WEB WORKER..."
                  : `RUN ${activeInstance.domain.toUpperCase()} SOLVER →`}
            </button>
            {isSolving && (
              <button
                type="button"
                onClick={stopRunningSolver}
                className="atlas-btn px-3 py-2.5 font-mono text-xs text-vermilion"
              >
                Stop
              </button>
            )}
          </div>

          {solverError && (
            <div
              role="alert"
              className="border-l-2 border-vermilion bg-[rgba(185,28,28,0.04)] px-3.5 py-2.5 font-mono text-xs text-vermilion"
            >
              Worker error: {solverError}
            </div>
          )}
        </div>
      </section>

      {/* Live Gate Verdict Summary Strip */}
      <section
        aria-label="Live pre-solve gate verdict"
        aria-live="polite"
        className={`px-5 py-6 ${verdictBorderClass}`}
      >
        <div className="grid grid-cols-1 gap-y-5 sm:grid-cols-2 lg:grid-cols-4 lg:divide-x lg:divide-ink/15">
          <div className="lg:pr-6">
            <div className="font-mono text-[10px] font-medium uppercase tracking-[0.12em] text-graphite">
              Gate Verdict
            </div>
            <div
              className={`mt-2 font-serif text-4xl font-normal leading-none tracking-[-0.02em] ${verdictTextClass}`}
            >
              {verdict}
            </div>
            <div className="mt-2 font-mono text-xs text-graphite">
              {verdict === "BLOCKED"
                ? "Solver halted before execution"
                : verdict === "WARN"
                  ? "Solver allowed with negative-price guard"
                  : "Solver allowed cleanly"}
            </div>
          </div>

          <div className="lg:px-6">
            <div className="font-mono text-[10px] font-medium uppercase tracking-[0.12em] text-graphite">
              Findings Count
            </div>
            <div className="mt-2 whitespace-nowrap font-serif text-[26px] font-normal leading-none tracking-[-0.02em] tabular-nums text-ink xl:text-[32px]">
              {report.error_count} ERR / {report.warning_count} WARN
            </div>
            <div className="mt-2 font-mono text-xs text-graphite">
              Raw status: <StatusBadge status={report.status} />
            </div>
          </div>

          <div className="lg:px-6">
            <div className="font-mono text-[10px] font-medium uppercase tracking-[0.12em] text-graphite">
              Active Instance
            </div>
            <div className="mt-2 truncate font-mono text-lg font-semibold text-ink">
              {report.instance_name}
            </div>
            <div className="mt-2 font-mono text-xs text-graphite">
              {activeInstance.domain === "opsd"
                ? `OPSD ${activeInstance.region} · ${report.summary.hours ?? 0} hours`
                : `CVRP · ${activeInstance.nodes.length} nodes · cap ${activeInstance.capacity}`}
            </div>
          </div>

          <div className="lg:pl-6">
            <div className="font-mono text-[10px] font-medium uppercase tracking-[0.12em] text-graphite">
              {activeInstance.domain === "opsd"
                ? "Series Telemetry"
                : "Fleet Capacity Bound"}
            </div>
            {activeInstance.domain === "opsd" ? (
              <>
                <div className="mt-2 font-mono text-lg font-semibold tabular-nums text-ink">
                  Peak {formatNumber(Number(report.summary.peak_load_mw ?? 0))}{" "}
                  MW
                </div>
                <div className="mt-2 font-mono text-xs tabular-nums text-graphite">
                  Missing cells: {String(report.summary.missing_cells ?? 0)} ·
                  Neg prices: {String(report.summary.negative_price_hours ?? 0)}
                </div>
              </>
            ) : (
              <>
                <div className="mt-2 font-mono text-lg font-semibold tabular-nums text-ink">
                  {formatNumber(Number(report.summary.total_demand ?? 0))} /{" "}
                  {report.summary.fleet_capacity !== null
                    ? formatNumber(Number(report.summary.fleet_capacity))
                    : "Free"}
                </div>
                <div className="mt-2 font-mono text-xs tabular-nums text-graphite">
                  Util LB:{" "}
                  {report.summary.fleet_utilization_lower_bound_pct !== null
                    ? `${report.summary.fleet_utilization_lower_bound_pct}%`
                    : "Unconstrained"}
                </div>
              </>
            )}
          </div>
        </div>
      </section>

      {/* Live Web Worker Solver Output Canvas */}
      {(isSolving || solveResult || liveCheckpoint || solverError) && (
        <section
          aria-label="Browser Web Worker solver result"
          aria-live="polite"
          className="space-y-5 border-y border-ink/80 py-6"
        >
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <div>
              <div className="font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-cobalt">
                WEB WORKER EXECUTION · CLIENT-SIDE COMBINATORIAL ENGINE
              </div>
              <h2 className="mt-1 font-serif text-3xl font-normal text-ink">
                {activeInstance.domain === "cvrp"
                  ? `Live CVRP Route Solution (${report.instance_name})`
                  : `Bellman DP Battery Schedule (${report.instance_name})`}
              </h2>
            </div>
            {isSolving ? (
              <span className="font-mono text-xs tabular-nums text-cobalt">
                Running in Web Worker ({activeCvrpElapsedMs.toFixed(0)} /{" "}
                {budgetMs} ms
                {liveCheckpoint?.iterations !== undefined
                  ? ` · ${liveCheckpoint.iterations} ALNS iters`
                  : ""}
                )
              </span>
            ) : solveResult ? (
              <span className="font-mono text-xs tabular-nums text-forest">
                Completed in{" "}
                {solveResult.domain === "cvrp"
                  ? `${solveResult.runtimeMs.toFixed(1)} ms (${solveResult.iterations} ALNS iters)`
                  : `${solveResult.runtimeMs.toFixed(1)} ms (161 SoC states x ${solveResult.schedule.length}h)`}
              </span>
            ) : null}
          </div>

          {isSolving && activeInstance.domain === "cvrp" && (
            <div className="space-y-1.5">
              <div className="h-1.5 w-full bg-ink/10">
                <div
                  className="atlas-bar h-full bg-cobalt"
                  style={{
                    width: `${Math.min(
                      100,
                      Math.max(8, (activeCvrpElapsedMs / Math.max(1, budgetMs)) * 100)
                    )}%`,
                  }}
                />
              </div>
              <div className="flex flex-wrap justify-between font-mono text-[11px] tabular-nums text-graphite">
                <span>
                  {activeCvrpCost !== null
                    ? `Current incumbent: ${formatNumber(activeCvrpCost)}`
                    : "Constructing Clarke-Wright + Granular VND seed..."}
                </span>
                <span>
                  Checkpoints: {activeCvrpTrajectory.length}
                </span>
              </div>
            </div>
          )}

          {activeInstance.domain === "cvrp" &&
            activeCvrpRoutes &&
            (() => {
              const cvrpInst = activeInstance as CvrpGateInstance;
              const xs = cvrpInst.nodes.map((n) => n.x);
              const ys = cvrpInst.nodes.map((n) => n.y);
              const minX = Math.min(...xs);
              const maxX = Math.max(...xs);
              const minY = Math.min(...ys);
              const maxY = Math.max(...ys);
              const padX = Math.max(4, (maxX - minX) * 0.08);
              const padY = Math.max(4, (maxY - minY) * 0.08);
              const W = 720;
              const H = 360;
              const P = 24;
              const nodeMap = new Map(
                cvrpInst.nodes.map((n) => [n.node_id, n])
              );
              const proj = (x: number, y: number) => ({
                x:
                  P +
                  ((x - (minX - padX)) / (maxX - minX + 2 * padX || 1)) *
                    (W - 2 * P),
                y:
                  H -
                  P -
                  ((y - (minY - padY)) / (maxY - minY + 2 * padY || 1)) *
                    (H - 2 * P),
              });
              const depot =
                cvrpInst.depot_id !== null
                  ? nodeMap.get(cvrpInst.depot_id)
                  : undefined;
              const depotPt = depot ? proj(depot.x, depot.y) : null;
              const doneCvrp =
                solveResult?.domain === "cvrp" ? solveResult : null;
              const liveGapToBks =
                cvrpInst.bks_cost &&
                cvrpInst.bks_cost > 0 &&
                activeCvrpCost !== null
                  ? ((100 * (activeCvrpCost - cvrpInst.bks_cost)) /
                      cvrpInst.bks_cost)
                  : null;

              // Compact anytime convergence sparkline
              const CW = 360;
              const CH = 110;
              const CPL = 42;
              const CPR = 14;
              const CPT = 14;
              const CPB = 22;
              const cPlotW = CW - CPL - CPR;
              const cPlotH = CH - CPT - CPB;
              const trajMaxMs = Math.max(
                budgetMs,
                activeCvrpElapsedMs,
                ...activeCvrpTrajectory.map((pt) => pt.elapsed_ms),
                1
              );
              const trajCosts = [
                ...activeCvrpTrajectory.map((pt) => pt.cost),
                ...(cvrpInst.bks_cost ? [cvrpInst.bks_cost] : []),
              ];
              const minCost = trajCosts.length > 0 ? Math.min(...trajCosts) : 0;
              const maxCost = trajCosts.length > 0 ? Math.max(...trajCosts) : 1;
              const costPad = Math.max(2, (maxCost - minCost) * 0.12);
              const cMin = Math.max(0, minCost - costPad);
              const cMax = maxCost + costPad;
              const cxFor = (ms: number) =>
                CPL + (Math.min(trajMaxMs, Math.max(0, ms)) / trajMaxMs) * cPlotW;
              const cyFor = (c: number) =>
                CPT + cPlotH - ((c - cMin) / (cMax - cMin || 1)) * cPlotH;
              let trajPath = "";
              if (activeCvrpTrajectory.length > 0) {
                trajPath = `M${cxFor(activeCvrpTrajectory[0].elapsed_ms).toFixed(1)},${cyFor(activeCvrpTrajectory[0].cost).toFixed(1)}`;
                for (let i = 1; i < activeCvrpTrajectory.length; i += 1) {
                  trajPath += ` H${cxFor(activeCvrpTrajectory[i].elapsed_ms).toFixed(1)} V${cyFor(activeCvrpTrajectory[i].cost).toFixed(1)}`;
                }
                trajPath += ` H${cxFor(Math.max(activeCvrpElapsedMs, activeCvrpTrajectory[activeCvrpTrajectory.length - 1].elapsed_ms)).toFixed(1)}`;
              }

              return (
                <div className="grid gap-6 lg:grid-cols-12">
                  <div className="atlas-canvas border border-ink/15 p-2 lg:col-span-8">
                    <svg
                      viewBox={`0 0 ${W} ${H}`}
                      role="img"
                      aria-label={`Browser-solved 2D routes for ${cvrpInst.name}, distance ${activeCvrpCost}`}
                      className="h-auto w-full"
                    >
                      {activeCvrpRoutes.map((r, idx) => {
                        const pts = r.node_ids
                          .map((id) => nodeMap.get(id))
                          .filter((n): n is NonNullable<typeof n> => Boolean(n))
                          .map((n) => proj(n.x, n.y));
                        const d = pts
                          .map(
                            (p, i) =>
                              `${i === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`
                          )
                          .join(" ");
                        return (
                          <path
                            key={`br-r-${idx}`}
                            d={d}
                            fill="none"
                            stroke={ROUTE_COLORS[idx % ROUTE_COLORS.length]}
                            strokeWidth={2}
                          />
                        );
                      })}
                      {cvrpInst.nodes
                        .filter((n) => n.node_id !== cvrpInst.depot_id)
                        .map((n) => {
                          const p = proj(n.x, n.y);
                          return (
                            <circle
                              key={n.node_id}
                              cx={p.x}
                              cy={p.y}
                              r={3.5}
                              fill="#FFFFFF"
                              stroke="#151412"
                              strokeWidth={1.3}
                            />
                          );
                        })}
                      {depotPt && (
                        <rect
                          x={depotPt.x - 5.5}
                          y={depotPt.y - 5.5}
                          width={11}
                          height={11}
                          fill="#151412"
                        />
                      )}
                    </svg>
                  </div>

                  <div className="flex flex-col justify-between space-y-4 font-mono text-xs tabular-nums lg:col-span-4">
                    <dl className="divide-y divide-ink/15 border-y border-ink/15">
                      <div className="flex justify-between py-2">
                        <dt className="text-graphite">Incumbent Distance</dt>
                        <dd className="text-base font-semibold text-ink">
                          {formatNumber(activeCvrpCost)}
                        </dd>
                      </div>
                      {cvrpInst.bks_cost !== null &&
                        cvrpInst.bks_cost !== undefined && (
                          <div className="flex justify-between py-2">
                            <dt className="text-graphite">Published BKS</dt>
                            <dd className="text-ink">
                              {formatNumber(cvrpInst.bks_cost)}
                            </dd>
                          </div>
                        )}
                      {(doneCvrp?.gapToBksPct !== null &&
                        doneCvrp?.gapToBksPct !== undefined) ||
                      liveGapToBks !== null ? (
                        <div className="flex justify-between py-2">
                          <dt className="text-graphite">Distance vs BKS</dt>
                          <dd
                            className={`font-semibold ${
                              (doneCvrp?.gapToBksPct ?? liveGapToBks ?? 99) <=
                              0.5
                                ? "text-forest"
                                : "text-cobalt"
                            }`}
                          >
                            {formatGapPct(
                              doneCvrp?.gapToBksPct ?? liveGapToBks
                            )}
                          </dd>
                        </div>
                      ) : null}
                      {doneCvrp && (
                        <div className="flex justify-between py-2">
                          <dt className="text-graphite">
                            Held-Karp + Radial LB
                          </dt>
                          <dd className="font-semibold text-ink">
                            {formatNumber(doneCvrp.heldKarpLb)}
                          </dd>
                        </div>
                      )}
                      <div className="flex justify-between py-2">
                        <dt className="text-graphite">Vehicles Used</dt>
                        <dd className="text-ink">
                          {activeCvrpRoutes.length}
                          {cvrpInst.num_vehicles
                            ? ` / ${cvrpInst.num_vehicles}`
                            : ""}
                        </dd>
                      </div>
                      <div className="flex justify-between py-2">
                        <dt className="text-graphite">Anytime Checkpoints</dt>
                        <dd className="text-ink">
                          {activeCvrpTrajectory.length}
                        </dd>
                      </div>
                    </dl>

                    {activeCvrpTrajectory.length > 0 && (
                      <div className="atlas-canvas border border-ink/15 p-2">
                        <div className="mb-1 flex items-center justify-between text-[10px] uppercase tracking-[0.08em] text-graphite">
                          <span>Live Convergence</span>
                          <span>{activeCvrpElapsedMs.toFixed(0)} ms</span>
                        </div>
                        <svg
                          viewBox={`0 0 ${CW} ${CH}`}
                          role="img"
                          aria-label={`Anytime CVRP convergence curve reaching distance ${activeCvrpCost}`}
                          className="h-auto w-full"
                        >
                          <line
                            x1={CPL}
                            y1={CPT + cPlotH}
                            x2={CPL + cPlotW}
                            y2={CPT + cPlotH}
                            stroke="#151412"
                            strokeOpacity={0.3}
                          />
                          <line
                            x1={CPL}
                            y1={CPT}
                            x2={CPL}
                            y2={CPT + cPlotH}
                            stroke="#151412"
                            strokeOpacity={0.3}
                          />
                          {cvrpInst.bks_cost !== null &&
                            cvrpInst.bks_cost !== undefined && (
                              <g>
                                <line
                                  x1={CPL}
                                  y1={cyFor(cvrpInst.bks_cost)}
                                  x2={CPL + cPlotW}
                                  y2={cyFor(cvrpInst.bks_cost)}
                                  stroke="#15803D"
                                  strokeWidth={1.2}
                                  strokeDasharray="4 3"
                                />
                                <text
                                  x={CPL - 4}
                                  y={cyFor(cvrpInst.bks_cost) + 3}
                                  textAnchor="end"
                                  className="fill-forest font-mono text-[8px]"
                                >
                                  {formatNumber(cvrpInst.bks_cost)}
                                </text>
                              </g>
                            )}
                          {trajPath && (
                            <path
                              d={trajPath}
                              fill="none"
                              stroke="#1D4ED8"
                              strokeWidth={1.8}
                            />
                          )}
                          {activeCvrpTrajectory.map((pt, idx) => (
                            <circle
                              key={`cp-${idx}`}
                              cx={cxFor(pt.elapsed_ms)}
                              cy={cyFor(pt.cost)}
                              r={2.4}
                              fill="#FFFFFF"
                              stroke="#1D4ED8"
                              strokeWidth={1.3}
                            />
                          ))}
                          <text
                            x={CPL}
                            y={CH - 5}
                            className="fill-graphite font-mono text-[8px]"
                          >
                            0 ms
                          </text>
                          <text
                            x={CPL + cPlotW}
                            y={CH - 5}
                            textAnchor="end"
                            className="fill-graphite font-mono text-[8px]"
                          >
                            {Math.round(trajMaxMs)} ms
                          </text>
                        </svg>
                      </div>
                    )}

                    <p className="font-sans text-xs leading-relaxed text-graphite">
                      Solved entirely client-side inside an isolated browser Web
                      Worker using Clarke-Wright savings, O(1)-delta granular
                      VND, and Shaw/Radial ALNS.
                    </p>
                  </div>
                </div>
              );
            })()}

          {solveResult?.domain === "opsd" &&
            (() => {
              const sched = solveResult.schedule;
              const cap = Math.max(
                1,
                activeInstance.domain === "opsd"
                  ? activeInstance.system.battery_capacity_mwh
                  : 8000
              );
              const W = 720;
              const H = 190;
              const PL = 44;
              const PR = 16;
              const PT = 16;
              const PB = 26;
              const pw = W - PL - PR;
              const ph = H - PT - PB;
              const maxIdx = Math.max(1, sched.length - 1);
              const socPath = sched
                .map((row, idx) => {
                  const x = PL + (idx / maxIdx) * pw;
                  const y = PT + ph - Math.min(1, row.battery_soc_mwh / cap) * ph;
                  return `${idx === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`;
                })
                .join(" ");

              return (
                <div className="grid gap-6 lg:grid-cols-12">
                  <div className="atlas-canvas border border-ink/15 p-2 lg:col-span-8">
                    <svg
                      viewBox={`0 0 ${W} ${H}`}
                      role="img"
                      aria-label={`Bellman DP battery state of charge trajectory saving ${formatEur(solveResult.savingsEur)}`}
                      className="h-auto w-full"
                    >
                      {[0, 0.5, 1].map((lv) => {
                        const y = PT + ph - lv * ph;
                        return (
                          <g key={lv}>
                            <line
                              x1={PL}
                              y1={y}
                              x2={PL + pw}
                              y2={y}
                              stroke="#151412"
                              strokeOpacity={0.1}
                            />
                            <text
                              x={PL - 6}
                              y={y + 3}
                              textAnchor="end"
                              className="fill-graphite font-mono text-[9px]"
                            >
                              {Math.round(lv * 100)}%
                            </text>
                          </g>
                        );
                      })}
                      <path
                        d={socPath}
                        fill="none"
                        stroke="#1D4ED8"
                        strokeWidth={2}
                      />
                      <text
                        x={PL}
                        y={H - 6}
                        className="fill-graphite font-mono text-[9px]"
                      >
                        Bellman DP Battery State of Charge (% of{" "}
                        {formatNumber(cap)} MWh across {sched.length}h)
                      </text>
                    </svg>
                  </div>

                  <div className="font-mono text-xs tabular-nums lg:col-span-4">
                    <dl className="divide-y divide-ink/15 border-y border-ink/15">
                      <div className="flex justify-between py-2.5">
                        <dt className="text-graphite">Bellman DP Cost</dt>
                        <dd className="font-semibold text-cobalt">
                          {formatEur(solveResult.dpCostEur)}
                        </dd>
                      </div>
                      <div className="flex justify-between py-2.5">
                        <dt className="text-graphite">Greedy Baseline</dt>
                        <dd className="text-ink">
                          {formatEur(solveResult.greedyCostEur)}
                        </dd>
                      </div>
                      <div className="flex justify-between py-2.5">
                        <dt className="text-graphite">Arbitrage Savings</dt>
                        <dd className="font-semibold text-forest">
                          -{formatEur(solveResult.savingsEur)} (
                          {solveResult.savingsPct.toFixed(3)}%)
                        </dd>
                      </div>
                      <div className="flex justify-between py-2.5">
                        <dt className="text-graphite">Peak Shaving / Cycles</dt>
                        <dd className="text-ink">
                          {formatNumber(solveResult.peakShavingMw)} MW ·{" "}
                          {solveResult.batteryCycles.toFixed(2)} cyc
                        </dd>
                      </div>
                    </dl>
                  </div>
                </div>
              );
            })()}
        </section>
      )}

      {/* Structured Audit Ledger Table */}
      <section aria-label="Audit findings ledger" className="space-y-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-ink/80 pb-3">
          <h2 className="font-serif text-[28px] font-normal text-ink">
            Audit Findings Ledger
          </h2>
          <span className="font-mono text-xs text-graphite">
            {report.findings.length === 0
              ? "0 violations detected"
              : `${report.findings.length} rule trigger(s)`}
          </span>
        </div>

        {report.findings.length === 0 ? (
          <div className="border-b border-ink/15 py-6 font-mono text-xs text-forest">
            All deterministic {activeInstance.domain.toUpperCase()} pre-solve
            checks passed with zero errors and zero warnings. Input matrix and
            bounds are valid for Web Worker and OR-Tools execution.
          </div>
        ) : (
          <div
            tabIndex={0}
            role="region"
            aria-labelledby="playground-findings-caption"
            className="atlas-table-region"
          >
            <table className="w-full border-collapse text-left text-xs">
              <caption id="playground-findings-caption" className="sr-only">
                Structured pre-solve audit findings with exact error codes,
                offending rows or hours, and solver impact
              </caption>
              <thead>
                <tr className="border-b border-ink/15 font-mono text-[10px] font-medium uppercase tracking-[0.12em] text-graphite">
                  <th scope="col" className="py-3 pr-4 font-medium">
                    Error Code
                  </th>
                  <th scope="col" className="px-4 py-3 font-medium">
                    Severity
                  </th>
                  <th scope="col" className="px-4 py-3 font-medium">
                    Field
                  </th>
                  <th scope="col" className="px-4 py-3 text-right font-medium">
                    Count
                  </th>
                  <th scope="col" className="px-4 py-3 font-medium">
                    Offending Rows / Hours
                  </th>
                  <th scope="col" className="py-3 pl-4 font-medium">
                    Solver Impact
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-ink/15">
                {report.findings.map((finding, idx) => (
                  <tr
                    key={`${finding.code}-${finding.field}-${idx}`}
                    className={
                      finding.severity === "ERROR"
                        ? "bg-[rgba(185,28,28,0.03)]"
                        : "bg-[rgba(180,83,9,0.03)]"
                    }
                  >
                    <th
                      scope="row"
                      className="whitespace-nowrap py-4 pr-4 align-top font-mono text-xs font-semibold text-ink"
                    >
                      {finding.code}
                    </th>
                    <td className="whitespace-nowrap px-4 py-4 align-top">
                      <StatusBadge status={finding.severity} />
                    </td>
                    <td className="whitespace-nowrap px-4 py-4 align-top font-mono text-graphite">
                      {finding.field}
                    </td>
                    <td className="whitespace-nowrap px-4 py-4 text-right align-top font-mono tabular-nums text-ink">
                      {finding.count}
                    </td>
                    <td className="min-w-[210px] px-4 py-4 align-top">
                      <p className="text-xs text-ink">{finding.message}</p>
                      {finding.samples.length > 0 && (
                        <div className="mt-2 flex flex-wrap gap-1.5">
                          {finding.samples.map((sample) => (
                            <span
                              key={sample}
                              className="border-b border-ink/25 pb-0.5 font-mono text-[10px] tabular-nums text-ink"
                            >
                              {sample}
                            </span>
                          ))}
                        </div>
                      )}
                    </td>
                    <td className="min-w-[240px] py-4 pl-4 align-top text-xs leading-relaxed text-graphite">
                      {getSolverImpact(finding.code)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Live Input Row Inspector */}
      <section aria-label="Input telemetry sample" className="space-y-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-ink/80 pb-3">
          <h2 className="font-serif text-2xl font-normal text-ink">
            {activeInstance.domain === "opsd"
              ? "Inspected Hourly Records"
              : "Inspected Routing Nodes"}
          </h2>
          <span className="font-mono text-xs text-graphite">
            {report.findings.length > 0
              ? "Showing flagged records first (up to 10 rows)"
              : "Showing leading 10 records"}
          </span>
        </div>

        <div
          tabIndex={0}
          role="region"
          aria-labelledby="playground-preview-caption"
          className="atlas-table-region"
        >
          {activeInstance.domain === "opsd" ? (
            <table className="w-full border-collapse text-left font-mono text-xs tabular-nums">
              <caption id="playground-preview-caption" className="sr-only">
                Sample or offending hourly records from the active OPSD dataset
              </caption>
              <thead>
                <tr className="border-b border-ink/15 text-[10px] font-medium uppercase tracking-[0.12em] text-graphite">
                  <th scope="col" className="py-3 pr-4">
                    Hour
                  </th>
                  <th scope="col" className="px-4 py-3">
                    UTC Timestamp
                  </th>
                  <th scope="col" className="px-4 py-3 text-right">
                    Load (MW)
                  </th>
                  <th scope="col" className="px-4 py-3 text-right">
                    Solar (MW)
                  </th>
                  <th scope="col" className="px-4 py-3 text-right">
                    Wind (MW)
                  </th>
                  <th scope="col" className="py-3 pl-4 text-right">
                    Price (EUR/MWh)
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-ink/15">
                {opsdPreviewRows.map((row) => (
                  <tr
                    key={`${row.hour}-${row.rec.timestamp}`}
                    className={
                      row.missingPrice || row.negLoad || row.overCap
                        ? "bg-[rgba(185,28,28,0.04)]"
                        : row.negPrice
                          ? "bg-[rgba(180,83,9,0.04)]"
                          : ""
                    }
                  >
                    <th scope="row" className="py-2.5 pr-4 font-medium text-ink">
                      H{row.hour}
                    </th>
                    <td className="px-4 py-2.5 text-graphite">
                      {row.rec.timestamp}
                    </td>
                    <td
                      className={`px-4 py-2.5 text-right ${
                        row.negLoad || row.overCap
                          ? "font-semibold text-vermilion"
                          : "text-ink"
                      }`}
                    >
                      {row.rec.load_mw === null
                        ? "NaN"
                        : formatNumber(row.rec.load_mw, 1)}
                    </td>
                    <td className="px-4 py-2.5 text-right text-ink">
                      {row.rec.solar_mw === null
                        ? "NaN"
                        : formatNumber(row.rec.solar_mw, 1)}
                    </td>
                    <td className="px-4 py-2.5 text-right text-ink">
                      {row.rec.wind_mw === null
                        ? "NaN"
                        : formatNumber(row.rec.wind_mw, 1)}
                    </td>
                    <td
                      className={`py-2.5 pl-4 text-right font-medium ${
                        row.missingPrice
                          ? "font-semibold text-vermilion"
                          : row.negPrice
                            ? "font-semibold text-ochre"
                            : "text-ink"
                      }`}
                    >
                      {row.rec.price_eur_mwh === null
                        ? "NaN (MISSING)"
                        : row.rec.price_eur_mwh.toFixed(2)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <table className="w-full border-collapse text-left font-mono text-xs tabular-nums">
              <caption id="playground-preview-caption" className="sr-only">
                Sample or offending nodes from the active CVRP dataset
              </caption>
              <thead>
                <tr className="border-b border-ink/15 text-[10px] font-medium uppercase tracking-[0.12em] text-graphite">
                  <th scope="col" className="py-3 pr-4">
                    Row
                  </th>
                  <th scope="col" className="px-4 py-3">
                    Node ID
                  </th>
                  <th scope="col" className="px-4 py-3 text-right">
                    Coord (X, Y)
                  </th>
                  <th scope="col" className="px-4 py-3 text-right">
                    Demand
                  </th>
                  <th scope="col" className="px-4 py-3 text-right">
                    Truck Cap
                  </th>
                  <th scope="col" className="py-3 pl-4 text-right">
                    Flag
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-ink/15">
                {cvrpPreviewRows.map((row) => (
                  <tr
                    key={`${row.rowNum}-${row.node.node_id}`}
                    className={
                      row.hasIssue ? "bg-[rgba(185,28,28,0.04)]" : ""
                    }
                  >
                    <th
                      scope="row"
                      className="py-2.5 pr-4 font-normal text-graphite"
                    >
                      #{row.rowNum}
                    </th>
                    <td className="px-4 py-2.5 font-semibold text-ink">
                      {row.node.node_id}
                      {row.isDepot && (
                        <span className="ml-2 text-[10px] font-normal uppercase text-cobalt">
                          Depot
                        </span>
                      )}
                    </td>
                    <td
                      className={`px-4 py-2.5 text-right ${
                        row.dupCoord ? "font-semibold text-vermilion" : "text-ink"
                      }`}
                    >
                      ({row.node.x}, {row.node.y})
                    </td>
                    <td
                      className={`px-4 py-2.5 text-right ${
                        row.overCap || row.badDepot || row.badDemand
                          ? "font-semibold text-vermilion"
                          : "text-ink"
                      }`}
                    >
                      {row.node.demand === null ? "MISSING" : row.node.demand}
                    </td>
                    <td className="px-4 py-2.5 text-right text-graphite">
                      {activeInstance.capacity}
                    </td>
                    <td className="py-2.5 pl-4 text-right">
                      {row.hasIssue ? (
                        <span className="font-semibold text-vermilion">
                          INVALID
                        </span>
                      ) : (
                        <span className="text-forest">OK</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </section>
    </div>
  );
}
