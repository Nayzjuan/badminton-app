/**
 * Rotation freshness — draft-moment feasibility analysis (read-only).
 *
 * Supersedes the machine-local `.replay-cache/analyze-rotation-4.mjs` (Task 0 of
 * docs/archive/ROTATION_FRESHNESS_IMPLEMENTATION.md). For every engine draft in the
 * evidence window it reconstructs, from production history:
 *
 *   - whether a clean four (zero immediate-rematch pairs) was skill-legal,
 *   - the minimum rematch-pair count among skill-legal fours,
 *   - whether an escape hold was composable from a live court's players,
 *   - whether the next court to finish would have made a clean four possible.
 *
 * Reads the production project (`usxftpexoimletqmrggb`) with the service-role
 * key from `.env.local`. It is SELECT-only and prints no player or session
 * names — aggregate counts and per-group statistics only.
 *
 *   npx tsx scripts/analyze-rotation-feasibility.ts            # tightened model
 *   npx tsx scripts/analyze-rotation-feasibility.ts --legacy   # reproduce the original table
 *
 * The tightened model (default) adds three feasibility constraints the original
 * reconstruction omitted, so its numbers are an upper bound on what the engine
 * could actually serve:
 *
 *   1. Partnership caps — a candidate four must be seatable without
 *      `usedCapOverride`: a balanced split whose two teammate pairs are each
 *      under MAX_PARTNERSHIP_REPEATS and were not last-game partners, and no
 *      companion already at the cap with the anchor (the engine's universal
 *      pre-filter).
 *   2. Pull streaks — a held draft's pulled body must satisfy `isPullEligible`:
 *      its current consecutive-games streak (games separated by at most
 *      MATCH_REST_GAP_MINUTES) is below MAX_CONSECUTIVE_GAMES_FOR_PULL.
 *   3. Already-held players — a player reserved in a pending held draft at the
 *      draft moment is not in the waiting pool and cannot be pulled again.
 *
 * `--legacy` skips those three and reproduces the original analysis output
 * exactly (skill ±2 and last-game overlap only).
 */

import { createClient } from "@supabase/supabase-js";
import dotenv from "dotenv";
import path from "path";
import {
  CRITICAL_WAIT_MINUTES,
  GAME_PENALTY_MINUTES,
  HARD_CAP_GAMES_CEILING,
  HARD_CAP_SCORE_FLOOR,
  HARD_WAIT_CAP_MINUTES,
  MATCH_REST_GAP_MINUTES,
  MAX_CONSECUTIVE_GAMES_FOR_PULL,
  MAX_PARTNERSHIP_REPEATS,
  MIN_REST_MINUTES,
  RED_ZONE_SCORE_FLOOR,
  SKILL_VARIANCE_MAX,
} from "../src/lib/constants";

const LEGACY = process.argv.includes("--legacy");
const REPO = path.resolve(__dirname, "..");
dotenv.config({ path: path.join(REPO, ".env.local"), quiet: true });
const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
if (!url?.includes("usxftpexoimletqmrggb")) throw new Error("wrong host");
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!serviceKey) throw new Error("SUPABASE_SERVICE_ROLE_KEY missing from .env.local");
const db = createClient(url, serviceKey, { auth: { persistSession: false } });

