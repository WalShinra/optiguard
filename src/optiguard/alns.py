"""Deterministic Held-Karp lower bound, granular local search, ALNS, and Set-Partitioning MILP for CVRP."""

from __future__ import annotations

import math
import time
from typing import Any

from ortools.linear_solver import pywraplp

from optiguard.schemas import (
    ConvergencePoint,
    CvrpInstance,
    CvrpNode,
    MetaheuristicProfile,
)


class _DeterministicRng:
    """SplitMix64 deterministic pseudo-random generator for reproducible CI runs."""

    __slots__ = ("_state",)

    def __init__(self, seed: int) -> None:
        self._state = (seed & 0xFFFFFFFFFFFFFFFF) or 0x9E3779B97F4A7C15

    def next_u64(self) -> int:
        z = (self._state + 0x9E3779B97F4A7C15) & 0xFFFFFFFFFFFFFFFF
        self._state = z
        z = ((z ^ (z >> 30)) * 0xBF58476D1CE4E5B9) & 0xFFFFFFFFFFFFFFFF
        z = ((z ^ (z >> 27)) * 0x94D049BB133111EB) & 0xFFFFFFFFFFFFFFFF
        return (z ^ (z >> 31)) & 0xFFFFFFFFFFFFFFFF

    def random(self) -> float:
        return (self.next_u64() >> 11) * (1.0 / (1 << 53))

    def randint(self, low: int, high: int) -> int:
        if high <= low:
            return low
        return low + (self.next_u64() % (high - low + 1))

    def choice_weighted(self, weights: list[float]) -> int:
        total = sum(weights)
        if total <= 0.0:
            return 0
        target = self.random() * total
        acc = 0.0
        for idx, w in enumerate(weights):
            acc += w
            if target <= acc:
                return idx
        return len(weights) - 1


def _route_cost(route: list[int], depot_idx: int, dist: list[list[int]]) -> int:
    if not route:
        return 0
    d_depot = dist[depot_idx]
    total = d_depot[route[0]] + d_depot[route[-1]]
    prev = route[0]
    for idx in range(1, len(route)):
        curr = route[idx]
        total += dist[prev][curr]
        prev = curr
    return total


def _solution_cost(routes: list[list[int]], depot_idx: int, dist: list[list[int]]) -> int:
    return sum(_route_cost(r, depot_idx, dist) for r in routes if r)


def compute_held_karp_k_forest_lb(
    depot_idx: int,
    demands: list[int],
    capacity: int,
    dist: list[list[int]],
    fixed_vehicles: int | None = None,
    upper_bound_hint: float | None = None,
    max_iters: int = 110,
) -> int:
    """Compute a valid CVRP Held-Karp k-forest Lagrangian lower bound.

    Mathematical assumptions and validity:
    1. Symmetric integer edge weights: dist[i][j] == dist[j][i] in Z>=0 for all i, j.
    2. Positive capacity Q > 0 and non-negative customer demands q_i >= 0.
    3. Every feasible K-route CVRP solution satisfies K in [k_min, k_max], where
       k_min = max(1, ceil(sum(q_i) / Q)) and k_max = min(n_c, fixed_vehicles)
       when a fixed fleet upper bound is enforced, or k_max = n_c otherwise.
    4. Any K-route CVRP tour decomposes into an acyclic (n_c - K)-edge spanning
       forest over customers V_c and a 2*K-edge depot multiset with multiplicity
       at most 2 per customer (single-customer pendulum route 0-i-0).
    5. Relaxing customer degrees deg(i) = 2 with Lagrangian multipliers pi in R^{n_c}
       gives modified weights w_ij = dist[i][j] + pi[i] + pi[j] and w_0i = dist[0][i] + pi[i].
       By the matroid greedy property on the graphic matroid of K_{n_c}, sorting
       Prim's MST edges ascending gives the exact minimum-weight (n_c - K)-forest
       for every K regardless of edge weight signs.
    6. Minimizing over K in [k_min, k_max] and subtracting 2 * sum(pi) yields a
       valid lower bound L(pi) <= Z*_CVRP for every pi. Because Z*_CVRP is integer,
       ceil(L(pi) - eps) is a valid integer lower bound.
    """
    n_total = len(demands)
    customers = [i for i in range(n_total) if i != depot_idx]
    n_c = len(customers)
    if n_c == 0 or capacity <= 0 or any(demands[i] < 0 for i in customers):
        return 0

    total_demand = sum(demands[i] for i in customers)
    k_min = max(1, math.ceil(total_demand / capacity))
    if fixed_vehicles is not None:
        k_max = max(k_min, min(n_c, fixed_vehicles))
    else:
        k_max = n_c

    if n_c == 1:
        c0 = customers[0]
        return 2 * dist[depot_idx][c0]

    # Pre-extract customer-customer distance rows and depot distances in local 0..n_c-1 indexing
    c_dist = [[dist[customers[i]][customers[j]] for j in range(n_c)] for i in range(n_c)]
    d0 = [dist[depot_idx][customers[i]] for i in range(n_c)]

    ub = upper_bound_hint if upper_bound_hint is not None else float(2 * sum(d0))
    pi = [0.0] * n_c
    best_lb = 0.0
    alpha = 1.8
    no_improve = 0

    for _ in range(max_iters):
        # 1. Prim's MST on V_c with modified weights w_ij = c_dist[i][j] + pi[i] + pi[j]
        in_mst = [False] * n_c
        min_edge = [float("inf")] * n_c
        parent = [-1] * n_c
        min_edge[0] = 0.0
        mst_edges: list[tuple[float, int, int]] = []

        for _step in range(n_c):
            u = -1
            best_w = float("inf")
            for v in range(n_c):
                if not in_mst[v] and min_edge[v] < best_w:
                    best_w = min_edge[v]
                    u = v
            if u == -1:
                break
            in_mst[u] = True
            if parent[u] != -1:
                mst_edges.append((best_w, parent[u], u))

            row_u = c_dist[u]
            pi_u = pi[u]
            for v in range(n_c):
                if not in_mst[v]:
                    w = row_u[v] + pi_u + pi[v]
                    if w < min_edge[v]:
                        min_edge[v] = w
                        parent[v] = u

        # Sort MST edges ascending; first (n_c - K) edges form the exact minimum (n_c - K)-forest
        mst_edges.sort(key=lambda item: item[0])
        prefix_forest = [0.0] * (len(mst_edges) + 1)
        for idx, (w, _, _) in enumerate(mst_edges):
            prefix_forest[idx + 1] = prefix_forest[idx] + w

        # 2. Sort depot edges (each customer can connect to depot at most twice: pendulum route 0-i-0)
        depot_candidates: list[tuple[float, int]] = []
        for i in range(n_c):
            w0 = d0[i] + pi[i]
            depot_candidates.append((w0, i))
            depot_candidates.append((w0, i))
        depot_candidates.sort(key=lambda item: item[0])

        prefix_depot = [0.0] * (len(depot_candidates) + 1)
        for idx, (w, _) in enumerate(depot_candidates):
            prefix_depot[idx + 1] = prefix_depot[idx] + w

        # 3. Minimize over admissible fleet counts K in [k_min, k_max]
        best_k = k_min
        min_relaxed = float("inf")
        for k_val in range(k_min, k_max + 1):
            forest_cnt = n_c - k_val
            val = prefix_forest[forest_cnt] + prefix_depot[2 * k_val]
            if val < min_relaxed:
                min_relaxed = val
                best_k = k_val

        lagrangian_val = min_relaxed - 2.0 * sum(pi)
        if lagrangian_val > best_lb + 1e-6:
            best_lb = lagrangian_val
            no_improve = 0
        else:
            no_improve += 1
            if no_improve >= 14:
                alpha *= 0.6
                no_improve = 0
                if alpha < 0.02:
                    break

        # 4. Subgradient g_i = deg(i) - 2 in the selected (n_c - best_k)-forest + 2*best_k depot edges
        deg = [0] * n_c
        forest_keep = n_c - best_k
        for idx in range(forest_keep):
            _, u, v = mst_edges[idx]
            deg[u] += 1
            deg[v] += 1
        for idx in range(2 * best_k):
            _, u = depot_candidates[idx]
            deg[u] += 1

        norm_sq = 0
        for i in range(n_c):
            diff = deg[i] - 2
            norm_sq += diff * diff
        if norm_sq == 0:
            break

        gap = max(1.0, ub - lagrangian_val)
        step_size = alpha * gap / norm_sq
        for i in range(n_c):
            pi[i] += step_size * (deg[i] - 2)

    return max(0, int(math.ceil(best_lb - 1e-6)))


