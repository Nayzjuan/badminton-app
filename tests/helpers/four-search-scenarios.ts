// ============================================================
// Four-search golden-master scenarios (O2 risk mitigation)
// ============================================================
// Deterministic inputs for findFresherFour / findLessRepeatedFour /
// findLeastRematchFour. The golden fixture is generated from the
// PRE-REFACTOR implementation; the equivalence test re-runs these exact
// scenarios and compares observable output (team-ID order, isMixedLevel,
// nullness, F diagnostics).
//
// No clock, no Math.random, no locale-dependent ordering: only seeded RNG
// and fixed ISO strings. Imported by the Vitest test and the generator
// script, so both build identical inputs.
// ============================================================

import {
  findFresherFour,
  findLessRepeatedFour,
  findLeastRematchFour,
  type FresherFourDiagnostics,
  type LastOpponents,
  type LastPartners,
  type MatchProposal,
  type PairRuleFlags,
  type ScoredPlayer,
} from "../../src/lib/matchmaking-core";
import type { SkillLevel } from "../../src/types/database";

const SKILL: SkillLevel[] = [
  "beginner",
  "lower_intermediate",
  "intermediate",
  "upper_intermediate",
  "lower_advanced",
  "advanced",
];

const SESSION_ID = "session-four-search-golden";
const FIXED_TIME = "2026-10-03T04:00:00Z";

export const FOUR_SEARCH_FLAGS_OFF: PairRuleFlags = {
  noImmediateRematch: false,
  sharedGamesPreference: false,
  leastRematchFallback: false,
};

const FOUR_SEARCH_FLAGS_R1_OFF_R2_ON: PairRuleFlags = {
  noImmediateRematch: false,
  sharedGamesPreference: true,
  leastRematchFallback: false,
};

const FOUR_SEARCH_FLAGS_R1_ON: PairRuleFlags = {
  noImmediateRematch: true,
  sharedGamesPreference: true,
  leastRematchFallback: true,
};

export type FourSearchScenario = {
  name: string;
  pool: ScoredPlayer[];
  served: MatchProposal;
  partnershipCounts: Map<string, number>;
  overlapMap: Map<string, number>;
  recentRosters: string[][];
  opponentCounts: Map<string, number>;
  rejectedRosters: string[][];
  lastOpponents: LastOpponents;
  lastPartners: LastPartners;
  /** Undefined = omit `flags` so the function's default applies. */
  fresherFlags?: PairRuleFlags;
  /** Undefined = omit `flags` so the function's default applies. */
  lessFlags?: PairRuleFlags;
  /** Undefined = use the function's default slack. */
  waitSlackMinutes?: number;
  /** Call findFresherFour without a diagnostics object. */
  omitFresherDiagnostics?: boolean;
};

export type ProposalSnapshot = {
  teamA: string[];
  teamB: string[];
  isMixedLevel: boolean;
} | null;

export type FourSearchGoldenEntry = {
  name: string;
  findFresherFour: ProposalSnapshot;
  findFresherFourDiagnostics: FresherFourDiagnostics | null;
  findLessRepeatedFour: ProposalSnapshot;
  findLeastRematchFour: ProposalSnapshot;
};

export type FourSearchGoldenFixture = {
  meta: {
    description: string;
    scenarioCount: number;
  };
  scenarios: FourSearchGoldenEntry[];
};

function player(
  id: string,
  opts: {
    skill?: number;
    games?: number;
    wait?: number;
    priority?: number;
    pulled?: boolean;
  } = {}
): ScoredPlayer {
  const skill = opts.skill ?? 3;
  const games = opts.games ?? 1;
  const wait = opts.wait ?? 10;
  return {
    id: `qe-${id}`,
    session_id: SESSION_ID,
    player_id: id,
    joined_at: FIXED_TIME,
    games_played: games,
    status: "waiting",
    position: null,
    is_paused: false,
    paused_at: null,
    ready_at: null,
    created_at: FIXED_TIME,
    display_name: id,
    skill_level: SKILL[skill - 1] ?? "intermediate",
    skill_level_int: skill,
    wait_minutes: wait,
    is_bottleneck: false,
    priorityScore: opts.priority ?? wait - games * 8,
    ...(opts.pulled ? { isPulled: true } : {}),
  };
}

/** A defensive malformed-row case: wait_minutes can be null at runtime despite the type. */
function playerWithNullWait(
  id: string,
  opts: { skill?: number; games?: number } = {}
): ScoredPlayer {
  return {
    ...player(id, { ...opts, wait: 0, priority: 0 }),
    wait_minutes: null as unknown as number,
  };
}

