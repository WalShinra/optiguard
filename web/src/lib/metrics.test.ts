import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  loadBenchmarks,
  loadCvrpReport,
  loadMultiseedStats,
  loadOpsdReport,
  loadProvenance,
} from "./data.ts";
import {
  buildAlignedHistogram,
  buildBksRoutes,
  buildEmpiricalEcdfComparison,
  computeEnergyPeakSummary,
  computePowerAxisMaxMw,
  computePsiGaugePct,
  computeTotalOpsdSavingsEur,
  formatEur,
  formatFleetUsageStatus,
  formatGapPct,
  formatNumber,
  formatPValue,
  formatPValueClause,
  formatStopCount,
  resolveOpsdSolverLabel,
} from "./metrics.ts";

describe("OptiGuard web data loaders and metrics", () => {
  it("loads benchmarks.json with 5 OPSD weeks, 5 CVRP instances, ALNS-MIP, Held-Karp bounds, and topology drift", () => {
    const benchmarks = loadBenchmarks();
    const provenance = loadProvenance();
    assert.equal(benchmarks.opsd.summary.length, 5);
    assert.equal(benchmarks.cvrp.summary.length, 5);
    assert.equal(benchmarks.opsd.drift.status, "HIGH_DRIFT");
    assert.equal(benchmarks.cvrp.drift.status, "HIGH_DRIFT");
    assert.equal(provenance.dataset_checksums.length, 15);
    assert.equal(provenance.gate_specification.synthetic_data_used, false);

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

    assert.ok(benchmarks.cvrp.topology_drift !== undefined);
    assert.equal(benchmarks.cvrp.topology_drift.baseline_name, "A-n60-k9");
    assert.equal(benchmarks.cvrp.topology_drift.target_name, "X-n101-k25");
    assert.ok(
      (benchmarks.cvrp.topology_drift.data_drift.clark_evans_target ?? 1) <
        (benchmarks.cvrp.topology_drift.data_drift.clark_evans_baseline ?? 0)
    );

    assert.ok(benchmarks.cvrp.convergence_profiles !== undefined);
    const expectedInstances = [
      "A-n32-k5",
      "A-n45-k6",
      "A-n60-k9",
      "X-n101-k25",
      "X-n115-k10",
    ] as const;
    const ortoolsMetas = [
      "GUIDED_LOCAL_SEARCH",
      "SIMULATED_ANNEALING",
      "TABU_SEARCH",
    ] as const;
    const allMetas = [...ortoolsMetas, "OPTIGUARD_ALNS_MIP"] as const;

    for (const key of expectedInstances) {
      const profile = benchmarks.cvrp.convergence_profiles[key];
      assert.ok(profile !== undefined);
      assert.equal(profile.instance_name, key);
      assert.ok(profile.best_metaheuristic !== null);
      assert.ok(allMetas.includes(profile.best_metaheuristic));
      assert.ok(
        profile.held_karp_lb !== null &&
          profile.bks_cost !== null &&
          profile.held_karp_lb <= profile.bks_cost
      );

      const ortoolsCosts: number[] = [];
      for (const meta of allMetas) {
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
        if (meta !== "OPTIGUARD_ALNS_MIP") {
          ortoolsCosts.push(mp.final_cost);
        }
      }

      const summaryRow = benchmarks.cvrp.summary.find((r) => r.instance === key);
      assert.ok(summaryRow !== undefined);
      assert.equal(summaryRow.ortools_cost, Math.min(...ortoolsCosts));
      assert.equal(
        summaryRow.alns_mip_cost,
        profile.metaheuristics.OPTIGUARD_ALNS_MIP?.final_cost
      );
      assert.ok(
        summaryRow.alns_mip_cost !== null &&
          summaryRow.ortools_cost !== null &&
          summaryRow.alns_mip_cost <= summaryRow.ortools_cost
      );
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

  it("loads OPSD 4-regime cost hierarchy, negative-price WARN week, and KKT certificates", () => {
    const opsd = loadOpsdReport();
    const rawInstance = opsd.instances.de_lu_raw_issues;
    assert.equal(rawInstance.audit.status, "FAIL");
    assert.equal(rawInstance.solvers.ortools.status, "BLOCKED");
    assert.equal(rawInstance.raw_records?.length, 168);

    const missingPrices =
      rawInstance.raw_records?.filter((r) => r.price_eur_mwh === null) ?? [];
    assert.equal(missingPrices.length, 2);

    assert.equal(opsd.instances.de_lu_spring_neg_2020.audit.status, "WARN");
    assert.equal(
      opsd.instances.de_lu_spring_neg_2020.solvers.ortools.metrics.solver_backend,
      "CBC+GLOP"
    );

    for (const key of [
      "de_lu_summer_2020",
      "de_lu_winter_2020",
      "de_lu_spring_neg_2020",
      "dk_1_summer_2020",
    ] as const) {
      const week = opsd.instances[key];
      assert.ok(week.audit.status === "PASS" || week.audit.status === "WARN");
      assert.equal(week.solvers.ortools.schedule.length, 168);
      assert.equal(week.solvers.ortools.metrics.kkt_certified, true);

      const gCost = week.solvers.greedy.objective_value!;
      const qCost = week.solvers.quantile_arb!.objective_value!;
      const mpcCost = week.solvers.rolling_mpc!.objective_value!;
      const lpCost = week.solvers.ortools.objective_value!;
      assert.ok(gCost > qCost);
      assert.ok(qCost > mpcCost);
      assert.ok(mpcCost >= lpCost);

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

  it("computes aligned histograms and empirical ECDF + KS supremum coordinates", () => {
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

    const ecdf = buildEmpiricalEcdfComparison([10, 20, 30, 40], [30, 40, 50, 60]);
    assert.equal(ecdf.minX, 10);
    assert.equal(ecdf.maxX, 60);
    assert.equal(ecdf.ksStatistic, 0.5);
    assert.equal(ecdf.wasserstein1, 20);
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
    assert.ok(totalSavings > 4300000);
    assert.match(formatEur(totalSavings), /^€[\d,]+$/);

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

  it("computes dynamic OPSD power axis max per region and Set A fixed vs Set X free fleet status", () => {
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

    const x101Fixed = formatFleetUsageStatus(26, 25, true);
    assert.equal(x101Fixed.withinTarget, false);
    assert.equal(x101Fixed.excess, 1);

    const x101Free = formatFleetUsageStatus(26, 25, false);
    assert.equal(x101Free.withinTarget, true);
    assert.equal(x101Free.label, "Free fleet (+1 vs cap LB)");

    const a32Status = formatFleetUsageStatus(5, 5, true);
    assert.equal(a32Status.withinTarget, true);
    assert.equal(a32Status.excess, 0);
    assert.equal(a32Status.label, "Within target fleet");
  });

  it("loads 30-seed multiseed_stats.json and formats p-values and OPSD solver labels cleanly", () => {
    const multiseed = loadMultiseedStats();
    assert.ok(multiseed !== null);
    assert.equal(multiseed.solver_parameters.num_seeds, 30);
    assert.equal(multiseed.instances.length, 5);
    assert.equal(multiseed.aggregate.total_runs, 150);
    assert.equal(multiseed.aggregate.feasible_runs, 150);

    assert.equal(formatPValue(0, null), "< 1e-6");
    assert.equal(formatPValue(1e-9, "0.0"), "< 1e-6");
    assert.equal(formatPValue(1e-6, "< 1e-6"), "< 1e-6");
    assert.equal(formatPValue(0.016983, "0.0170"), "0.0170");
    assert.equal(formatPValueClause(0, null), "p < 1e-6");
    assert.equal(formatPValueClause(0.016983, "0.0170"), "p = 0.0170");

    assert.equal(resolveOpsdSolverLabel("GLOP", "GLOP"), "GLOP LP");
    assert.equal(resolveOpsdSolverLabel("CBC+GLOP", "CBC+GLOP"), "CBC+GLOP");
    assert.equal(resolveOpsdSolverLabel("GLOP", "CBC+GLOP"), "GLOP LP / CBC+GLOP");
  });
});
