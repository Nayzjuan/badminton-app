// @vitest-environment happy-dom

// ============================================================
// useRepeatPairing — the fresher-four suggestion state
// ============================================================
// The pure search is covered by fresher-four.test.ts. What is tested here is
// how the hook exposes it:
//   * only for a full four that contains a last-game pair,
//   * `noFresherFour` only when a legal swap was searched for and none exists,
//   * independent of the warning gate AND cap-saturation suppression (it is a
//     positive action, like the FRESH chips),
//   * riding the same episode counts snapshot as the warnings so a background
//     draft cannot rewrite the suggestion mid-tap,
//   * off when the caller supplies no skill map (existing callers/tests).
//
// IDs: FFH-1 … FFH-8
// ============================================================

import { describe, it, expect } from "vitest";
import { renderHook } from "@testing-library/react";
import { useRepeatPairing } from "@/hooks/use-repeat-pairing";
import type { PairCounts, Slots } from "@/lib/repeat-pairing";
import { pairKey } from "@/lib/matchmaking-core";

const NAMES: Record<string, string> = {
  p1: "Alice",
  p2: "Bob",
  p3: "Carol",
  p4: "Dave",
  p5: "Eve",
  p6: "Frank",
};
const nameOf = (id: string) => NAMES[id] ?? "Unknown";

function counts({
  partnerships = [],
  opponents = [],
  lastPartners = [],
}: {
  partnerships?: Array<[string, string, number]>;
  opponents?: Array<[string, string, number]>;
  lastPartners?: Array<[string, string[]]>;
} = {}): PairCounts {
  return {
    partnerships: new Map(partnerships.map(([a, b, n]) => [pairKey(a, b), n])),
    opponents: new Map(opponents.map(([a, b, n]) => [pairKey(a, b), n])),
    lastOpponents: new Map(),
    lastPartners: new Map(lastPartners.map(([id, ids]) => [id, new Set(ids)])),
  };
}

function skills(overrides: Record<string, number> = {}): Map<string, number> {
  return new Map(Object.entries({ p1: 3, p2: 3, p3: 3, p4: 3, p5: 3, p6: 3, ...overrides }));
}

const FULL: Slots = ["p1", "p2", "p3", "p4"];

/** p1 and p2 were partners in the last game; nobody else in the four played. */
const LAST_PARTNERS_P1_P2 = counts({
  lastPartners: [
    ["p1", ["p2"]],
    ["p2", ["p1"]],
  ],
});

type Props = Parameters<typeof useRepeatPairing>[0];

function setup(overrides: Partial<Props> = {}) {
  return renderHook((props: Props) => useRepeatPairing(props), {
    initialProps: {
      slots: FULL,
      candidateIds: ["p5", "p6"],
      liveCounts: LAST_PARTNERS_P1_P2,
      selectionEpoch: 0,
      suppressed: false,
      skillById: skills(),
      nameOf,
      ...overrides,
    },
  });
}

