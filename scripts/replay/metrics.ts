// ============================================================
// Replay harness — session quality metrics
// ============================================================
//
// Scores a match list, real or replayed, on the things players actually
// complain about. The headline is CONSECUTIVE opponent repeats: per the
// organizer, complaints arrive when someone faces the same person in
// back-to-back games, not when they face them twice across a whole evening.
// Total repeat counts alone hide that entirely — two meetings 90 minutes apart
// and two meetings in a row score the same. So they are measured separately.
//
// Every metric is computed from (teamA, teamB, startMin) alone, so the real
// session and the replay are scored by identical code.

import { pairKey } from "../../src/lib/matchmaking-core";
import {
  MAX_OPPONENT_REPEATS,
  MAX_PARTNERSHIP_REPEATS,
  MAX_SHARED_GAMES,
} from "../../src/lib/constants";
import type { PlayedMatch } from "./types";

export type SessionMetrics = {
  matches: number;
  players: number;

  /** Back-to-back games (per player) that shared ≥1 opponent. */
  consecutiveOpponentRepeats: number;
  /** …as a share of all back-to-back game pairs. The headline number. */
  consecutiveOpponentRate: number;
  /** Back-to-back games that shared the same partner. */
  consecutivePartnerRepeats: number;
  consecutivePartnerRate: number;
  /**
   * Immediate-rematch pairs served, counted per PAIR per match: each of the
   * six pairs in a four is one if either member shared the other's immediately
   * previous match (partner or opponent). Unlike consecutiveOpponentRepeats
   * this is not split-aware and is not a per-player count — it is the count
   * the least-repeated fallback ranks a four by. A match with one returning
   * pair contributes 1; a match where two returning pairs appear contributes 2.
   */
  rematchPairsServed: number;
  /** Matches containing at least one immediate-rematch pair. */
  rematchMatches: number;
  /**
   * Court-minutes with no match running across the session window [0, horizon]:
   * `courtCount × horizon − match-minutes`. Needs a fixture context (court count
   * + horizon); 0 when the caller did not supply one. Includes pre-first-serve
   * idle time — constant for a given fixture, so before/after deltas are still
   * the change in idle caused by the engine.
   */
  courtIdleMinutes: number;
  /** Back-to-back games sharing all 3 other players — an identical foursome. */
  consecutiveThreeOfFour: number;
  /** Back-to-back games carrying ≥2 of the other 3 players — the owner's complaint. */
  consecutiveNearIdentical: number;
  /** Back-to-back games sharing at least one co-player, either side. */
  consecutiveCoPlayerRepeats: number;
  /** Denominator for all three rates above. */
  consecutivePairs: number;

  /** Distinct opponents faced ÷ opponent encounters. 1.0 = never faced twice. */
  opponentVariety: number;
  /** Distinct partners ÷ partner encounters. */
  partnerVariety: number;
  /** Opponent pairs that met more than MAX_OPPONENT_REPEATS times. */
  opponentPairsOverCap: number;
  /** Partnerships formed more than MAX_PARTNERSHIP_REPEATS times. */
  partnershipsOverCap: number;
  maxOpponentRepeats: number;
  maxPartnershipRepeats: number;
  /** Pairs whose partner+opponent meetings exceed MAX_SHARED_GAMES. */
  pairsOverSharedCap: number;
  /** Highest partner+opponent meeting count of any pair. */
  maxSharedGames: number;

  /**
   * Minutes from one game's START to the next one's, across all players — cycle
   * time, NOT queue wait. The wait a player feels is this minus a game length.
   */
  avgCycleMin: number;
  maxCycleMin: number;
  p90CycleMin: number;

  gamesMin: number;
  gamesMax: number;
  gamesAvg: number;
  /** Players who never got on court. */
  satOut: number;

  /** The worst-served players, for the report's detail lines. */
  worstConsecutive: { playerId: string; repeats: number; games: number }[];
};

