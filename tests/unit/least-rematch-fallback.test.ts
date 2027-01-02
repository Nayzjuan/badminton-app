// ============================================================
// Task 1 — least-rematch fallback
// ============================================================
// When R1 finds no clean four, the engine still serves a rematch fallback.
// This suite pins the ranking that picks the fallback with the fewest
// immediate-rematch pairs, its fairness/guard parity with the other
// pair-rule searches, and the flag-off equivalence.

import { describe, expect, it, vi } from "vitest";
import {
  composeEngineProposal,
  countImmediateRematchPairs,
  findLeastRematchFour,
  hasImmediateRematch,
  isRedZonePlayer,
  PAIR_RULE_FLAGS_OFF,
  runAlgorithm,
  type LastOpponents,
  type LastPartners,
  type MatchProposal,
  type PairRuleFlags,
  type ScoredPlayer,
} from "@/lib/matchmaking-core";
import { isLeastRematchFallbackEnabled, readPairRuleFlags } from "@/lib/matchmaking-slots";
import { CRITICAL_WAIT_MINUTES, MAX_PARTNERSHIP_REPEATS } from "@/lib/constants";
import type { SkillLevel } from "@/types/database";
import { replaySession } from "../../scripts/replay/simulate";
import { syntheticFixture } from "../../scripts/replay/synthetic";

const SKILL: SkillLevel[] = [
  "beginner",
  "lower_intermediate",
  "intermediate",
  "upper_intermediate",
  "lower_advanced",
  "advanced",
];

const LEAST_OFF: PairRuleFlags = {
  noImmediateRematch: true,
  sharedGamesPreference: false,
  leastRematchFallback: false,
};
const LEAST_ON: PairRuleFlags = { ...LEAST_OFF, leastRematchFallback: true };

function player(
  id: string,
  opts: { skill?: number; games?: number; wait?: number; priority?: number } = {}
): ScoredPlayer {
  const skill = opts.skill ?? 3;
  const wait = opts.wait ?? 8;
  return {
    id: `qe-${id}`,
    session_id: "session-1",
    player_id: id,
    joined_at: "2026-10-31T04:00:00Z",
    games_played: opts.games ?? 2,
    status: "waiting",
    position: null,
    is_paused: false,
    paused_at: null,
    ready_at: null,
    created_at: "2026-10-31T04:00:00Z",
    display_name: id,
    skill_level: SKILL[skill - 1] ?? "intermediate",
    skill_level_int: skill,
    wait_minutes: wait,
    is_bottleneck: false,
    priorityScore: opts.priority ?? wait,
  };
}

type GameSplit = { a: [string, string]; b: [string, string] };

/**
 * Build lastOpponents / lastPartners from one or more last games. The games in
 * this suite are disjoint so merging them matches a real snapshot, where each
 * player has exactly one most-recent game.
 */
function sidesFrom(games: GameSplit[]): {
  lastOpponents: LastOpponents;
  lastPartners: LastPartners;
} {
  const lastOpponents = new Map<string, Set<string>>();
  const lastPartners = new Map<string, Set<string>>();
  for (const split of games) {
    for (const [own, other] of [
      [split.a, split.b],
      [split.b, split.a],
    ] as const) {
      for (const id of own) {
        const opp = lastOpponents.get(id) ?? new Set<string>();
        for (const o of other) opp.add(o);
        lastOpponents.set(id, opp);
        const par = lastPartners.get(id) ?? new Set<string>();
        for (const o of own) if (o !== id) par.add(o);
        lastPartners.set(id, par);
      }
    }
  }
  return { lastOpponents, lastPartners };
}

function idsOf(proposal: Pick<MatchProposal, "teamA" | "teamB"> | null): string[] {
  return proposal ? [...proposal.teamA, ...proposal.teamB].map((p) => p.player_id).sort() : [];
}

function inputsFor(sides: { lastOpponents: LastOpponents; lastPartners: LastPartners }) {
  return {
    partnershipCounts: new Map<string, number>(),
    overlapMap: new Map<string, number>(),
    recentRosters: [] as string[][],
    opponentCounts: new Map<string, number>(),
    rejectedRosters: [] as string[][],
    lastOpponents: sides.lastOpponents,
    lastPartners: sides.lastPartners,
  };
}

