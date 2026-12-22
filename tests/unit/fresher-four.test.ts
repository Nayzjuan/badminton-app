// ============================================================
// Fresher-four suggestion — the pure search
// ============================================================
// The contract: when the FULL selected four contains a last-game pair, find
// ONE bench-for-slot swap that leaves ZERO last-game pairs, without breaking
// the engine's ±2 skill window or the hard same-team partnership cap.
//
// The search is rule-driven, not score-driven, and deterministic: slots are
// tried A1 → A2 → B1 → B2, then the caller's candidate order (the queue's
// waiting order). Nothing here touches React or the selection — applying is an
// explicit tap in QueueControl.
//
// IDs: FFS-1 … FFS-17
// ============================================================

import { describe, it, expect } from "vitest";
import { findFresherFourSuggestion, type PairCounts, type Slots } from "@/lib/repeat-pairing";
import { hasImmediateRematch, pairKey } from "@/lib/matchmaking-core";
import { MAX_PARTNERSHIP_REPEATS, SKILL_VARIANCE_MAX } from "@/lib/constants";

type LastSide = [string, string[]];

function counts(
  opts: {
    partnerships?: Array<[string, string, number]>;
    opponents?: Array<[string, string, number]>;
    lastPartners?: LastSide[];
    lastOpponents?: LastSide[];
  } = {}
): PairCounts {
  return {
    partnerships: new Map((opts.partnerships ?? []).map(([a, b, n]) => [pairKey(a, b), n])),
    opponents: new Map((opts.opponents ?? []).map(([a, b, n]) => [pairKey(a, b), n])),
    lastOpponents: new Map((opts.lastOpponents ?? []).map(([id, ids]) => [id, new Set(ids)])),
    lastPartners: new Map((opts.lastPartners ?? []).map(([id, ids]) => [id, new Set(ids)])),
  };
}

/** The full either-rule maps a real last game produces: both sides recorded. */
function lastGame(teamA: [string, string], teamB: [string, string]): PairCounts {
  const partners = new Map<string, Set<string>>();
  const opponents = new Map<string, Set<string>>();
  for (const [own, other] of [
    [teamA, teamB],
    [teamB, teamA],
  ] as const) {
    for (const id of own) {
      partners.set(id, new Set(own.filter((p) => p !== id)));
      opponents.set(id, new Set(other));
    }
  }
  const entries = (map: Map<string, Set<string>>): LastSide[] =>
    [...map.entries()].map(([id, set]) => [id, [...set]]);
  return counts({ lastPartners: entries(partners), lastOpponents: entries(opponents) });
}

/** p1 + p2 were partners in the last game; nobody else selected played it. */
const PARTNERS_P1_P2 = counts({
  lastPartners: [
    ["p1", ["p2"]],
    ["p2", ["p1"]],
  ],
});

const FULL: Slots = ["p1", "p2", "p3", "p4"];
const BENCH = ["p5", "p6"];

/** Every player in the fixture at the same skill unless overridden. */
function skills(overrides: Record<string, number> = {}): Map<string, number> {
  return new Map(Object.entries({ p1: 3, p2: 3, p3: 3, p4: 3, p5: 3, p6: 3, ...overrides }));
}

/** `base` plus partnership counts, without disturbing its last-game maps. */
function withPartnerships(base: PairCounts, entries: Array<[string, string, number]>): PairCounts {
  return {
    ...base,
    partnerships: new Map([
      ...base.partnerships,
      ...entries.map(([a, b, n]) => [pairKey(a, b), n] as const),
    ]),
  };
}

type Args = Parameters<typeof findFresherFourSuggestion>[0];

function suggest(overrides: Partial<Args> = {}) {
  return findFresherFourSuggestion({
    slots: FULL,
    candidateIds: BENCH,
    skillById: skills(),
    counts: PARTNERS_P1_P2,
    ...overrides,
  });
}

/** Replay a returned swap on the slots — the roster the organizer would get. */
function applySwap(slots: Slots, swap: { slotIndex: number; inPlayerId: string }): string[] {
  const next = [...slots];
  next[swap.slotIndex] = swap.inPlayerId;
  return next as string[];
}

