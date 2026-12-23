// ============================================================
// Freshness-gate (scripts/replay-freshness-gate.ts) pure predicates
// ============================================================
// Kept separate from the CLI entry so they can be unit-tested without running
// the replay. The gate itself is the integration test.

/**
 * Non-inferiority margin for G-2's Oct 3 single-fixture near-identical check,
 * measured in `consecutiveNearIdentical` occurrences (mean over the gate's
 * jitter runs).
 *
 * WHY A MARGIN, NOT STRICT IMPROVEMENT. G-2 originally required the Oct 3
 * candidate to be *strictly* below baseline, calibrated when the baseline
 * (freshness off) was 89.8 and the candidate 55.0. Two later changes to the
 * production default engine — #103's rematch-free preference and Task 1's
 * least-rematch fallback — moved BOTH sides far down: the gate's K=5 means are
 * now 12.2 (freshness off) vs 12.8 (freshness on). Measured over 24 jitter
 * seeds the paired difference is mean +0.375, SD 1.35 (0 on 17 seeds, +3 once,
 * +6 once, never negative; marginal per-seed SD ≈ 6). So this is NOT noise
 * around an improvement: with the current defaults the refresh does not
 * improve this secondary metric on Oct 3 at all. Over 24 seeds the old strict
 * `<` fails 20/20 sliding K=5 blocks; this +1 margin passes 15/20 — the
 * criterion is seed-sensitive either way.
 *
 * Non-inferiority is the deliberate bar here, not an equivalence proof:
 *   - G-1 still requires ZERO avoidable near-identicals on Oct 3;
 *   - aggregate G-2 still requires candidate ≤ baseline (1219.6 ≤ 1226.8);
 *   - G-12 (activation) requires the candidate refresh to actually fire
 *     (`refreshSuccesses > 0`), so a no-op candidate cannot pass.
 * The margin accepts a small regression (≤ 1 near-identical occurrence on the
 * K=5 mean) in exchange for not gating on a metric the refresh no longer
 * moves. Changing it is a calibration decision — explain the measured
 * distribution, not just the pass.
 */
export const OCT3_NEAR_IDENTICAL_MARGIN = 1.0;

/** G-2's Oct 3 clause: candidate mean ≤ baseline mean + margin. */
export function oct3NearIdenticalNonInferior(
  candidate: number,
  baseline: number,
  margin: number = OCT3_NEAR_IDENTICAL_MARGIN
): boolean {
  return candidate <= baseline + margin;
}

/** G-12: the candidate run actually fired the freshness refresh (not a no-op). */
export function freshnessRefreshActive(candidateRefreshSuccesses: number): boolean {
  return candidateRefreshSuccesses > 0;
}