function rematchPairsOf(
  ids: string[],
  sides: { lastOpponents: LastOpponents; lastPartners: LastPartners }
) {
  return countImmediateRematchPairs(ids, sides.lastOpponents, sides.lastPartners);
}

/**
 * The canonical R1-fallback scenario:
 *   - anchor a, plus b and c, share a last game (a+b vs c+x): a-b, a-c, b-c.
 *   - d and e share a different last game; g has no last game.
 * So {a,b,c,d} — what R1-off serves first — has 3 rematch pairs, while
 * {a,b,d,g} has only 1 (partner pair a-b). No clean four exists: {d,e,g} is
 * the only anchor-free triple and d-e is a rematch.
 */
function threePairFixture() {
  const sides = sidesFrom([
    { a: ["a", "b"], b: ["c", "x"] },
    { a: ["d", "e"], b: ["y", "z"] },
  ]);
  const pool = [
    player("a", { wait: 17, priority: 17 }),
    player("b", { wait: 15, priority: 15 }),
    player("c", { wait: 14, priority: 14 }),
    player("d", { wait: 8, priority: 8 }),
    player("e", { wait: 4, priority: 4 }),
    player("g", { wait: 2, priority: 2 }),
  ];
  return { sides, pool, inputs: inputsFor(sides) };
}

describe("countImmediateRematchPairs", () => {
  it("counts every pair in a last-game four, not just whether one exists", () => {
    const sides = sidesFrom([{ a: ["a", "b"], b: ["c", "d"] }]);
    const ids = ["a", "b", "c", "d"];
    expect(hasImmediateRematch(ids, sides.lastOpponents, sides.lastPartners)).toBe(true);
    expect(rematchPairsOf(ids, sides)).toBe(6);
  });

  it("counts a triangle from one game plus an outsider as 3", () => {
    const sides = sidesFrom([{ a: ["a", "b"], b: ["c", "x"] }]);
    expect(rematchPairsOf(["a", "b", "c", "d"], sides)).toBe(3);
    expect(rematchPairsOf(["a", "d", "e", "f"], sides)).toBe(0);
  });

  it("counts separate partnerships and opponent links across games as 2", () => {
    const sides = sidesFrom([
      { a: ["a", "b"], b: ["x", "y"] },
      { a: ["c", "d"], b: ["z", "w"] },
    ]);
    // a-b are last partners, c-d are last partners; cross-game pairs are clean.
    expect(rematchPairsOf(["a", "b", "c", "d"], sides)).toBe(2);
  });

  it("counts a partner pair and an opponent pair, and is asymmetric-safe", () => {
    const sides = sidesFrom([{ a: ["a", "b"], b: ["c", "d"] }]);
    expect(rematchPairsOf(["a", "b"], sides)).toBe(1);
    expect(rematchPairsOf(["a", "c"], sides)).toBe(1);
    expect(rematchPairsOf(["a", "e"], sides)).toBe(0);

    const asymmetric: LastOpponents = new Map([["a", new Set(["b", "c"])]]);
    expect(countImmediateRematchPairs(["a", "b", "c"], asymmetric)).toBe(2);
  });

  it("returns 0 for empty maps or players without a last game", () => {
    expect(countImmediateRematchPairs(["a", "b", "c", "d"])).toBe(0);
    expect(countImmediateRematchPairs(["a", "b", "c", "d"], new Map(), new Map())).toBe(0);
  });
});

