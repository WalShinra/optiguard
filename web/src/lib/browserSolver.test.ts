import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  solveCvrpBrowser,
  type BrowserCvrpCheckpoint,
} from "./browserSolver.ts";
import { loadPlaygroundPresets } from "./data.ts";
import type { CvrpGateInstance } from "./dataGate.ts";

function assertValidCvrpSolution(
  instance: CvrpGateInstance,
  routes: { node_ids: number[]; load: number; distance: number }[],
  reportedCost: number
) {
  assert.ok(routes.length > 0, `Expected at least one route for ${instance.name}`);

  const nodeMap = new Map(instance.nodes.map((n) => [n.node_id, n]));
  const visited = new Set<number>();
  let totalDist = 0;

  for (const route of routes) {
    assert.ok(route.node_ids.length >= 3, "Route must visit at least one customer");
    assert.equal(route.node_ids[0], instance.depot_id);
    assert.equal(route.node_ids[route.node_ids.length - 1], instance.depot_id);
    assert.ok(
      route.load <= instance.capacity,
      `Route load ${route.load} exceeds capacity ${instance.capacity}`
    );

    let recomputedLoad = 0;
    let recomputedDist = 0;
    for (let i = 0; i < route.node_ids.length; i += 1) {
      const id = route.node_ids[i];
      const node = nodeMap.get(id);
      assert.ok(node !== undefined, `Unknown node_id ${id}`);
      if (i > 0 && i < route.node_ids.length - 1) {
        assert.notEqual(id, instance.depot_id, "Depot cannot appear mid-route");
        assert.equal(visited.has(id), false, `Customer ${id} visited more than once`);
        visited.add(id);
        recomputedLoad += node.demand ?? 0;
      }
      if (i > 0) {
        const prev = nodeMap.get(route.node_ids[i - 1])!;
        recomputedDist += Math.floor(
          Math.hypot(prev.x - node.x, prev.y - node.y) + 0.5
        );
      }
    }

    assert.equal(route.load, recomputedLoad);
    assert.equal(route.distance, recomputedDist);
    totalDist += recomputedDist;
  }

  const expectedCustomerCount = instance.nodes.length - 1;
  assert.equal(
    visited.size,
    expectedCustomerCount,
    `Expected ${expectedCustomerCount} visited customers, got ${visited.size}`
  );
  assert.equal(reportedCost, totalDist);
}

describe("CVRP browser solver (solveCvrpBrowser)", () => {
  it("converges cleanly with valid routes, checkpoints, and BKS gap on A-n32-k5, A-n60-k9, and X-n101-k25", () => {
    const presets = loadPlaygroundPresets();
    const cases: {
      key: "A-n32-k5" | "A-n60-k9" | "X-n101-k25";
      budgetMs: number;
      maxGapPct: number;
    }[] = [
      { key: "A-n32-k5", budgetMs: 400, maxGapPct: 5 },
      { key: "A-n60-k9", budgetMs: 500, maxGapPct: 8 },
      { key: "X-n101-k25", budgetMs: 600, maxGapPct: 12 },
    ];

    for (const tc of cases) {
      const instance = presets[tc.key].instance as CvrpGateInstance;
      const checkpoints: BrowserCvrpCheckpoint[] = [];
      const sol = solveCvrpBrowser(instance, tc.budgetMs, (cp) => {
        checkpoints.push(cp);
      });

      assert.equal(sol.domain, "cvrp");
      assert.ok(Number.isFinite(sol.cost) && sol.cost > 0);
      assert.ok(checkpoints.length >= 1, `Expected checkpoints for ${tc.key}`);
      assert.ok(sol.trajectory.length >= 1);
      assert.equal(
        sol.trajectory[sol.trajectory.length - 1].cost,
        sol.cost
      );

      for (let i = 1; i < sol.trajectory.length; i += 1) {
        assert.ok(sol.trajectory[i].cost < sol.trajectory[i - 1].cost);
        assert.ok(
          sol.trajectory[i].elapsed_ms >= sol.trajectory[i - 1].elapsed_ms
        );
      }

      assertValidCvrpSolution(instance, sol.routes, sol.cost);

      if (instance.bks_cost !== null && instance.bks_cost !== undefined) {
        assert.ok(sol.heldKarpLb <= instance.bks_cost);
        assert.ok(sol.cost >= instance.bks_cost);
        assert.ok(sol.gapToBksPct !== null && sol.gapToBksPct <= tc.maxGapPct);
      }

      if (sol.fixedFleet && instance.num_vehicles !== null) {
        assert.equal(sol.withinFleetLimit, true);
        assert.ok(sol.vehiclesUsed <= instance.num_vehicles);
      }
    }
  });

  it("produces deterministic results for identical inputs", () => {
    const presets = loadPlaygroundPresets();
    const a32 = presets["A-n32-k5"].instance as CvrpGateInstance;
    const run1 = solveCvrpBrowser(a32, 350);
    const run2 = solveCvrpBrowser(a32, 350);
    assert.equal(run1.cost, run2.cost);
    assert.equal(run1.heldKarpLb, run2.heldKarpLb);
    assert.equal(run1.vehiclesUsed, run2.vehiclesUsed);
  });
});