def compute_radial_capacity_lb(
    depot_idx: int,
    demands: list[int],
    capacity: int,
    nodes: list[CvrpNode],
    fixed_vehicles: int | None = None,
) -> int:
    """Compute the Haimovich and Rinnooy Kan (1985) radial capacity CVRP lower bound.

    Mathematical assumptions and validity:
    1. Edge weights follow TSPLIB EUC_2D rounding: d_int(u, v) = floor(d_euc(u, v) + 0.5).
    2. Positive capacity Q > 0 and non-negative customer demands q_i >= 0.
    3. By the Euclidean triangle inequality, every route R has continuous length
       d_euc(R) >= 2 * max_{i in R} d_euc(0, i) >= 2 * sum_{i in R} (q_i / Q) * d_euc(0, i)
       since sum_{i in R} (q_i / Q) <= 1 and q_i >= 0.
    4. Summing over all routes yields d_euc(S) >= 2 * sum_{i in V_c} (q_i / Q) * d_euc(0, i).
    5. Each rounded EUC_2D edge satisfies d_int(e) >= d_euc(e) - 0.5. A feasible K-route
       CVRP solution has exactly n_c + K <= n_c + k_max edges, so
       d_int(S) >= 2 * sum_{i in V_c} (q_i / Q) * d_euc(0, i) - 0.5 * (n_c + k_max).
    6. Because d_int(S) is integer, taking ceil(... - eps) yields a valid integer lower bound.
    """
    n_total = len(demands)
    if len(nodes) != n_total or capacity <= 0:
        return 0

    customers = [i for i in range(n_total) if i != depot_idx]
    n_c = len(customers)
    if n_c == 0 or any(demands[i] < 0 for i in customers):
        return 0

    total_demand = sum(demands[i] for i in customers)
    k_min = max(1, math.ceil(total_demand / capacity))
    if fixed_vehicles is not None:
        k_max = max(k_min, min(n_c, fixed_vehicles))
    else:
        k_max = n_c

    dep_node = nodes[depot_idx]
    rad_euc = 2.0 * sum(
        (demands[i] / capacity)
        * math.hypot(nodes[i].x - dep_node.x, nodes[i].y - dep_node.y)
        for i in customers
    )
    return max(0, int(math.ceil(rad_euc - 0.5 * (n_c + k_max) - 1e-6)))


def compute_held_karp_cvrp_lb(
    depot_idx: int,
    demands: list[int],
    capacity: int,
    dist: list[list[int]],
    fixed_vehicles: int | None = None,
    upper_bound_hint: float | None = None,
    max_iters: int = 110,
    nodes: list[CvrpNode] | None = None,
) -> int:
    """Return a conservative valid CVRP lower bound via max(lb_held_karp, lb_radial).

    Combines two independently valid lower bounds without unproven additive terms:
    - lb_held_karp: Held-Karp k-forest Lagrangian dual over symmetric integer distances.
    - lb_radial: Haimovich-Rinnooy Kan capacitated radial bound adjusted for EUC_2D rounding
      (computed when Euclidean node coordinates are supplied).
    """
    lb_held_karp = compute_held_karp_k_forest_lb(
        depot_idx=depot_idx,
        demands=demands,
        capacity=capacity,
        dist=dist,
        fixed_vehicles=fixed_vehicles,
        upper_bound_hint=upper_bound_hint,
        max_iters=max_iters,
    )
    lb_radial = (
        compute_radial_capacity_lb(
            depot_idx=depot_idx,
            demands=demands,
            capacity=capacity,
            nodes=nodes,
            fixed_vehicles=fixed_vehicles,
        )
        if nodes is not None and len(nodes) == len(demands)
        else 0
    )
    return max(lb_held_karp, lb_radial)