describe("findLeastRematchFour guards", () => {
  it("keeps a Red Zone member of the served four, even though dropping them is fresher", () => {
    const sides = sidesFrom([{ a: ["a", "rz"], b: ["c", "x"] }]);
    const pool = [
      player("a", { wait: 16, priority: 16 }),
      // wait 22 with a deliberately low priorityScore: isRedZonePlayer is the
      // wait test, and the score makes dropping rz the cheaper four otherwise.
      player("rz", { wait: CRITICAL_WAIT_MINUTES + 2, priority: 5 }),
      player("c", { wait: 12, priority: 12 }),
      player("d", { wait: 10, priority: 10 }),
      player("e", { wait: 8, priority: 8 }),
    ];
    const served: MatchProposal = {
      teamA: [pool[0], pool[1]],
      teamB: [pool[2], pool[3]],
      isMixedLevel: false,
    };
    expect(isRedZonePlayer(pool[1])).toBe(true);
    expect(rematchPairsOf(idsOf(served), sides)).toBe(3);
    // Sanity: the alternative that drops rz has only 1 rematch pair.
    expect(rematchPairsOf(["a", "c", "d", "e"], sides)).toBe(1);

    const found = findLeastRematchFour(pool, served, { ...inputsFor(sides) });
    expect(found).not.toBeNull();
    expect(idsOf(found)).toContain("rz");
    expect(idsOf(found)).toContain("a");
    expect(rematchPairsOf(idsOf(found), sides)).toBe(1);
  });

  it("does not exceed the served four's total games-ahead", () => {
    const sides = sidesFrom([{ a: ["a", "b"], b: ["c", "x"] }]);
    const pool = [
      player("a", { wait: 16, priority: 16, games: 2 }),
      player("b", { wait: 13, priority: 13, games: 3 }),
      player("c", { wait: 12, priority: 12, games: 3 }),
      player("d", { wait: 11, priority: 11, games: 3 }),
      player("e", { wait: 10, priority: 10, games: 3 }),
      player("f", { wait: 9, priority: 9, games: 4 }),
    ];
    const served: MatchProposal = {
      teamA: [pool[0], pool[1]],
      teamB: [pool[2], pool[3]],
      isMixedLevel: false,
    };
    // poolMinGames = 2. Served companions b,c,d are each +1 → budget 3.
    // {a,d,e,f} is a clean (0-pair) four but costs 1+1+2 = 4 games-ahead > 3.
    expect(rematchPairsOf(["a", "d", "e", "f"], sides)).toBe(0);
    expect(rematchPairsOf(idsOf(served), sides)).toBe(3);

    const found = findLeastRematchFour(pool, served, inputsFor(sides));
    expect(found).not.toBeNull();
    // Within the budget: {a,b,d,e} costs exactly 3 (inclusive bound).
    expect(idsOf(found)).toEqual(["a", "b", "d", "e"]);
    expect(rematchPairsOf(idsOf(found), sides)).toBe(1);
    expect(idsOf(found)).not.toContain("f");
  });

  it("respects the anchor partnership cap", () => {
    const sides = sidesFrom([{ a: ["a", "b"], b: ["c", "x"] }]);
    const pool = [
      player("a", { wait: 17, priority: 17 }),
      player("b", { wait: 15, priority: 15 }),
      player("c", { wait: 14, priority: 14 }),
      player("d", { wait: 8, priority: 8 }),
      player("e", { wait: 4, priority: 4 }),
    ];
    const served: MatchProposal = {
      teamA: [pool[0], pool[1]],
      teamB: [pool[2], pool[3]],
      isMixedLevel: false,
    };
    const args = inputsFor(sides);
    // e is the only way to a 1-pair four ({a,b,d,e}), but a-e is at the cap.
    expect(rematchPairsOf(["a", "b", "d", "e"], sides)).toBe(1);
    const partnershipCounts = new Map<string, number>([["a:e", MAX_PARTNERSHIP_REPEATS]]);
    expect(findLeastRematchFour(pool, served, { ...args, partnershipCounts })).toBeNull();
    // Control: without the cap the same search does find it.
    expect(idsOf(findLeastRematchFour(pool, served, args))).toEqual(["a", "b", "d", "e"]);
  });

  it("rejects a candidate whose only balanced splits break the partnership cap", () => {
    const sides = sidesFrom([{ a: ["a", "b"], b: ["c", "x"] }]);
    const pool = [
      player("a", { wait: 17, priority: 17 }),
      player("b", { wait: 15, priority: 15 }),
      player("c", { wait: 14, priority: 14 }),
      player("d", { wait: 8, priority: 8 }),
      player("e", { wait: 4, priority: 4 }),
    ];
    const served: MatchProposal = {
      teamA: [pool[0], pool[1]],
      teamB: [pool[2], pool[3]],
      isMixedLevel: false,
    };
    // Candidate c is excluded (anchor-c at cap), leaving the single alternative
    // {a,b,d,e}, a strict rematch improvement. a-b were last partners, so the
    // only legal splits are a+d vs b+e and a+e vs b+d; capping b-d and b-e
    // makes both split choices a usedCapOverride → must be skipped.
    const partnershipCounts = new Map<string, number>([
      ["a:c", MAX_PARTNERSHIP_REPEATS],
      ["b:d", MAX_PARTNERSHIP_REPEATS],
      ["b:e", MAX_PARTNERSHIP_REPEATS],
    ]);
    expect(rematchPairsOf(["a", "b", "d", "e"], sides)).toBe(1);
    expect(
      findLeastRematchFour(pool, served, { ...inputsFor(sides), partnershipCounts })
    ).toBeNull();
  });

  it("keeps the ±2 skill window", () => {
    const sides = sidesFrom([{ a: ["a", "b"], b: ["c", "x"] }]);
    const pool = [
      player("a", { skill: 3, wait: 17, priority: 17 }),
      player("b", { skill: 3, wait: 15, priority: 15 }),
      player("c", { skill: 3, wait: 14, priority: 14 }),
      player("d", { skill: 3, wait: 8, priority: 8 }),
      // Clean, and would give a 1-pair four — but skill 6 vs anchor 3 is ±3.
      player("e", { skill: 6, wait: 4, priority: 4 }),
    ];
    const served: MatchProposal = {
      teamA: [pool[0], pool[1]],
      teamB: [pool[2], pool[3]],
      isMixedLevel: false,
    };
    expect(rematchPairsOf(["a", "b", "d", "e"], sides)).toBe(1);
    expect(findLeastRematchFour(pool, served, inputsFor(sides))).toBeNull();
  });

  it("skips a candidate four that violates recent-roster diversity", () => {
    const sides = sidesFrom([{ a: ["a", "b"], b: ["c", "x"] }]);
    const pool = [
      player("a", { wait: 17, priority: 17 }),
      player("b", { wait: 15, priority: 15 }),
      player("c", { wait: 14, priority: 14 }),
      player("d", { wait: 8, priority: 8 }),
      player("e", { wait: 4, priority: 4 }),
    ];
    const served: MatchProposal = {
      teamA: [pool[0], pool[1]],
      teamB: [pool[2], pool[3]],
      isMixedLevel: false,
    };
    const args = inputsFor(sides);
    expect(idsOf(findLeastRematchFour(pool, served, args))).toEqual(["a", "b", "d", "e"]);
    // Lookback for a 5-player pool is 2. Both 1-pair alternatives overlap a
    // recent roster in 3 players, so neither may be served.
    const recentRosters = [
      ["a", "b", "d", "x"],
      ["a", "c", "d", "y"],
    ];
    expect(findLeastRematchFour(pool, served, { ...args, recentRosters })).toBeNull();
  });

  it("skips a rejected candidate roster and keeps looking", () => {
    const sides = sidesFrom([{ a: ["a", "b"], b: ["c", "x"] }]);
    const pool = [
      player("a", { wait: 17, priority: 17 }),
      player("b", { wait: 15, priority: 15 }),
      player("c", { wait: 14, priority: 14 }),
      player("d", { wait: 8, priority: 8 }),
      player("e", { wait: 4, priority: 4 }),
    ];
    const served: MatchProposal = {
      teamA: [pool[0], pool[1]],
      teamB: [pool[2], pool[3]],
      isMixedLevel: false,
    };
    const args = inputsFor(sides);
    expect(idsOf(findLeastRematchFour(pool, served, args))).toEqual(["a", "b", "d", "e"]);
    const afterReject = findLeastRematchFour(pool, served, {
      ...args,
      rejectedRosters: [["a", "b", "d", "e"]],
    });
    expect(afterReject).not.toBeNull();
    expect(idsOf(afterReject)).toEqual(["a", "c", "d", "e"]);
    expect(
      findLeastRematchFour(pool, served, {
        ...args,
        rejectedRosters: [
          ["a", "b", "d", "e"],
          ["a", "c", "d", "e"],
        ],
      })
    ).toBeNull();
  });

  it("safety net: refuses to drop the anchor", () => {
    const sides = sidesFrom([{ a: ["a", "b"], b: ["c", "x"] }]);
    const pool = [
      player("a", { wait: 17, priority: 17 }),
      player("b", { wait: 15, priority: 15 }),
      player("c", { wait: 14, priority: 14 }),
      player("d", { wait: 8, priority: 8 }),
      player("e", { wait: 4, priority: 4 }),
      player("g", { wait: 2, priority: 2 }),
    ];
    const served: MatchProposal = {
      teamA: [pool[0], pool[1]],
      teamB: [pool[2], pool[3]],
      isMixedLevel: false,
    };
    const found = findLeastRematchFour(pool, served, inputsFor(sides));
    expect(found).not.toBeNull();
    expect(idsOf(found)).toContain("a");
  });
});

