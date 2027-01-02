// ============================================================
// Task 4 — escape holds: rule, D3, D4, and the D4 read
// ============================================================
// "Escape holds" try a cross-court hold BEFORE the Task 3b deferral, when the
// waiting-only four is the rematch fallback. The pieces that are pure:
//
//   EH-RULE-*   pullImprovesFreshness: a clean four beats a rematch fallback
//               even when opponent staleness is already 0 (the case
//               wantsFresherFour misses: former partners now facing each other)
//   EH-BUILD-*  buildCrossCourtProposal passes baseRematchPairs through, so
//               the escape search accepts a clean augmented four exactly when
//               the waiting four was a rematch
//   EH-D3-*     the escape anchor may be under 20 min (not Red Zone / Hard
//               Cap), not the ordinary 17-minute reach margin
//   EH-D4-*     at most 1 unready escape hold on sessions with <=2 courts;
//               global cap 2 unchanged; unreadable count fails closed
//   EH-COUNT-*  readPendingHoldCapacity counts what D4 means off the
//               same rows that compute feedable/held capacity
// ============================================================

import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  anchorBlocksReach,
  buildCrossCourtProposal,
  computePriorityScore,
  pullImprovesFreshness,
  type LastOpponents,
  type LastPartners,
  type MatchProposal,
  type PairRuleFlags,
  type ScoredPlayer,
} from "@/lib/matchmaking-core";
import { anchorAllowsEscapeHold, escapeHoldBlockedByD4 } from "@/lib/matchmaking-slots";
import { readPendingHoldCapacity } from "@/lib/matchmaking-db";
import type { QueueWithWaitTime } from "@/types/database";

const SESSION_ID = "00000000-0000-4000-8000-000000000010";

function makePlayer(id: string, skillInt = 3, waitMinutes = 10, gamesPlayed = 1): ScoredPlayer {
  const base: QueueWithWaitTime = {
    id: `entry-${id}`,
    session_id: SESSION_ID,
    player_id: id,
    joined_at: new Date(Date.now() - waitMinutes * 60_000).toISOString(),
    games_played: gamesPlayed,
    status: "waiting",
    position: null,
    is_paused: false,
    paused_at: null,
    ready_at: null,
    created_at: new Date().toISOString(),
    display_name: `Player-${id}`,
    skill_level: "intermediate",
    skill_level_int: skillInt,
    wait_minutes: waitMinutes,
    is_bottleneck: false,
  };
  return { ...base, priorityScore: computePriorityScore(base) };
}

const idsOf = (p: MatchProposal) => [...p.teamA, ...p.teamB].map((x) => x.player_id).sort();

// ── EH-RULE: a clean four beats a rematch fallback at staleness 0 ──

describe("EH-RULE: pullImprovesFreshness accepts a clean four over a rematch fallback", () => {
  it("EH-RULE-1: baseRematchPairs > 0 and a clean augmented four ⇒ accepted at staleness 0", () => {
    // forcedRepeat false, baseStaleness 0, over-cap both 0 — the old predicate
    // returns false here. This is the former-partners-facing-each-other shape.
    expect(pullImprovesFreshness(undefined, 0, 0, 0, 0, 0, 0)).toBe(false);
    expect(pullImprovesFreshness(undefined, 0, 0, 0, 0, 1, 0)).toBe(true);
    expect(pullImprovesFreshness(false, 0, 0, 0, 0, 4, 0)).toBe(true);
  });

  it("EH-RULE-2: the rematch rule is strict — a non-clean augmentation does not beat it", () => {
    // Equal rematch counts (e.g. the candidate is still a rematch) buy nothing.
    expect(pullImprovesFreshness(undefined, 0, 0, 0, 0, 2, 2)).toBe(false);
    // Strictly fewer rematch pairs would be accepted, but with R1 on no
    // candidate with any rematch reaches this predicate; the generic arm is
    // pinned here for the pure contract.
    expect(pullImprovesFreshness(undefined, 0, 0, 0, 0, 2, 1)).toBe(true);
    // A rematch fallback (base 1) is NOT beaten by a four with 1 rematch pair.
    expect(pullImprovesFreshness(undefined, 1, 1, 0, 0, 1, 1)).toBe(false);
  });

  it("EH-RULE-3: all pre-Task-4 arms behave exactly as before", () => {
    expect(pullImprovesFreshness(true, 5, 5)).toBe(true); // forced repeat still accepts
    expect(pullImprovesFreshness(undefined, 3, 2)).toBe(true); // staleness drop
    expect(pullImprovesFreshness(undefined, 3, 4)).toBe(false); // staleness rise
    expect(pullImprovesFreshness(undefined, 2, 2, 3, 1)).toBe(true); // over-cap drop
    expect(pullImprovesFreshness(undefined, 2, 2, 1, 2)).toBe(false); // over-cap rise
  });
});