def construct_clarke_wright(
    depot_idx: int,
    demands: list[int],
    capacity: int,
    dist: list[list[int]],
    gamma: float = 1.0,
) -> list[list[int]]:
    """Construct CVRP routes using parameterized Clarke-Wright Parallel Savings."""
    n = len(demands)
    customers = [i for i in range(n) if i != depot_idx]
    routes: dict[int, list[int]] = {c: [c] for c in customers}
    loads: dict[int, int] = {c: demands[c] for c in customers}
    route_of: dict[int, int] = {c: c for c in customers}

    d0 = dist[depot_idx]
    savings: list[tuple[float, int, int]] = []
    for idx_a in range(len(customers)):
        u = customers[idx_a]
        du = d0[u]
        row_u = dist[u]
        for idx_b in range(idx_a + 1, len(customers)):
            v = customers[idx_b]
            if demands[u] + demands[v] <= capacity:
                s_val = du + d0[v] - gamma * row_u[v]
                savings.append((s_val, u, v))

    savings.sort(key=lambda item: (-item[0], item[1], item[2]))

    for _, u, v in savings:
        ru = route_of[u]
        rv = route_of[v]
        if ru == rv:
            continue
        if loads[ru] + loads[rv] > capacity:
            continue

        seq_u = routes[ru]
        seq_v = routes[rv]
        u_first = seq_u[0] == u
        u_last = seq_u[-1] == u
        v_first = seq_v[0] == v
        v_last = seq_v[-1] == v
        if not (u_first or u_last) or not (v_first or v_last):
            continue

        if u_last and v_first:
            merged = seq_u + seq_v
        elif v_last and u_first:
            merged = seq_v + seq_u
        elif u_first and v_first:
            merged = seq_u[::-1] + seq_v
        else:
            merged = seq_u + seq_v[::-1]

        routes[ru] = merged
        loads[ru] += loads[rv]
        for node in seq_v:
            route_of[node] = ru
        del routes[rv]
        del loads[rv]

    return [r for r in routes.values() if r]


def _pack_into_fleet_limit(
    routes: list[list[int]],
    target_vehicles: int,
    depot_idx: int,
    demands: list[int],
    capacity: int,
    dist: list[list[int]],
    rng: _DeterministicRng,
) -> list[list[int]]:
    """Repair routes exceeding fixed-fleet limit via Decreasing Best-Fit + cheapest insertion."""
    if len(routes) <= target_vehicles:
        return routes

    # First attempt: eject smallest routes and reinsert customers sorted by descending demand
    working = sorted([list(r) for r in routes if r], key=lambda r: sum(demands[i] for i in r), reverse=True)
    kept = working[:target_vehicles]
    kept_loads = [sum(demands[i] for i in r) for r in kept]
    orphans = sorted(
        [c for r in working[target_vehicles:] for c in r],
        key=lambda c: (-demands[c], c),
    )

    all_placed = True
    for cust in orphans:
        q = demands[cust]
        best_delta = float("inf")
        best_r = -1
        best_pos = -1
        for r_idx, r in enumerate(kept):
            if kept_loads[r_idx] + q > capacity:
                continue
            for pos in range(len(r) + 1):
                prev_n = depot_idx if pos == 0 else r[pos - 1]
                next_n = depot_idx if pos == len(r) else r[pos]
                delta = dist[prev_n][cust] + dist[cust][next_n] - dist[prev_n][next_n]
                if delta < best_delta:
                    best_delta = delta
                    best_r = r_idx
                    best_pos = pos
        if best_r == -1:
            all_placed = False
            break
        kept[best_r].insert(best_pos, cust)
        kept_loads[best_r] += q

    if all_placed:
        return kept

    # Second attempt: full First-Fit Decreasing bin-packing across all customers
    all_customers = [c for r in routes for c in r]
    for trial in range(16):
        if trial == 0:
            ordered = sorted(all_customers, key=lambda c: (-demands[c], -dist[depot_idx][c], c))
        else:
            ordered = sorted(
                all_customers,
                key=lambda c: (-(demands[c] + rng.random() * 0.75), c),
            )
        bins: list[list[int]] = [[] for _ in range(target_vehicles)]
        bin_loads = [0] * target_vehicles
        ok = True
        for cust in ordered:
            q = demands[cust]
            best_b = -1
            best_cost = float("inf")
            best_pos = 0
            for b_idx in range(target_vehicles):
                if bin_loads[b_idx] + q > capacity:
                    continue
                r = bins[b_idx]
                for pos in range(len(r) + 1):
                    prev_n = depot_idx if pos == 0 else r[pos - 1]
                    next_n = depot_idx if pos == len(r) else r[pos]
                    delta = dist[prev_n][cust] + dist[cust][next_n] - dist[prev_n][next_n]
                    # Slight tightness bonus helps tightly constrained bin-packing instances like A-n45-k6
                    score = delta - 0.05 * bin_loads[b_idx]
                    if score < best_cost:
                        best_cost = score
                        best_b = b_idx
                        best_pos = pos
            if best_b == -1:
                ok = False
                break
            bins[best_b].insert(best_pos, cust)
            bin_loads[best_b] += q
        if ok:
            return [r for r in bins if r]

    return routes


def _two_opt_intra_fast(route: list[int], depot_idx: int, dist: list[list[int]]) -> bool:
    """In-place O(1)-delta intra-route 2-opt descent. Returns True if improved."""
    n = len(route)
    if n < 2:
        return False
    any_improved = False
    improved = True
    while improved:
        improved = False
        for i in range(n - 1):
            prev_i = depot_idx if i == 0 else route[i - 1]
            u = route[i]
            d_prev_u = dist[prev_i][u]
            for j in range(i + 1, n):
                v = route[j]
                next_j = depot_idx if j + 1 == n else route[j + 1]
                delta = dist[prev_i][v] + dist[u][next_j] - d_prev_u - dist[v][next_j]
                if delta < 0:
                    route[i : j + 1] = route[i : j + 1][::-1]
                    improved = True
                    any_improved = True
                    break
            if improved:
                break
    return any_improved


