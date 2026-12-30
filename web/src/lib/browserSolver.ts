import type {
  CvrpGateInstance,
  CvrpGateNode,
  GateInstance,
  OpsdGateInstance,
} from "./dataGate";
import type {
  ConvergencePoint,
  CvrpRouteDetail,
  EnergyHourSchedule,
} from "./types";

export interface BrowserCvrpSolution {
  domain: "cvrp";
  cost: number;
  heldKarpLb: number;
  gapToLbPct: number | null;
  gapToBksPct: number | null;
  vehiclesUsed: number;
  withinFleetLimit: boolean;
  fixedFleet: boolean;
  runtimeMs: number;
  iterations: number;
  routes: CvrpRouteDetail[];
  trajectory: ConvergencePoint[];
}

export interface BrowserOpsdSolution {
  domain: "opsd";
  dpCostEur: number;
  greedyCostEur: number;
  savingsEur: number;
  savingsPct: number;
  peakShavingMw: number;
  batteryCycles: number;
  runtimeMs: number;
  schedule: EnergyHourSchedule[];
}

export type BrowserSolveOutput = BrowserCvrpSolution | BrowserOpsdSolution;

export interface BrowserCvrpCheckpoint {
  elapsedMs: number;
  cost: number;
  routes: CvrpRouteDetail[];
  trajectory: ConvergencePoint[];
}

