import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { solveCvrpBrowser, solveOpsdBrowser } from "./browserSolver.ts";
import { loadCvrpReport, loadOpsdReport, loadPlaygroundPresets } from "./data.ts";
import {
  auditCvrp,
  auditGateInstance,
  getGateVerdict,
  getSolverImpact,
  parseOpsdJson,
  parseUploadedFile,
  parseVrpText,
  serializeVrpText,
  type CvrpGateInstance,
  type OpsdGateInstance,
} from "./dataGate.ts";

describe("Client-side Pre-Solve Data Gate and Browser Solver", () => {
  it("matches Python gate verdicts and counts on all 6 real Playground presets", () => {
    const presets = loadPlaygroundPresets();
    const opsdReport = loadOpsdReport();
    const cvrpReport = loadCvrpReport();

    for (const key of [
      "de_lu_summer_2020",
      "de_lu_spring_neg_2020",
      "de_lu_raw_issues",
    ] as const) {
      const tsAudit = auditGateInstance(presets[key].instance);
      const pyAudit = opsdReport.instances[key].audit;
      assert.equal(tsAudit.status, pyAudit.status);
      assert.equal(tsAudit.error_count, pyAudit.error_count);
      assert.equal(tsAudit.warning_count, pyAudit.warning_count);
      assert.equal(tsAudit.summary.missing_cells, pyAudit.summary.missing_cells);
      assert.equal(
        tsAudit.summary.negative_price_hours,
        pyAudit.summary.negative_price_hours
      );
      assert.deepEqual(
        tsAudit.findings.map((f) => f.code),
        pyAudit.findings.map((f) => f.code)
      );
    }

    assert.equal(
      getGateVerdict(auditGateInstance(presets.de_lu_summer_2020.instance)),
      "PASS"
    );
    assert.equal(
      getGateVerdict(auditGateInstance(presets.de_lu_spring_neg_2020.instance)),
      "WARN"
    );
    assert.equal(
      getGateVerdict(auditGateInstance(presets.de_lu_raw_issues.instance)),
      "BLOCKED"
    );
    assert.ok(getSolverImpact("OPSD_MISSING_VALUE").length > 20);

    for (const key of ["A-n32-k5", "A-n60-k9", "X-n101-k25"] as const) {
      const tsAudit = auditGateInstance(presets[key].instance);
      const pyAudit = cvrpReport.instances[key].audit;
      assert.equal(tsAudit.status, pyAudit.status);
      assert.equal(tsAudit.error_count, 0);
      assert.equal(tsAudit.summary.total_demand, pyAudit.summary.total_demand);
      assert.equal(
        tsAudit.summary.fleet_utilization_lower_bound_pct,
        pyAudit.summary.fleet_utilization_lower_bound_pct
      );
    }
  });

  it("solves real CVRP and OPSD instances deterministically in browserSolver.ts", () => {
    const presets = loadPlaygroundPresets();
    const opsdReport = loadOpsdReport();
    const a32 = presets["A-n32-k5"].instance as CvrpGateInstance;

    const cvrpSol = solveCvrpBrowser(a32, 350);
    assert.equal(cvrpSol.domain, "cvrp");
    assert.ok(cvrpSol.heldKarpLb >= 550 && cvrpSol.heldKarpLb <= 784);
    assert.ok(cvrpSol.cost >= 784 && cvrpSol.cost <= 810);
    assert.equal(cvrpSol.vehiclesUsed, 5);
    assert.equal(cvrpSol.withinFleetLimit, true);
    assert.ok(cvrpSol.trajectory.length >= 1);

    const summer = presets.de_lu_summer_2020.instance as OpsdGateInstance;
    const summerSol = solveOpsdBrowser(summer);
    const lpSummer = opsdReport.instances.de_lu_summer_2020.solvers.ortools.objective_value!;
    assert.equal(summerSol.domain, "opsd");
    assert.equal(summerSol.schedule.length, 168);
    assert.ok(summerSol.savingsEur > 780000);
    // 161-state Bellman DP matches continuous GLOP LP within 0.01%
    assert.ok(Math.abs(summerSol.dpCostEur - lpSummer) / lpSummer < 0.0001);

    const springNeg = presets.de_lu_spring_neg_2020.instance as OpsdGateInstance;
    const springSol = solveOpsdBrowser(springNeg);
    assert.equal(springSol.schedule.length, 168);
    assert.ok(springSol.savingsEur > 2400000);
  });

  it("round-trips TSPLIB .vrp serialization and validates uploaded .vrp and .json files", () => {
    const presets = loadPlaygroundPresets();
    const a32 = presets["A-n32-k5"].instance as CvrpGateInstance;
    const vrpText = serializeVrpText(a32);
    const parsedVrp = parseVrpText(vrpText, "A-n32-k5.vrp");
    assert.equal(parsedVrp.name, "A-n32-k5");
    assert.equal(parsedVrp.dimension, 32);
    assert.equal(parsedVrp.capacity, 100);
    assert.equal(parsedVrp.num_vehicles, 5);
    assert.equal(parsedVrp.depot_id, 1);
    assert.equal(parsedVrp.nodes.length, 32);
    assert.equal(auditCvrp(parsedVrp).status, "PASS");

    const invalidVrp = [
      "NAME : bad-cvrp",
      "TYPE : CVRP",
      "DIMENSION : 3",
      "EDGE_WEIGHT_TYPE : EUC_2D",
      "CAPACITY : 10",
      "NODE_COORD_SECTION",
      "1 0 0",
      "2 5 5",
      "3 5 5",
      "DEMAND_SECTION",
      "1 0",
      "2 15",
      "3 4",
      "DEPOT_SECTION",
      "1",
      "-1",
      "EOF",
    ].join("\n");
    const badCvrp = parseUploadedFile("bad.vrp", invalidVrp);
    const badCvrpAudit = auditGateInstance(badCvrp);
    assert.equal(badCvrpAudit.status, "FAIL");
    assert.ok(
      badCvrpAudit.findings.some((f) => f.code === "CVRP_DEMAND_EXCEEDS_CAPACITY")
    );
    assert.ok(
      badCvrpAudit.findings.some((f) => f.code === "CVRP_DUPLICATE_COORDINATES")
    );

    const sampleJson = JSON.stringify({
      name: "custom_zone",
      region: "FR",
      records: [
        {
          timestamp: "2020-06-08T00:00:00Z",
          load_mw: 40000,
          solar_mw: 0,
          wind_mw: 4000,
          price_eur_mwh: 20,
        },
        {
          timestamp: "2020-06-08T02:00:00Z",
          load_mw: -10,
          solar_mw: 0,
          wind_mw: 4000,
          price_eur_mwh: 22,
        },
      ],
    });
    const parsedOpsd = parseUploadedFile("custom.json", sampleJson);
    assert.equal(parsedOpsd.domain, "opsd");
    const report = auditGateInstance(parsedOpsd);
    assert.equal(report.status, "FAIL");
    assert.ok(report.findings.some((f) => f.code === "OPSD_TIMESTAMP_GAP"));
    assert.ok(report.findings.some((f) => f.code === "OPSD_NEGATIVE_LOAD"));
    assert.equal(parseOpsdJson(sampleJson).region, "FR");
  });

  it("checks thermal capacity against net load (gross load minus solar and wind)", () => {
    const feasibleNetLoad = parseOpsdJson(
      JSON.stringify({
        name: "net_load_feasible",
        region: "DE_LU",
        system: {
          installed_thermal_capacity_mw: 50000,
          battery_capacity_mwh: 8000,
          battery_max_power_mw: 2000,
          battery_efficiency: 0.9,
          battery_initial_soc_mwh: 4000,
        },
        records: [
          {
            timestamp: "2020-06-08T11:00:00Z",
            load_mw: 62000,
            solar_mw: 12000,
            wind_mw: 8000,
            price_eur_mwh: 25,
          },
          {
            timestamp: "2020-06-08T12:00:00Z",
            load_mw: 65000,
            solar_mw: 15000,
            wind_mw: 5000,
            price_eur_mwh: 28,
          },
        ],
      })
    );
    const passReport = auditGateInstance(feasibleNetLoad);
    assert.equal(passReport.status, "PASS");
    assert.equal(passReport.error_count, 0);
    assert.equal(passReport.summary.peak_load_mw, 65000);
    assert.equal(passReport.summary.peak_net_load_mw, 45000);

    const infeasibleNetLoad: OpsdGateInstance = {
      ...feasibleNetLoad,
      name: "net_load_infeasible",
      system: {
        ...feasibleNetLoad.system,
        installed_thermal_capacity_mw: 40000,
      },
    };
    const failReport = auditGateInstance(infeasibleNetLoad);
    assert.equal(failReport.status, "FAIL");
    assert.ok(failReport.findings.some((f) => f.code === "OPSD_CAPACITY_EXCEEDED"));
  });
});