def granular_vnd(
    initial_routes: list[list[int]],
    depot_idx: int,
    demands: list[int],
    capacity: int,
    dist: list[list[int]],
    neighbors: list[list[int]],
    max_rounds: int = 35,
) -> list[list[int]]:
    """Fast O(1)-delta Granular Variable Neighborhood Descent (2-opt, Or-opt-{1,2,3}, Swap, 2-opt*)."""
    routes = [list(r) for r in initial_routes if r]
    loads = [sum(demands[c] for c in r) for r in routes]

    for _ in range(max_rounds):
        changed = False

        # 1. Intra-route 2-opt on every route
        for r in routes:
            if _two_opt_intra_fast(r, depot_idx, dist):
                changed = True

        # Build node -> (route_idx, pos_in_route) index map for O(1) granular lookups
        pos_map: dict[int, tuple[int, int]] = {}
        for r_idx, r in enumerate(routes):
            for pos, node in enumerate(r):
                pos_map[node] = (r_idx, pos)

        # 2. Granular Or-opt-{1, 2, 3} (relocate chain of length L next to granular neighbor v)
        or_moved = False
        for chain_len in (1, 2, 3):
            for r_src in range(len(routes)):
                src = routes[r_src]
                n_src = len(src)
                if n_src < chain_len:
                    continue
                for pos_a in range(n_src - chain_len + 1):
                    first_u = src[pos_a]
                    last_u = src[pos_a + chain_len - 1]
                    chain_q = sum(demands[src[pos_a + k]] for k in range(chain_len))
                    prev_a = depot_idx if pos_a == 0 else src[pos_a - 1]
                    next_a = depot_idx if pos_a + chain_len == n_src else src[pos_a + chain_len]
                    rem_delta = dist[prev_a][next_a] - dist[prev_a][first_u] - dist[last_u][next_a]

                    # Check granular targets (plus depot)
                    cand_targets = neighbors[first_u]
                    best_gain = 0
                    best_action: tuple[int, int, bool] | None = None

                    for v in cand_targets:
                        if v == depot_idx:
                            for r_dst in range(len(routes)):
                                if r_dst != r_src and loads[r_dst] + chain_q > capacity:
                                    continue
                                if r_dst == r_src and pos_a == 0:
                                    continue
                                dst = routes[r_dst]
                                nxt = dst[0] if dst else depot_idx
                                ins_f = dist[depot_idx][first_u] + dist[last_u][nxt] - dist[depot_idx][nxt]
                                if rem_delta + ins_f < best_gain:
                                    best_gain = rem_delta + ins_f
                                    best_action = (r_dst, 0, False)
                                if chain_len > 1:
                                    ins_r = dist[depot_idx][last_u] + dist[first_u][nxt] - dist[depot_idx][nxt]
                                    if rem_delta + ins_r < best_gain:
                                        best_gain = rem_delta + ins_r
                                        best_action = (r_dst, 0, True)
                            continue

                        loc = pos_map.get(v)
                        if loc is None:
                            continue
                        r_dst, pos_v = loc
                        if r_dst == r_src:
                            if pos_a - 1 <= pos_v <= pos_a + chain_len - 1:
                                continue
                        elif loads[r_dst] + chain_q > capacity:
                            continue

                        dst = routes[r_dst]
                        nxt_v = depot_idx if pos_v + 1 == len(dst) else dst[pos_v + 1]
                        ins_f = dist[v][first_u] + dist[last_u][nxt_v] - dist[v][nxt_v]
                        if rem_delta + ins_f < best_gain:
                            best_gain = rem_delta + ins_f
                            best_action = (r_dst, pos_v + 1, False)
                        if chain_len > 1:
                            ins_r = dist[v][last_u] + dist[first_u][nxt_v] - dist[v][nxt_v]
                            if rem_delta + ins_r < best_gain:
                                best_gain = rem_delta + ins_r
                                best_action = (r_dst, pos_v + 1, True)

                    if best_action is not None:
                        r_dst, ins_pos, rev = best_action
                        seg = src[pos_a : pos_a + chain_len]
                        if rev:
                            seg = seg[::-1]
                        if r_dst == r_src:
                            del src[pos_a : pos_a + chain_len]
                            adj_pos = ins_pos - chain_len if ins_pos > pos_a else ins_pos
                            src[adj_pos:adj_pos] = seg
                        else:
                            del src[pos_a : pos_a + chain_len]
                            loads[r_src] -= chain_q
                            routes[r_dst][ins_pos:ins_pos] = seg
                            loads[r_dst] += chain_q
                        or_moved = True
                        changed = True
                        break
                if or_moved:
                    break
            if or_moved:
                break

        if or_moved:
            routes = [r for r in routes if r]
            loads = [sum(demands[c] for c in r) for r in routes]
            continue

        # Rebuild pos_map for inter-route Swap-(1,1) and 2-opt*
        pos_map.clear()
        for r_idx, r in enumerate(routes):
            for pos, node in enumerate(r):
                pos_map[node] = (r_idx, pos)

        # 3. Granular Swap-(1, 1) across distinct routes (and non-adjacent intra-route)
        swapped = False
        for u, (ru, pu) in list(pos_map.items()):
            r_a = routes[ru]
            qu = demands[u]
            prev_u = depot_idx if pu == 0 else r_a[pu - 1]
            next_u = depot_idx if pu + 1 == len(r_a) else r_a[pu + 1]

            for v in neighbors[u]:
                if v == depot_idx or v <= u:
                    continue
                loc_v = pos_map.get(v)
                if loc_v is None:
                    continue
                rv, pv = loc_v
                if ru == rv:
                    if abs(pu - pv) <= 1:
                        continue
                    prev_v = depot_idx if pv == 0 else r_a[pv - 1]
                    next_v = depot_idx if pv + 1 == len(r_a) else r_a[pv + 1]
                    delta = (
                        dist[prev_u][v]
                        + dist[v][next_u]
                        + dist[prev_v][u]
                        + dist[u][next_v]
                        - dist[prev_u][u]
                        - dist[u][next_u]
                        - dist[prev_v][v]
                        - dist[v][next_v]
                    )
                    if delta < 0:
                        r_a[pu], r_a[pv] = r_a[pv], r_a[pu]
                        swapped = True
                        changed = True
                        break
                else:
                    qv = demands[v]
                    if loads[ru] - qu + qv > capacity or loads[rv] - qv + qu > capacity:
                        continue
                    r_b = routes[rv]
                    prev_v = depot_idx if pv == 0 else r_b[pv - 1]
                    next_v = depot_idx if pv + 1 == len(r_b) else r_b[pv + 1]
                    delta = (
                        dist[prev_u][v]
                        + dist[v][next_u]
                        + dist[prev_v][u]
                        + dist[u][next_v]
                        - dist[prev_u][u]
                        - dist[u][next_u]
                        - dist[prev_v][v]
                        - dist[v][next_v]
                    )
                    if delta < 0:
                        r_a[pu], r_b[pv] = v, u
                        loads[ru] += qv - qu
                        loads[rv] += qu - qv
                        swapped = True
                        changed = True
                        break
            if swapped:
                break

        if swapped:
            continue

        # 4. Inter-route 2-opt* (tail exchange and inverted cross-exchange)
        n_routes = len(routes)
        if n_routes >= 2:
            prefix_loads: list[list[int]] = []
            for r in routes:
                pl = [0] * (len(r) + 1)
                acc = 0
                for idx, node in enumerate(r):
                    acc += demands[node]
                    pl[idx + 1] = acc
                prefix_loads.append(pl)

            two_opt_star = False
            for ra in range(n_routes - 1):
                route_a = routes[ra]
                la = len(route_a)
                pla = prefix_loads[ra]
                tot_a = pla[la]
                for rb in range(ra + 1, n_routes):
                    route_b = routes[rb]
                    lb = len(route_b)
                    plb = prefix_loads[rb]
                    tot_b = plb[lb]

                    # Cut after index i in [0..la] (0 means before first customer) and j in [0..lb]
                    for i in range(la + 1):
                        u_prev = depot_idx if i == 0 else route_a[i - 1]
                        u_next = depot_idx if i == la else route_a[i]
                        load_a_pref = pla[i]
                        load_a_suff = tot_a - load_a_pref
                        old_a = dist[u_prev][u_next] if not (i == 0 and la == 0) else 0

                        for j in range(lb + 1):
                            if (i == 0 and j == 0) or (i == la and j == lb):
                                continue
                            v_prev = depot_idx if j == 0 else route_b[j - 1]
                            v_next = depot_idx if j == lb else route_b[j]
                            load_b_pref = plb[j]
                            load_b_suff = tot_b - load_b_pref
                            old_edges = old_a + dist[v_prev][v_next]

                            # Mode A: direct suffix swap (A_pref + B_suff) and (B_pref + A_suff)
                            if (
                                load_a_pref + load_b_suff <= capacity
                                and load_b_pref + load_a_suff <= capacity
                            ):
                                new_e1 = 0 if (i == 0 and j == lb) else dist[u_prev][v_next]
                                new_e2 = 0 if (j == 0 and i == la) else dist[v_prev][u_next]
                                if new_e1 + new_e2 - old_edges < 0:
                                    new_a = route_a[:i] + route_b[j:]
                                    new_b = route_b[:j] + route_a[i:]
                                    routes[ra] = new_a
                                    routes[rb] = new_b
                                    two_opt_star = True
                                    changed = True
                                    break

                            # Mode B: inverted cross (A_pref + rev(B_pref)) and (rev(A_suff) + B_suff)
                            if (
                                load_a_pref + load_b_pref <= capacity
                                and load_a_suff + load_b_suff <= capacity
                            ):
                                new_e1 = 0 if (i == 0 and j == 0) else dist[u_prev][v_prev]
                                new_e2 = 0 if (i == la and j == lb) else dist[u_next][v_next]
                                if new_e1 + new_e2 - old_edges < 0:
                                    new_a = route_a[:i] + route_b[:j][::-1]
                                    new_b = route_a[i:][::-1] + route_b[j:]
                                    routes[ra] = new_a
                                    routes[rb] = new_b
                                    two_opt_star = True
                                    changed = True
                                    break
                        if two_opt_star:
                            break
                    if two_opt_star:
                        break
                if two_opt_star:
                    break

            if two_opt_star:
                routes = [r for r in routes if r]
                loads = [sum(demands[c] for c in r) for r in routes]
                continue

        if not changed:
            break

    for r in routes:
        _two_opt_intra_fast(r, depot_idx, dist)
    return [r for r in routes if r]


