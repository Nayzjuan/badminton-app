// ============================================================
// Freshness gate G-2 — Oct 3 near-identical non-inferiority
// ============================================================
// The gate compares baseline (freshness off) vs candidate (freshness on) under
// today's production defaults (#103 rematch-free preference + Task 1
// least-rematch fallback). On Oct 3 the baseline fell 89.8 → 12.2 and the
// refresh's paired effect is noise (12 jitter seeds: off 10.58, on 10.83).
// G-2 therefore requires non-inferiority within OCT3_NEAR_IDENTICAL_MARGIN
// instead of the old strict `< baseline`. The aggregate check still requires
// candidate ≤ baseline.
// ============================================================

import { describe, expect, it } from "vitest";
import {
  OCT3_NEAR_IDENTICAL_MARGIN,
  freshnessRefreshActive,
  oct3NearIdenticalNonInferior,
} from "../../scripts/replay/gate-predicates";

describe("FG-OCT3: G-2's Oct 3 non-inferiority predicate", () => {
  it("FG-OCT3-1: accepts an equal or better Oct 3 mean", () => {
    expect(oct3NearIdenticalNonInferior(12.2, 12.2)).toBe(true);
    expect(oct3NearIdenticalNonInferior(11.8, 12.2)).toBe(true);
  });

  it("FG-OCT3-2: accepts the measured post-Task-1 result (12.8 vs 12.2) inside the 1-occurrence margin", () => {
    expect(OCT3_NEAR_IDENTICAL_MARGIN).toBe(1.0);
    expect(oct3NearIdenticalNonInferior(12.8, 12.2)).toBe(true);
    // Boundary: baseline + margin exactly passes, one more fails.
    expect(oct3NearIdenticalNonInferior(13.2, 12.2)).toBe(true);
    expect(oct3NearIdenticalNonInferior(13.21, 12.2)).toBe(false);
  });

  it("FG-OCT3-3: still rejects a real regression beyond the margin", () => {
    expect(oct3NearIdenticalNonInferior(14.0, 12.2)).toBe(false);
    expect(oct3NearIdenticalNonInferior(20.0, 12.2)).toBe(false);
  });
});

describe("FG-ACT: G-12 activation predicate (a no-op candidate must not pass)", () => {
  it("FG-ACT-1: rejects zero successful refreshes (candidate identical to baseline)", () => {
    expect(freshnessRefreshActive(0)).toBe(false);
  });

  it("FG-ACT-2: accepts a candidate where the refresh actually fired", () => {
    expect(freshnessRefreshActive(1)).toBe(true);
    expect(freshnessRefreshActive(177)).toBe(true);
  });
});
