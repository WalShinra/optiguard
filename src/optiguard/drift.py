"""Data, spatial topology, and solution drift monitor comparing baseline and target instances."""

from __future__ import annotations

import math

import numpy as np

from optiguard.schemas import (
    CvrpInstance,
    DataDriftMetrics,
    DriftReport,
    EnergyDispatchInstance,
    SolutionDriftMetrics,
    SolveResult,
)
from optiguard.solver import solve_cvrp, solve_opsd


def _pct_delta(baseline: float, target: float) -> float:
    if abs(baseline) < 1e-9:
        return 0.0 if abs(target) < 1e-9 else 100.0
    return round(100.0 * (target - baseline) / abs(baseline), 2)


def compute_psi(
    baseline_values: list[float],
    target_values: list[float],
    bins: int = 10,
) -> float:
    """Compute Population Stability Index (PSI) using baseline quantile edges."""
    if len(baseline_values) < 2 or len(target_values) < 2:
        return 0.0

    base_arr = np.asarray(baseline_values, dtype=float)
    tgt_arr = np.asarray(target_values, dtype=float)

    n_bins = min(bins, max(2, len(np.unique(base_arr)) - 1))
    quantiles = np.linspace(0.0, 1.0, n_bins + 1)
    edges = np.quantile(base_arr, quantiles)
    edges = np.unique(edges)
    if len(edges) < 2:
        return 0.0

    edges[0] = -np.inf
    edges[-1] = np.inf

    base_counts, _ = np.histogram(base_arr, bins=edges)
    tgt_counts, _ = np.histogram(tgt_arr, bins=edges)

    eps = 1e-6
    base_pct = np.clip(base_counts / base_counts.sum(), eps, 1.0)
    tgt_pct = np.clip(tgt_counts / tgt_counts.sum(), eps, 1.0)

    psi = float(np.sum((tgt_pct - base_pct) * np.log(tgt_pct / base_pct)))
    return round(max(0.0, psi), 4)


def compute_wasserstein_1(
    baseline_values: list[float],
    target_values: list[float],
) -> float:
    """Compute exact 1D Wasserstein-1 (Earth Mover's) distance via analytical ECDF integration."""
    if not baseline_values or not target_values:
        return 0.0

    x = np.sort(np.asarray(baseline_values, dtype=float))
    y = np.sort(np.asarray(target_values, dtype=float))
    knots = np.sort(np.unique(np.concatenate((x, y))))
    if len(knots) <= 1:
        return 0.0

    deltas = np.diff(knots)
    cdf_x = np.searchsorted(x, knots[:-1], side="right") / float(len(x))
    cdf_y = np.searchsorted(y, knots[:-1], side="right") / float(len(y))
    w1 = float(np.sum(np.abs(cdf_x - cdf_y) * deltas))
    return round(max(0.0, w1), 4)


def compute_normalized_shape_w1(
    baseline_values: list[float],
    target_values: list[float],
) -> float:
    """Compute scale-invariant Wasserstein-1 distance after mean-normalizing each series."""
    if not baseline_values or not target_values:
        return 0.0
    x = np.asarray(baseline_values, dtype=float)
    y = np.asarray(target_values, dtype=float)
    mean_x = float(np.mean(np.abs(x)))
    mean_y = float(np.mean(np.abs(y)))
    if mean_x < 1e-9 or mean_y < 1e-9:
        return 0.0
    return compute_wasserstein_1((x / mean_x).tolist(), (y / mean_y).tolist())


KS_P_VALUE_FLOOR = 1e-6
OPSD_AUTOCORRELATION_CAVEAT = (
    "Hourly OPSD observations exhibit diurnal and serial autocorrelation; "
    "classic IID KS p-values are anti-conservative. Use ks_block_bootstrap_p_value "
    "(24-hour block bootstrap) for time-series inference."
)


def _format_threshold(threshold: float) -> str:
    if threshold > 0.0:
        exp = math.log10(threshold)
        if abs(exp - round(exp)) < 1e-9:
            return f"1e{int(round(exp))}"
    return f"{threshold:g}"