describe("findFresherFourSuggestion — applicability", () => {
  it("FFS-1: ignores a partial selection, even when it already contains a last-game pair", () => {
    expect(suggest({ slots: ["p1", "p2", null, null] })).toEqual({
      applicable: false,
      suggestion: null,
    });
    expect(suggest({ slots: ["p1", "p2", "p3", null] })).toEqual({
      applicable: false,
      suggestion: null,
    });
  });

  it("FFS-2: ignores a full four with no last-game pair — even when a teammate cap is tripped", () => {
    expect(suggest({ counts: counts() })).toEqual({ applicable: false, suggestion: null });

    // p1 & p2 are at the partnership cap, but nobody from the last game is in
    // the four: the fresher-four suggestion is specifically a last-game remedy.
    const cappedTeam = counts({ partnerships: [["p1", "p2", MAX_PARTNERSHIP_REPEATS]] });
    expect(suggest({ counts: cappedTeam })).toEqual({ applicable: false, suggestion: null });
  });

  it("FFS-3: detects the last-game pair from either player's last roster", () => {
    // Only p2's roster names p1 — isImmediateRematchPair's either-rule.
    const asymmetric = counts({ lastPartners: [["p2", ["p1"]]] });
    expect(suggest({ counts: asymmetric }).applicable).toBe(true);
  });
});

describe("findFresherFourSuggestion — removing the last-game pair", () => {
  it("FFS-4: offers one swap that leaves ZERO last-game pairs and keeps the other three slots", () => {
    const result = suggest();
    expect(result).toEqual({
      applicable: true,
      suggestion: { slotIndex: 0, outPlayerId: "p1", inPlayerId: "p5" },
    });

    // The incoming player takes the outgoing player's EXACT slot (same team).
    const next = applySwap(FULL, result.suggestion!);
    expect(next).toEqual(["p5", "p2", "p3", "p4"]);
    expect(
      hasImmediateRematch(next, PARTNERS_P1_P2.lastOpponents, PARTNERS_P1_P2.lastPartners)
    ).toBe(false);
  });

  it("FFS-5: rejects a last-game partner on the same team AND a last-game opponent across the net", () => {
    // Last game: p1 + p7 vs p2 + p5 (p7 is not in this queue). Selected four
    // is p1, p2, p3, p4, so p1–p2 is the last-game pair. p5 is on the bench:
    //   · filling p1's slot teams p5 WITH p2 — last-game partners;
    //   · filling p2's slot puts p5 across the net from p1 — last-game opponents.
    // Either way the resulting four still has a last-game pair. p6 never
    // played last game, so p6 is the only legal replacement.
    const c = lastGame(["p1", "p7"], ["p2", "p5"]);
    expect(suggest({ counts: c })).toEqual({
      applicable: true,
      suggestion: { slotIndex: 0, outPlayerId: "p1", inPlayerId: "p6" },
    });
    expect(suggest({ counts: c, candidateIds: ["p5"] })).toEqual({
      applicable: true,
      suggestion: null,
    });
  });

  it("FFS-6: rejects a bench player who would face a last-game opponent across the net", () => {
    // p1 & p2 were last-game partners. p5 only played p3 (they were opponents
    // last game), so any slot that puts p5 across the net from p3 repeats.
    // p5 cannot replace p1/p2 anyway without facing p3 in this slot layout.
    const c = counts({
      lastPartners: [
        ["p1", ["p2"]],
        ["p2", ["p1"]],
      ],
      lastOpponents: [
        ["p3", ["p5"]],
        ["p5", ["p3"]],
      ],
    });
    expect(suggest({ counts: c })).toEqual({
      applicable: true,
      suggestion: { slotIndex: 0, outPlayerId: "p1", inPlayerId: "p6" },
    });
    expect(suggest({ counts: c, candidateIds: ["p5"] })).toEqual({
      applicable: true,
      suggestion: null,
    });
  });

  it("FFS-7: one swap cannot clear two disjoint last-game pairs", () => {
    const c = counts({
      lastPartners: [
        ["p1", ["p2"]],
        ["p2", ["p1"]],
        ["p3", ["p4"]],
        ["p4", ["p3"]],
      ],
    });
    // Removing any one player leaves the other pair intact, so a clean bench
    // is not enough — the single-swap shape is part of the promise.
    expect(suggest({ counts: c })).toEqual({ applicable: true, suggestion: null });
  });

  it("FFS-8: clears two last-game pairs when ONE shared player is in both", () => {
    // p1's last roster names p2 and p3 (p2 and p3 have played since, so their
    // own last rosters do not name each other). Only removing p1 clears both.
    const c = counts({
      lastPartners: [
        ["p1", ["p2", "p3"]],
        ["p2", ["p1"]],
        ["p3", ["p1"]],
      ],
    });
    expect(suggest({ counts: c })).toEqual({
      applicable: true,
      suggestion: { slotIndex: 0, outPlayerId: "p1", inPlayerId: "p5" },
    });
  });
});