describe("useRepeatPairing — fresher-four suggestion", () => {
  it("FFH-1: exposes the one-swap suggestion for a full four with a last-game pair", () => {
    const { result } = setup();

    expect(result.current.suggestion).toEqual({
      slotIndex: 0,
      outPlayerId: "p1",
      inPlayerId: "p5",
    });
    expect(result.current.noFresherFour).toBe(false);
    // The warning surfaces are untouched: the last-game warning is still live.
    expect(result.current.headline?.relation).toBe("last_game");
  });

  it("FFH-2: no suggestion and no no-message for a partial selection", () => {
    const { result } = setup({
      slots: ["p1", "p2", null, null],
      candidateIds: ["p3", "p4", "p5", "p6"],
    });
    expect(result.current.suggestion).toBeNull();
    expect(result.current.noFresherFour).toBe(false);
  });

  it("FFH-3: no suggestion and no no-message for a full four without a last-game pair", () => {
    const { result } = setup({
      liveCounts: counts({ partnerships: [["p1", "p2", 2]] }),
    });
    expect(result.current.suggestion).toBeNull();
    expect(result.current.noFresherFour).toBe(false);
    // The partnership-cap warning still exists on its own surface.
    expect(result.current.headline?.relation).toBe("teammate");
  });

  it("FFH-4: noFresherFour is true only when the full four has a last-game pair and no legal swap", () => {
    // The only bench player is outside the ±2 skill window, so no legal swap.
    const { result, rerender } = setup({
      candidateIds: ["p5"],
      skillById: skills({ p5: 6 }),
    });
    expect(result.current.suggestion).toBeNull();
    expect(result.current.noFresherFour).toBe(true);

    // An empty bench is the same state: nothing fresher is waiting.
    rerender({
      slots: FULL,
      candidateIds: [],
      liveCounts: LAST_PARTNERS_P1_P2,
      selectionEpoch: 0,
      suppressed: false,
      skillById: skills(),
      nameOf,
    });
    expect(result.current.suggestion).toBeNull();
    expect(result.current.noFresherFour).toBe(true);

    // Bring in a legal candidate: the suggestion appears, the message goes.
    rerender({
      slots: FULL,
      candidateIds: ["p5"],
      liveCounts: LAST_PARTNERS_P1_P2,
      selectionEpoch: 0,
      suppressed: false,
      skillById: skills(),
      nameOf,
    });
    expect(result.current.suggestion).toEqual({
      slotIndex: 0,
      outPlayerId: "p1",
      inPlayerId: "p5",
    });
    expect(result.current.noFresherFour).toBe(false);
  });

  it("FFH-5: the suggestion survives cap-saturation suppression — the warning does not", () => {
    const { result, rerender } = setup({
      suppressed: true,
      capSaturationReason: "session_cap",
    });
    // Existing warning behaviour: suppressed entirely for session_cap.
    expect(result.current.warnings).toEqual([]);
    expect(result.current.headline).toBeNull();
    // Positive action: still offered, because it only exists when legal.
    expect(result.current.suggestion).toEqual({
      slotIndex: 0,
      outPlayerId: "p1",
      inPlayerId: "p5",
    });
    expect(result.current.noFresherFour).toBe(false);

    // The "none waiting" statement rides the same independent surface.
    rerender({
      slots: FULL,
      candidateIds: [],
      liveCounts: LAST_PARTNERS_P1_P2,
      selectionEpoch: 0,
      suppressed: true,
      capSaturationReason: "session_cap",
      skillById: skills(),
      nameOf,
    });
    expect(result.current.noFresherFour).toBe(true);
    expect(result.current.warnings).toEqual([]);
  });

  it("FFH-6: the suggestion rides the episode counts snapshot, not a mid-build refetch", () => {
    const cleanCounts = counts();
    const { result, rerender } = setup();

    expect(result.current.suggestion?.inPlayerId).toBe("p5");

    // A background draft lands and the live counts no longer show a last game.
    // The episode snapshot is frozen, so the suggestion must not vanish under
    // the organizer's finger.
    rerender({
      slots: FULL,
      candidateIds: ["p5", "p6"],
      liveCounts: cleanCounts,
      selectionEpoch: 0,
      suppressed: false,
      skillById: skills(),
      nameOf,
    });
    expect(result.current.suggestion?.inPlayerId).toBe("p5");

    // Clearing ends the episode; the next full build adopts the fresh counts.
    rerender({
      slots: [null, null, null, null],
      candidateIds: ["p5", "p6"],
      liveCounts: cleanCounts,
      selectionEpoch: 1,
      suppressed: false,
      skillById: skills(),
      nameOf,
    });
    rerender({
      slots: FULL,
      candidateIds: ["p5", "p6"],
      liveCounts: cleanCounts,
      selectionEpoch: 2,
      suppressed: false,
      skillById: skills(),
      nameOf,
    });
    expect(result.current.suggestion).toBeNull();
    expect(result.current.noFresherFour).toBe(false);
  });

  it("FFH-7: without a skill map the fresher-four surface stays completely off", () => {
    // Back-compat for callers/tests that only wire the warning surfaces: a
    // missing map must not produce a bogus "No fresher group is waiting."
    const { result } = setup({ skillById: undefined });
    expect(result.current.suggestion).toBeNull();
    expect(result.current.noFresherFour).toBe(false);
    // The last-game warning itself still works as before.
    expect(result.current.headline?.relation).toBe("last_game");
  });

  it("FFH-8: the hook applies the skill window when choosing the swap", () => {
    const { result } = setup({
      candidateIds: ["p5", "p6"],
      skillById: skills({ p5: 6, p6: 4 }),
    });
    expect(result.current.suggestion).toEqual({
      slotIndex: 0,
      outPlayerId: "p1",
      inPlayerId: "p6",
    });
  });
});