// ── EH-BUILD: baseRematchPairs flows into the escape search ──

describe("EH-BUILD: buildCrossCourtProposal accepts a clean four when the waiting four is a rematch fallback", () => {
  // The waiting four is a0 + a1 + a2 + a3. a0 and a1 were PARTNERS last game
  // (now facing each other); no last-game opponent edges exist, so opponent
  // staleness is 0 and forcedRepeat is false — wantsFresherFour would never
  // arm. The body p and the waiting seats a2/a3 are clean with everyone.
  const lastPartners: LastPartners = new Map([
    ["a0", new Set(["a1"])],
    ["a1", new Set(["a0"])],
  ]);
  const lastOpponents: LastOpponents = new Map();
  const flags: PairRuleFlags = {
    noImmediateRematch: true,
    sharedGamesPreference: true,
    leastRematchFallback: true,
  };
  const fallbackFour: MatchProposal = {
    teamA: [makePlayer("a0", 3, 14), makePlayer("a1", 3, 12)],
    teamB: [makePlayer("a2", 3, 10), makePlayer("a3", 3, 8)],
    isMixedLevel: false,
  };
  const pool = () =>
    ["a0", "a1", "a2", "a3", "u0", "u1"].map((id, i) =>
      makePlayer(id, 3, [14, 12, 10, 8, 6, 4][i])
    );
  const bodies = () => [
    { ...makePlayer("p4", 3, 5, 0), priorityScore: -1, isPulled: true as const },
  ];
  const args = (over: Record<string, unknown> = {}) => ({
    partnershipCounts: new Map<string, number>(),
    overlapMap: new Map<string, number>(),
    recentRosters: [] as string[][],
    opponentCounts: new Map<string, number>(),
    rejectedRosters: [] as string[][],
    lastOpponents,
    lastPartners,
    baseStaleness: 0,
    forcedRepeat: undefined as boolean | undefined,
    flags,
    baseOverCap: 0,
    ...over,
  });

  it("EH-BUILD-1: without baseRematchPairs the clean reach is rejected at staleness 0", () => {
    // The pre-Task-4 search cannot improve a zero-staleness fallback.
    expect(buildCrossCourtProposal(pool(), bodies(), args())).toBeNull();
  });

  it("EH-BUILD-2: with baseRematchPairs=1 the clean augmented four is accepted", () => {
    const pick = buildCrossCourtProposal(pool(), bodies(), args({ baseRematchPairs: 1 }));
    expect(pick).not.toBeNull();
    const four = idsOf(pick!.proposal);
    expect(four).toContain("p4"); // the pulled body is seated
    expect(four).toContain("a0"); // anchor preserved
    // No immediate-rematch pair survives: a0/a1 are deliberately split apart.
    expect(four).not.toContain("a1");
    expect(
      four.some(
        (x, i) =>
          ["a0", "a1"].includes(x) &&
          four.slice(i + 1).some((y) => (x === "a0" && y === "a1") || (x === "a1" && y === "a0"))
      )
    ).toBe(false);
    expect(fallbackFour.teamA.length + fallbackFour.teamB.length).toBe(4);
  });
});

// ── D3: escape anchor under 20, not the 17-minute reach margin ──

describe("EH-D3: an escape-hold anchor is allowed under 20 min, not Red Zone / Hard Cap", () => {
  const anchor = (waitMinutes: number, gamesPlayed = 0) => {
    const p = makePlayer("anchor", 3, waitMinutes, gamesPlayed);
    return { ...p };
  };

  it("EH-D3-1: the boundary is 20 — 19.9 is allowed, 20 is Red Zone and refused", () => {
    expect(anchorAllowsEscapeHold(anchor(19.9))).toBe(true);
    expect(anchorAllowsEscapeHold(anchor(20))).toBe(false);
    expect(anchorAllowsEscapeHold(anchor(25))).toBe(false);
  });

  it("EH-D3-2: D3 relaxes the ordinary 17-minute reach margin (18–19 is the difference)", () => {
    const a = anchor(18.5);
    // The ordinary hold path still refuses this anchor...
    expect(anchorBlocksReach(a.priorityScore, a.wait_minutes ?? 0)).toBe(true);
    // ...while D3's escape-hold rule allows it (under 20, not Red Zone).
    expect(anchorAllowsEscapeHold(a)).toBe(true);
    expect(anchorAllowsEscapeHold(a)).toBe(true);
  });

  it("EH-D3-3: Red Zone by score alone and Hard Cap anchors are refused", () => {
    // isRedZonePlayer checks priorityScore >= RED_ZONE_SCORE_FLOOR too.
    const redByScore = { ...anchor(10, 0), priorityScore: 1000 };
    expect(anchorAllowsEscapeHold(redByScore)).toBe(false);
    // Hard Cap: 25+ wait, under 5 games → also Red Zone by wait; kept explicit.
    expect(anchorAllowsEscapeHold(anchor(25, 4))).toBe(false);
    // A pulled body is never an anchor (and never held).
    expect(anchorAllowsEscapeHold({ ...anchor(10), isPulled: true })).toBe(false);
  });
});