def format_ks_p_value(raw_p_value: float, floor: float = KS_P_VALUE_FLOOR) -> str:
    """Format a p-value with an explicit lower-bound string instead of exact 0.0."""
    if raw_p_value < floor:
        return f"< {_format_threshold(floor)}"
    if raw_p_value < 1e-4:
        return f"{raw_p_value:.2e}"
    return f"{raw_p_value:.4f}"


def _ks_statistic_arrays(x_sorted: np.ndarray, y_sorted: np.ndarray) -> float:
    knots = np.unique(np.concatenate((x_sorted, y_sorted)))
    cdf_x = np.searchsorted(x_sorted, knots, side="right") / float(len(x_sorted))
    cdf_y = np.searchsorted(y_sorted, knots, side="right") / float(len(y_sorted))
    return float(np.max(np.abs(cdf_x - cdf_y)))


def compute_ks_two_sample_with_format(
    baseline_values: list[float],
    target_values: list[float],
) -> tuple[float, float, str]:
    """Compute two-sample KS statistic D, strictly positive Stephens p-value, and formatted string."""
    n1 = len(baseline_values)
    n2 = len(target_values)
    if n1 == 0 or n2 == 0:
        return 0.0, 1.0, "1.0000"

    x = np.sort(np.asarray(baseline_values, dtype=float))
    y = np.sort(np.asarray(target_values, dtype=float))
    d_stat = _ks_statistic_arrays(x, y)
    if d_stat <= 1e-12:
        return 0.0, 1.0, "1.0000"

    n_eff = (n1 * n2) / float(n1 + n2)
    sqrt_n = math.sqrt(n_eff)
    lam = (sqrt_n + 0.12 + 0.11 / sqrt_n) * d_stat

    p_sum = 0.0
    for k in range(1, 101):
        term = (-1.0 if (k % 2 == 0) else 1.0) * math.exp(-2.0 * (k * k) * (lam * lam))
        p_sum += term
        if abs(term) < 1e-12:
            break
    p_raw = min(1.0, max(0.0, 2.0 * p_sum))
    p_fmt = format_ks_p_value(p_raw, floor=KS_P_VALUE_FLOOR)
    p_num = KS_P_VALUE_FLOOR if p_raw < KS_P_VALUE_FLOOR else max(KS_P_VALUE_FLOOR, round(p_raw, 6))
    return round(d_stat, 4), p_num, p_fmt


def compute_ks_two_sample(
    baseline_values: list[float],
    target_values: list[float],
) -> tuple[float, float]:
    """Compute two-sample Kolmogorov-Smirnov statistic D and strictly positive asymptotic p-value."""
    d_stat, p_num, _ = compute_ks_two_sample_with_format(baseline_values, target_values)
    return d_stat, p_num


def compute_block_bootstrap_ks_p_value(
    baseline_values: list[float],
    target_values: list[float],
    block_size: int = 24,
    n_resamples: int = 1000,
    seed: int = 42,
) -> tuple[float, str]:
    """Compute a deterministic block-bootstrap two-sample KS p-value for autocorrelated series.

    Partitions each time series into contiguous non-overlapping blocks of length
    `block_size` (24 hours for diurnal OPSD electricity series), pools all blocks
    under the null hypothesis, resamples blocks with replacement, and evaluates the
    conservative empirical p-value (hits + 1) / (n_resamples + 1), which is strictly
    positive and preserves within-block autocorrelation structure.
    """
    n1 = len(baseline_values)
    n2 = len(target_values)
    if n1 == 0 or n2 == 0:
        return 1.0, "1.0000"

    x_arr = np.asarray(baseline_values, dtype=float)
    y_arr = np.asarray(target_values, dtype=float)
    d_obs = _ks_statistic_arrays(np.sort(x_arr), np.sort(y_arr))
    if d_obs <= 1e-12:
        return 1.0, "1.0000"

    eff_block = max(1, min(block_size, n1, n2))
    blocks_x = [x_arr[i : i + eff_block] for i in range(0, n1, eff_block)]
    blocks_y = [y_arr[i : i + eff_block] for i in range(0, n2, eff_block)]
    pooled_blocks = blocks_x + blocks_y
    m_total = len(pooled_blocks)
    m_x = len(blocks_x)
    m_y = len(blocks_y)

    rng = np.random.default_rng(seed)
    hits = 0
    for _ in range(n_resamples):
        idx_x = rng.integers(0, m_total, size=m_x)
        idx_y = rng.integers(0, m_total, size=m_y)
        sample_x = np.sort(np.concatenate([pooled_blocks[int(i)] for i in idx_x]))
        sample_y = np.sort(np.concatenate([pooled_blocks[int(i)] for i in idx_y]))
        if _ks_statistic_arrays(sample_x, sample_y) >= d_obs - 1e-12:
            hits += 1

    p_boot = (hits + 1) / float(n_resamples + 1)
    p_num = round(p_boot, 6)
    if hits == 0:
        p_fmt = f"< {_format_threshold(1.0 / n_resamples)}"
    else:
        p_fmt = f"{p_boot:.4f}"
    return p_num, p_fmt