describe("composeEngineProposal least-rematch fallback", () => {
  it("serves the 1-pair four when the R1 fallback offered 3 rematch pairs", () => {
    const { pool, sides, inputs } = threePairFixture();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const before = composeEngineProposal(pool, inputs, LEAST_OFF, {
        freshness: false,
        rematchFallback: true,
      });
      expect(before.proposal).not.toBeNull();
      expect(before.rematchFallback).toBe(true);
      expect(rematchPairsOf(idsOf(before.proposal), sides)).toBe(3);

      const after = composeEngineProposal(pool, inputs, LEAST_ON, {
        freshness: false,
        rematchFallback: true,
      });
      expect(after.proposal).not.toBeNull();
      expect(after.rematchFallback).toBe(true);
      expect(after.leastRematchRefresh).toBe(true);
      expect(after.leastRematchFromPairs).toBe(3);
      expect(after.leastRematchToPairs).toBe(1);
      const ids = idsOf(after.proposal);
      expect(ids).toContain("a");
      expect(rematchPairsOf(ids, sides)).toBe(1);
      expect(ids).toEqual(["a", "b", "d", "g"]);
    } finally {
      warn.mockRestore();
    }
  });

  it("still improves a four that freshness already refreshed (2 pairs → 1)", () => {
    const { pool, sides, inputs } = threePairFixture();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const before = composeEngineProposal(pool, inputs, LEAST_OFF, {
        freshness: true,
        rematchFallback: true,
      });
      expect(before.rematchFallback).toBe(true);
      expect(before.refreshed).toBe(true);
      expect(rematchPairsOf(idsOf(before.proposal), sides)).toBe(2);

      const after = composeEngineProposal(pool, inputs, LEAST_ON, {
        freshness: true,
        rematchFallback: true,
      });
      expect(after.rematchFallback).toBe(true);
      expect(after.leastRematchRefresh).toBe(true);
      expect(rematchPairsOf(idsOf(after.proposal), sides)).toBe(1);
    } finally {
      warn.mockRestore();
    }
  });

  it("serves all four waiters from one game — zero improvement keeps the fallback, never null", () => {
    const sides = sidesFrom([{ a: ["a", "b"], b: ["c", "d"] }]);
    const pool = [
      player("a", { wait: 16, priority: 16 }),
      player("b", { wait: 14, priority: 14 }),
      player("c", { wait: 12, priority: 12 }),
      player("d", { wait: 10, priority: 10 }),
    ];
    const inputs = inputsFor(sides);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      for (const flags of [LEAST_OFF, LEAST_ON]) {
        const result = composeEngineProposal(pool, inputs, flags, {
          freshness: false,
          rematchFallback: true,
        });
        expect(result.proposal).not.toBeNull();
        expect(result.rematchFallback).toBe(true);
        expect(idsOf(result.proposal)).toEqual(["a", "b", "c", "d"]);
        expect(rematchPairsOf(idsOf(result.proposal), sides)).toBe(6);
      }
      const on = composeEngineProposal(pool, inputs, LEAST_ON, {
        freshness: false,
        rematchFallback: true,
      });
      expect(on.leastRematchRefresh).toBeUndefined();
    } finally {
      warn.mockRestore();
    }
  });

  it("flag off matches today's output exactly", () => {
    const { pool, sides, inputs } = threePairFixture();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      // Today: R1 blocks, the fallback re-runs with R1 off and serves the
      // R1-off result unchanged.
      const r1OffFlags: PairRuleFlags = { ...LEAST_OFF, noImmediateRematch: false };
      const today = runAlgorithm(
        pool,
        inputs.partnershipCounts,
        inputs.overlapMap,
        inputs.recentRosters,
        inputs.opponentCounts,
        inputs.rejectedRosters,
        inputs.lastOpponents,
        inputs.lastPartners,
        r1OffFlags
      );
      const todayComposed = composeEngineProposal(pool, inputs, r1OffFlags, {
        freshness: false,
        rematchFallback: false,
      });
      const off = composeEngineProposal(pool, inputs, LEAST_OFF, {
        freshness: false,
        rematchFallback: true,
      });

      expect(idsOf(off.proposal)).toEqual(idsOf(today.proposal));
      expect(idsOf(off.proposal)).toEqual(idsOf(todayComposed.proposal));
      expect(idsOf(off.proposal)).toEqual(["a", "b", "c", "d"]);
      expect(rematchPairsOf(idsOf(off.proposal), sides)).toBe(3);
      expect(off.rematchFallback).toBe(true);
      expect(off.leastRematchRefresh).toBeUndefined();
      expect(off.backToBackRepeat).toBe(todayComposed.backToBackRepeat);
      expect(off.sharedOverCapPairs).toBe(todayComposed.sharedOverCapPairs);
      expect(off.capSaturation).toBe(todayComposed.capSaturation);
    } finally {
      warn.mockRestore();
    }
  });
});