// ── D4: small-session escape-hold budget ──

describe("EH-D4: at most 1 unready escape hold on sessions with 2 or fewer courts", () => {
  it("EH-D4-1: on 2 or fewer courts any existing unready hold blocks a new escape hold", () => {
    expect(escapeHoldBlockedByD4({ courtCount: 2, unreadyHolds: 0 })).toBe(false);
    expect(escapeHoldBlockedByD4({ courtCount: 2, unreadyHolds: 1 })).toBe(true);
    expect(escapeHoldBlockedByD4({ courtCount: 1, unreadyHolds: 1 })).toBe(true);
    expect(escapeHoldBlockedByD4({ courtCount: 0, unreadyHolds: 1 })).toBe(true);
  });

  it("EH-D4-2: larger sessions are untouched by D4 (the global cap of 2 stays in hasFeedableCapacity)", () => {
    expect(escapeHoldBlockedByD4({ courtCount: 3, unreadyHolds: 1 })).toBe(false);
    expect(escapeHoldBlockedByD4({ courtCount: 4, unreadyHolds: 1 })).toBe(false);
  });

  it("EH-D4-3: an unreadable count fails closed on small sessions", () => {
    expect(escapeHoldBlockedByD4({ courtCount: 2, unreadyHolds: null })).toBe(true);
    expect(escapeHoldBlockedByD4({ courtCount: 1, unreadyHolds: null })).toBe(true);
    // On a large session D4 does not add a second fail-closed arm.
    expect(escapeHoldBlockedByD4({ courtCount: 4, unreadyHolds: null })).toBe(false);
  });
});

// ── readPendingHoldCapacity ──

function makeCountMock(result: {
  data: { is_held: boolean | null; held_ready_at?: string | null }[] | null;
  error: { message: string } | null;
}) {
  const chain: Record<string, unknown> = {};
  for (const op of ["select", "eq"]) chain[op] = vi.fn(() => chain);
  chain["then"] = (resolve: (v: typeof result) => unknown, reject?: (e: unknown) => unknown) =>
    Promise.resolve(result).then(resolve, reject);
  return { from: vi.fn(() => chain) } as unknown as Parameters<typeof readPendingHoldCapacity>[0];
}

describe("EH-COUNT: readPendingHoldCapacity", () => {
  beforeEach(() => vi.restoreAllMocks());

  it("EH-COUNT-1: counts only held drafts with held_ready_at null, and refuses capacity at the cap", async () => {
    const client = makeCountMock({
      data: [
        { is_held: false, held_ready_at: null }, // feedable — not a hold
        { is_held: false, held_ready_at: null },
        { is_held: false, held_ready_at: null },
        { is_held: null, held_ready_at: null }, // malformed → feedable semantics (CCT-FEED-7)
        { is_held: true, held_ready_at: null }, // unready hold → 1
        { is_held: true, held_ready_at: "2026-08-16T00:00:00.000Z" }, // READY hold
        { is_held: true, held_ready_at: null }, // unready hold → 2
      ],
      error: null,
    });
    // feedable 4 > held 3 passes the ratio, but unreadyHeld 2 is at the cap.
    expect(await readPendingHoldCapacity(client, SESSION_ID)).toEqual({
      hasCapacity: false,
      unreadyHeld: 2,
    });
  });

  it("EH-COUNT-1b: capacity passes with one unready hold, and reports that same count for D4", async () => {
    const client = makeCountMock({
      data: [
        { is_held: false, held_ready_at: null },
        { is_held: false, held_ready_at: null },
        { is_held: false, held_ready_at: null },
        { is_held: true, held_ready_at: null }, // unready → D4 sees 1
        { is_held: true, held_ready_at: "2026-08-16T00:00:00.000Z" }, // READY, not counted
      ],
      error: null,
    });
    expect(await readPendingHoldCapacity(client, SESSION_ID)).toEqual({
      hasCapacity: true,
      unreadyHeld: 1,
    });
  });

  it("EH-COUNT-2: a read error fails closed: capacity false and unreadyHeld null", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const client = makeCountMock({ data: null, error: { message: "boom" } });
    expect(await readPendingHoldCapacity(client, SESSION_ID)).toEqual({
      hasCapacity: false,
      unreadyHeld: null,
    });
    expect(warn).toHaveBeenCalled();
  });

  it("EH-COUNT-3: null data on a clean read fails closed, not unreadyHeld 0", async () => {
    const client = makeCountMock({ data: null, error: null });
    expect(await readPendingHoldCapacity(client, SESSION_ID)).toEqual({
      hasCapacity: false,
      unreadyHeld: null,
    });
  });
});