def compute_jensen_shannon_divergence(
    baseline_values: list[float],
    target_values: list[float],
    bins: int = 10,
) -> float:
    """Compute symmetric base-2 Jensen-Shannon Divergence bounded strictly in [0, 1]."""
    if len(baseline_values) < 2 or len(target_values) < 2:
        return 0.0

    base_arr = np.asarray(baseline_values, dtype=float)
    tgt_arr = np.asarray(target_values, dtype=float)
    combined = np.concatenate((base_arr, tgt_arr))
    low = float(np.min(combined))
    high = float(np.max(combined))
    if high - low < 1e-12:
        return 0.0

    edges = np.linspace(low, high, bins + 1)
    p_counts, _ = np.histogram(base_arr, bins=edges)
    q_counts, _ = np.histogram(tgt_arr, bins=edges)

    p = p_counts / float(p_counts.sum())
    q = q_counts / float(q_counts.sum())
    m = 0.5 * (p + q)

    mask_p = p > 0
    mask_q = q > 0
    kl_pm = float(np.sum(p[mask_p] * np.log2(p[mask_p] / m[mask_p])))
    kl_qm = float(np.sum(q[mask_q] * np.log2(q[mask_q] / m[mask_q])))
    jsd = min(1.0, max(0.0, 0.5 * (kl_pm + kl_qm)))
    return round(jsd, 4)


def compute_cvrp_spatial_topology(
    instance: CvrpInstance,
) -> tuple[float, float, list[float]]:
    """Return (clark_evans_R, depot_eccentricity, normalized_radial_distances) for a CVRP instance.

    Clark-Evans R with Donnelly boundary correction is strictly deterministic:
    R < 0.85 indicates spatial clustering, R ~ 1.0 uniform randomness, R > 1.15 regular dispersion.
    """
    customers = [n for n in instance.nodes if n.node_id != instance.depot_id]
    depot = next((n for n in instance.nodes if n.node_id == instance.depot_id), None)
    n_c = len(customers)
    if n_c < 2:
        return 1.0, 0.0, []

    xs = np.array([c.x for c in customers], dtype=float)
    ys = np.array([c.y for c in customers], dtype=float)
    span_x = float(np.max(xs) - np.min(xs))
    span_y = float(np.max(ys) - np.min(ys))
    area = max(1.0, span_x * span_y)
    perimeter = 2.0 * (span_x + span_y)

    # Exact pairwise Euclidean nearest-neighbor distance
    dx = xs[:, None] - xs[None, :]
    dy = ys[:, None] - ys[None, :]
    dmat = np.hypot(dx, dy)
    np.fill_diagonal(dmat, np.inf)
    r_obs = float(np.mean(np.min(dmat, axis=1)))

    # Donnelly (1978) finite-window expected nearest-neighbor distance under CSR
    r_exp = 0.5 * math.sqrt(area / n_c) + (0.0514 + 0.041 / math.sqrt(n_c)) * (
        perimeter / n_c
    )
    clark_evans = round(r_obs / r_exp, 4) if r_exp > 1e-9 else 1.0

    diag_half = max(1.0, 0.5 * math.hypot(span_x, span_y))
    if depot is not None:
        cx = float(np.mean(xs))
        cy = float(np.mean(ys))
        eccentricity = round(
            min(1.5, math.hypot(depot.x - cx, depot.y - cy) / diag_half), 4
        )
        radials = (np.hypot(xs - depot.x, ys - depot.y) / diag_half).tolist()
    else:
        eccentricity = 0.0
        radials = []

    return clark_evans, eccentricity, radials


