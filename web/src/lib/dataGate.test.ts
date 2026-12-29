import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { loadCvrpReport, loadOpsdReport, loadPlaygroundPresets } from "./data.ts";
import {
  auditCvrp,
  auditGateInstance,
  auditOpsd,
  getGateVerdict,
  getSolverImpact,
  injectCvrpDuplicateNodeCoords,
  injectCvrpOverCapacityDemand,
  injectOpsdDstNaNs,
  injectOpsdExtremeNegativePrice,
  parseOpsdJson,
  parseUploadedFile,
  parseVrpText,
  serializeVrpText,
  type CvrpGateInstance,
  type OpsdGateInstance,
} from "./dataGate.ts";

describe("Client-side Pre-Solve Data Gate (dataGate.ts)", () => {
  it("matches Python gate verdicts and counts on all 4 Playground real presets", () => {
    const presets = loadPlaygroundPresets();
    const opsdReport = loadOpsdReport();
    const cvrpReport = loadCvrpReport();

    const summerAudit = auditGateInstance(presets.de_lu_summer_2020.instance);
    assert.equal(summerAudit.status, "PASS");
    assert.equal(getGateVerdict(summerAudit), "PASS");
    assert.equal(summerAudit.error_count, 0);
    assert.equal(summerAudit.warning_count, 0);

    const rawAudit = auditGateInstance(presets.de_lu_raw_issues.instance);
    const pyRawAudit = opsdReport.instances.de_lu_raw_issues.audit;
    assert.equal(rawAudit.status, pyRawAudit.status);
    assert.equal(getGateVerdict(rawAudit), "BLOCKED");
    assert.equal(rawAudit.error_count, pyRawAudit.error_count);
    assert.equal(rawAudit.warning_count, pyRawAudit.warning_count);
    assert.equal(rawAudit.summary.missing_cells, pyRawAudit.summary.missing_cells);
    assert.equal(
      rawAudit.summary.negative_price_hours,
      pyRawAudit.summary.negative_price_hours
    );
    assert.deepEqual(
      rawAudit.findings.map((f) => f.code),
      pyRawAudit.findings.map((f) => f.code)
    );

    for (const key of ["A-n32-k5", "X-n101-k25"] as const) {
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

  it("injects 2 DST NaNs and extreme negative price on OPSD presets", () => {
    const presets = loadPlaygroundPresets();
    const cleanSummer = presets.de_lu_summer_2020.instance as OpsdGateInstance;

    const withNaNs = injectOpsdDstNaNs(cleanSummer);
    const nanReport = auditOpsd(withNaNs);
    assert.equal(nanReport.status, "FAIL");
    assert.equal(getGateVerdict(nanReport), "BLOCKED");
    assert.equal(nanReport.summary.missing_cells, 2);
    assert.ok(nanReport.findings.some((f) => f.code === "OPSD_MISSING_VALUE"));
    assert.ok(getSolverImpact("OPSD_MISSING_VALUE").length > 20);

    const withNeg = injectOpsdExtremeNegativePrice(cleanSummer);
    const negReport = auditOpsd(withNeg);
    assert.equal(negReport.status, "WARN");
    assert.equal(getGateVerdict(negReport), "WARN");
    assert.equal(negReport.error_count, 0);
    assert.equal(negReport.warning_count, 1);
    assert.equal(negReport.findings[0].code, "OPSD_NEGATIVE_PRICE");
    assert.equal(negReport.summary.min_price_eur_mwh, -85.5);
  });

  it("injects over-capacity demand and duplicate node coordinates on CVRP presets", () => {
    const presets = loadPlaygroundPresets();
    const cleanA32 = presets["A-n32-k5"].instance as CvrpGateInstance;

    const overCap = injectCvrpOverCapacityDemand(cleanA32);
    const overReport = auditCvrp(overCap);
    assert.equal(overReport.status, "FAIL");
    assert.equal(getGateVerdict(overReport), "BLOCKED");
    assert.ok(
      overReport.findings.some((f) => f.code === "CVRP_DEMAND_EXCEEDS_CAPACITY")
    );

    const dupCoords = injectCvrpDuplicateNodeCoords(cleanA32);
    const dupReport = auditCvrp(dupCoords);
    assert.equal(dupReport.status, "FAIL");
    assert.ok(dupReport.findings.some((f) => f.code === "CVRP_DUPLICATE_NODE"));
    assert.ok(
      dupReport.findings.some((f) => f.code === "CVRP_DUPLICATE_COORDINATES")
    );
    assert.ok(
      dupReport.findings.some((f) => f.code === "CVRP_DIMENSION_MISMATCH")
    );
  });

  it("round-trips TSPLIB .vrp serialization and parsing and parses OPSD JSON uploads", () => {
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
});