def _destroy_shaw(
    routes: list[list[int]],
    remove_count: int,
    nodes: list[CvrpNode],
    demands: list[int],
    capacity: int,
    dist: list[list[int]],
    max_dist: float,
    rng: _DeterministicRng,
) -> tuple[list[list[int]], list[int]]:
    all_custs = [c for r in routes for c in r]
    if not all_custs:
        return routes, []
    seed = all_custs[rng.randint(0, len(all_custs) - 1)]
    removed = [seed]
    removed_set = {seed}

    while len(removed) < remove_count and len(removed) < len(all_custs):
        ref = removed[rng.randint(0, len(removed) - 1)]
        candidates: list[tuple[float, int]] = []
        for c in all_custs:
            if c in removed_set:
                continue
            rel = 0.75 * (dist[ref][c] / max_dist) + 0.25 * (
                abs(demands[ref] - demands[c]) / max(1, capacity)
            )
            candidates.append((rel, c))
        candidates.sort(key=lambda item: item[0])
        pick_idx = min(len(candidates) - 1, int((rng.random() ** 4) * len(candidates)))
        chosen = candidates[pick_idx][1]
        removed.append(chosen)
        removed_set.add(chosen)

    rem_routes = [[c for c in r if c not in removed_set] for r in routes]
    return [r for r in rem_routes if r], removed