def _opsd_missing_rate(instance: EnergyDispatchInstance) -> float:
    total_cells = len(instance.records) * 4
    if total_cells == 0:
        return 0.0
    missing = 0
    for rec in instance.records:
        for field in ("load_mw", "solar_mw", "wind_mw", "price_eur_mwh"):
            val = getattr(rec, field)
            if val is None or math.isnan(val) or math.isinf(val):
                missing += 1
    return round(missing / total_cells, 4)


def _opsd_renewable_share(instance: EnergyDispatchInstance) -> float:
    total_load = 0.0
    total_ren = 0.0
    for rec in instance.records:
        if (
            rec.load_mw is not None
            and not math.isnan(rec.load_mw)
            and rec.solar_mw is not None
            and not math.isnan(rec.solar_mw)
            and rec.wind_mw is not None
            and not math.isnan(rec.wind_mw)
        ):
            total_load += rec.load_mw
            total_ren += rec.solar_mw + rec.wind_mw
    if total_load <= 0:
        return 0.0
    return round(100.0 * total_ren / total_load, 2)


def _cvrp_missing_rate(instance: CvrpInstance) -> float:
    if not instance.nodes:
        return 0.0
    missing = sum(1 for n in instance.nodes if n.demand is None)
    return round(missing / len(instance.nodes), 4)


def _extract_opsd_data_drift(
    baseline: EnergyDispatchInstance,
    target: EnergyDispatchInstance,
) -> DataDriftMetrics:
    base_loads = [
        r.load_mw for r in baseline.records if r.load_mw is not None and not math.isnan(r.load_mw)
    ]
    tgt_loads = [
        r.load_mw for r in target.records if r.load_mw is not None and not math.isnan(r.load_mw)
    ]
    base_prices = [
        r.price_eur_mwh
        for r in baseline.records
        if r.price_eur_mwh is not None and not math.isnan(r.price_eur_mwh)
    ]
    tgt_prices = [
        r.price_eur_mwh
        for r in target.records
        if r.price_eur_mwh is not None and not math.isnan(r.price_eur_mwh)
    ]

    mean_base = float(np.mean(base_loads)) if base_loads else 0.0
    mean_tgt = float(np.mean(tgt_loads)) if tgt_loads else 0.0
    max_base = float(np.max(base_loads)) if base_loads else 0.0
    max_tgt = float(np.max(tgt_loads)) if tgt_loads else 0.0

    ren_base = _opsd_renewable_share(baseline)
    ren_tgt = _opsd_renewable_share(target)

    price_base = float(np.mean(base_prices)) if base_prices else 0.0
    price_tgt = float(np.mean(tgt_prices)) if tgt_prices else 0.0

    miss_base = _opsd_missing_rate(baseline)
    miss_tgt = _opsd_missing_rate(target)
    ks_stat, ks_p, ks_p_fmt = compute_ks_two_sample_with_format(base_loads, tgt_loads)
    block_size_hours = 24
    bootstrap_replicates = 1000
    ks_bb_p, ks_bb_p_fmt = compute_block_bootstrap_ks_p_value(
        base_loads,
        tgt_loads,
        block_size=block_size_hours,
        n_resamples=bootstrap_replicates,
        seed=42,
    )

    return DataDriftMetrics(
        mean_demand_baseline=round(mean_base, 2),
        mean_demand_target=round(mean_tgt, 2),
        mean_demand_delta_pct=_pct_delta(mean_base, mean_tgt),
        max_demand_baseline=round(max_base, 2),
        max_demand_target=round(max_tgt, 2),
        max_demand_delta_pct=_pct_delta(max_base, max_tgt),
        demand_psi=compute_psi(base_loads, tgt_loads),
        wasserstein_1=compute_wasserstein_1(base_loads, tgt_loads),
        normalized_shape_w1=compute_normalized_shape_w1(base_loads, tgt_loads),
        ks_statistic=ks_stat,
        ks_p_value=ks_p,
        ks_p_value_formatted=ks_p_fmt,
        ks_block_bootstrap_p_value=ks_bb_p,
        ks_block_bootstrap_p_value_formatted=ks_bb_p_fmt,
        ks_block_size_hours=block_size_hours,
        ks_bootstrap_replicates=bootstrap_replicates,
        autocorrelation_caveat=OPSD_AUTOCORRELATION_CAVEAT,
        jensen_shannon_div=compute_jensen_shannon_divergence(base_loads, tgt_loads),
        missing_rate_baseline=miss_base,
        missing_rate_target=miss_tgt,
        missing_rate_delta=round(miss_tgt - miss_base, 4),
        renewable_share_baseline=ren_base,
        renewable_share_target=ren_tgt,
        renewable_share_delta_pct_pts=round(ren_tgt - ren_base, 2),
        mean_price_baseline=round(price_base, 2),
        mean_price_target=round(price_tgt, 2),
        mean_price_delta_pct=_pct_delta(price_base, price_tgt),
        price_wasserstein_1=compute_wasserstein_1(base_prices, tgt_prices),
    )


