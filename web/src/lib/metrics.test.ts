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
  computePowerAxisMaxMw,
  computePsiGaugePct,
  computeTotalOpsdSavingsEur,
  formatEur,
  formatFleetUsageStatus,
  formatGapPct,
  formatNumber,
  formatStopCount,
} from "./metrics.ts";

describe("OptiGuard web data loaders and metrics", () => {
  it("loads benchmarks.json with both domains, cross-country drift, and convergence profiles", () => {
    const benchmarks = loadBenchmarks();
    assert.equal(benchmarks.opsd.summary.length, 4);
    assert.equal(benchmarks.cvrp.summary.length, 5);
    assert.equal(benchmarks.opsd.drift.status, "HIGH_DRIFT");
    assert.equal(benchmarks.cvrp.drift.status, "HIGH_DRIFT");

    assert.ok(benchmarks.opsd.cross_country_drift !== undefined);
    assert.equal(
      benchmarks.opsd.cross_country_drift.baseline_name,
      "de_lu_summer_2020"
    );
    assert.equal(
      benchmarks.opsd.cross_country_drift.target_name,
      "dk_1_summer_2020"
    );
    assert.equal(benchmarks.opsd.cross_country_drift.status, "HIGH_DRIFT");
    assert.ok(benchmarks.opsd.cross_country_drift.data_drift.demand_psi >= 0.25);

    assert.ok(benchmarks.cvrp.convergence_profiles !== undefined);
    const expectedInstances = [
      "A-n32-k5",
      "A-n45-k6",
      "A-n60-k9",
      "X-n101-k25",
      "X-n115-k10",
    ] as const;
    const expectedMetas = [
      "GUIDED_LOCAL_SEARCH",
      "SIMULATED_ANNEALING",
      "TABU_SEARCH",
    ] as const;

    for (const key of expectedInstances) {
      const profile = benchmarks.cvrp.convergence_profiles[key];
      assert.ok(profile !== undefined);
      assert.equal(profile.instance_name, key);
      assert.ok(profile.best_metaheuristic !== null);
      assert.ok(expectedMetas.includes(profile.best_metaheuristic));

      const feasibleCosts: number[] = [];
      for (const meta of expectedMetas) {
        const mp = profile.metaheuristics[meta];
        assert.ok(mp !== undefined);
        assert.equal(mp.metaheuristic, meta);
        assert.equal(mp.feasible, true);
        assert.ok(mp.final_cost !== null && profile.bks_cost !== null);
        assert.ok(mp.final_cost >= profile.bks_cost);
        assert.ok(mp.runtime_ms > 0);
        assert.ok(mp.trajectory.length >= 1);
        assert.equal(
          mp.trajectory[mp.trajectory.length - 1].cost,
          mp.final_cost
        );
        for (let i = 1; i < mp.trajectory.length; i += 1) {
          assert.ok(
            mp.trajectory[i].elapsed_ms >= mp.trajectory[i - 1].elapsed_ms
          );
          assert.ok(mp.trajectory[i].cost < mp.trajectory[i - 1].cost);
        }
        feasibleCosts.push(mp.final_cost);
      }

      const summaryRow = benchmarks.cvrp.summary.find((r) => r.instance === key);
      assert.ok(summaryRow !== undefined);
      assert.equal(summaryRow.ortools_cost, Math.min(...feasibleCosts));
      assert.equal(summaryRow.best_metaheuristic, profile.best_metaheuristic);
    }
  });

  it("reconstructs CVRPLIB Set A and Set X BKS routes matching exact published costs", () => {
    const cvrp = loadCvrpReport();
    for (const key of [
      "A-n32-k5",
      "A-n45-k6",
      "A-n60-k9",
      "X-n101-k25",
      "X-n115-k10",
    ] as const) {
      const instance = cvrp.instances[key];
      const routes = buildBksRoutes(instance);
      assert.equal(routes.length, instance.bks?.routes.length);
      const totalDistance = routes.reduce((acc, r) => acc + r.distance, 0);
      assert.equal(totalDistance, instance.bks?.cost);
      for (const route of routes) {
        assert.ok(route.load <= instance.capacity);
        assert.equal(route.node_ids[0], instance.depot_id);
        assert.equal(
          route.node_ids[route.node_ids.length - 1],
          instance.depot_id
        );
      }
    }
  });

  it("loads OPSD raw issues telemetry and GLOP LP shadow prices for all valid weeks", () => {
    const opsd = loadOpsdReport();
    const rawInstance = opsd.instances.de_lu_raw_issues;
    assert.equal(rawInstance.audit.status, "FAIL");
    assert.equal(rawInstance.solvers.ortools.status, "BLOCKED");
    assert.equal(rawInstance.raw_records?.length, 168);

    const missingPrices =
      rawInstance.raw_records?.filter((r) => r.price_eur_mwh === null) ?? [];
    assert.equal(missingPrices.length, 2);

    for (const key of [
      "de_lu_summer_2020",
      "de_lu_winter_2020",
      "dk_1_summer_2020",
    ] as const) {
      const week = opsd.instances[key];
      assert.equal(week.audit.status, "PASS");
      assert.equal(week.solvers.ortools.schedule.length, 168);
      for (const hour of week.solvers.ortools.schedule) {
        assert.equal(typeof hour.shadow_price_eur_mwh, "number");
        assert.ok(Number.isFinite(hour.shadow_price_eur_mwh));
      }
      const peak = computeEnergyPeakSummary(
        week.solvers.greedy.schedule,
        week.solvers.ortools.schedule
      );
      assert.ok(peak !== null);
      assert.ok(peak.peakShavingMw >= 0);
    }

    const dk1Divergent = opsd.instances.dk_1_summer_2020.solvers.ortools.schedule.filter(
      (h) =>
        typeof h.shadow_price_eur_mwh === "number" &&
        Math.abs(h.shadow_price_eur_mwh - h.price_eur_mwh) > 0.01
    );
    assert.ok(dk1Divergent.length > 0);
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
    assert.ok(
      priceBins.every((b) => b.label.startsWith("€") || b.label.startsWith("-€"))
    );
  });

  it("keeps OPSD savings sum, BKS gap rounding, stop grammar, and PSI scale consistent", () => {
    const benchmarks = loadBenchmarks();
    const cvrp = loadCvrpReport();
    const totalSavings = computeTotalOpsdSavingsEur(benchmarks.opsd.summary);
    const expectedSavings = benchmarks.opsd.summary.reduce(
      (acc, row) => acc + (row.savings_eur !== null ? Math.round(row.savings_eur) : 0),
      0
    );
    assert.equal(totalSavings, expectedSavings);
    assert.ok(totalSavings > 0);
    assert.match(formatEur(totalSavings), /^€[\d,]+$/);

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

  it("computes dynamic OPSD power axis max per region and exact CVRP fleet usage status", () => {
    const opsd = loadOpsdReport();
    const dk1Max = computePowerAxisMaxMw(
      opsd.instances.dk_1_summer_2020.solvers.ortools.schedule.flatMap((h) => [
        h.load_mw,
        h.solar_mw,
        h.wind_mw,
      ])
    );
    const deSummerMax = computePowerAxisMaxMw(
      opsd.instances.de_lu_summer_2020.solvers.ortools.schedule.flatMap((h) => [
        h.load_mw,
        h.solar_mw,
        h.wind_mw,
      ])
    );
    const deWinterMax = computePowerAxisMaxMw(
      opsd.instances.de_lu_winter_2020.solvers.ortools.schedule.flatMap((h) => [
        h.load_mw,
        h.solar_mw,
        h.wind_mw,
      ])
    );

    assert.equal(dk1Max, 3000);
    assert.equal(deSummerMax, 70000);
    assert.equal(deWinterMax, 80000);

    const x101Status = formatFleetUsageStatus(26, 25);
    assert.equal(x101Status.withinTarget, false);
    assert.equal(x101Status.excess, 1);
    assert.equal(x101Status.label, "Exceeds target fleet (+1)");

    const a32Status = formatFleetUsageStatus(5, 5);
    assert.equal(a32Status.withinTarget, true);
    assert.equal(a32Status.excess, 0);
    assert.equal(a32Status.label, "Within target fleet");
  });
});