def _destroy_worst_arcs(
    routes: list[list[int]],
    remove_count: int,
    depot_idx: int,
    dist: list[list[int]],
    rng: _DeterministicRng,
) -> tuple[list[list[int]], list[int]]:
    scored: list[tuple[float, int]] = []
    for r in routes:
        n_r = len(r)
        for idx, c in enumerate(r):
            prev_n = depot_idx if idx == 0 else r[idx - 1]
            next_n = depot_idx if idx + 1 == n_r else r[idx + 1]
            detour = dist[prev_n][c] + dist[c][next_n] - dist[prev_n][next_n]
            scored.append((detour * (0.85 + 0.30 * rng.random()), c))
    scored.sort(key=lambda item: -item[0])
    removed = [c for _, c in scored[:remove_count]]
    removed_set = set(removed)
    rem_routes = [[c for c in r if c not in removed_set] for r in routes]
    return [r for r in rem_routes if r], removed


def _destroy_radial_zone(
    routes: list[list[int]],
    remove_count: int,
    dist: list[list[int]],
    rng: _DeterministicRng,
) -> tuple[list[list[int]], list[int]]:
    all_custs = [c for r in routes for c in r]
    if not all_custs:
        return routes, []
    center = all_custs[rng.randint(0, len(all_custs) - 1)]
    ranked = sorted(all_custs, key=lambda c: (dist[center][c], c))
    removed = ranked[:remove_count]
    removed_set = set(removed)
    rem_routes = [[c for c in r if c not in removed_set] for r in routes]
    return [r for r in rem_routes if r], removed


def _repair_regret_k(
    partial_routes: list[list[int]],
    unassigned: list[int],
    depot_idx: int,
    demands: list[int],
    capacity: int,
    dist: list[list[int]],
    max_vehicles: int,
    regret_k: int,
    noise_scale: float,
    rng: _DeterministicRng,
) -> list[list[int]] | None:
    """Reinsert unassigned customers using capacitated Regret-k insertion."""
    routes = [list(r) for r in partial_routes if r]
    loads = [sum(demands[c] for c in r) for r in routes]
    remaining = list(unassigned)

    while remaining:
        best_cust = -1
        best_regret = -float("inf")
        best_ins: tuple[int, int] | None = None

        for cust in remaining:
            q = demands[cust]
            options: list[tuple[float, int, int]] = []

            for r_idx, r in enumerate(routes):
                if loads[r_idx] + q > capacity:
                    continue
                best_r_delta = float("inf")
                best_r_pos = 0
                for pos in range(len(r) + 1):
                    prev_n = depot_idx if pos == 0 else r[pos - 1]
                    next_n = depot_idx if pos == len(r) else r[pos]
                    delta = float(
                        dist[prev_n][cust] + dist[cust][next_n] - dist[prev_n][next_n]
                    )
                    if noise_scale > 0.0:
                        delta *= 1.0 + noise_scale * (rng.random() - 0.5)
                    if delta < best_r_delta:
                        best_r_delta = delta
                        best_r_pos = pos
                options.append((best_r_delta, r_idx, best_r_pos))

            # Option to open a new vehicle route if below fleet limit
            if len(routes) < max_vehicles and q <= capacity:
                new_delta = float(2 * dist[depot_idx][cust])
                if noise_scale > 0.0:
                    new_delta *= 1.0 + noise_scale * (rng.random() - 0.5)
                options.append((new_delta, len(routes), 0))

            if not options:
                return None

            options.sort(key=lambda item: item[0])
            first_cost, best_r_idx, best_pos = options[0]
            if len(options) == 1:
                # Urgent: customer fits in only one remaining route!
                regret_score = 1e6 - first_cost + demands[cust] * 10.0
            else:
                k_lim = min(regret_k, len(options))
                regret_score = sum(options[m][0] - first_cost for m in range(1, k_lim))

            if regret_score > best_regret:
                best_regret = regret_score
                best_cust = cust
                best_ins = (best_r_idx, best_pos)

        assert best_ins is not None
        r_idx, pos = best_ins
        if r_idx == len(routes):
            routes.append([best_cust])
            loads.append(demands[best_cust])
        else:
            routes[r_idx].insert(pos, best_cust)
            loads[r_idx] += demands[best_cust]
        remaining.remove(best_cust)

    return routes


def _solve_set_partitioning_mip(
    route_pool: dict[tuple[int, ...], int],
    incumbent_routes: list[list[int]],
    n_nodes: int,
    depot_idx: int,
    max_vehicles: int | None,
    time_limit_ms: int = 450,
) -> list[list[int]] | None:
    """Recombine elite routes from ALNS via an exact Set-Partitioning MILP in CBC/SCIP."""
    if len(route_pool) <= len(incumbent_routes):
        return None

    solver = pywraplp.Solver.CreateSolver("CBC")
    if solver is None:
        solver = pywraplp.Solver.CreateSolver("SCIP")
    if solver is None:
        return None

    solver.SetTimeLimit(max(100, time_limit_ms))

    # Guarantee all incumbent routes are included plus top lowest-cost-per-customer pool routes
    incumbent_keys = {
        (tuple(r) if r[0] <= r[-1] else tuple(r[::-1])): list(r)
        for r in incumbent_routes
        if r
    }
    scored_pool = sorted(
        route_pool.items(),
        key=lambda kv: (kv[1] / max(1, len(kv[0])), kv[1]),
    )
    selected: dict[tuple[int, ...], int] = {}
    for key in incumbent_keys:
        if key in route_pool:
            selected[key] = route_pool[key]
    for key, cost in scored_pool:
        if len(selected) >= 650:
            break
        selected.setdefault(key, cost)

    pool_items = list(selected.items())
    customers = [i for i in range(n_nodes) if i != depot_idx]
    cust_to_routes: dict[int, list[int]] = {c: [] for c in customers}

    y_vars = []
    obj = solver.Objective()
    obj.SetMinimization()

    for r_id, (r_tuple, r_cost) in enumerate(pool_items):
        var = solver.BoolVar(f"r_{r_id}")
        y_vars.append(var)
        obj.SetCoefficient(var, float(r_cost))
        for cust in r_tuple:
            cust_to_routes[cust].append(r_id)

    for cust in customers:
        covering = cust_to_routes[cust]
        if not covering:
            return None
        solver.Add(sum(y_vars[r_id] for r_id in covering) == 1)

    if max_vehicles is not None:
        solver.Add(sum(y_vars) <= max_vehicles)

    status = solver.Solve()
    if status not in (pywraplp.Solver.OPTIMAL, pywraplp.Solver.FEASIBLE):
        return None

    chosen: list[list[int]] = []
    for r_id, var in enumerate(y_vars):
        if var.solution_value() >= 0.5:
            r_tuple = pool_items[r_id][0]
            chosen.append(incumbent_keys.get(r_tuple, list(r_tuple)))
    return chosen if chosen else None