def _extract_cvrp_data_drift(
    baseline: CvrpInstance,
    target: CvrpInstance,
) -> DataDriftMetrics:
    base_dems = [
        float(n.demand)
        for n in baseline.nodes
        if n.node_id != baseline.depot_id and n.demand is not None
    ]
    tgt_dems = [
        float(n.demand)
        for n in target.nodes
        if n.node_id != target.depot_id and n.demand is not None
    ]

    mean_base = float(np.mean(base_dems)) if base_dems else 0.0
    mean_tgt = float(np.mean(tgt_dems)) if tgt_dems else 0.0
    max_base = float(np.max(base_dems)) if base_dems else 0.0
    max_tgt = float(np.max(tgt_dems)) if tgt_dems else 0.0

    miss_base = _cvrp_missing_rate(baseline)
    miss_tgt = _cvrp_missing_rate(target)
    ks_stat, ks_p, ks_p_fmt = compute_ks_two_sample_with_format(base_dems, tgt_dems)

    ce_base, ecc_base, rad_base = compute_cvrp_spatial_topology(baseline)
    ce_tgt, ecc_tgt, rad_tgt = compute_cvrp_spatial_topology(target)

    return DataDriftMetrics(
        mean_demand_baseline=round(mean_base, 2),
        mean_demand_target=round(mean_tgt, 2),
        mean_demand_delta_pct=_pct_delta(mean_base, mean_tgt),
        max_demand_baseline=round(max_base, 2),
        max_demand_target=round(max_tgt, 2),
        max_demand_delta_pct=_pct_delta(max_base, max_tgt),
        demand_psi=compute_psi(base_dems, tgt_dems),
        wasserstein_1=compute_wasserstein_1(base_dems, tgt_dems),
        normalized_shape_w1=compute_normalized_shape_w1(base_dems, tgt_dems),
        ks_statistic=ks_stat,
        ks_p_value=ks_p,
        ks_p_value_formatted=ks_p_fmt,
        jensen_shannon_div=compute_jensen_shannon_divergence(base_dems, tgt_dems),
        missing_rate_baseline=miss_base,
        missing_rate_target=miss_tgt,
        missing_rate_delta=round(miss_tgt - miss_base, 4),
        clark_evans_baseline=ce_base,
        clark_evans_target=ce_tgt,
        depot_eccentricity_baseline=ecc_base,
        depot_eccentricity_target=ecc_tgt,
        radial_wasserstein_1=compute_wasserstein_1(rad_base, rad_tgt),
    )