/** Deterministic 32-bit PRNG (Mulberry32) for reproducible browser ALNS runs. */
function createRng(seed: number): () => number {
  let state = seed >>> 0 || 0x6d2b79f5;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function euc2d(a: CvrpGateNode, b: CvrpGateNode): number {
  return Math.floor(Math.hypot(a.x - b.x, a.y - b.y) + 0.5);
}

function routeDist(route: number[], depotIdx: number, dist: number[][]): number {
  if (route.length === 0) return 0;
  let total = dist[depotIdx][route[0]] + dist[route[route.length - 1]][depotIdx];
  for (let i = 0; i < route.length - 1; i += 1) {
    total += dist[route[i]][route[i + 1]];
  }
  return total;
}

function twoOptIntra(route: number[], depotIdx: number, dist: number[][]): boolean {
  const n = route.length;
  if (n < 2) return false;
  let anyImproved = false;
  let improved = true;
  while (improved) {
    improved = false;
    for (let i = 0; i < n - 1; i += 1) {
      const prevI = i === 0 ? depotIdx : route[i - 1];
      const u = route[i];
      const dPrevU = dist[prevI][u];
      for (let j = i + 1; j < n; j += 1) {
        const v = route[j];
        const nextJ = j + 1 === n ? depotIdx : route[j + 1];
        const delta = dist[prevI][v] + dist[u][nextJ] - dPrevU - dist[v][nextJ];
        if (delta < 0) {
          let l = i;
          let r = j;
          while (l < r) {
            const tmp = route[l];
            route[l] = route[r];
            route[r] = tmp;
            l += 1;
            r -= 1;
          }
          improved = true;
          anyImproved = true;
          break;
        }
      }
      if (improved) break;
    }
  }
  return anyImproved;
}

/** Provable Held-Karp k-forest Lagrangian + Haimovich-Rinnooy Kan radial CVRP lower bound. */
export function computeHeldKarpLbBrowser(
  nodes: CvrpGateNode[],
  depotIdx: number,
  demands: number[],
  capacity: number,
  dist: number[][],
  fixedVehicles: number | null
): number {
  const customers: number[] = [];
  for (let i = 0; i < nodes.length; i += 1) {
    if (i !== depotIdx) customers.push(i);
  }
  const nc = customers.length;
  if (nc === 0 || capacity <= 0) return 0;
  if (nc === 1) return 2 * dist[depotIdx][customers[0]];

  let totalDemand = 0;
  for (const c of customers) totalDemand += demands[c];
  const kMin = Math.max(1, Math.ceil(totalDemand / capacity));
  const kMax =
    fixedVehicles !== null
      ? Math.max(kMin, Math.min(nc, fixedVehicles))
      : nc;

  const depotNode = nodes[depotIdx];
  let radEuc = 0;
  for (const c of customers) {
    radEuc +=
      (demands[c] / capacity) *
      Math.hypot(nodes[c].x - depotNode.x, nodes[c].y - depotNode.y);
  }
  const radialLb = Math.max(0, Math.ceil(2 * radEuc - 0.5 * (nc + kMax) - 1e-7));

  const d0 = customers.map((c) => dist[depotIdx][c]);
  const ub = 2 * d0.reduce((a, b) => a + b, 0);
  const pi = new Array<number>(nc).fill(0);
  let bestLb = 0;
  let alpha = 1.8;
  let noImprove = 0;

  for (let iter = 0; iter < 85; iter += 1) {
    const inMst = new Array<boolean>(nc).fill(false);
    const minEdge = new Array<number>(nc).fill(Infinity);
    const parent = new Array<number>(nc).fill(-1);
    minEdge[0] = 0;
    const mstEdges: { w: number; u: number; v: number }[] = [];

    for (let step = 0; step < nc; step += 1) {
      let u = -1;
      let bestW = Infinity;
      for (let v = 0; v < nc; v += 1) {
        if (!inMst[v] && minEdge[v] < bestW) {
          bestW = minEdge[v];
          u = v;
        }
      }
      if (u === -1) break;
      inMst[u] = true;
      if (parent[u] !== -1) {
        mstEdges.push({ w: bestW, u: parent[u], v: u });
      }
      const origU = customers[u];
      for (let v = 0; v < nc; v += 1) {
        if (!inMst[v]) {
          const w = dist[origU][customers[v]] + pi[u] + pi[v];
          if (w < minEdge[v]) {
            minEdge[v] = w;
            parent[v] = u;
          }
        }
      }
    }

    mstEdges.sort((a, b) => a.w - b.w);
    const prefForest = new Array<number>(mstEdges.length + 1).fill(0);
    for (let i = 0; i < mstEdges.length; i += 1) {
      prefForest[i + 1] = prefForest[i] + mstEdges[i].w;
    }

    const depotCands: { w: number; u: number }[] = [];
    for (let i = 0; i < nc; i += 1) {
      const w0 = d0[i] + pi[i];
      depotCands.push({ w: w0, u: i });
      depotCands.push({ w: w0, u: i });
    }
    depotCands.sort((a, b) => a.w - b.w);
    const prefDepot = new Array<number>(depotCands.length + 1).fill(0);
    for (let i = 0; i < depotCands.length; i += 1) {
      prefDepot[i + 1] = prefDepot[i] + depotCands[i].w;
    }

    let bestK = kMin;
    let minRelaxed = Infinity;
    for (let k = kMin; k <= kMax; k += 1) {
      const val = prefForest[nc - k] + prefDepot[2 * k];
      if (val < minRelaxed) {
        minRelaxed = val;
        bestK = k;
      }
    }

    const sumPi = pi.reduce((a, b) => a + b, 0);
    const lagVal = minRelaxed - 2 * sumPi;
    if (lagVal > bestLb + 1e-6) {
      bestLb = lagVal;
      noImprove = 0;
    } else {
      noImprove += 1;
      if (noImprove >= 12) {
        alpha *= 0.6;
        noImprove = 0;
        if (alpha < 0.02) break;
      }
    }

    const deg = new Array<number>(nc).fill(0);
    for (let i = 0; i < nc - bestK; i += 1) {
      deg[mstEdges[i].u] += 1;
      deg[mstEdges[i].v] += 1;
    }
    for (let i = 0; i < 2 * bestK; i += 1) {
      deg[depotCands[i].u] += 1;
    }
    let normSq = 0;
    for (let i = 0; i < nc; i += 1) {
      const d = deg[i] - 2;
      normSq += d * d;
    }
    if (normSq === 0) break;
    const stepSize = (alpha * Math.max(1, ub - lagVal)) / normSq;
    for (let i = 0; i < nc; i += 1) {
      pi[i] += stepSize * (deg[i] - 2);
    }
  }

  return Math.max(radialLb, Math.max(0, Math.ceil(bestLb - 1e-7)));
}

function clarkeWright(
  depotIdx: number,
  demands: number[],
  capacity: number,
  dist: number[][],
  gamma: number
): number[][] {
  const customers: number[] = [];
  for (let i = 0; i < demands.length; i += 1) {
    if (i !== depotIdx) customers.push(i);
  }
  const routes = new Map<number, number[]>();
  const loads = new Map<number, number>();
  const routeOf = new Map<number, number>();
  for (const c of customers) {
    routes.set(c, [c]);
    loads.set(c, demands[c]);
    routeOf.set(c, c);
  }

  const savings: { s: number; u: number; v: number }[] = [];
  for (let i = 0; i < customers.length; i += 1) {
    const u = customers[i];
    for (let j = i + 1; j < customers.length; j += 1) {
      const v = customers[j];
      if (demands[u] + demands[v] <= capacity) {
        savings.push({
          s: dist[depotIdx][u] + dist[depotIdx][v] - gamma * dist[u][v],
          u,
          v,
        });
      }
    }
  }
  savings.sort((a, b) => b.s - a.s || a.u - b.u || a.v - b.v);

  for (const { u, v } of savings) {
    const ru = routeOf.get(u)!;
    const rv = routeOf.get(v)!;
    if (ru === rv) continue;
    const lu = loads.get(ru)!;
    const lv = loads.get(rv)!;
    if (lu + lv > capacity) continue;

    const seqU = routes.get(ru)!;
    const seqV = routes.get(rv)!;
    const uFirst = seqU[0] === u;
    const uLast = seqU[seqU.length - 1] === u;
    const vFirst = seqV[0] === v;
    const vLast = seqV[seqV.length - 1] === v;
    if ((!uFirst && !uLast) || (!vFirst && !vLast)) continue;

    let merged: number[];
    if (uLast && vFirst) merged = [...seqU, ...seqV];
    else if (vLast && uFirst) merged = [...seqV, ...seqU];
    else if (uFirst && vFirst) merged = [...seqU.slice().reverse(), ...seqV];
    else merged = [...seqU, ...seqV.slice().reverse()];

    routes.set(ru, merged);
    loads.set(ru, lu + lv);
    for (const node of seqV) routeOf.set(node, ru);
    routes.delete(rv);
    loads.delete(rv);
  }

  return Array.from(routes.values()).filter((r) => r.length > 0);
}

function packIntoFleet(
  routes: number[][],
  targetVehicles: number,
  depotIdx: number,
  demands: number[],
  capacity: number,
  dist: number[][],
  rng: () => number
): number[][] {
  if (routes.length <= targetVehicles) return routes;
  const allCusts = routes.flat();

  for (let trial = 0; trial < 14; trial += 1) {
    const ordered = allCusts
      .slice()
      .sort((a, b) =>
        trial === 0
          ? demands[b] - demands[a] || dist[depotIdx][b] - dist[depotIdx][a]
          : demands[b] + rng() * 0.8 - (demands[a] + rng() * 0.8)
      );
    const bins: number[][] = Array.from({ length: targetVehicles }, () => []);
    const loads = new Array<number>(targetVehicles).fill(0);
    let ok = true;
    for (const c of ordered) {
      const q = demands[c];
      let bestB = -1;
      let bestPos = 0;
      let bestScore = Infinity;
      for (let b = 0; b < targetVehicles; b += 1) {
        if (loads[b] + q > capacity) continue;
        const r = bins[b];
        for (let pos = 0; pos <= r.length; pos += 1) {
          const prev = pos === 0 ? depotIdx : r[pos - 1];
          const next = pos === r.length ? depotIdx : r[pos];
          const score =
            dist[prev][c] + dist[c][next] - dist[prev][next] - 0.05 * loads[b];
          if (score < bestScore) {
            bestScore = score;
            bestB = b;
            bestPos = pos;
          }
        }
      }
      if (bestB === -1) {
        ok = false;
        break;
      }
      bins[bestB].splice(bestPos, 0, c);
      loads[bestB] += q;
    }
    if (ok) return bins.filter((r) => r.length > 0);
  }
  return routes;
}

function granularVnd(
  initRoutes: number[][],
  depotIdx: number,
  demands: number[],
  capacity: number,
  dist: number[][],
  neighbors: number[][],
  maxRounds = 20
): number[][] {
  let routes = initRoutes.filter((r) => r.length > 0).map((r) => r.slice());
  let loads = routes.map((r) => r.reduce((acc, c) => acc + demands[c], 0));

  for (let round = 0; round < maxRounds; round += 1) {
    let changed = false;
    for (const r of routes) {
      if (twoOptIntra(r, depotIdx, dist)) changed = true;
    }

    // Relocate single customer or pair next to granular neighbor
    let moved = false;
    for (const chainLen of [1, 2]) {
      const posMap = new Map<number, [number, number]>();
      routes.forEach((r, ri) => r.forEach((c, pi) => posMap.set(c, [ri, pi])));

      for (let rs = 0; rs < routes.length && !moved; rs += 1) {
        const src = routes[rs];
        if (src.length < chainLen) continue;
        for (let pa = 0; pa <= src.length - chainLen && !moved; pa += 1) {
          const firstU = src[pa];
          const lastU = src[pa + chainLen - 1];
          const chainQ =
            chainLen === 1 ? demands[firstU] : demands[firstU] + demands[lastU];
          const prevA = pa === 0 ? depotIdx : src[pa - 1];
          const nextA =
            pa + chainLen === src.length ? depotIdx : src[pa + chainLen];
          const remDelta =
            dist[prevA][nextA] - dist[prevA][firstU] - dist[lastU][nextA];

          for (const v of neighbors[firstU]) {
            if (v === depotIdx) continue;
            const loc = posMap.get(v);
            if (!loc) continue;
            const [rd, pv] = loc;
            if (rd === rs) {
              if (pv >= pa - 1 && pv <= pa + chainLen - 1) continue;
            } else if (loads[rd] + chainQ > capacity) {
              continue;
            }
            const dst = routes[rd];
            const nextV = pv + 1 === dst.length ? depotIdx : dst[pv + 1];
            const insDelta =
              dist[v][firstU] + dist[lastU][nextV] - dist[v][nextV];
            if (remDelta + insDelta < 0) {
              const seg = src.splice(pa, chainLen);
              if (rd === rs) {
                const adj = pv + 1 > pa ? pv + 1 - chainLen : pv + 1;
                src.splice(adj, 0, ...seg);
              } else {
                loads[rs] -= chainQ;
                dst.splice(pv + 1, 0, ...seg);
                loads[rd] += chainQ;
              }
              moved = true;
              changed = true;
              break;
            }
          }
        }
      }
      if (moved) break;
    }

    if (moved) {
      routes = routes.filter((r) => r.length > 0);
      loads = routes.map((r) => r.reduce((acc, c) => acc + demands[c], 0));
      continue;
    }

    // Inter-route Swap-(1,1)
    const posMap = new Map<number, [number, number]>();
    routes.forEach((r, ri) => r.forEach((c, pi) => posMap.set(c, [ri, pi])));
    let swapped = false;
    for (const [u, [ru, pu]] of posMap.entries()) {
      if (swapped) break;
      const ra = routes[ru];
      const qu = demands[u];
      const prevU = pu === 0 ? depotIdx : ra[pu - 1];
      const nextU = pu + 1 === ra.length ? depotIdx : ra[pu + 1];

      for (const v of neighbors[u]) {
        if (v === depotIdx || v <= u) continue;
        const locV = posMap.get(v);
        if (!locV) continue;
        const [rv, pv] = locV;
        if (ru === rv) continue;
        const qv = demands[v];
        if (loads[ru] - qu + qv > capacity || loads[rv] - qv + qu > capacity) {
          continue;
        }
        const rb = routes[rv];
        const prevV = pv === 0 ? depotIdx : rb[pv - 1];
        const nextV = pv + 1 === rb.length ? depotIdx : rb[pv + 1];
        const delta =
          dist[prevU][v] +
          dist[v][nextU] +
          dist[prevV][u] +
          dist[u][nextV] -
          dist[prevU][u] -
          dist[u][nextU] -
          dist[prevV][v] -
          dist[v][nextV];
        if (delta < 0) {
          ra[pu] = v;
          rb[pv] = u;
          loads[ru] += qv - qu;
          loads[rv] += qu - qv;
          swapped = true;
          changed = true;
          break;
        }
      }
    }

    if (swapped) continue;

    // Inter-route 2-opt* tail exchange
    let starImproved = false;
    for (let ra = 0; ra < routes.length - 1 && !starImproved; ra += 1) {
      const routeA = routes[ra];
      for (let rb = ra + 1; rb < routes.length && !starImproved; rb += 1) {
        const routeB = routes[rb];
        let loadAPref = 0;
        for (let i = 0; i <= routeA.length && !starImproved; i += 1) {
          if (i > 0) loadAPref += demands[routeA[i - 1]];
          const loadASuff = loads[ra] - loadAPref;
          const uPrev = i === 0 ? depotIdx : routeA[i - 1];
          const uNext = i === routeA.length ? depotIdx : routeA[i];
          const oldA = dist[uPrev][uNext];

          let loadBPref = 0;
          for (let j = 0; j <= routeB.length; j += 1) {
            if (j > 0) loadBPref += demands[routeB[j - 1]];
            if ((i === 0 && j === 0) || (i === routeA.length && j === routeB.length)) {
              continue;
            }
            const loadBSuff = loads[rb] - loadBPref;
            const vPrev = j === 0 ? depotIdx : routeB[j - 1];
            const vNext = j === routeB.length ? depotIdx : routeB[j];
            const oldEdges = oldA + dist[vPrev][vNext];

            if (
              loadAPref + loadBSuff <= capacity &&
              loadBPref + loadASuff <= capacity
            ) {
              const e1 = i === 0 && j === routeB.length ? 0 : dist[uPrev][vNext];
              const e2 = j === 0 && i === routeA.length ? 0 : dist[vPrev][uNext];
              if (e1 + e2 - oldEdges < 0) {
                const newA = [...routeA.slice(0, i), ...routeB.slice(j)];
                const newB = [...routeB.slice(0, j), ...routeA.slice(i)];
                routes[ra] = newA;
                routes[rb] = newB;
                starImproved = true;
                changed = true;
                break;
              }
            }
          }
        }
      }
    }

    if (starImproved) {
      routes = routes.filter((r) => r.length > 0);
      loads = routes.map((r) => r.reduce((acc, c) => acc + demands[c], 0));
      continue;
    }

    if (!changed) break;
  }

  for (const r of routes) twoOptIntra(r, depotIdx, dist);
  return routes.filter((r) => r.length > 0);
}

function buildRouteDetails(
  routes: number[][],
  nodes: CvrpGateNode[],
  depotIdx: number,
  demands: number[],
  dist: number[][]
): CvrpRouteDetail[] {
  const depotNodeId = nodes[depotIdx].node_id;
  return routes.map((r, idx) => ({
    vehicle_id: idx + 1,
    node_ids: [depotNodeId, ...r.map((i) => nodes[i].node_id), depotNodeId],
    load: r.reduce((acc, i) => acc + demands[i], 0),
    distance: routeDist(r, depotIdx, dist),
  }));
}

/** Deterministic Client-Side CVRP ALNS + Granular VND solver for uploaded .vrp instances. */
export function solveCvrpBrowser(
  instance: CvrpGateInstance,
  budgetMs = 900,
  onCheckpoint?: (cp: BrowserCvrpCheckpoint) => void
): BrowserCvrpSolution {
  const t0 = performance.now();
  const nodes = instance.nodes.slice().sort((a, b) => a.node_id - b.node_id);
  const n = nodes.length;
  const depotIdx = Math.max(
    0,
    nodes.findIndex((nd) => nd.node_id === instance.depot_id)
  );
  const demands = nodes.map((nd) => nd.demand ?? 0);
  const dist: number[][] = Array.from({ length: n }, () =>
    new Array<number>(n).fill(0)
  );
  let maxDist = 1;
  for (let i = 0; i < n; i += 1) {
    for (let j = i + 1; j < n; j += 1) {
      const d = euc2d(nodes[i], nodes[j]);
      dist[i][j] = d;
      dist[j][i] = d;
      if (d > maxDist) maxDist = d;
    }
  }

  const fixedFleet =
    instance.num_vehicles !== null && !instance.name.toUpperCase().startsWith("X-");
  const totalDemand = demands.reduce(
    (acc, q, idx) => (idx === depotIdx ? acc : acc + q),
    0
  );
  const minK = Math.max(1, Math.ceil(totalDemand / Math.max(1, instance.capacity)));
  const targetK = instance.num_vehicles ?? minK;
  const maxVehicles = fixedFleet ? targetK : Math.max(targetK + 3, n - 1);

  const heldKarpLb = computeHeldKarpLbBrowser(
    nodes,
    depotIdx,
    demands,
    instance.capacity,
    dist,
    fixedFleet ? targetK : null
  );

  const kGran = Math.min(22, Math.max(1, n - 1));
  const neighbors: number[][] = [];
  for (let i = 0; i < n; i += 1) {
    const idxs: number[] = [];
    for (let j = 0; j < n; j += 1) {
      if (j !== i) idxs.push(j);
    }
    idxs.sort((a, b) => dist[i][a] - dist[i][b] || a - b);
    neighbors.push(idxs.slice(0, kGran));
  }

  const rng = createRng(n * 100003 + instance.capacity * 9973 + totalDemand);
  const trajectory: ConvergencePoint[] = [];
  let bestRoutes: number[][] = [];
  let bestCost = Infinity;

  const recordCandidate = (cand: number[][]): number => {
    const cost = cand.reduce((acc, r) => acc + routeDist(r, depotIdx, dist), 0);
    const within = !fixedFleet || cand.length <= targetK;
    if (within && cost < bestCost) {
      bestCost = cost;
      bestRoutes = cand.map((r) => r.slice());
      const elapsedMs = Math.round((performance.now() - t0) * 100) / 100;
      trajectory.push({ elapsed_ms: elapsedMs, cost });
      if (onCheckpoint) {
        onCheckpoint({
          elapsedMs,
          cost,
          routes: buildRouteDetails(bestRoutes, nodes, depotIdx, demands, dist),
          trajectory: trajectory.slice(),
        });
      }
    }
    return cost;
  };

  for (const gamma of [1.0, 1.15, 0.85, 1.3]) {
    let cw = clarkeWright(depotIdx, demands, instance.capacity, dist, gamma);
    if (fixedFleet && cw.length > targetK) {
      cw = packIntoFleet(cw, targetK, depotIdx, demands, instance.capacity, dist, rng);
    }
    let vnd = granularVnd(cw, depotIdx, demands, instance.capacity, dist, neighbors);
    if (fixedFleet && vnd.length > targetK) {
      vnd = packIntoFleet(vnd, targetK, depotIdx, demands, instance.capacity, dist, rng);
      vnd = granularVnd(vnd, depotIdx, demands, instance.capacity, dist, neighbors);
    }
    recordCandidate(vnd);
    if (performance.now() - t0 >= budgetMs) break;
  }

  let currRoutes = bestRoutes.map((r) => r.slice());
  let currCost = bestCost;
  let iterations = 0;
  const nc = Math.max(1, n - 1);
  const minRem = Math.max(3, Math.round(0.1 * nc));
  const maxRem = Math.max(minRem + 2, Math.min(28, Math.round(0.28 * nc)));

  while (performance.now() - t0 < budgetMs && currRoutes.length > 0) {
    if (
      (instance.bks_cost !== null &&
        instance.bks_cost !== undefined &&
        bestCost <= instance.bks_cost) ||
      bestCost <= heldKarpLb
    ) {
      break;
    }
    iterations += 1;
    const allCusts = currRoutes.flat();
    const remCount = Math.min(
      allCusts.length - 1,
      minRem + Math.floor(rng() * (maxRem - minRem + 1))
    );
    if (remCount <= 0) break;

    const removedSet = new Set<number>();
    const mode = iterations % 3;
    if (mode === 0) {
      // Shaw relatedness destroy
      const seed = allCusts[Math.floor(rng() * allCusts.length)];
      const removed = [seed];
      removedSet.add(seed);
      while (removed.length < remCount) {
        const ref = removed[Math.floor(rng() * removed.length)];
        const cands = allCusts
          .filter((c) => !removedSet.has(c))
          .map((c) => ({
            c,
            rel:
              0.75 * (dist[ref][c] / maxDist) +
              0.25 * (Math.abs(demands[ref] - demands[c]) / Math.max(1, instance.capacity)),
          }))
          .sort((a, b) => a.rel - b.rel);
        const idx = Math.min(cands.length - 1, Math.floor(rng() ** 4 * cands.length));
        removed.push(cands[idx].c);
        removedSet.add(cands[idx].c);
      }
    } else if (mode === 1) {
      // Worst-arc detour destroy
      const scored: { c: number; s: number }[] = [];
      for (const r of currRoutes) {
        for (let i = 0; i < r.length; i += 1) {
          const prev = i === 0 ? depotIdx : r[i - 1];
          const next = i + 1 === r.length ? depotIdx : r[i + 1];
          const detour = dist[prev][r[i]] + dist[r[i]][next] - dist[prev][next];
          scored.push({ c: r[i], s: detour * (0.85 + 0.3 * rng()) });
        }
      }
      scored.sort((a, b) => b.s - a.s);
      for (let i = 0; i < remCount; i += 1) removedSet.add(scored[i].c);
    } else {
      // Radial zone destroy
      const center = allCusts[Math.floor(rng() * allCusts.length)];
      const sorted = allCusts
        .slice()
        .sort((a, b) => dist[center][a] - dist[center][b]);
      for (let i = 0; i < remCount; i += 1) removedSet.add(sorted[i]);
    }

    const partial = currRoutes
      .map((r) => r.filter((c) => !removedSet.has(c)))
      .filter((r) => r.length > 0);
    const pLoads = partial.map((r) => r.reduce((acc, c) => acc + demands[c], 0));
    const remaining = Array.from(removedSet);

    // Regret-2 capacitated insertion
    let feasibleRepair = true;
    while (remaining.length > 0) {
      let bestCustIdx = -1;
      let bestRegret = -Infinity;
      let bestRouteIdx = -1;
      let bestPos = 0;

      for (let ci = 0; ci < remaining.length; ci += 1) {
        const cust = remaining[ci];
        const q = demands[cust];
        let first = Infinity;
        let second = Infinity;
        let rBest = -1;
        let pBest = 0;

        for (let ri = 0; ri < partial.length; ri += 1) {
          if (pLoads[ri] + q > instance.capacity) continue;
          const r = partial[ri];
          let rDelta = Infinity;
          let rPos = 0;
          for (let pos = 0; pos <= r.length; pos += 1) {
            const prev = pos === 0 ? depotIdx : r[pos - 1];
            const next = pos === r.length ? depotIdx : r[pos];
            const d = dist[prev][cust] + dist[cust][next] - dist[prev][next];
            if (d < rDelta) {
              rDelta = d;
              rPos = pos;
            }
          }
          if (rDelta < first) {
            second = first;
            first = rDelta;
            rBest = ri;
            pBest = rPos;
          } else if (rDelta < second) {
            second = rDelta;
          }
        }

        if (partial.length < maxVehicles && q <= instance.capacity) {
          const newDelta = 2 * dist[depotIdx][cust];
          if (newDelta < first) {
            second = first;
            first = newDelta;
            rBest = partial.length;
            pBest = 0;
          } else if (newDelta < second) {
            second = newDelta;
          }
        }

        if (rBest === -1) {
          feasibleRepair = false;
          break;
        }

        const regret =
          second === Infinity ? 1e6 - first + q * 10 : second - first;
        if (regret > bestRegret) {
          bestRegret = regret;
          bestCustIdx = ci;
          bestRouteIdx = rBest;
          bestPos = pBest;
        }
      }

      if (!feasibleRepair || bestCustIdx === -1) {
        feasibleRepair = false;
        break;
      }
      const chosen = remaining.splice(bestCustIdx, 1)[0];
      if (bestRouteIdx === partial.length) {
        partial.push([chosen]);
        pLoads.push(demands[chosen]);
      } else {
        partial[bestRouteIdx].splice(bestPos, 0, chosen);
        pLoads[bestRouteIdx] += demands[chosen];
      }
    }

    if (!feasibleRepair) continue;
    const polished = granularVnd(
      partial,
      depotIdx,
      demands,
      instance.capacity,
      dist,
      neighbors,
      14
    );
    if (fixedFleet && polished.length > targetK) continue;

    const candCost = recordCandidate(polished);
    const progress = Math.min(1, (performance.now() - t0) / Math.max(50, budgetMs));
    const tol = bestCost * 0.016 * (1 - 0.85 * progress);
    if (candCost <= bestCost + tol) {
      currRoutes = polished;
      currCost = candCost;
      void currCost;
    }
  }

  const runtimeMs = Math.round((performance.now() - t0) * 100) / 100;
  const routesOut = buildRouteDetails(bestRoutes, nodes, depotIdx, demands, dist);
  const withinFleetLimit = !fixedFleet || routesOut.length <= targetK;
  const gapToLbPct =
    heldKarpLb > 0
      ? Math.round(((100 * (bestCost - heldKarpLb)) / heldKarpLb) * 1000) / 1000
      : null;
  const gapToBksPct =
    instance.bks_cost && instance.bks_cost > 0
      ? Math.round(
          ((100 * (bestCost - instance.bks_cost)) / instance.bks_cost) * 1000
        ) / 1000
      : null;

  return {
    domain: "cvrp",
    cost: bestCost,
    heldKarpLb,
    gapToLbPct,
    gapToBksPct,
    vehiclesUsed: routesOut.length,
    withinFleetLimit,
    fixedFleet,
    runtimeMs,
    iterations,
    routes: routesOut,
    trajectory,
  };
}

/** Exact Discretized Bellman Dynamic Programming Battery Arbitrage Solver for OPSD JSON series. */
export function solveOpsdBrowser(instance: OpsdGateInstance): BrowserOpsdSolution {
  const t0 = performance.now();
  const sys = instance.system;
  const recs = instance.records;
  const T = recs.length;
  const eMax = Math.max(0, sys.battery_capacity_mwh);
  const pMax = Math.max(0, sys.battery_max_power_mw);
  const cThermal = sys.installed_thermal_capacity_mw;
  const etaHalf = Math.sqrt(Math.max(0.01, Math.min(1, sys.battery_efficiency)));
  const eInit = Math.min(eMax, Math.max(0, sys.battery_initial_soc_mwh));

  // Greedy no-battery reference
  let greedyCost = 0;
  let greedyPeak = 0;
  for (let t = 0; t < T; t += 1) {
    const r = recs[t];
    const nl = (r.load_mw ?? 0) - (r.solar_mw ?? 0) - (r.wind_mw ?? 0);
    const th = Math.max(0, nl);
    greedyCost += th * (r.price_eur_mwh ?? 0);
    if (th > greedyPeak) greedyPeak = th;
  }

  // Discretized SoC grid (step <= 50 MWh for DE_LU, <= 2.5 MWh for DK_1)
  const G = eMax > 0 && pMax > 0 ? 161 : 1;
  const stepMwh = G > 1 ? eMax / (G - 1) : 1;
  const initIdx = G > 1 ? Math.round(eInit / stepMwh) : 0;

  // Max grid transitions reachable in 1 hour under charge (etaHalf * pMax) or discharge (pMax / etaHalf)
  const maxUpSteps = G > 1 ? Math.floor((etaHalf * pMax + 1e-6) / stepMwh) : 0;
  const maxDownSteps = G > 1 ? Math.floor((pMax / etaHalf + 1e-6) / stepMwh) : 0;

  const INF = 1e30;
  let nextVal = new Float64Array(G).fill(INF);
  for (let g = initIdx; g < G; g += 1) {
    nextVal[g] = 0;
  }
  const policyNextIdx = new Int32Array(T * G);

  for (let t = T - 1; t >= 0; t -= 1) {
    const r = recs[t];
    const nl = (r.load_mw ?? 0) - (r.solar_mw ?? 0) - (r.wind_mw ?? 0);
    const price = r.price_eur_mwh ?? 0;
    const currVal = new Float64Array(G).fill(INF);
    const rowOffset = t * G;

    for (let g = 0; g < G; g += 1) {
      const lowNext = Math.max(0, g - maxDownSteps);
      const highNext = Math.min(G - 1, g + maxUpSteps);
      let bestV = INF;
      let bestNext = g;

      for (let gn = lowNext; gn <= highNext; gn += 1) {
        const vFuture = nextVal[gn];
        if (vFuture >= INF * 0.5) continue;
        const deltaSoc = (gn - g) * stepMwh;
        let ch = 0;
        let dis = 0;
        if (deltaSoc > 0) {
          ch = deltaSoc / etaHalf;
          if (ch > pMax + 1e-5) continue;
        } else if (deltaSoc < 0) {
          dis = -deltaSoc * etaHalf;
          if (dis > pMax + 1e-5) continue;
        }
        const residual = nl + ch - dis;
        const th = residual > 0 ? residual : 0;
        if (th > cThermal + 1e-5) continue;
        const cand = th * price + vFuture;
        if (cand < bestV) {
          bestV = cand;
          bestNext = gn;
        }
      }
      currVal[g] = bestV;
      policyNextIdx[rowOffset + g] = bestNext;
    }
    nextVal = currVal;
  }

  // Forward rollout from initIdx
  const schedule: EnergyHourSchedule[] = [];
  let gCurr = initIdx;
  let dpCost = 0;
  let dpPeak = 0;
  let totalDischarged = 0;

  for (let t = 0; t < T; t += 1) {
    const r = recs[t];
    const load = r.load_mw ?? 0;
    const solar = r.solar_mw ?? 0;
    const wind = r.wind_mw ?? 0;
    const price = r.price_eur_mwh ?? 0;
    const nl = load - solar - wind;

    const gNext = policyNextIdx[t * G + gCurr];
    const deltaSoc = (gNext - gCurr) * stepMwh;
    const ch = deltaSoc > 0 ? deltaSoc / etaHalf : 0;
    const dis = deltaSoc < 0 ? -deltaSoc * etaHalf : 0;
    const residual = nl + ch - dis;
    const th = residual > 0 ? residual : 0;
    const curt = residual < 0 ? -residual : 0;
    const socNext = gNext * stepMwh;
    const hourlyCost = th * price;

    dpCost += hourlyCost;
    totalDischarged += dis;
    if (th > dpPeak) dpPeak = th;
    gCurr = gNext;

    schedule.push({
      timestamp: r.timestamp,
      load_mw: Math.round(load * 100) / 100,
      solar_mw: Math.round(solar * 100) / 100,
      wind_mw: Math.round(wind * 100) / 100,
      net_load_mw: Math.round(nl * 100) / 100,
      thermal_mw: Math.round(th * 100) / 100,
      battery_charge_mw: Math.round(ch * 100) / 100,
      battery_discharge_mw: Math.round(dis * 100) / 100,
      battery_soc_mwh: Math.round(socNext * 100) / 100,
      curtailment_mw: Math.round(curt * 100) / 100,
      price_eur_mwh: Math.round(price * 100) / 100,
      hourly_cost_eur: Math.round(hourlyCost * 100) / 100,
    });
  }

  const runtimeMs = Math.round((performance.now() - t0) * 100) / 100;
  const savingsEur = Math.round((greedyCost - dpCost) * 100) / 100;
  const savingsPct =
    Math.abs(greedyCost) > 1e-9
      ? Math.round(((100 * savingsEur) / Math.abs(greedyCost)) * 1000) / 1000
      : 0;

  return {
    domain: "opsd",
    dpCostEur: Math.round(dpCost * 100) / 100,
    greedyCostEur: Math.round(greedyCost * 100) / 100,
    savingsEur,
    savingsPct,
    peakShavingMw: Math.round(Math.max(0, greedyPeak - dpPeak) * 10) / 10,
    batteryCycles:
      eMax > 0 ? Math.round((totalDischarged / eMax) * 1000) / 1000 : 0,
    runtimeMs,
    schedule,
  };
}

/** Yield helper following Modern Web Guidance break-up-long-tasks with Safari setTimeout fallback. */
async function yieldToMainThread(): Promise<void> {
  const g = globalThis as unknown as {
    scheduler?: { yield?: () => Promise<void> };
  };
  if (g.scheduler && typeof g.scheduler.yield === "function") {
    await g.scheduler.yield();
  } else {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
}

/** Run the browser combinatorial solver inside a dedicated Web Worker (with chunked fallback). */
export function runBrowserSolverAsync(
  instance: GateInstance,
  budgetMs: number,
  onCheckpoint?: (cp: BrowserCvrpCheckpoint) => void
): { promise: Promise<BrowserSolveOutput>; cancel: () => void } {
  let cancelled = false;
  let activeWorker: Worker | null = null;

  if (typeof window !== "undefined" && typeof Worker !== "undefined") {
    try {
      const workerSource = `
        const createRng = ${createRng.toString()};
        const euc2d = ${euc2d.toString()};
        const routeDist = ${routeDist.toString()};
        const twoOptIntra = ${twoOptIntra.toString()};
        const computeHeldKarpLbBrowser = ${computeHeldKarpLbBrowser.toString()};
        const clarkeWright = ${clarkeWright.toString()};
        const packIntoFleet = ${packIntoFleet.toString()};
        const granularVnd = ${granularVnd.toString()};
        const buildRouteDetails = ${buildRouteDetails.toString()};
        const solveCvrpBrowser = ${solveCvrpBrowser.toString()};
        const solveOpsdBrowser = ${solveOpsdBrowser.toString()};
        self.onmessage = (e) => {
          const { instance, budgetMs } = e.data;
          if (instance.domain === "opsd") {
            const res = solveOpsdBrowser(instance);
            self.postMessage({ type: "done", result: res });
          } else {
            const res = solveCvrpBrowser(instance, budgetMs, (cp) => {
              self.postMessage({ type: "checkpoint", checkpoint: cp });
            });
            self.postMessage({ type: "done", result: res });
          }
        };
      `;
      const blob = new Blob([workerSource], { type: "application/javascript" });
      const url = URL.createObjectURL(blob);
      const worker = new Worker(url);
      activeWorker = worker;

      const promise = new Promise<BrowserSolveOutput>((resolve, reject) => {
        worker.onmessage = (ev: MessageEvent) => {
          if (cancelled) return;
          const msg = ev.data;
          if (msg.type === "checkpoint" && onCheckpoint) {
            onCheckpoint(msg.checkpoint);
          } else if (msg.type === "done") {
            URL.revokeObjectURL(url);
            worker.terminate();
            activeWorker = null;
            resolve(msg.result);
          }
        };
        worker.onerror = (err) => {
          URL.revokeObjectURL(url);
          worker.terminate();
          activeWorker = null;
          reject(err);
        };
        worker.postMessage({ instance, budgetMs });
      });

      return {
        promise,
        cancel: () => {
          cancelled = true;
          URL.revokeObjectURL(url);
          if (activeWorker) {
            activeWorker.terminate();
            activeWorker = null;
          }
        },
      };
    } catch {
      // Fallback to yielded main-thread execution below if CSP blocks blob workers
    }
  }

  const promise = (async (): Promise<BrowserSolveOutput> => {
    await yieldToMainThread();
    if (instance.domain === "opsd") {
      return solveOpsdBrowser(instance);
    }
    return solveCvrpBrowser(instance, Math.min(budgetMs, 450), onCheckpoint);
  })();

  return {
    promise,
    cancel: () => {
      cancelled = true;
    },
  };
}