def run_optiguard_alns_mip(
    instance: CvrpInstance,
    nodes: list[CvrpNode],
    depot_idx: int,
    demands: list[int],
    dist: list[list[int]],
    fixed_fleet: bool,
    target_vehicles: int,
    held_karp_lb: int,
    time_limit_ms: int = 3000,
    seed: int | None = None,
    max_budget_ms: int | None = 1400,
    stop_on_bks: bool = True,
) -> tuple[list[list[int]] | None, MetaheuristicProfile]:
    """Run OptiGuard's Hybrid Clarke-Wright + Granular VND + ALNS + Set-Partitioning MILP."""
    t0 = time.perf_counter()
    n = len(nodes)
    customers = [i for i in range(n) if i != depot_idx]
    n_c = len(customers)

    # Cap active ALNS wall-clock when max_budget_ms is set (default 1400 ms keeps CI fast)
    alns_budget_ms = max(250, time_limit_ms)
    if max_budget_ms is not None:
        alns_budget_ms = min(alns_budget_ms, max_budget_ms)
    mip_reserve_ms = min(400, max(120, int(alns_budget_ms * 0.25)))
    search_deadline_s = t0 + (alns_budget_ms - mip_reserve_ms) / 1000.0

    if seed is None:
        seed_val = (
            n * 1_000_003
            + instance.capacity * 9_973
            + sum((idx + 1) * demands[idx] for idx in range(n))
        )
    else:
        seed_val = (
            int(seed) * 0x9E3779B97F4A7C15
            + n * 1_000_003
            + instance.capacity * 9_973
        )
    rng = _DeterministicRng(seed_val)

    # Precompute K-nearest granular neighbor lists
    k_gran = min(24, n - 1)
    neighbors: list[list[int]] = []
    for i in range(n):
        ordered = sorted(
            (j for j in range(n) if j != i),
            key=lambda j: (dist[i][j], j),
        )
        neighbors.append(ordered[:k_gran])

    max_dist = float(max((max(row) for row in dist), default=1) or 1)
    max_vehicles = target_vehicles if fixed_fleet else max(target_vehicles + 3, n_c)

    trajectory: list[ConvergencePoint] = []
    route_pool: dict[tuple[int, ...], int] = {}
    best_routes: list[list[int]] | None = None
    best_cost = int(1e15)

    def harvest_and_record(cand_routes: list[list[int]]) -> int:
        nonlocal best_routes, best_cost
        total_c = 0
        for r in cand_routes:
            if not r:
                continue
            rc = _route_cost(r, depot_idx, dist)
            total_c += rc
            canon = tuple(r) if r[0] <= r[-1] else tuple(r[::-1])
            prev = route_pool.get(canon)
            if prev is None or rc < prev:
                route_pool[canon] = rc

        within = (not fixed_fleet) or (len(cand_routes) <= target_vehicles)
        if within and total_c < best_cost:
            best_cost = total_c
            best_routes = [list(r) for r in cand_routes if r]
            elapsed = round((time.perf_counter() - t0) * 1000.0, 2)
            trajectory.append(ConvergencePoint(elapsed_ms=elapsed, cost=float(total_c)))
        return total_c

    # Phase 1: Multi-gamma Clarke-Wright Parallel Savings + Granular VND seed portfolio
    for gamma in (1.0, 1.15, 0.85, 1.30, 0.70, 1.45):
        cw = construct_clarke_wright(depot_idx, demands, instance.capacity, dist, gamma=gamma)
        if fixed_fleet and len(cw) > target_vehicles:
            cw = _pack_into_fleet_limit(
                cw, target_vehicles, depot_idx, demands, instance.capacity, dist, rng
            )
        polished = granular_vnd(cw, depot_idx, demands, instance.capacity, dist, neighbors)
        if fixed_fleet and len(polished) > target_vehicles:
            polished = _pack_into_fleet_limit(
                polished, target_vehicles, depot_idx, demands, instance.capacity, dist, rng
            )
            polished = granular_vnd(
                polished, depot_idx, demands, instance.capacity, dist, neighbors
            )
        harvest_and_record(polished)
        if time.perf_counter() >= search_deadline_s:
            break

    if best_routes is None:
        elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 3)
        return None, MetaheuristicProfile(
            metaheuristic="OPTIGUARD_ALNS_MIP",
            status="INFEASIBLE",
            feasible=False,
            runtime_ms=elapsed_ms,
            within_fleet_limit=False if fixed_fleet else None,
            trajectory=trajectory,
        )

    # Phase 2: Adaptive Large Neighborhood Search (Ropke & Pisinger adaptive weights)
    destroy_names = ("shaw", "worst_arc", "radial_zone")
    repair_names = ("regret_2", "regret_3_perturbed")
    w_destroy = [1.0, 1.0, 1.0]
    w_repair = [1.0, 1.0]
    s_destroy = [0.0, 0.0, 0.0]
    s_repair = [0.0, 0.0]
    u_destroy = [0, 0, 0]
    u_repair = [0, 0]
    destroy_calls = [0, 0, 0]
    repair_calls = [0, 0]

    curr_routes = [list(r) for r in best_routes]
    curr_cost = best_cost
    iterations = 0
    stop_target = (
        instance.bks.cost
        if (stop_on_bks and instance.bks is not None)
        else held_karp_lb
    )

    min_rem = max(3, int(round(0.10 * n_c)))
    max_rem = max(min_rem + 2, min(32, int(round(0.30 * n_c))))

    while time.perf_counter() < search_deadline_s:
        if best_cost <= stop_target:
            break
        iterations += 1
        d_idx = rng.choice_weighted(w_destroy)
        r_idx = rng.choice_weighted(w_repair)
        u_destroy[d_idx] += 1
        u_repair[r_idx] += 1
        destroy_calls[d_idx] += 1
        repair_calls[r_idx] += 1

        rem_q = rng.randint(min_rem, max_rem)
        if iterations % 9 == 0:
            rem_q = min(n_c - 1, max(rem_q, int(round(0.45 * n_c))))
        if d_idx == 0:
            part, removed = _destroy_shaw(
                curr_routes, rem_q, nodes, demands, instance.capacity, dist, max_dist, rng
            )
        elif d_idx == 1:
            part, removed = _destroy_worst_arcs(curr_routes, rem_q, depot_idx, dist, rng)
        else:
            part, removed = _destroy_radial_zone(curr_routes, rem_q, dist, rng)

        if r_idx == 0:
            repaired = _repair_regret_k(
                part,
                removed,
                depot_idx,
                demands,
                instance.capacity,
                dist,
                max_vehicles=max_vehicles,
                regret_k=2,
                noise_scale=0.0,
                rng=rng,
            )
        else:
            repaired = _repair_regret_k(
                part,
                removed,
                depot_idx,
                demands,
                instance.capacity,
                dist,
                max_vehicles=max_vehicles,
                regret_k=3,
                noise_scale=0.04,
                rng=rng,
            )

        if repaired is None:
            continue

        cand = granular_vnd(
            repaired,
            depot_idx,
            demands,
            instance.capacity,
            dist,
            neighbors,
            max_rounds=18,
        )
        if fixed_fleet and len(cand) > target_vehicles:
            continue

        prev_best = best_cost
        cand_cost = harvest_and_record(cand)

        # Record-to-Record cooling threshold
        progress = min(
            1.0,
            (time.perf_counter() - t0) / max(0.05, search_deadline_s - t0),
        )
        rtr_tol = best_cost * (0.018 * (1.0 - 0.85 * progress))

        if cand_cost < prev_best:
            s_destroy[d_idx] += 33.0
            s_repair[r_idx] += 33.0
            curr_routes = [list(r) for r in cand]
            curr_cost = cand_cost
        elif cand_cost < curr_cost:
            s_destroy[d_idx] += 13.0
            s_repair[r_idx] += 13.0
            curr_routes = [list(r) for r in cand]
            curr_cost = cand_cost
        elif cand_cost <= best_cost + rtr_tol:
            s_destroy[d_idx] += 5.0
            s_repair[r_idx] += 5.0
            curr_routes = [list(r) for r in cand]
            curr_cost = cand_cost

        # Periodic Set-Partitioning recombination and adaptive weight reaction update
        if iterations % 25 == 0:
            rho = 0.25
            for i in range(len(w_destroy)):
                if u_destroy[i] > 0:
                    w_destroy[i] = (1.0 - rho) * w_destroy[i] + rho * (
                        s_destroy[i] / u_destroy[i]
                    )
                    w_destroy[i] = max(0.15, w_destroy[i])
                s_destroy[i] = 0.0
                u_destroy[i] = 0
            for i in range(len(w_repair)):
                if u_repair[i] > 0:
                    w_repair[i] = (1.0 - rho) * w_repair[i] + rho * (
                        s_repair[i] / u_repair[i]
                    )
                    w_repair[i] = max(0.15, w_repair[i])
                s_repair[i] = 0.0
                u_repair[i] = 0

    # Phase 3: Exact Set-Partitioning MILP recombination over elite route pool
    mip_improved = False
    if best_cost > stop_target:
        mip_routes = _solve_set_partitioning_mip(
            route_pool,
            best_routes,
            n_nodes=n,
            depot_idx=depot_idx,
            max_vehicles=target_vehicles if fixed_fleet else None,
            time_limit_ms=mip_reserve_ms,
        )
        if mip_routes is not None:
            mip_polished = granular_vnd(
                mip_routes,
                depot_idx,
                demands,
                instance.capacity,
                dist,
                neighbors,
                max_rounds=25,
            )
            before_mip = best_cost
            harvest_and_record(mip_polished)
            if best_cost < before_mip:
                mip_improved = True

    elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 3)
    bks_cost = float(instance.bks.cost) if instance.bks else None
    gap_bks = (
        round(100.0 * (best_cost - bks_cost) / bks_cost, 3)
        if bks_cost is not None and bks_cost > 0
        else None
    )
    gap_lb = (
        round(100.0 * (best_cost - held_karp_lb) / held_karp_lb, 3)
        if held_karp_lb > 0
        else None
    )

    op_stats: dict[str, Any] = {
        "iterations": iterations,
        "elite_route_pool_size": len(route_pool),
        "mip_recombined": mip_improved,
        "destroy_weights": {
            destroy_names[i]: round(w_destroy[i], 3) for i in range(len(destroy_names))
        },
        "repair_weights": {
            repair_names[i]: round(w_repair[i], 3) for i in range(len(repair_names))
        },
        "destroy_calls": {
            destroy_names[i]: destroy_calls[i] for i in range(len(destroy_names))
        },
        "repair_calls": {
            repair_names[i]: repair_calls[i] for i in range(len(repair_names))
        },
    }

    status_name = (
        "OPTIMAL"
        if (bks_cost is not None and best_cost <= int(bks_cost)) or best_cost <= held_karp_lb
        else "FEASIBLE"
    )

    return best_routes, MetaheuristicProfile(
        metaheuristic="OPTIGUARD_ALNS_MIP",
        status=status_name,  # type: ignore[arg-type]
        feasible=True,
        final_cost=float(best_cost),
        gap_to_bks_pct=gap_bks,
        gap_to_lb_pct=gap_lb,
        runtime_ms=elapsed_ms,
        vehicles_used=len(best_routes),
        within_fleet_limit=(len(best_routes) <= target_vehicles) if fixed_fleet else True,
        trajectory=trajectory,
        operator_stats=op_stats,
    )