type PlayerTimeline = {
  playerId: string;
  /** Chronological: one entry per game played. */
  games: { startMin: number; partner: string; opponents: string[] }[];
};

function buildTimelines(matches: PlayedMatch[]): Map<string, PlayerTimeline> {
  const timelines = new Map<string, PlayerTimeline>();
  const ordered = [...matches].sort((a, b) => a.startMin - b.startMin || a.seq - b.seq);

  for (const m of ordered) {
    const sides: [string[], string[]][] = [
      [m.teamA, m.teamB],
      [m.teamB, m.teamA],
    ];
    for (const [own, other] of sides) {
      for (const pid of own) {
        const partner = own.find((p) => p !== pid);
        // A malformed side (a duplicate id, or a solo player) has no partner —
        // record the game so wait/volume metrics stay accurate, but leave the
        // partner slot empty rather than inventing a pairing.
        let tl = timelines.get(pid);
        if (!tl) {
          tl = { playerId: pid, games: [] };
          timelines.set(pid, tl);
        }
        tl.games.push({ startMin: m.startMin, partner: partner ?? "", opponents: [...other] });
      }
    }
  }
  return timelines;
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

/** Fixture facts court-idle needs; omit when only the match list is available. */
export type MetricsCourtContext = {
  courtCount: number;
  horizonMin: number;
};

/**
 * Count immediate-rematch PAIRS served across the match list.
 *
 * Reconstructed from the match list alone, so the real session and the replay
 * are scored by identical code: for each match in start order, each of the six
 * pairs is a rematch when either member shared the other's previous match
 * (same or opposite side). First games contribute nothing. This mirrors
 * `isImmediateRematchPair` / `countImmediateRematchPairs` — both sides count.
 */
function countRematchPairs(matches: PlayedMatch[]): { pairs: number; matches: number } {
  const ordered = [...matches].sort((a, b) => a.startMin - b.startMin || a.seq - b.seq);
  const lastRoster = new Map<string, Set<string>>();
  let pairs = 0;
  let matchesWithRematch = 0;
  for (const m of ordered) {
    const ids = [...m.teamA, ...m.teamB];
    let n = 0;
    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) {
        if (lastRoster.get(ids[i])?.has(ids[j]) || lastRoster.get(ids[j])?.has(ids[i])) n++;
      }
    }
    if (n > 0) {
      pairs += n;
      matchesWithRematch++;
    }
    const roster = new Set(ids);
    for (const id of ids) lastRoster.set(id, roster);
  }
  return { pairs, matches: matchesWithRematch };
}

/**
 * Court-minutes with no match running in [0, horizon]. Match intervals are
 * clipped to the window: a match that starts before the horizon but ends after
 * it only holds its court for the part inside the window.
 */
function countCourtIdleMinutes(matches: PlayedMatch[], context: MetricsCourtContext): number {
  if (context.courtCount <= 0 || context.horizonMin <= 0) return 0;
  const horizon = context.horizonMin;
  let busy = 0;
  for (const m of matches) {
    const start = Math.max(0, Math.min(horizon, m.startMin));
    const end = Math.max(0, Math.min(horizon, m.endMin));
    if (end > start) busy += end - start;
  }
  return Math.max(0, context.courtCount * horizon - busy);
}