async function main(): Promise<void> {
  /* eslint-disable @typescript-eslint/no-explicit-any */

  type SessionRow = {
    id: string;
    name: string;
    created_at: string;
    auto_publish: boolean | null;
  };
  type CourtRow = { id: string; session_id: string };
  type MatchRow = {
    id: string;
    session_id: string;
    status: string;
    created_method: string;
    modification_count: number;
    created_at: string;
    started_at: string | null;
    completed_at: string | null;
    is_held: boolean;
    is_published: boolean;
    pulled_player_ids: string[] | null;
    pulled_from_match_id: string | null;
    held_ready_at: string | null;
  };
  type MatchPlayerRow = { id: string; match_id: string; player_id: string; team: string };
  type QueueEntryRow = { id: string; session_id: string; player_id: string; created_at: string };
  type ProfileRow = { id: string; skill_level: string | null };

  async function all<T>(
    table: string,
    select: string,
    apply: (q: any) => any,
    pageSize = 1000
  ): Promise<T[]> {
    const out: T[] = [];
    for (let i = 0; ; i += pageSize) {
      const { data, error } = await apply(db.from(table).select(select))
        .order("id")
        .range(i, i + pageSize - 1);
      if (error) throw new Error(table + ": " + error.message);
      const rows = (data ?? []) as T[];
      out.push(...rows);
      if (rows.length < pageSize) return out;
    }
  }

  const chunk = <T>(a: T[], n = 100): T[][] =>
    Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));

  type TimedMatch = MatchRow & {
    r: MatchPlayerRow[];
    ids: string[];
    c: number;
    s: number;
    e: number;
  };

  type PoolPlayer = { id: string; w: number; n: number; k: number; pr: number };

  // ── Fetch ─────────────────────────────────────────────────────

  const sessions = await all<SessionRow>("sessions", "id,name,created_at,auto_publish", (q) =>
    q
      .eq("is_hidden", false)
      .gte("created_at", "2026-10-22T00:00:00+08:00")
      .lt("created_at", "2026-12-22T00:00:00+08:00")
  );
  const ids = sessions.map((s) => s.id);
  const courts = await all<CourtRow>("courts", "id,session_id", (q) => q.in("session_id", ids));
  // Every match is needed for the tightened checks (pending/cancelled held drafts
  // carry the already-held reservations and started_at for streaks); the legacy
  // analysis only ever looks at the completed, four-player subset.
  const allMatches = await all<MatchRow>(
    "matches",
    "id,session_id,status,created_method,modification_count,created_at,started_at,completed_at,is_held,is_published,pulled_player_ids,pulled_from_match_id,held_ready_at",
    (q) => q.in("session_id", ids)
  );
  const mp: MatchPlayerRow[] = [];
  for (const c of chunk(allMatches.map((m) => m.id))) {
    mp.push(
      ...(await all<MatchPlayerRow>("match_players", "id,match_id,player_id,team", (q) =>
        q.in("match_id", c)
      ))
    );
  }
  const qe = await all<QueueEntryRow>("queue_entries", "id,session_id,player_id,created_at", (q) =>
    q.in("session_id", ids)
  );
  const pids = [...new Set(mp.map((p) => p.player_id))];
  const prof: ProfileRow[] = [];
  for (const c of chunk(pids)) {
    prof.push(...(await all<ProfileRow>("profiles", "id,skill_level", (q) => q.in("id", c))));
  }
  const LV = [
    "beginner",
    "lower_intermediate",
    "intermediate",
    "upper_intermediate",
    "lower_advanced",
    "advanced",
  ];
  const sk = new Map(prof.map((p) => [p.id, LV.indexOf(p.skill_level ?? "") + 1]));
  const T = (x: string | null): number | null => (x ? new Date(x).getTime() / 60000 : null);

  const byMatch = new Map<string, MatchPlayerRow[]>();
  for (const row of mp) {
    const list = byMatch.get(row.match_id) ?? [];
    list.push(row);
    byMatch.set(row.match_id, list);
  }

  const ms: TimedMatch[] = allMatches
    .filter((m) => m.status === "completed")
    .map((m) => {
      const r = byMatch.get(m.id) ?? [];
      const c = T(m.created_at) ?? 0;
      const s = T(m.started_at) ?? c;
      const e = T(m.completed_at) ?? s;
      return { ...m, r, ids: r.map((p) => p.player_id), c, s, e };
    });
  const good = ms.filter((m) => m.ids.length === 4);
  const cut = T("2026-11-01T14:14:35+08:00") ?? 0;
  const pct = (n: number, d: number) => (d ? `${((100 * n) / d).toFixed(1)}% (${n}/${d})` : "n/a");
  const med = (a: number[], p = 0.5): number | null =>
    a.length
      ? +[...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * p))].toFixed(1)
      : null;

  // ── A. consecutive-game metrics by era / shape / method, and AFTER a held game
  // (unchanged from the original analysis)

  const A: Record<
    string,
    { n: number; opp: number; co1: number; co2: number; co3: number; partner: number }
  > = {};
  const add = (k: string, o: { opp: boolean; partner: boolean; co: number }) => {
    const b = (A[k] ??= { n: 0, opp: 0, co1: 0, co2: 0, co3: 0, partner: 0 });
    b.n++;
    for (const f of ["opp", "partner"] as const) if (o[f]) b[f]++;
    for (const i of [1, 2, 3]) if (o.co >= i) b[`co${i}` as "co1" | "co2" | "co3"]++;
  };
  const nc = (sid: string) => courts.filter((c) => c.session_id === sid).length;
  const exact = new Set<string>();
  for (const s of sessions) {
    const g = good.filter((m) => m.session_id === s.id).sort((a, b) => a.s - b.s);
    const era = (T(s.created_at) ?? 0) < cut ? "pre103" : "post103";
    const sh = nc(s.id) === 2 ? "2ct" : "4ct";
    const last = new Map<string, TimedMatch>();
    for (const m of g) {
      for (const p of m.r) {
        const pv = last.get(p.player_id);
        if (pv) {
          const mate = (x: TimedMatch, t: string) =>
            x.r.filter((q) => q.player_id !== p.player_id && q.team === t).map((q) => q.player_id);
          const pt = pv.r.find((q) => q.player_id === p.player_id)?.team ?? "";
          const po = pv.r.filter((q) => q.team !== pt).map((q) => q.player_id);
          const co = m.r.filter((q) => q.team !== p.team).map((q) => q.player_id);
          const o = {
            opp: co.some((x) => po.includes(x)),
            partner: mate(m, p.team).some((x) => mate(pv, pt).includes(x)),
            co: m.ids.filter((x) => x !== p.player_id && pv.ids.includes(x)).length,
          };
          if (o.co === 3) exact.add(m.id);
          add(`${era} ${sh}`, o);
          add(`${era} ${sh} ${m.created_method}`, o);
          add(`${sh} ${m.created_method}`, o);
          add(`method ${m.created_method}`, o);
          if (pv.created_method === "held") add("AFTER held game", o);
        }
      }
      for (const id of m.ids) last.set(id, m);
    }
  }
  console.log("== A. consecutive metrics (exact-same-four MATCHES:", exact.size, ")");
  for (const [k, b] of Object.entries(A).sort()) {
    console.log(
      k.padEnd(26),
      "n",
      String(b.n).padStart(4),
      "| opp",
      pct(b.opp, b.n),
      "| >=1co",
      pct(b.co1, b.n),
      "| >=2co",
      pct(b.co2, b.n),
      "| partner",
      pct(b.partner, b.n)
    );
  }

  // ── Pool building (shared by legacy and tightened checks) ─────

  const pairKey = (a: string, b: string) => (a < b ? `${a}:${b}` : `${b}:${a}`);

  /** Completed matches that had already been created before `t` (the draft moment). */
  function priorMatches(sessionMatches: TimedMatch[], t: number, self: TimedMatch): TimedMatch[] {
    return sessionMatches.filter((x) => x.c < t && x !== self);
  }

  /**
   * Partnership counts at `t`, derived from the same `past` set the original
   * analysis uses for last-game state (every four-player completed match created
   * before the draft). Only same-team pairs count toward the hard cap.
   */
  function partnershipCountsOf(past: TimedMatch[]): Map<string, number> {
    const counts = new Map<string, number>();
    for (const x of past) {
      for (const team of ["a", "b"]) {
        const teamIds = x.r.filter((q) => q.team === team).map((q) => q.player_id);
        if (teamIds.length === 2) {
          const k = pairKey(teamIds[0], teamIds[1]);
          counts.set(k, (counts.get(k) ?? 0) + 1);
        }
      }
    }
    return counts;
  }

  function partnerSetIn(m: TimedMatch | undefined, playerId: string): Set<string> {
    const out = new Set<string>();
    if (!m) return out;
    const mine = m.r.find((q) => q.player_id === playerId);
    if (!mine) return out;
    for (const q of m.r) {
      if (q.player_id !== playerId && q.team === mine.team) out.add(q.player_id);
    }
    return out;
  }

  /**
   * Whether the engine's `snakeDraft` could seat this four WITHOUT
   * `usedCapOverride`: at least one balanced split with both teammate pairs
   * under MAX_PARTNERSHIP_REPEATS and no pair that were last-game partners.
   * Mirrors splitsForFour / isBalancedSplit / selectSplit (the four explicit
   * passes all sit under `bothPairsUnderCap` once last-game partners are out).
   */
  function seatLegal(
    fourIds: string[],
    lastOf: Map<string, TimedMatch>,
    partnership: Map<string, number>
  ): boolean {
    const sorted = [...fourIds].sort((a, b) => (sk.get(b) ?? 0) - (sk.get(a) ?? 0));
    const splitDefs: Array<[number[], number[]]> = [
      [
        [0, 3],
        [1, 2],
      ],
      [
        [0, 2],
        [1, 3],
      ],
      [
        [0, 1],
        [2, 3],
      ],
    ];
    const teamIds = (idx: number[]) => [sorted[idx[0]], sorted[idx[1]]];
    const gapFor = (split: [number[], number[]]) => {
      const [a, b] = split.map(teamIds);
      return Math.abs(
        (sk.get(a[0]) ?? 0) + (sk.get(a[1]) ?? 0) - (sk.get(b[0]) ?? 0) - (sk.get(b[1]) ?? 0)
      );
    };
    const gaps = splitDefs.map(gapFor);
    const minGap = Math.min(...gaps);
    const topTwo = new Set([sorted[0], sorted[1]]);
    for (let i = 0; i < splitDefs.length; i++) {
      const gap = gaps[i];
      if (gap > minGap + SKILL_VARIANCE_MAX) continue;
      const teamA = teamIds(splitDefs[i][0]);
      const teamB = teamIds(splitDefs[i][1]);
      const twoHighestTogether =
        teamA.filter((id) => topTwo.has(id)).length === 2 ||
        teamB.filter((id) => topTwo.has(id)).length === 2;
      if (twoHighestTogether && gap > minGap) continue;
      const legalPair = (a: string, b: string): boolean => {
        // Hard last-game-partner ban (same side).
        if (partnerSetIn(lastOf.get(a), a).has(b) || partnerSetIn(lastOf.get(b), b).has(a))
          return false;
        // Partnership cap: both teammate pairs must be under the hard cap.
        return (partnership.get(pairKey(a, b)) ?? 0) < MAX_PARTNERSHIP_REPEATS;
      };
      if (legalPair(teamA[0], teamA[1]) && legalPair(teamB[0], teamB[1])) return true;
    }
    return false;
  }

  // ── B. feasibility at the moment each match was drafted ───────

  const rows: Record<string, any>[] = [];
  const isAuto = new Map(sessions.map((s) => [s.id, s.auto_publish]));
  const heldMatches = allMatches.filter(
    (m) => m.is_held || (m.pulled_player_ids && m.pulled_player_ids.length > 0)
  );

  /** Players reserved in a pending held draft at `t` (created at/before t, not yet started). */
  function heldNowAt(sessionId: string, t: number): { players: Set<string>; bodies: Set<string> } {
    const players = new Set<string>();
    const bodies = new Set<string>();
    for (const h of heldMatches) {
      if (h.session_id !== sessionId) continue;
      const from = T(h.created_at);
      if (from === null || from > t) continue;
      const started = T(h.started_at);
      const ended = T(h.completed_at);
      // A cancelled held draft never started; it stays a reservation only until
      // it is cancelled (completed_at is the cancel timestamp for that row).
      const to = started ?? ended ?? Infinity;
      if (t >= to) continue;
      for (const id of h.pulled_player_ids ?? []) {
        players.add(id);
        bodies.add(id);
      }
      // Three waiters are parked as 'drafted' — they are not in the waiting pool.
      for (const p of byMatch.get(h.id) ?? []) {
        if (!bodies.has(p.player_id) && !(h.pulled_player_ids ?? []).includes(p.player_id)) {
          players.add(p.player_id);
        }
      }
    }
    return { players, bodies };
  }

  for (const s of sessions) {
    const g = good.filter((m) => m.session_id === s.id);
    const arr = new Map(
      qe.filter((q) => q.session_id === s.id).map((q) => [q.player_id, T(q.created_at)])
    );
    for (const m of g) {
      if (m.c > m.s + 0.5) continue; // retroactive entry
      const t = m.c - 0.001;
      const past = priorMatches(g, t, m);
      const busy = new Set(past.filter((x) => x.e > t).flatMap((x) => x.ids));
      const live = past.filter((x) => x.s <= t && x.e > t);
      const lastOf = new Map<string, TimedMatch>();
      const played = new Map<string, number>();
      for (const x of [...past].sort((a, b) => a.c - b.c)) {
        for (const id of x.ids) {
          lastOf.set(id, x);
          played.set(id, (played.get(id) ?? 0) + 1);
        }
      }
      const heldNow = LEGACY
        ? { players: new Set<string>(), bodies: new Set<string>() }
        : heldNowAt(s.id, t);
      const future = new Set(g.filter((x) => x.c >= m.c).flatMap((x) => x.ids));
      const P: PoolPlayer[] = [...future]
        .filter((id) => !busy.has(id) && !heldNow.players.has(id) && (arr.get(id) ?? -1) <= t)
        .map((id) => {
          const l = lastOf.get(id);
          const w = t - (l ? l.e : (arr.get(id) ?? t));
          const n = played.get(id) ?? 0;
          return {
            id,
            w,
            n,
            k: sk.get(id) ?? 0,
            pr:
              w >= HARD_WAIT_CAP_MINUTES && n < HARD_CAP_GAMES_CEILING
                ? HARD_CAP_SCORE_FLOOR + (w - HARD_WAIT_CAP_MINUTES) * 10
                : w >= CRITICAL_WAIT_MINUTES
                  ? RED_ZONE_SCORE_FLOOR + w - GAME_PENALTY_MINUTES * n
                  : w - GAME_PENALTY_MINUTES * n,
          };
        });
      if (P.length < 4 || !m.ids.every((id) => P.some((p) => p.id === id))) {
        rows.push({ skip: 1 });
        continue;
      }
      const rested = P.filter((p) => p.n === 0 || p.w >= MIN_REST_MINUTES);
      const E = (rested.length >= 4 ? rested : P).sort((a, b) => b.pr - a.pr);
      const rem = (a: string, b: string) =>
        lastOf.get(a)?.ids.includes(b) || lastOf.get(b)?.ids.includes(a) ? 1 : 0;
      const pairs = (f: string[]) => {
        let n = 0;
        for (let i = 0; i < f.length; i++)
          for (let j = i + 1; j < f.length; j++) n += rem(f[i], f[j]);
        return n;
      };
      const okS = (f: string[]) => {
        const ks = f.map((x) => sk.get(x) ?? 0);
        return Math.max(...ks) - Math.min(...ks) <= SKILL_VARIANCE_MAX;
      };

      // Tightened constraints are attached only when not in legacy mode.
      const partnership = LEGACY ? new Map<string, number>() : partnershipCountsOf(past);
      const legalFour = (f: string[]): boolean => {
        if (!okS(f)) return false;
        if (LEGACY) return true;
        // The engine's universal pre-filter: no companion may already be at the
        // partnership cap with this four's anchor (f[0] — the pool's first
        // player, which changes after the next court's finishers join the pool).
        const fourAnchor = f[0];
        for (let i = 1; i < f.length; i++) {
          if ((partnership.get(pairKey(fourAnchor, f[i])) ?? 0) >= MAX_PARTNERSHIP_REPEATS) {
            return false;
          }
        }
        return seatLegal(f, lastOf, partnership);
      };

      const minFour = (pool: PoolPlayer[]): number => {
        let best = 99;
        const a = pool[0].id;
        const o = pool.slice(1).map((p) => p.id);
        for (let i = 0; i < o.length; i++) {
          for (let j = i + 1; j < o.length; j++) {
            for (let k = j + 1; k < o.length; k++) {
              const f = [a, o[i], o[j], o[k]];
              if (legalFour(f)) best = Math.min(best, pairs(f));
            }
          }
        }
        return best;
      };
      const best = minFour(E);
      const bestAll = minFour([E[0], ...P.filter((p) => p !== E[0])]);

      // Body eligibility for a hold under the tightened model: streak below the
      // pull cooldown and not already held by another pending held draft.
      const streakAt = (playerId: string): number => {
        const theirs = g
          .filter((x) => x.ids.includes(playerId) && x.s <= t)
          .sort((a, b) => b.s - a.s || b.c - a.c);
        if (theirs.length === 0) return 0;
        let streak = 1;
        for (let i = 1; i < theirs.length; i++) {
          const newer = theirs[i - 1];
          const older = theirs[i];
          if (newer.s === null || older.e === null) break;
          if (newer.s - older.e <= MATCH_REST_GAP_MINUTES) streak++;
          else break;
        }
        return streak;
      };
      const pullable = (id: string): boolean =>
        LEGACY || (streakAt(id) < MAX_CONSECUTIVE_GAMES_FOR_PULL && !heldNow.bodies.has(id));

      let hold = false;
      let holdRem: number | null = null;
      const o = E.slice(1, 8).map((p) => p.id);
      for (const L of live) {
        for (const b of L.ids) {
          if (!pullable(b)) continue;
          for (let i = 0; i < o.length; i++) {
            for (let j = i + 1; j < o.length; j++) {
              const f = [E[0].id, o[i], o[j], b];
              if (legalFour(f) && pairs(f) === 0) {
                hold = true;
                holdRem = Math.min(holdRem ?? 999, L.e - t);
              }
            }
          }
        }
      }

      // Wait until the next court ends: do its finishers make a clean four possible?
      let waitClean: boolean | null = null;
      let redFirst: boolean | null = null;
      let minAfter: number | null = null;
      if (live.length && best > 0 && best < 99) {
        const L = [...live].sort((a, b) => a.e - b.e)[0];
        const d = L.e - t;
        redFirst = E[0].w + d >= CRITICAL_WAIT_MINUTES;
        for (const id of L.ids) lastOf.set(id, L);
        const P2: PoolPlayer[] = [
          ...P.map((p) => ({ ...p, w: p.w + d })),
          ...L.ids
            .filter((id) => future.has(id) && !heldNow.players.has(id))
            .map((id) => ({ id, w: 0, n: played.get(id) ?? 1, k: sk.get(id) ?? 0, pr: 0 })),
        ].map((p) => ({
          ...p,
          pr:
            p.w >= HARD_WAIT_CAP_MINUTES && p.n < HARD_CAP_GAMES_CEILING
              ? HARD_CAP_SCORE_FLOOR + (p.w - HARD_WAIT_CAP_MINUTES) * 10
              : p.w >= CRITICAL_WAIT_MINUTES
                ? RED_ZONE_SCORE_FLOOR + p.w - GAME_PENALTY_MINUTES * p.n
                : p.w - GAME_PENALTY_MINUTES * p.n,
        }));
        const r2 = P2.filter((p) => p.n === 0 || p.w >= MIN_REST_MINUTES);
        minAfter = minFour((r2.length >= 4 ? r2 : P2).sort((a, b) => b.pr - a.pr));
        waitClean = minAfter === 0;
      }
      const lead = m.s - m.c;
      const lastGroups = new Set(E.map((p) => lastOf.get(p.id)?.id ?? "new" + p.id)).size;
      rows.push({
        mid: m.id,
        busyAll: live.length >= nc(s.id),
        after3: E.length - 3,
        ap: isAuto.get(s.id),
        aw0: E[0].w,
        waitClean,
        redFirst,
        minAfter,
        lead,
        sh: nc(s.id) === 2 ? "2ct" : "4ct",
        era: (T(s.created_at) ?? 0) < cut ? "pre" : "post",
        meth: m.created_method,
        clean: m.modification_count === 0,
        pool: P.length,
        elig: E.length,
        waived: rested.length < 4,
        best,
        bestAll,
        act: pairs(m.ids),
        hold,
        holdRem,
        red: E[0].w >= CRITICAL_WAIT_MINUTES,
        anyRed: E.some((p) => p.w >= CRITICAL_WAIT_MINUTES),
        aw: E[0].w,
        live: live.length,
        firstEnd: live.length ? Math.min(...live.map((x) => x.e - t)) : null,
        lastGroups,
      });
    }
  }

  console.log(
    `\n== model: ${LEGACY ? "LEGACY (skill + last-game overlap only)" : "TIGHTENED (+ partnership caps, pull streaks, already-held players)"}`
  );
  console.log("\n== B. skipped (retro/backfilled/unmodelled):", rows.filter((r) => r.skip).length);
  const show = (label: string, R: Record<string, any>[]) => {
    if (!R.length) return;
    const bl = R.filter((r) => r.best > 0 && r.best < 99);
    console.log(`\n-- ${label}: ${R.length} drafts`);
    console.log(
      " pool p50",
      med(R.map((r) => r.pool)),
      "eligible p50",
      med(R.map((r) => r.elig)),
      "| pool<=4:",
      pct(R.filter((r) => r.pool <= 4).length, R.length),
      "| rest waived:",
      pct(R.filter((r) => r.waived).length, R.length)
    );
    console.log(
      " anchor Red Zone at draft:",
      pct(R.filter((r) => r.red).length, R.length),
      "| anyRed but anchor not:",
      R.filter((r) => r.anyRed && !r.red).length
    );
    console.log(
      " clean four existed:",
      pct(R.filter((r) => r.best === 0).length, R.length),
      "| no skill-legal four:",
      R.filter((r) => r.best === 99).length
    );
    console.log(
      " served four had rematch pair:",
      pct(R.filter((r) => r.act > 0).length, R.length),
      "of which clean was available:",
      R.filter((r) => r.act > 0 && r.best === 0).length
    );
    console.log(
      " served MORE rematch pairs than the minimum:",
      pct(R.filter((r) => r.best < 99 && r.act > r.best).length, R.length),
      "| avg served",
      (R.reduce((s, r) => s + r.act, 0) / R.length).toFixed(2),
      "avg minimum",
      (
        R.filter((r) => r.best < 99).reduce((s, r) => s + r.best, 0) /
        R.filter((r) => r.best < 99).length
      ).toFixed(2)
    );
    console.log(
      " BLOCKED (min>0):",
      bl.length,
      "| dist of min:",
      JSON.stringify(
        bl.reduce((o: Record<string, number>, r) => ((o[r.best] = (o[r.best] ?? 0) + 1), o), {})
      )
    );
    console.log(
      "   escape hold composable:",
      pct(bl.filter((r) => r.hold).length, bl.length),
      "| body remaining p50/p90:",
      med(bl.filter((r) => r.hold).map((r) => r.holdRem)),
      med(
        bl.filter((r) => r.hold).map((r) => r.holdRem),
        0.9
      )
    );
    console.log(
      "   clean if rest ignored:",
      pct(bl.filter((r) => r.bestAll === 0).length, bl.length),
      "| anchor already Red:",
      pct(bl.filter((r) => r.red).length, bl.length),
      "| a court live:",
      pct(bl.filter((r) => r.live > 0).length, bl.length),
      "| next court end p50/p90:",
      med(bl.filter((r) => r.live).map((r) => r.firstEnd)),
      med(
        bl.filter((r) => r.live).map((r) => r.firstEnd),
        0.9
      )
    );
    const w = bl.filter((r) => r.waitClean !== null);
    console.log(
      "   after next court ends -> clean four:",
      pct(w.filter((r) => r.waitClean).length, w.length),
      "| anchor Red Zone by then:",
      pct(w.filter((r) => r.redFirst).length, w.length),
      "| neither hold nor wait helps:",
      pct(w.filter((r) => !r.waitClean && !r.hold).length, w.length),
      "| draft->court lead p50 (all):",
      med(R.map((r) => r.lead))
    );
    console.log(
      "   pool<=4 (soft gate relevant):",
      pct(bl.filter((r) => r.pool <= 4).length, bl.length)
    );
  };
  const R = rows.filter((r) => !r.skip);
  for (const sh of ["2ct", "4ct"]) {
    show(
      `${sh} all`,
      R.filter((r) => r.sh === sh)
    );
    show(
      `${sh} post103 auto`,
      R.filter((r) => r.sh === sh && r.era === "post" && r.meth === "auto")
    );
    show(
      `${sh} post103 auto unmodified`,
      R.filter((r) => r.sh === sh && r.era === "post" && r.meth === "auto" && r.clean)
    );
    show(
      `${sh} post103 manual`,
      R.filter((r) => r.sh === sh && r.era === "post" && r.meth === "manual")
    );
  }
  console.log(
    "\nauto_publish sessions:",
    sessions.filter((s) => s.auto_publish).length,
    "/",
    sessions.length
  );

  console.log("\n== C. deferral / escape-hold reach");
  for (const sh of ["2ct", "4ct"]) {
    const A2 = R.filter((r) => r.sh === sh && r.era === "post" && r.meth === "auto");
    const b = A2.filter((r) => r.best > 0 && r.best < 99);
    const d = b.filter((r) => r.busyAll && !r.red);
    const h = d.filter((r) => r.hold);
    console.log(
      sh,
      "drafts",
      A2.length,
      "blocked",
      b.length,
      "| all courts busy",
      b.filter((r) => r.busyAll).length,
      "| deferrable (busy, not Red)",
      d.length,
      "of which next end gives clean",
      d.filter((r) => r.waitClean).length,
      "and Red by then",
      d.filter((r) => r.redFirst).length,
      "| hold composable",
      h.length,
      "anchor<17",
      h.filter((r) => r.aw0 < 17).length,
      "anchor 17-20",
      h.filter((r) => r.aw0 >= 17).length,
      "with >=4 left after",
      h.filter((r) => r.after3 >= 4).length,
      "| hold or wait",
      d.filter((r) => r.hold || r.waitClean).length,
      "| auto-publish drafts",
      A2.filter((r) => r.ap).length,
      "blocked",
      b.filter((r) => r.ap).length
    );
  }

  // ── D. publish timing (unchanged) ─────────────────────────────

  const ev: any[] = [];
  for (const c of chunk(ms.map((m) => m.id))) {
    ev.push(...(await all<any>("match_events", "*", (q) => q.in("match_id", c))));
  }
  const kinds: Record<string, number> = {};
  for (const e of ev) {
    const k = e.event_type + "/" + (e.reason ?? "");
    kinds[k] = (kinds[k] ?? 0) + 1;
  }
  console.log("== D events", JSON.stringify(kinds));
  const pub = new Map<string, number>();
  for (const e of ev) {
    if (/publish/.test(e.event_type))
      pub.set(e.match_id, Math.min(pub.get(e.match_id) ?? 1e12, T(e.created_at) ?? 0));
  }
  for (const sh of ["2ct", "4ct"]) {
    const b = R.filter(
      (r) =>
        r.sh === sh && r.era === "post" && r.meth === "auto" && !r.ap && r.best > 0 && r.best < 99
    );
    const k = b.filter((r) => pub.has(r.mid));
    const c = (r: Record<string, any>) =>
      T(allMatches.find((m) => m.id === r.mid)?.created_at ?? null) ?? 0;
    const late = k.filter((r) => r.firstEnd !== null && (pub.get(r.mid) ?? 0) > c(r) + r.firstEnd);
    console.log(
      sh,
      "draft-mode blocked",
      b.length,
      "publish time known",
      k.length,
      "publish lag p50/p90",
      med(k.map((r) => (pub.get(r.mid) ?? 0) - c(r))),
      med(
        k.map((r) => (pub.get(r.mid) ?? 0) - c(r)),
        0.9
      ),
      "| still unpublished at next court end",
      late.length,
      "and clean then",
      late.filter((r) => r.waitClean).length
    );
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