describe("findFresherFourSuggestion — skill window", () => {
  it("FFS-9: accepts a candidate at exactly SKILL_VARIANCE_MAX spread", () => {
    expect(SKILL_VARIANCE_MAX).toBe(2);
    const c = PARTNERS_P1_P2;
    const atEdge = suggest({ counts: c, skillById: skills({ p5: 5 }) });
    expect(atEdge.suggestion).toEqual({ slotIndex: 0, outPlayerId: "p1", inPlayerId: "p5" });
  });

  it("FFS-10: rejects a candidate outside ±SKILL_VARIANCE_MAX and tries the next legal one", () => {
    const c = PARTNERS_P1_P2;
    // p5 is 3 levels above the group's 3s: outside the ±2 window. p6 is legal.
    const withNext = suggest({ counts: c, skillById: skills({ p5: 6, p6: 4 }) });
    expect(withNext.suggestion).toEqual({ slotIndex: 0, outPlayerId: "p1", inPlayerId: "p6" });
    // When the only bench player is outside the window, there is no suggestion.
    expect(suggest({ counts: c, skillById: skills({ p5: 6 }), candidateIds: ["p5"] })).toEqual({
      applicable: true,
      suggestion: null,
    });
  });

  it("FFS-11: checks the spread of the RESULTING four, not the candidate against one player", () => {
    // Selected group is 3,3,2,4 (max−min = 2, already at the edge). p5=5 is
    // within ±2 of 3, 3 and 4, but the resulting four spans 2→5 = 3, which
    // isGroupValid(four, SKILL_VARIANCE_MAX) rejects. p6=4 keeps the spread at 2.
    const selectedSkills = skills({ p1: 3, p2: 3, p3: 2, p4: 4, p5: 5, p6: 4 });
    expect(
      suggest({ counts: PARTNERS_P1_P2, skillById: selectedSkills, candidateIds: ["p5"] })
    ).toEqual({ applicable: true, suggestion: null });
    expect(suggest({ counts: PARTNERS_P1_P2, skillById: selectedSkills })).toEqual({
      applicable: true,
      suggestion: { slotIndex: 0, outPlayerId: "p1", inPlayerId: "p6" },
    });
  });
});