describe("MATCHMAKING_LEAST_REMATCH_FALLBACK flag", () => {
  it("defaults on; false/0/off disable; PAIR_RULE_FLAGS_OFF has it off", () => {
    expect(isLeastRematchFallbackEnabled(undefined)).toBe(true);
    expect(isLeastRematchFallbackEnabled("")).toBe(true);
    expect(isLeastRematchFallbackEnabled("ON")).toBe(true);
    expect(isLeastRematchFallbackEnabled("false")).toBe(false);
    expect(isLeastRematchFallbackEnabled("0")).toBe(false);
    expect(isLeastRematchFallbackEnabled("off")).toBe(false);
    expect(PAIR_RULE_FLAGS_OFF.leastRematchFallback).toBe(false);
  });

  it("readPairRuleFlags reads the env default-on flag", () => {
    const prev = process.env.MATCHMAKING_LEAST_REMATCH_FALLBACK;
    try {
      delete process.env.MATCHMAKING_LEAST_REMATCH_FALLBACK;
      expect(readPairRuleFlags().leastRematchFallback).toBe(true);
      process.env.MATCHMAKING_LEAST_REMATCH_FALLBACK = "off";
      expect(readPairRuleFlags().leastRematchFallback).toBe(false);
    } finally {
      if (prev === undefined) delete process.env.MATCHMAKING_LEAST_REMATCH_FALLBACK;
      else process.env.MATCHMAKING_LEAST_REMATCH_FALLBACK = prev;
    }
  });
});

describe("replay diagnostics", () => {
  it("counts leastRematchRefreshes only when the flag is on", () => {
    const fixture = syntheticFixture(6);
    const base = {
      freshness: true,
      draftQueue: true,
      noImmediateRematch: true,
      sharedGamesPreference: true,
    };
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const off = replaySession(fixture, { ...base, leastRematchFallback: false });
      const on = replaySession(fixture, { ...base, leastRematchFallback: true });
      expect(off.diagnostics.leastRematchRefreshes).toBe(0);
      expect(on.diagnostics.leastRematchRefreshes).toBeGreaterThan(0);
      expect(on.matches.length).toBeGreaterThan(0);
    } finally {
      warn.mockRestore();
    }
  });
});