def _build_solution_drift(
    method: str,
    base_res: SolveResult,
    tgt_res: SolveResult,
) -> SolutionDriftMetrics:
    obj_delta = (
        _pct_delta(base_res.objective_value, tgt_res.objective_value)
        if base_res.objective_value is not None and tgt_res.objective_value is not None
        else None
    )
    time_delta = _pct_delta(base_res.solve_time_ms, tgt_res.solve_time_ms)
    util_delta = (
        round(tgt_res.utilization_pct - base_res.utilization_pct, 2)
        if base_res.utilization_pct is not None and tgt_res.utilization_pct is not None
        else None
    )
    gap_delta = (
        round(tgt_res.gap_to_bks_pct - base_res.gap_to_bks_pct, 3)
        if base_res.gap_to_bks_pct is not None and tgt_res.gap_to_bks_pct is not None
        else None
    )

    return SolutionDriftMetrics(
        method=method,
        objective_baseline=base_res.objective_value,
        objective_target=tgt_res.objective_value,
        objective_delta_pct=obj_delta,
        solve_time_ms_baseline=base_res.solve_time_ms,
        solve_time_ms_target=tgt_res.solve_time_ms,
        solve_time_delta_pct=time_delta,
        utilization_baseline_pct=base_res.utilization_pct,
        utilization_target_pct=tgt_res.utilization_pct,
        utilization_delta_pct_pts=util_delta,
        gap_to_bks_baseline_pct=base_res.gap_to_bks_pct,
        gap_to_bks_target_pct=tgt_res.gap_to_bks_pct,
        gap_to_bks_delta_pct_pts=gap_delta,
    )


def _format_p_clause(p_formatted: str) -> str:
    return f"p {p_formatted}" if p_formatted.startswith("<") else f"p={p_formatted}"


def _classify_drift(
    data_drift: DataDriftMetrics,
    sol_drift: SolutionDriftMetrics | None,
) -> tuple[str, list[str]]:
    alerts: list[str] = []
    high = False
    moderate = False

    if data_drift.demand_psi >= 0.25:
        high = True
        alerts.append(f"High demand distribution shift (PSI={data_drift.demand_psi:.3f} >= 0.25).")
    elif data_drift.demand_psi >= 0.10:
        moderate = True
        alerts.append(f"Moderate demand distribution shift (PSI={data_drift.demand_psi:.3f} >= 0.10).")

    if data_drift.ks_block_bootstrap_p_value is not None:
        if data_drift.ks_block_bootstrap_p_value < 0.05 and data_drift.ks_statistic >= 0.20:
            bb_fmt = data_drift.ks_block_bootstrap_p_value_formatted or format_ks_p_value(
                data_drift.ks_block_bootstrap_p_value
            )
            iid_fmt = data_drift.ks_p_value_formatted
            alerts.append(
                f"Two-sample KS test rejects distribution equality "
                f"(D={data_drift.ks_statistic:.3f}, 24h block-bootstrap {_format_p_clause(bb_fmt)}, "
                f"IID {_format_p_clause(iid_fmt)})."
            )
    elif data_drift.ks_p_value < 0.01 and data_drift.ks_statistic >= 0.20:
        iid_fmt = data_drift.ks_p_value_formatted
        alerts.append(
            f"Two-sample KS test rejects distribution equality "
            f"(D={data_drift.ks_statistic:.3f}, {_format_p_clause(iid_fmt)})."
        )

    abs_mean_delta = abs(data_drift.mean_demand_delta_pct)
    if abs_mean_delta >= 20.0:
        high = True
        alerts.append(f"Mean demand shifted by {data_drift.mean_demand_delta_pct:+.2f}%.")
    elif abs_mean_delta >= 10.0:
        moderate = True
        alerts.append(f"Mean demand shifted by {data_drift.mean_demand_delta_pct:+.2f}%.")

    if data_drift.missing_rate_delta > 0.0:
        high = True
        alerts.append(
            f"Missing value rate increased by {data_drift.missing_rate_delta * 100:.2f} pct pts."
        )

    if data_drift.renewable_share_delta_pct_pts is not None:
        abs_ren = abs(data_drift.renewable_share_delta_pct_pts)
        if abs_ren >= 15.0:
            high = True
            alerts.append(
                f"Renewable generation share shifted by {data_drift.renewable_share_delta_pct_pts:+.2f} pct pts."
            )
        elif abs_ren >= 5.0:
            moderate = True
            alerts.append(
                f"Renewable generation share shifted by {data_drift.renewable_share_delta_pct_pts:+.2f} pct pts."
            )

    if (
        data_drift.clark_evans_baseline is not None
        and data_drift.clark_evans_target is not None
        and abs(data_drift.clark_evans_target - data_drift.clark_evans_baseline) >= 0.15
    ):
        moderate = True
        alerts.append(
            f"Spatial clustering shifted (Clark-Evans R: {data_drift.clark_evans_baseline:.2f} -> {data_drift.clark_evans_target:.2f})."
        )

    if sol_drift is not None:
        if sol_drift.objective_delta_pct is not None:
            abs_obj = abs(sol_drift.objective_delta_pct)
            if abs_obj >= 25.0:
                high = True
                alerts.append(
                    f"Optimal cost shifted by {sol_drift.objective_delta_pct:+.2f}%."
                )
            elif abs_obj >= 10.0:
                moderate = True
                alerts.append(
                    f"Optimal cost shifted by {sol_drift.objective_delta_pct:+.2f}%."
                )

        if sol_drift.gap_to_bks_delta_pct_pts is not None:
            abs_gap = abs(sol_drift.gap_to_bks_delta_pct_pts)
            if abs_gap >= 2.0:
                high = True
                alerts.append(
                    f"Gap to BKS shifted by {sol_drift.gap_to_bks_delta_pct_pts:+.3f} pct pts."
                )
            elif abs_gap >= 0.5:
                moderate = True
                alerts.append(
                    f"Gap to BKS shifted by {sol_drift.gap_to_bks_delta_pct_pts:+.3f} pct pts."
                )

    status = "HIGH_DRIFT" if high else ("MODERATE_DRIFT" if moderate else "STABLE")
    return status, alerts