export function computeMetrics(
  matches: PlayedMatch[],
  rosterSize: number,
  courtContext?: MetricsCourtContext
): SessionMetrics {
  const timelines = buildTimelines(matches);
  const rematchServed = countRematchPairs(matches);

  let consecutiveOpponentRepeats = 0;
  let consecutivePartnerRepeats = 0;
  let consecutiveThreeOfFour = 0;
  let consecutiveNearIdentical = 0;
  let consecutiveCoPlayerRepeats = 0;
  let consecutivePairs = 0;

  const cycles: number[] = [];
  const worst: { playerId: string; repeats: number; games: number }[] = [];

  for (const tl of timelines.values()) {
    let playerRepeats = 0;
    for (let i = 1; i < tl.games.length; i++) {
      const prev = tl.games[i - 1];
      const cur = tl.games[i];
      consecutivePairs++;

      const prevOpponents = new Set(prev.opponents);
      const sharedOpponents = cur.opponents.filter((o) => prevOpponents.has(o));
      if (sharedOpponents.length > 0) {
        consecutiveOpponentRepeats++;
        playerRepeats++;
      }
      if (cur.partner !== "" && cur.partner === prev.partner) consecutivePartnerRepeats++;

      // Same three co-players two games running = the foursome barely moved.
      const prevCo = new Set([...prev.opponents, prev.partner].filter(Boolean));
      const curCo = [...cur.opponents, cur.partner].filter(Boolean);
      const sharedCo = curCo.filter((p) => prevCo.has(p)).length;
      if (sharedCo >= 3) consecutiveThreeOfFour++;
      if (sharedCo >= 2) consecutiveNearIdentical++;
      if (sharedCo >= 1) consecutiveCoPlayerRepeats++;

      cycles.push(cur.startMin - prev.startMin);
    }
    if (playerRepeats > 0) {
      worst.push({ playerId: tl.playerId, repeats: playerRepeats, games: tl.games.length });
    }
  }

  // ── Session-wide pair counts ────────────────────────────────
  const opponentCounts = new Map<string, number>();
  const partnershipCounts = new Map<string, number>();
  for (const m of matches) {
    for (const team of [m.teamA, m.teamB]) {
      for (let i = 0; i < team.length; i++) {
        for (let j = i + 1; j < team.length; j++) {
          const k = pairKey(team[i], team[j]);
          partnershipCounts.set(k, (partnershipCounts.get(k) ?? 0) + 1);
        }
      }
    }
    for (const a of m.teamA) {
      for (const b of m.teamB) {
        const k = pairKey(a, b);
        opponentCounts.set(k, (opponentCounts.get(k) ?? 0) + 1);
      }
    }
  }

  const opponentEncounters = [...opponentCounts.values()].reduce((s, n) => s + n, 0);
  const partnerEncounters = [...partnershipCounts.values()].reduce((s, n) => s + n, 0);

  const gameCounts = [...timelines.values()].map((t) => t.games.length);
  const satOut = Math.max(0, rosterSize - timelines.size);
  // Players who never played count as 0 games, or the spread reads too flat.
  const allGameCounts = [...gameCounts, ...Array<number>(satOut).fill(0)];

  const sortedCycles = [...cycles].sort((a, b) => a - b);

  const sharedCounts = new Map<string, number>();
  for (const [k, n] of partnershipCounts) sharedCounts.set(k, (sharedCounts.get(k) ?? 0) + n);
  for (const [k, n] of opponentCounts) sharedCounts.set(k, (sharedCounts.get(k) ?? 0) + n);

  return {
    matches: matches.length,
    players: rosterSize,

    consecutiveOpponentRepeats,
    consecutiveOpponentRate:
      consecutivePairs > 0 ? consecutiveOpponentRepeats / consecutivePairs : 0,
    consecutivePartnerRepeats,
    consecutivePartnerRate: consecutivePairs > 0 ? consecutivePartnerRepeats / consecutivePairs : 0,
    consecutiveThreeOfFour,
    consecutiveNearIdentical,
    consecutiveCoPlayerRepeats,
    consecutivePairs,

    rematchPairsServed: rematchServed.pairs,
    rematchMatches: rematchServed.matches,
    courtIdleMinutes: courtContext ? countCourtIdleMinutes(matches, courtContext) : 0,

    opponentVariety: opponentEncounters > 0 ? opponentCounts.size / opponentEncounters : 0,
    partnerVariety: partnerEncounters > 0 ? partnershipCounts.size / partnerEncounters : 0,
    opponentPairsOverCap: [...opponentCounts.values()].filter((n) => n > MAX_OPPONENT_REPEATS)
      .length,
    partnershipsOverCap: [...partnershipCounts.values()].filter((n) => n > MAX_PARTNERSHIP_REPEATS)
      .length,
    maxOpponentRepeats: opponentCounts.size > 0 ? Math.max(...opponentCounts.values()) : 0,
    maxPartnershipRepeats: partnershipCounts.size > 0 ? Math.max(...partnershipCounts.values()) : 0,
    pairsOverSharedCap: [...sharedCounts.values()].filter((n) => n > MAX_SHARED_GAMES).length,
    maxSharedGames: sharedCounts.size > 0 ? Math.max(...sharedCounts.values()) : 0,

    avgCycleMin: cycles.length > 0 ? cycles.reduce((s, n) => s + n, 0) / cycles.length : 0,
    maxCycleMin: cycles.length > 0 ? Math.max(...cycles) : 0,
    p90CycleMin: percentile(sortedCycles, 90),

    gamesMin: allGameCounts.length > 0 ? Math.min(...allGameCounts) : 0,
    gamesMax: allGameCounts.length > 0 ? Math.max(...allGameCounts) : 0,
    gamesAvg:
      allGameCounts.length > 0
        ? allGameCounts.reduce((s, n) => s + n, 0) / allGameCounts.length
        : 0,
    satOut,

    worstConsecutive: worst.sort((a, b) => b.repeats - a.repeats).slice(0, 5),
  };
}

