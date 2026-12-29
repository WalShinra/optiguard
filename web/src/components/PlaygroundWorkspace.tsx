"use client";

import { useMemo, useRef, useState } from "react";
import type { PlaygroundPreset, PlaygroundPresetKey } from "@/lib/data";
import {
  auditGateInstance,
  getGateVerdict,
  getSolverImpact,
  injectCvrpDuplicateNodeCoords,
  injectCvrpOverCapacityDemand,
  injectOpsdDstNaNs,
  injectOpsdExtremeNegativePrice,
  parseUploadedFile,
  type CvrpGateInstance,
  type GateInstance,
  type OpsdGateInstance,
} from "@/lib/dataGate";
import { formatNumber } from "@/lib/metrics";
import { StatusBadge } from "./StatusBadge";

interface PlaygroundWorkspaceProps {
  presets: Record<PlaygroundPresetKey, PlaygroundPreset>;
}

const PRESET_ORDER: PlaygroundPresetKey[] = [
  "de_lu_summer_2020",
  "de_lu_raw_issues",
  "A-n32-k5",
  "X-n101-k25",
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
  >("de_lu_summer_2020");
  const [baseInstance, setBaseInstance] = useState<GateInstance>(() =>
    cloneInstance(presets.de_lu_summer_2020.instance)
  );
  const [activeInstance, setActiveInstance] = useState<GateInstance>(() =>
    cloneInstance(presets.de_lu_summer_2020.instance)
  );
  const [uploadedFilename, setUploadedFilename] = useState<string | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [injectedLog, setInjectedLog] = useState<string[]>([]);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const report = useMemo(
    () => auditGateInstance(activeInstance),
    [activeInstance]
  );
  const verdict = getGateVerdict(report);

  function selectPreset(key: PlaygroundPresetKey) {
    const fresh = cloneInstance(presets[key].instance);
    setSelectedPreset(key);
    setBaseInstance(fresh);
    setActiveInstance(cloneInstance(fresh));
    setUploadedFilename(null);
    setUploadError(null);
    setInjectedLog([]);
  }

  function handleReset() {
    setActiveInstance(cloneInstance(baseInstance));
    setUploadError(null);
    setInjectedLog([]);
  }

  async function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = parseUploadedFile(file.name, text);
      setSelectedPreset("upload");
      setUploadedFilename(file.name);
      setBaseInstance(cloneInstance(parsed));
      setActiveInstance(cloneInstance(parsed));
      setUploadError(null);
      setInjectedLog([]);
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

  function applyOpsdFault(
    label: string,
    mutator: (inst: OpsdGateInstance) => OpsdGateInstance
  ) {
    setUploadError(null);
    if (activeInstance.domain === "opsd") {
      setActiveInstance(mutator(activeInstance));
      setInjectedLog((prev) => [...prev, label]);
    } else {
      const freshSummer = cloneInstance(
        presets.de_lu_summer_2020.instance
      ) as OpsdGateInstance;
      setSelectedPreset("de_lu_summer_2020");
      setUploadedFilename(null);
      setBaseInstance(cloneInstance(freshSummer));
      setActiveInstance(mutator(freshSummer));
      setInjectedLog([label]);
    }
  }

  function applyCvrpFault(
    label: string,
    mutator: (inst: CvrpGateInstance) => CvrpGateInstance
  ) {
    setUploadError(null);
    if (activeInstance.domain === "cvrp") {
      setActiveInstance(mutator(activeInstance));
      setInjectedLog((prev) => [...prev, label]);
    } else {
      const freshA32 = cloneInstance(
        presets["A-n32-k5"].instance
      ) as CvrpGateInstance;
      setSelectedPreset("A-n32-k5");
      setUploadedFilename(null);
      setBaseInstance(cloneInstance(freshA32));
      setActiveInstance(mutator(freshA32));
      setInjectedLog([label]);
    }
  }

  // Extract offending or preview rows for direct telemetry inspection
  const opsdPreviewRows = useMemo(() => {
    if (activeInstance.domain !== "opsd") return [];
    const cap = activeInstance.system.installed_thermal_capacity_mw;
    const flagged = activeInstance.records
      .map((rec, idx) => {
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
    return (onlyFlagged.length > 0 ? onlyFlagged : flagged).slice(0, 12);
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
    return (onlyFlagged.length > 0 ? onlyFlagged : flagged).slice(0, 12);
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

  return (
    <div className="space-y-10">
      {/* Editorial Header */}
      <header className="space-y-4 border-b border-ink/20 pb-8">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
          <div className="space-y-1.5">
            <div className="font-mono text-[10px] font-medium uppercase tracking-[0.14em] text-cobalt">
              CLIENT-SIDE PRE-SOLVE DATA GATE · ZERO-BACKEND EXECUTION
            </div>
            <h1 className="font-serif text-4xl font-normal tracking-[-0.02em] text-ink sm:text-5xl">
              Data Gate Playground
            </h1>
            <p className="max-w-[66ch] text-sm leading-relaxed text-graphite">
              Test the exact OptiGuard OPSD and CVRP validation rules live in
              the browser. Load a real public dataset, upload a local .json or
              .vrp file, or inject faults to inspect how the gate halts invalid
              solver runs.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <label
              htmlFor="playground-file-upload"
              className="atlas-btn inline-flex cursor-pointer items-center px-4 py-2.5 font-mono text-xs font-medium"
            >
              Upload .json or .vrp
            </label>
            <input
              ref={fileInputRef}
              id="playground-file-upload"
              type="file"
              accept=".json,.vrp,application/json,text/plain"
              onChange={handleFileChange}
              className="sr-only"
            />
            <button
              type="button"
              onClick={handleReset}
              className="atlas-btn px-4 py-2.5 font-mono text-xs font-medium"
            >
              Reset
            </button>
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

      {/* Controls Band: Presets + One-Click Fault Injection */}
      <section
        aria-label="Dataset presets and fault injection controls"
        className="grid grid-cols-1 gap-8 border-b border-ink/20 pb-8 lg:grid-cols-12"
      >
        {/* Presets (5 cols) */}
        <div className="space-y-3 lg:col-span-5 lg:border-r lg:border-ink/15 lg:pr-8">
          <div className="flex items-baseline justify-between">
            <h2 className="font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-graphite">
              1. Load Real Public Preset
            </h2>
            {uploadedFilename && (
              <span className="font-mono text-[11px] text-cobalt">
                File: {uploadedFilename}
              </span>
            )}
          </div>
          <div
            className="grid grid-cols-1 gap-2 sm:grid-cols-2"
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

        {/* Fault Injectors (7 cols) */}
        <div className="space-y-3 lg:col-span-7">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-graphite">
              2. One-Click Fault Injection
            </h2>
            <span className="font-mono text-[11px] text-graphite">
              {injectedLog.length === 0
                ? "Unmodified baseline loaded"
                : `${injectedLog.length} fault injection(s) applied`}
            </span>
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <button
              type="button"
              onClick={() =>
                applyOpsdFault(
                  "Injected 2 DST NaN price timestamps",
                  injectOpsdDstNaNs
                )
              }
              className="atlas-btn flex flex-col items-start gap-0.5 px-3 py-2.5 text-left"
            >
              <span className="font-mono text-xs font-semibold text-ink">
                Inject 2 DST NaN timestamps
              </span>
              <span className="font-mono text-[10px] text-graphite">
                OPSD · Triggers OPSD_MISSING_VALUE (ERROR)
              </span>
            </button>

            <button
              type="button"
              onClick={() =>
                applyCvrpFault(
                  "Injected customer demand exceeding truck capacity",
                  injectCvrpOverCapacityDemand
                )
              }
              className="atlas-btn flex flex-col items-start gap-0.5 px-3 py-2.5 text-left"
            >
              <span className="font-mono text-xs font-semibold text-ink">
                Inject demand exceeding truck capacity
              </span>
              <span className="font-mono text-[10px] text-graphite">
                CVRP · Triggers CVRP_DEMAND_EXCEEDS_CAPACITY (ERROR)
              </span>
            </button>

            <button
              type="button"
              onClick={() =>
                applyOpsdFault(
                  "Injected extreme negative price (-85.50 EUR/MWh)",
                  injectOpsdExtremeNegativePrice
                )
              }
              className="atlas-btn flex flex-col items-start gap-0.5 px-3 py-2.5 text-left"
            >
              <span className="font-mono text-xs font-semibold text-ink">
                Inject extreme negative price
              </span>
              <span className="font-mono text-[10px] text-graphite">
                OPSD · Triggers OPSD_NEGATIVE_PRICE (WARNING)
              </span>
            </button>

            <button
              type="button"
              onClick={() =>
                applyCvrpFault(
                  "Injected duplicate node coordinates",
                  injectCvrpDuplicateNodeCoords
                )
              }
              className="atlas-btn flex flex-col items-start gap-0.5 px-3 py-2.5 text-left"
            >
              <span className="font-mono text-xs font-semibold text-ink">
                Inject duplicate node coordinates
              </span>
              <span className="font-mono text-[10px] text-graphite">
                CVRP · Triggers CVRP_DUPLICATE_NODE &amp; COORDS (ERROR)
              </span>
            </button>
          </div>

          {injectedLog.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 pt-1 font-mono text-[11px] text-graphite">
              <span className="uppercase tracking-[0.08em]">Active faults:</span>
              {injectedLog.map((entry, idx) => (
                <span
                  key={`${entry}-${idx}`}
                  className="border-b border-ochre pb-0.5 text-ink"
                >
                  {entry}
                </span>
              ))}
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
                  ? "Solver allowed with warnings"
                  : "Solver allowed cleanly"}
            </div>
          </div>

          <div className="lg:px-6">
            <div className="font-mono text-[10px] font-medium uppercase tracking-[0.12em] text-graphite">
              Findings Count
            </div>
            <div className="mt-2 font-serif text-4xl font-normal leading-none tracking-[-0.02em] tabular-nums text-ink">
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
                    : "N/A"}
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
            bounds are valid for OR-Tools execution.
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
              ? "Showing flagged records first (up to 12 rows)"
              : "Showing leading 12 records"}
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
                    <th scope="row" className="py-2.5 pr-4 font-normal text-graphite">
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
                      {row.overCap ? (
                        <span className="font-semibold text-vermilion">
                          EXCEEDS CAP
                        </span>
                      ) : row.dupId || row.dupCoord ? (
                        <span className="font-semibold text-vermilion">
                          DUPLICATE
                        </span>
                      ) : row.badDepot ? (
                        <span className="font-semibold text-vermilion">
                          NONZERO DEPOT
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