def compare_instances(
    baseline: EnergyDispatchInstance | CvrpInstance,
    target: EnergyDispatchInstance | CvrpInstance,
    method: str = "ortools",
    time_limit_s: float = 5.0,
    baseline_result: SolveResult | None = None,
    target_result: SolveResult | None = None,
    include_solution_drift: bool = True,
) -> DriftReport:
    """Compare a baseline instance against a target instance for data, topology, and solution drift."""
    if baseline.domain != target.domain:
        raise ValueError(
            f"Cannot compare instances from different domains: {baseline.domain} vs {target.domain}."
        )

    if isinstance(baseline, EnergyDispatchInstance) and isinstance(
        target, EnergyDispatchInstance
    ):
        data_drift = _extract_opsd_data_drift(baseline, target)
        sol_drift: SolutionDriftMetrics | None = None
        if include_solution_drift:
            base_res = baseline_result or solve_opsd(
                baseline,
                method=method,  # type: ignore[arg-type]
                time_limit_s=time_limit_s,
            )
            tgt_res = target_result or solve_opsd(
                target,
                method=method,  # type: ignore[arg-type]
                time_limit_s=time_limit_s,
            )
            sol_drift = _build_solution_drift(method, base_res, tgt_res)
        status, alerts = _classify_drift(data_drift, sol_drift)
        return DriftReport(
            domain="opsd",
            baseline_name=baseline.name,
            target_name=target.name,
            status=status,  # type: ignore[arg-type]
            data_drift=data_drift,
            solution_drift=sol_drift,
            alerts=alerts,
        )

    assert isinstance(baseline, CvrpInstance) and isinstance(target, CvrpInstance)
    data_drift = _extract_cvrp_data_drift(baseline, target)
    sol_drift = None
    if include_solution_drift:
        base_res = baseline_result or solve_cvrp(
            baseline,
            method=method,  # type: ignore[arg-type]
            time_limit_s=time_limit_s,
        )
        tgt_res = target_result or solve_cvrp(
            target,
            method=method,  # type: ignore[arg-type]
            time_limit_s=time_limit_s,
        )
        sol_drift = _build_solution_drift(method, base_res, tgt_res)

    status, alerts = _classify_drift(data_drift, sol_drift)
    return DriftReport(
        domain="cvrp",
        baseline_name=baseline.name,
        target_name=target.name,
        status=status,  # type: ignore[arg-type]
        data_drift=data_drift,
        solution_drift=sol_drift,
        alerts=alerts,
    )