function meanOf(values: number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((s, n) => s + n, 0) / values.length;
}

/** Mean of every numeric metric. `worstConsecutive` is taken from the first run. */
export function meanMetrics(all: SessionMetrics[]): SessionMetrics {
  if (all.length === 0) {
    return computeMetrics([], 0);
  }
  const pick = (fn: (m: SessionMetrics) => number) => meanOf(all.map(fn));
  return {
    matches: pick((m) => m.matches),
    players: pick((m) => m.players),
    consecutiveOpponentRepeats: pick((m) => m.consecutiveOpponentRepeats),
    consecutiveOpponentRate: pick((m) => m.consecutiveOpponentRate),
    consecutivePartnerRepeats: pick((m) => m.consecutivePartnerRepeats),
    consecutivePartnerRate: pick((m) => m.consecutivePartnerRate),
    consecutiveThreeOfFour: pick((m) => m.consecutiveThreeOfFour),
    consecutiveNearIdentical: pick((m) => m.consecutiveNearIdentical),
    consecutiveCoPlayerRepeats: pick((m) => m.consecutiveCoPlayerRepeats),
    consecutivePairs: pick((m) => m.consecutivePairs),
    rematchPairsServed: pick((m) => m.rematchPairsServed),
    rematchMatches: pick((m) => m.rematchMatches),
    courtIdleMinutes: pick((m) => m.courtIdleMinutes),
    opponentVariety: pick((m) => m.opponentVariety),
    partnerVariety: pick((m) => m.partnerVariety),
    opponentPairsOverCap: pick((m) => m.opponentPairsOverCap),
    partnershipsOverCap: pick((m) => m.partnershipsOverCap),
    maxOpponentRepeats: pick((m) => m.maxOpponentRepeats),
    maxPartnershipRepeats: pick((m) => m.maxPartnershipRepeats),
    pairsOverSharedCap: pick((m) => m.pairsOverSharedCap),
    maxSharedGames: pick((m) => m.maxSharedGames),
    avgCycleMin: pick((m) => m.avgCycleMin),
    maxCycleMin: pick((m) => m.maxCycleMin),
    p90CycleMin: pick((m) => m.p90CycleMin),
    gamesMin: pick((m) => m.gamesMin),
    gamesMax: pick((m) => m.gamesMax),
    gamesAvg: pick((m) => m.gamesAvg),
    satOut: pick((m) => m.satOut),
    worstConsecutive: all[0].worstConsecutive,
  };
}