describe("findFresherFourSuggestion — partnership cap", () => {
  it("FFS-12: rejects a candidate who would reach the same-team partnership cap", () => {
    expect(MAX_PARTNERSHIP_REPEATS).toBe(2);

    // p5 is at the cap with BOTH members of the last-game pair. Whichever of
    // p1/p2 they replace, they would sit beside the other at the cap;
    // replacing p3 or p4 leaves the last-game pair intact. p6 is clean.
    const cappedWithBoth = withPartnerships(PARTNERS_P1_P2, [
      ["p5", "p1", MAX_PARTNERSHIP_REPEATS],
      ["p5", "p2", MAX_PARTNERSHIP_REPEATS],
    ]);
    expect(suggest({ counts: cappedWithBoth, candidateIds: ["p5"] })).toEqual({
      applicable: true,
      suggestion: null,
    });
    expect(suggest({ counts: cappedWithBoth })).toEqual({
      applicable: true,
      suggestion: { slotIndex: 0, outPlayerId: "p1", inPlayerId: "p6" },
    });
  });

  it("FFS-12b: accepts the new partnership when it is under the cap", () => {
    // p5 is at the cap with p1, but has only ONE prior partnership with p2.
    // Replacing p1 makes p5 partner p2 — still strictly under the hard cap.
    const underCap = withPartnerships(PARTNERS_P1_P2, [
      ["p5", "p1", MAX_PARTNERSHIP_REPEATS],
      ["p5", "p2", MAX_PARTNERSHIP_REPEATS - 1],
    ]);
    expect(suggest({ counts: underCap, candidateIds: ["p5"] })).toEqual({
      applicable: true,
      suggestion: { slotIndex: 0, outPlayerId: "p1", inPlayerId: "p5" },
    });
  });

  it("FFS-13: rejects a swap that would leave the UNTOUCHED team at the partnership cap", () => {
    // Team B (p3, p4) is already at the cap. A single swap in Team A can fix
    // the last-game pair but cannot fix Team B, and the suggestion must be a
    // four the engine's partnership cap would accept.
    const c = withPartnerships(
      counts({
        lastPartners: [
          ["p1", ["p2"]],
          ["p2", ["p1"]],
        ],
      }),
      [["p3", "p4", MAX_PARTNERSHIP_REPEATS]]
    );
    expect(suggest({ counts: c })).toEqual({ applicable: true, suggestion: null });
  });
});

describe("findFresherFourSuggestion — determinism and defensive inputs", () => {
  it("FFS-14: is deterministic — same input, same swap; caller order breaks ties", () => {
    const first = suggest();
    const second = suggest();
    expect(second).toEqual(first);

    // Earliest slot wins: the last-game pair sits in A (slots 0 & 1), and slot 0
    // is the first candidate position that can clear it.
    expect(first.suggestion).toEqual({ slotIndex: 0, outPlayerId: "p1", inPlayerId: "p5" });

    // Caller (queue) order decides between two equally legal bench players.
    expect(suggest({ candidateIds: ["p6", "p5"] }).suggestion).toEqual({
      slotIndex: 0,
      outPlayerId: "p1",
      inPlayerId: "p6",
    });
  });

  it("FFS-15: no bench (or only selected ids) means applicable but no suggestion", () => {
    expect(suggest({ candidateIds: [] })).toEqual({ applicable: true, suggestion: null });
    expect(suggest({ candidateIds: ["p1", "p2", "p3", "p4"] })).toEqual({
      applicable: true,
      suggestion: null,
    });
  });

  it("FFS-16: skips selected and duplicate candidate ids defensively", () => {
    // p1 is selected and must never be offered as its own replacement; the
    // duplicate p5 must not change the answer or be tried twice.
    expect(suggest({ candidateIds: ["p1", "p5", "p5"] })).toEqual({
      applicable: true,
      suggestion: { slotIndex: 0, outPlayerId: "p1", inPlayerId: "p5" },
    });
  });

  it("FFS-17: a player with no finite skill entry cannot form a legal swap, and inputs are not mutated", () => {
    const c = PARTNERS_P1_P2;
    // Unknown candidate skill: p5 is unverifiable, p6 is legal.
    const missingCandidateSkill = skills();
    missingCandidateSkill.delete("p5");
    expect(suggest({ counts: c, skillById: missingCandidateSkill })).toEqual({
      applicable: true,
      suggestion: { slotIndex: 0, outPlayerId: "p1", inPlayerId: "p6" },
    });

    // Unknown SELECTED skill: no resulting four can be proven inside the window.
    const missingSelectedSkill = skills();
    missingSelectedSkill.delete("p3");
    expect(suggest({ counts: c, skillById: missingSelectedSkill })).toEqual({
      applicable: true,
      suggestion: null,
    });

    const slotsBefore: Slots = [...FULL];
    const benchBefore = [...BENCH];
    expect(suggest({ slots: slotsBefore, candidateIds: benchBefore })).toEqual(
      suggest({ slots: FULL, candidateIds: BENCH })
    );
    expect(slotsBefore).toEqual(FULL);
    expect(benchBefore).toEqual(BENCH);
  });
});
