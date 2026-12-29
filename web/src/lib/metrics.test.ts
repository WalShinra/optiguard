import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  loadBenchmarks,
  loadCvrpReport,
  loadOpsdReport,
} from "./data.ts";
import {
  buildAlignedHistogram,
  buildBksRoutes,
  computeEnergyPeakSummary,
  computePsiGaugePct,
  computeTotalOpsdSavingsEur,
  formatEur,
  formatGapPct,
  formatNumber,
  formatStopCount,
} from "./metrics.ts";

describe("OptiGuard web data loaders and metrics", () => {
  it("loads benchmarks.json with both domains and drift reports", () => {
    const benchmarks = loadBenchmarks();
    assert.equal(benchmarks.opsd.summary.length, 3);
    assert.equal(benchmarks.cvrp.summary.length, 3);
    assert.equal(benchmarks.opsd.drift.status, "HIGH_DRIFT");
    assert.equal(benchmarks.cvrp.drift.status, "HIGH_DRIFT");
  });

  it("reconstructs CVRPLIB BKS routes matching exact published costs", () => {
    const cvrp = loadCvrpReport();
    for (const key of ["A-n32-k5", "A-n45-k6", "A-n60-k9"] as const) {
      const instance = cvrp.instances[key];
      const routes = buildBksRoutes(instance);
      assert.equal(routes.length, instance.bks?.routes.length);
      const totalDistance = routes.reduce((acc, r) => acc + r.distance, 0);
      assert.equal(totalDistance, instance.bks?.cost);
      for (const route of routes) {
        assert.ok(route.load <= instance.capacity);
        assert.equal(route.node_ids[0], instance.depot_id);
        assert.equal(route.node_ids[route.node_ids.length - 1], instance.depot_id);
      }
    }
  });

  it("loads OPSD raw issues telemetry alongside blocked Data Gate report", () => {
    const opsd = loadOpsdReport();
    const rawInstance = opsd.instances.de_lu_raw_issues;
    assert.equal(rawInstance.audit.status, "FAIL");
    assert.equal(rawInstance.solvers.ortools.status, "BLOCKED");
    assert.equal(rawInstance.raw_records?.length, 168);

    const missingPrices =
      rawInstance.raw_records?.filter((r) => r.price_eur_mwh === null) ?? [];
    assert.equal(missingPrices.length, 2);

    const summer = opsd.instances.de_lu_summer_2020;
    const peak = computeEnergyPeakSummary(
      summer.solvers.greedy.schedule,
      summer.solvers.ortools.schedule
    );
    assert.ok(peak !== null);
    assert.ok(peak.peakShavingMw >= 0);
  });

  it("computes aligned percentage histograms summing to ~100% with currency prefix", () => {
    const bins = buildAlignedHistogram([10, 20, 30, 40], [15, 25, 35, 45], 4);
    assert.equal(bins.length, 4);
    const sumBase = bins.reduce((acc, b) => acc + b.baselinePct, 0);
    const sumTarget = bins.reduce((acc, b) => acc + b.targetPct, 0);
    assert.ok(Math.abs(sumBase - 100) < 0.5);
    assert.ok(Math.abs(sumTarget - 100) < 0.5);

    const priceBins = buildAlignedHistogram([0, 7, 13, 28], [-5, 10, 20, 35], {
      binCount: 4,
      unitPrefix: "€",
    });
    assert.equal(priceBins[0].label, "-€5");
    assert.ok(priceBins.every((b) => b.label.startsWith("€") || b.label.startsWith("-€")));
  });

  it("keeps OPSD savings sum, BKS gap rounding, stop grammar, and PSI scale consistent", () => {
    const benchmarks = loadBenchmarks();
    const cvrp = loadCvrpReport();
    const totalSavings = computeTotalOpsdSavingsEur(benchmarks.opsd.summary);
    assert.equal(totalSavings, 1863405);
    assert.equal(formatEur(totalSavings), "€1,863,405");

    const a45 = benchmarks.cvrp.summary.find((row) => row.instance === "A-n45-k6");
    assert.ok(a45 !== undefined);
    assert.ok(a45.ortools_gap_pct !== null);
    assert.ok(a45.greedy_gap_pct !== null);

    const overviewGapText = formatGapPct(a45.ortools_gap_pct);
    const logisticsGapText = formatGapPct(
      cvrp.instances["A-n45-k6"].solvers.ortools.gap_to_bks_pct
    );
    assert.match(overviewGapText, /^\d+\.\d{2}%$/);
    assert.equal(overviewGapText, logisticsGapText);
    assert.ok(a45.ortools_gap_pct >= 0);
    assert.ok(a45.ortools_gap_pct <= a45.greedy_gap_pct);

    for (const row of benchmarks.cvrp.summary) {
      const reportInst =
        cvrp.instances[row.instance as keyof typeof cvrp.instances];
      assert.ok(reportInst !== undefined);
      assert.ok(row.ortools_gap_pct !== null && row.greedy_gap_pct !== null);
      assert.match(formatGapPct(row.ortools_gap_pct), /^\d+\.\d{2}%$/);
      assert.equal(
        formatGapPct(row.ortools_gap_pct),
        formatGapPct(reportInst.solvers.ortools.gap_to_bks_pct)
      );
      assert.ok(row.ortools_gap_pct >= 0);
      assert.ok(row.ortools_gap_pct <= row.greedy_gap_pct);
    }

    assert.equal(formatNumber(1354), "1,354");

    assert.equal(formatStopCount(1), "1 stop");
    assert.equal(formatStopCount(6), "6 stops");

    assert.ok(computePsiGaugePct(0.3336) > 25);
    assert.equal(computePsiGaugePct(3.3251), 100);
  });
});