function pairKey(a: string, b: string): string {
  return a < b ? `${a}:${b}` : `${b}:${a}`;
}

function mulberry32(seed: number): () => number {
  return () => {
    let t = (seed += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle<T>(items: readonly T[], rnd: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

function servedOf(four: ScoredPlayer[]): MatchProposal {
  return { teamA: [four[0], four[1]], teamB: [four[2], four[3]], isMixedLevel: false };
}

function lastGame(
  teamA: string[],
  teamB: string[]
): { lastOpponents: LastOpponents; lastPartners: LastPartners } {
  const lastOpponents = new Map<string, Set<string>>();
  const lastPartners = new Map<string, Set<string>>();
  for (const [own, other] of [
    [teamA, teamB],
    [teamB, teamA],
  ] as const) {
    for (const id of own) {
      lastOpponents.set(id, new Set(other));
      lastPartners.set(id, new Set(own.filter((x) => x !== id)));
    }
  }
  return { lastOpponents, lastPartners };
}

type ScenarioInputs = {
  pool: ScoredPlayer[];
  served: MatchProposal;
  partnershipCounts?: Map<string, number>;
  overlapMap?: Map<string, number>;
  recentRosters?: string[][];
  opponentCounts?: Map<string, number>;
  rejectedRosters?: string[][];
  lastOpponents?: LastOpponents;
  lastPartners?: LastPartners;
  fresherFlags?: PairRuleFlags;
  lessFlags?: PairRuleFlags;
  waitSlackMinutes?: number;
  omitFresherDiagnostics?: boolean;
};

function makeScenario(name: string, inputs: ScenarioInputs): FourSearchScenario {
  return {
    name,
    pool: inputs.pool,
    served: inputs.served,
    partnershipCounts: inputs.partnershipCounts ?? new Map(),
    overlapMap: inputs.overlapMap ?? new Map(),
    recentRosters: inputs.recentRosters ?? [],
    opponentCounts: inputs.opponentCounts ?? new Map(),
    rejectedRosters: inputs.rejectedRosters ?? [],
    lastOpponents: inputs.lastOpponents ?? new Map(),
    lastPartners: inputs.lastPartners ?? new Map(),
    ...(inputs.fresherFlags !== undefined ? { fresherFlags: inputs.fresherFlags } : {}),
    ...(inputs.lessFlags !== undefined ? { lessFlags: inputs.lessFlags } : {}),
    ...(inputs.waitSlackMinutes !== undefined ? { waitSlackMinutes: inputs.waitSlackMinutes } : {}),
    ...(inputs.omitFresherDiagnostics ? { omitFresherDiagnostics: true } : {}),
  };
}

function buildSeeded(seed: number): FourSearchScenario {
  const rnd = mulberry32(seed);
  const n = 4 + Math.floor(rnd() * 8); // 4..11

  const raw: ScoredPlayer[] = Array.from({ length: n }, (_, i) => {
    const skill = 1 + Math.floor(rnd() * 6);
    const games = Math.floor(rnd() * 5);
    const wait = rnd() < 0.12 ? 20 + rnd() * 10 : 1 + rnd() * 18;
    const priority =
      rnd() < 0.08 ? 1000 + Math.floor(rnd() * 40) : wait - games * 8 + (rnd() * 6 - 3);
    return player(`p${i}`, { skill, games, wait, priority });
  });

  // Occasionally mark 1-2 non-anchor candidates as pulled bodies.
  const pulledCount = rnd() < 0.25 ? 1 + Math.floor(rnd() * 2) : 0;
  for (let c = 0; c < pulledCount; c++) {
    const idx = 1 + Math.floor(rnd() * (n - 1));
    raw[idx] = { ...raw[idx], isPulled: true };
  }

  // Half the scenarios use a priority-sorted pool (engine-shaped); half keep id order.
  const pool = rnd() < 0.5 ? [...raw].sort((a, b) => b.priorityScore - a.priorityScore) : raw;
  const anchor = pool[0];

  let servedPlayers: ScoredPlayer[];
  if (n >= 5 && rnd() < 0.12) {
    // Served four that does not contain the anchor (raw served-list semantics).
    servedPlayers = shuffle(pool.slice(1), rnd).slice(0, 4);
  } else {
    servedPlayers = [anchor, ...shuffle(pool.slice(1), rnd).slice(0, 3)];
  }
  const orderedServed = shuffle(servedPlayers, rnd);
  const served = servedOf(orderedServed);
  const servedIds = orderedServed.map((p) => p.player_id);

  const partnershipCounts = new Map<string, number>();
  const opponentCounts = new Map<string, number>();
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const k = pairKey(pool[i].player_id, pool[j].player_id);
      if (rnd() < 0.15) partnershipCounts.set(k, Math.floor(rnd() * 4)); // 0..3
      if (rnd() < 0.15) opponentCounts.set(k, Math.floor(rnd() * 4));
    }
  }

  const overlapMap = new Map<string, number>();
  for (const p of pool) {
    if (rnd() < 0.35) overlapMap.set(p.player_id, Math.floor(rnd() * 8));
  }

  const recentRosters: string[][] = [];
  const rosterCount = Math.floor(rnd() * 7); // 0..6
  for (let r = 0; r < rosterCount; r++) {
    if (rnd() < 0.4) {
      recentRosters.push(shuffle(servedIds, rnd));
    } else {
      recentRosters.push(
        shuffle(
          pool.map((p) => p.player_id),
          rnd
        ).slice(0, 4)
      );
    }
  }

  const rejectedRosters: string[][] = [];
  if (rnd() < 0.3) {
    rejectedRosters.push(
      rnd() < 0.5
        ? shuffle(servedIds, rnd)
        : shuffle(
            pool.map((p) => p.player_id),
            rnd
          ).slice(0, 4)
    );
  }
  if (rnd() < 0.1) {
    rejectedRosters.push(
      shuffle(
        pool.map((p) => p.player_id),
        rnd
      ).slice(0, 4)
    );
  }

  let lastOpponents: LastOpponents = new Map();
  let lastPartners: LastPartners = new Map();
  if (rnd() < 0.65) {
    const ids =
      rnd() < 0.35
        ? shuffle(servedIds, rnd)
        : shuffle(
            pool.map((p) => p.player_id),
            rnd
          ).slice(0, 4);
    const sides = lastGame(ids.slice(0, 2), ids.slice(2, 4));
    lastOpponents = sides.lastOpponents;
    lastPartners = sides.lastPartners;
  }

  // Flag variants: omitted/defaults, explicit R2-only, explicit R1-on, and a
  // split case where F omits flags while L gets R1-on.
  const flagMode = Math.floor(rnd() * 4);
  let fresherFlags: PairRuleFlags | undefined;
  let lessFlags: PairRuleFlags | undefined;
  if (flagMode === 1) {
    fresherFlags = FOUR_SEARCH_FLAGS_R1_OFF_R2_ON;
    lessFlags = FOUR_SEARCH_FLAGS_R1_OFF_R2_ON;
  } else if (flagMode === 2) {
    fresherFlags = FOUR_SEARCH_FLAGS_R1_ON;
    lessFlags = FOUR_SEARCH_FLAGS_R1_ON;
  } else if (flagMode === 3) {
    lessFlags = FOUR_SEARCH_FLAGS_R1_ON;
  }

  const slackRoll = rnd();
  const waitSlackMinutes = slackRoll < 0.2 ? [0, 1, 3, 20][Math.floor(rnd() * 4)] : undefined;

  return makeScenario(`seed-${String(seed).padStart(3, "0")}`, {
    pool,
    served,
    partnershipCounts,
    overlapMap,
    recentRosters,
    opponentCounts,
    rejectedRosters,
    lastOpponents,
    lastPartners,
    ...(fresherFlags !== undefined ? { fresherFlags } : {}),
    ...(lessFlags !== undefined ? { lessFlags } : {}),
    ...(waitSlackMinutes !== undefined ? { waitSlackMinutes } : {}),
  });
}

function buildCraftedScenarios(): FourSearchScenario[] {
  const list: FourSearchScenario[] = [];

  // ── Common exits / degenerate pools ──
  {
    const a = player("a", { skill: 3, games: 1, wait: 10, priority: 10 });
    const b = player("b", { skill: 3, games: 1, wait: 9, priority: 9 });
    const c = player("c", { skill: 3, games: 1, wait: 8, priority: 8 });
    list.push(
      makeScenario("crafted-pool-too-small", {
        pool: [a, b, c],
        served: { teamA: [a, b], teamB: [c, a], isMixedLevel: false },
      })
    );
  }
  {
    const a = player("a", { skill: 3, games: 1, wait: 15, priority: 15 });
    const b = player("b", { skill: 6, games: 1, wait: 10, priority: 10 });
    const c = player("c", { skill: 6, games: 1, wait: 9, priority: 9 });
    const d = player("d", { skill: 6, games: 1, wait: 8, priority: 8 });
    list.push(
      makeScenario("crafted-n-less-than-3", {
        pool: [a, b, c, d],
        served: servedOf([a, b, c, d]),
      })
    );
  }
  {
    const ps = ["a", "b", "c", "d", "e"].map((id) =>
      player(id, { skill: 3, games: 1, wait: 1, priority: -1, pulled: true })
    );
    const sides = lastGame(["a", "b"], ["c", "d"]);
    list.push(
      makeScenario("crafted-all-pulled", {
        pool: ps,
        served: servedOf(ps.slice(0, 4)),
        partnershipCounts: new Map<string, number>([[pairKey("a", "b"), 2]]),
        lastOpponents: sides.lastOpponents,
        lastPartners: sides.lastPartners,
      })
    );
  }
  {
    const ps = ["a", "b", "c", "d"].map((id, i) =>
      player(id, { skill: 3, games: 0, wait: 15 - i, priority: 15 - i })
    );
    list.push(
      makeScenario("crafted-same-four-only", {
        pool: ps,
        served: servedOf(ps),
      })
    );
  }
  {
    const a = player("a", { skill: 3, games: 1, wait: 15, priority: 15 });
    const b = player("b", { skill: 3, games: 1, wait: 12, priority: 12 });
    const c = player("c", { skill: 3, games: 1, wait: 11, priority: 11 });
    const d = player("d", { skill: 3, games: 1, wait: 10, priority: 10 });
    const e = player("e", { skill: 3, games: 1, wait: 9, priority: 9 });
    const f = player("f", { skill: 3, games: 1, wait: 8, priority: 8 });
    const sides = lastGame(["b", "c"], ["d", "e"]);
    list.push(
      makeScenario("crafted-served-without-anchor", {
        pool: [a, b, c, d, e, f],
        served: { teamA: [b, c], teamB: [d, e], isMixedLevel: false },
        lastOpponents: sides.lastOpponents,
        lastPartners: sides.lastPartners,
      })
    );
  }
  {
    const ps = ["a", "b", "c", "d", "e"].map((id, i) =>
      player(id, { skill: 3, games: 1, wait: 10 + i, priority: 10 + i })
    );
    const [a, b, c, d, e] = ps;
    const sides = lastGame(["a", "b"], ["c", "e"]);
    list.push(
      makeScenario("crafted-served-duplicate", {
        pool: ps,
        // Duplicate b in the raw served list (tests raw servedIdSet/servedRedZone).
        served: { teamA: [a, b], teamB: [b, c], isMixedLevel: false },
        lastOpponents: sides.lastOpponents,
        lastPartners: sides.lastPartners,
      })
    );
    void d;
    void e;
  }

  // ── served Red-Zone preservation (M) ──
  {
    const a = player("a", { skill: 3, games: 1, wait: 16, priority: 16 });
    const rz = player("rz", { skill: 3, games: 1, wait: 22, priority: 5 });
    const c = player("c", { skill: 3, games: 1, wait: 12, priority: 12 });
    const d = player("d", { skill: 3, games: 1, wait: 10, priority: 10 });
    const e = player("e", { skill: 3, games: 1, wait: 8, priority: 8 });
    const sides = lastGame(["a", "rz"], ["c", "x"]);
    list.push(
      makeScenario("crafted-redzone-served", {
        pool: [a, rz, c, d, e],
        served: { teamA: [a, rz], teamB: [c, d], isMixedLevel: false },
        lastOpponents: sides.lastOpponents,
        lastPartners: sides.lastPartners,
      })
    );
  }

  // ── invalid skill group (>±2 among companions even though each is ≤±2 anchor) ──
  {
    const a = player("a", { skill: 3, games: 0, wait: 20, priority: 20 });
    const b = player("b", { skill: 1, games: 0, wait: 12, priority: 12 });
    const c = player("c", { skill: 5, games: 0, wait: 11, priority: 11 });
    const d = player("d", { skill: 3, games: 0, wait: 10, priority: 10 });
    const e = player("e", { skill: 3, games: 0, wait: 9, priority: 9 });
    list.push(
      makeScenario("crafted-invalid-skill-group", {
        pool: [a, b, c, d, e],
        served: servedOf([a, b, c, d]),
      })
    );
  }

  // ── snakeDraft null: all team pairs are last-game partnerships ──
  {
    const ps = ["a", "b", "c", "d", "e"].map((id, i) =>
      player(id, { skill: 3, games: 0, wait: 10 - i, priority: 10 - i })
    );
    const ids = ps.map((p) => p.player_id);
    const lastPartners = new Map<string, Set<string>>();
    for (const id of ids) lastPartners.set(id, new Set(ids.filter((x) => x !== id)));
    list.push(
      makeScenario("crafted-last-partners-all", {
        pool: ps,
        served: servedOf(ps.slice(0, 4)),
        lastPartners,
      })
    );
  }

  // ── snakeDraft usedCapOverride: every candidate-candidate team pair is at cap ──
  {
    const ps = ["a", "b", "c", "d", "e"].map((id, i) =>
      player(id, { skill: 3, games: 0, wait: 10 - i, priority: 10 - i })
    );
    const ids = ps.map((p) => p.player_id);
    const partnershipCounts = new Map<string, number>();
    // Anchor pairs stay under cap; all companion pairs are at cap. Every
    // balanced split pairs two companions, so snakeDraft must cap-override.
    for (let i = 1; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) {
        partnershipCounts.set(pairKey(ids[i], ids[j]), 2);
      }
    }
    const sides = lastGame(["a", "b"], ["c", "d"]);
    list.push(
      makeScenario("crafted-snake-used-cap-override", {
        pool: ps,
        served: servedOf(ps.slice(0, 4)),
        partnershipCounts,
        lastOpponents: sides.lastOpponents,
        lastPartners: sides.lastPartners,
      })
    );
  }

  // ── B2B / last-partner filter ──
  {
    const ps = ["a", "b", "c", "d", "e"].map((id, i) =>
      player(id, { skill: 3, games: 0, wait: 14 - i, priority: 14 - i })
    );
    const sides = lastGame(["a", "b"], ["c", "x"]);
    list.push(
      makeScenario("crafted-back-to-back", {
        pool: ps,
        served: servedOf(ps.slice(0, 4)),
        lastOpponents: sides.lastOpponents,
        lastPartners: sides.lastPartners,
      })
    );
  }

  // ── L games-ahead +1 boundary (L accepts, F/M reject) ──
  {
    const a = player("a", { skill: 3, games: 0, wait: 20, priority: 20 });
    const b = player("b", { skill: 3, games: 0, wait: 12, priority: 12 });
    const c = player("c", { skill: 3, games: 0, wait: 12, priority: 12 });
    const d = player("d", { skill: 3, games: 0, wait: 12, priority: 12 });
    const e = player("e", { skill: 3, games: 1, wait: 12, priority: 12 });
    const f = player("f", { skill: 3, games: 0, wait: 10, priority: 10 });
    const g = player("g", { skill: 3, games: 0, wait: 10, priority: 10 });
    const sides = lastGame(["a", "b"], ["c", "d"]);
    const partnershipCounts = new Map<string, number>([
      [pairKey("a", "b"), 2],
      [pairKey("a", "c"), 2],
      [pairKey("a", "d"), 2],
    ]);
    list.push(
      makeScenario("crafted-L-games-ahead-plus1", {
        pool: [a, b, c, d, e, f, g],
        served: servedOf([a, b, c, d]),
        partnershipCounts,
        lastOpponents: sides.lastOpponents,
        lastPartners: sides.lastPartners,
      })
    );
    // Same shape but +2 games-ahead: L's budget is served+1, so all three reject.
    const e2 = player("e", { skill: 3, games: 2, wait: 12, priority: 12 });
    list.push(
      makeScenario("crafted-L-games-ahead-over", {
        pool: [a, b, c, d, e2, f, g],
        served: servedOf([a, b, c, d]),
        partnershipCounts,
        lastOpponents: sides.lastOpponents,
        lastPartners: sides.lastPartners,
      })
    );
  }

  // ── F wait-slack accepted and rejected boundaries ──
  {
    const a = player("a", { skill: 3, games: 0, wait: 12, priority: 12 });
    const b = player("b", { skill: 6, games: 0, wait: 12, priority: 12 });
    const c = player("c", { skill: 6, games: 0, wait: 12, priority: 12 });
    const d = player("d", { skill: 6, games: 0, wait: 12, priority: 12 });
    const eOk = player("eOk", { skill: 3, games: 0, wait: 9, priority: 9 });
    const fOk = player("fOk", { skill: 3, games: 0, wait: 9, priority: 9 });
    const gOk = player("gOk", { skill: 3, games: 0, wait: 9, priority: 9 });
    list.push(
      makeScenario("crafted-F-wait-slack-accepted", {
        pool: [a, b, c, d, eOk, fOk, gOk],
        served: servedOf([a, b, c, d]),
        waitSlackMinutes: 10, // served 36, candidate 27 >= 36 - 10
      })
    );
    const eBad = player("eBad", { skill: 3, games: 0, wait: 8, priority: 8 });
    const fBad = player("fBad", { skill: 3, games: 0, wait: 8, priority: 8 });
    const gBad = player("gBad", { skill: 3, games: 0, wait: 8, priority: 8 });
    list.push(
      makeScenario("crafted-F-wait-slack-rejected", {
        pool: [a, b, c, d, eBad, fBad, gBad],
        served: servedOf([a, b, c, d]),
        waitSlackMinutes: 10, // candidate 24 < 26
      })
    );
  }

  // ── F overlap equal accepted / over rejected ──
  {
    const a = player("a", { skill: 3, games: 0, wait: 15, priority: 15 });
    const b = player("b", { skill: 6, games: 0, wait: 12, priority: 12 });
    const c = player("c", { skill: 6, games: 0, wait: 12, priority: 12 });
    const d = player("d", { skill: 6, games: 0, wait: 12, priority: 12 });
    const e = player("e", { skill: 3, games: 0, wait: 14, priority: 14 });
    const f = player("f", { skill: 3, games: 0, wait: 13, priority: 13 });
    const g = player("g", { skill: 3, games: 0, wait: 12, priority: 12 });
    const h = player("h", { skill: 3, games: 0, wait: 11, priority: 11 });
    const overlapMap = new Map<string, number>([
      ["b", 2],
      ["c", 2],
      ["d", 2],
      ["e", 2],
      ["f", 2],
      ["g", 2],
      ["h", 3],
    ]);
    list.push(
      makeScenario("crafted-F-overlap-boundary", {
        pool: [a, b, c, d, e, f, g, h],
        served: servedOf([a, b, c, d]),
        overlapMap,
      })
    );
  }

  // ── L over-cap equal rejected (served 1, candidate 1) ──
  {
    const a = player("a", { skill: 3, games: 0, wait: 15, priority: 15 });
    const b = player("b", { skill: 6, games: 0, wait: 12, priority: 12 });
    const c = player("c", { skill: 6, games: 0, wait: 12, priority: 12 });
    const d = player("d", { skill: 6, games: 0, wait: 12, priority: 12 });
    const e = player("e", { skill: 3, games: 0, wait: 14, priority: 14 });
    const f = player("f", { skill: 3, games: 0, wait: 13, priority: 13 });
    const g = player("g", { skill: 3, games: 0, wait: 12, priority: 12 });
    const opponentCounts = new Map<string, number>([
      [pairKey("a", "b"), 2],
      [pairKey("a", "e"), 2],
    ]);
    list.push(
      makeScenario("crafted-L-overcap-equal", {
        pool: [a, b, c, d, e, f, g],
        served: servedOf([a, b, c, d]),
        opponentCounts,
      })
    );
  }

  // ── L cost tie: equal fairness/overCap/staleness must keep the first found ──
  {
    const ps = ["a", "b", "c", "d", "e", "f", "g", "h"].map((id) =>
      player(id, { skill: 3, games: 0, wait: 10, priority: 10 })
    );
    const [a, b, c, d] = ps;
    const partnershipCounts = new Map<string, number>([
      [pairKey("a", "b"), 2],
      [pairKey("a", "c"), 2],
      [pairKey("a", "d"), 2],
    ]);
    list.push(
      makeScenario("crafted-L-cost-tie", {
        pool: ps,
        served: servedOf([a, b, c, d]),
        partnershipCounts,
      })
    );
  }

  // ── M strict rematch: fewer accepted ──
  {
    const ps = ["a", "b", "c", "d", "e", "f", "g"].map((id, i) =>
      player(id, { skill: 3, games: 0, wait: 15 - i, priority: 15 - i })
    );
    const [a, b, c, d, e, f, g] = ps;
    const sides = lastGame(["a", "b"], ["c", "d"]);
    const partnershipCounts = new Map<string, number>([
      [pairKey("a", "b"), 2],
      [pairKey("a", "c"), 2],
      [pairKey("a", "d"), 2],
    ]);
    list.push(
      makeScenario("crafted-M-strict-fewer", {
        pool: ps,
        served: servedOf([a, b, c, d]),
        partnershipCounts,
        lastOpponents: sides.lastOpponents,
        lastPartners: sides.lastPartners,
      })
    );
    void e;
    void f;
    void g;
  }

  // ── M strict rematch: equal rejected (no alternative has fewer) ──
  {
    const ps = ["a", "b", "c", "d", "e"].map((id, i) =>
      player(id, { skill: 3, games: 0, wait: 15 - i, priority: 15 - i })
    );
    const [a, b, c, d] = ps;
    const sides = lastGame(["a", "b"], ["c", "e"]);
    list.push(
      makeScenario("crafted-M-strict-equal", {
        pool: ps,
        served: servedOf([a, b, c, d]),
        lastOpponents: sides.lastOpponents,
        lastPartners: sides.lastPartners,
      })
    );
  }

  // ── M cost tie: equal fairness/overCap/staleness must keep the first found ──
  {
    const ps = ["a", "b", "c", "d", "e", "f", "g", "h"].map((id) =>
      player(id, { skill: 3, games: 0, wait: 10, priority: 10 })
    );
    const [a, b, c, d] = ps;
    const sides = lastGame(["a", "b"], ["c", "d"]);
    const partnershipCounts = new Map<string, number>([
      [pairKey("a", "b"), 2],
      [pairKey("a", "c"), 2],
      [pairKey("a", "d"), 2],
    ]);
    list.push(
      makeScenario("crafted-M-cost-tie", {
        pool: ps,
        served: servedOf([a, b, c, d]),
        partnershipCounts,
        lastOpponents: sides.lastOpponents,
        lastPartners: sides.lastPartners,
      })
    );
  }

  // ── M early exit: served four has zero immediate-rematch pairs ──
  {
    const ps = ["a", "b", "c", "d", "e"].map((id, i) =>
      player(id, { skill: 3, games: 0, wait: 15 - i, priority: 15 - i })
    );
    list.push(
      makeScenario("crafted-M-no-rematch", {
        pool: ps,
        served: servedOf(ps.slice(0, 4)),
      })
    );
  }

  // ── diversity and rejection skip paths ──
  {
    const ps = ["a", "b", "c", "d", "e"].map((id, i) =>
      player(id, { skill: 3, games: 0, wait: 15 - i, priority: 15 - i })
    );
    const sides = lastGame(["a", "b"], ["c", "d"]);
    list.push(
      makeScenario("crafted-diversity-rejection", {
        pool: ps,
        served: servedOf(ps.slice(0, 4)),
        recentRosters: [["a", "b", "c", "d"]],
      })
    );
    list.push(
      makeScenario("crafted-rejected-roster", {
        pool: ps,
        served: servedOf(ps.slice(0, 4)),
        partnershipCounts: new Map<string, number>([[pairKey("a", "b"), 2]]),
        lastOpponents: sides.lastOpponents,
        lastPartners: sides.lastPartners,
        rejectedRosters: [
          ["a", "b", "c", "e"],
          ["a", "b", "d", "e"],
          ["a", "c", "d", "e"],
        ],
      })
    );
    list.push(
      makeScenario("crafted-F-rejected-roster", {
        pool: ps,
        served: servedOf(ps.slice(0, 4)),
        rejectedRosters: [
          ["a", "b", "c", "e"],
          ["a", "b", "d", "e"],
          ["a", "c", "d", "e"],
        ],
      })
    );
  }

  // ── F explicit flags omitted vs explicit off (same expected semantics) ──
  {
    const ps = ["a", "b", "c", "d", "e"].map((id, i) =>
      player(id, { skill: 3, games: 0, wait: 15 - i, priority: 15 - i })
    );
    list.push(
      makeScenario("crafted-flags-explicit-off", {
        pool: ps,
        served: servedOf(ps.slice(0, 4)),
        fresherFlags: FOUR_SEARCH_FLAGS_OFF,
        lessFlags: FOUR_SEARCH_FLAGS_OFF,
      })
    );
  }

  // ── L post-draft staleness guard (R1 off): draft staleness > served staleness ──
  {
    const a = player("a", { skill: 3, games: 0, wait: 20, priority: 20 });
    const b = player("b", { skill: 3, games: 0, wait: 12, priority: 12 });
    const c = player("c", { skill: 3, games: 0, wait: 10, priority: 10 });
    const d = player("d", { skill: 3, games: 0, wait: 8, priority: 8 });
    const e = player("e", { skill: 3, games: 0, wait: 6, priority: 6 });
    // Two different players' last games: a/b are last opponents (a vs b), while
    // c/d are last partners (c+d vs x2+y2). Reduced to each player's own last
    // roster, a/b overlap the candidate four by 2 and c/d by 2, so B2B is false
    // (≥3 required), but the c-d last-partner ban removes the only split that
    // would put last-opponents a and b together. Every legal split is stale.
    const ab = lastGame(["a", "x"], ["b", "y"]);
    const cd = lastGame(["c", "d"], ["x2", "y2"]);
    const lastOpponents: LastOpponents = new Map([...ab.lastOpponents, ...cd.lastOpponents]);
    const lastPartners: LastPartners = new Map([...ab.lastPartners, ...cd.lastPartners]);
    const served = { teamA: [a, d], teamB: [c, e], isMixedLevel: false };
    list.push(
      makeScenario("crafted-L-staleness-guard", {
        pool: [a, b, c, d, e],
        served,
        partnershipCounts: new Map<string, number>([[pairKey("a", "e"), 2]]),
        lastOpponents,
        lastPartners,
      })
    );
  }

  // ── Defensive null wait_minutes path (runtime malformed; typed number) ──
  {
    const a = player("a", { skill: 3, games: 0, wait: 15, priority: 15 });
    const others = ["b", "c", "d", "e", "f", "g"].map((id) =>
      playerWithNullWait(id, { skill: 3, games: 0 })
    );
    const [b, c, d, e, f, g] = others;
    list.push(
      makeScenario("crafted-null-wait-metrics", {
        pool: [a, b, c, d, e, f, g],
        served: servedOf([a, b, c, d]),
      })
    );
  }

  // ── F call without a diagnostics object ──
  {
    const ps = ["a", "b", "c", "d", "e"].map((id, i) =>
      player(id, { skill: 3, games: 0, wait: 15 - i, priority: 15 - i })
    );
    list.push(
      makeScenario("crafted-F-no-diagnostics", {
        pool: ps,
        served: servedOf(ps.slice(0, 4)),
        omitFresherDiagnostics: true,
      })
    );
  }

  return list;
}

export function buildFourSearchScenarios(): FourSearchScenario[] {
  const scenarios: FourSearchScenario[] = [];
  for (let seed = 1; seed <= 150; seed++) scenarios.push(buildSeeded(seed));
  scenarios.push(...buildCraftedScenarios());
  return scenarios;
}

function snapshot(proposal: MatchProposal | null): ProposalSnapshot {
  if (!proposal) return null;
  return {
    teamA: proposal.teamA.map((p) => p.player_id),
    teamB: proposal.teamB.map((p) => p.player_id),
    isMixedLevel: proposal.isMixedLevel,
  };
}

export function runFourSearchScenario(scenario: FourSearchScenario): FourSearchGoldenEntry {
  const base = {
    partnershipCounts: scenario.partnershipCounts,
    overlapMap: scenario.overlapMap,
    recentRosters: scenario.recentRosters,
    opponentCounts: scenario.opponentCounts,
    rejectedRosters: scenario.rejectedRosters,
    lastOpponents: scenario.lastOpponents,
    lastPartners: scenario.lastPartners,
  };

  const fresherArgs: Parameters<typeof findFresherFour>[2] = {
    ...base,
    ...(scenario.fresherFlags !== undefined ? { flags: scenario.fresherFlags } : {}),
    ...(scenario.waitSlackMinutes !== undefined
      ? { waitSlackMinutes: scenario.waitSlackMinutes }
      : {}),
  };
  let diagnostics: FresherFourDiagnostics | null = null;
  let fresher: MatchProposal | null;
  if (scenario.omitFresherDiagnostics) {
    fresher = findFresherFour(scenario.pool, scenario.served, fresherArgs);
  } else {
    diagnostics = { triplesEnumerated: 0, snakeDraftCalls: 0 };
    fresher = findFresherFour(scenario.pool, scenario.served, fresherArgs, diagnostics);
  }
  const lessRepeated = findLessRepeatedFour(scenario.pool, scenario.served, {
    ...base,
    ...(scenario.lessFlags !== undefined ? { flags: scenario.lessFlags } : {}),
  });
  const leastRematch = findLeastRematchFour(scenario.pool, scenario.served, base);

  return {
    name: scenario.name,
    findFresherFour: snapshot(fresher),
    findFresherFourDiagnostics: diagnostics ? { ...diagnostics } : null,
    findLessRepeatedFour: snapshot(lessRepeated),
    findLeastRematchFour: snapshot(leastRematch),
  };
}

export function buildFourSearchGoldenFixture(): FourSearchGoldenFixture {
  const scenarios = buildFourSearchScenarios().map(runFourSearchScenario);
  return {
    meta: {
      description:
        "Golden master for findFresherFour / findLessRepeatedFour / findLeastRematchFour, generated from the pre-refactor implementation (O2).",
      scenarioCount: scenarios.length,
    },
    scenarios,
  };
}
