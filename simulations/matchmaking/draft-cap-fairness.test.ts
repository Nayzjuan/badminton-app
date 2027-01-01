/* eslint-disable @typescript-eslint/no-explicit-any */
// ============================================================
// Matchmaking fairness — opt-in real-DB session simulations
// ============================================================
// See README.md. Drives the real server actions against local Supabase over a
// timestamp-warped 240-minute session, in production-shaped configurations.
// ============================================================
import { describe, it, expect, afterAll } from "vitest";
import { Faker, en } from "@faker-js/faker";
import { Client } from "pg";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { makeProfile, makeSession, makeCourt } from "../../tests/integration/factories";
import { serviceClient, truncateTracked } from "../../tests/integration/helpers/truncate";
import { mockAuthAs, clearMockAuth } from "../../tests/integration/helpers/mock-auth";
import { flushAfterCallbacks } from "../../tests/integration/helpers/after-queue";
import { runEngineForSession, callNextMatch } from "@/app/actions/matchmaking";
import { endMatchAction } from "@/app/actions/match-lifecycle";
import { publishAllDraftMatchesAction } from "@/app/actions/match-drafts";
import { toggleAutoMatchmaking, toggleAutoPublish } from "@/app/actions/sessions";
import { computeMetrics } from "../../scripts/replay/metrics";
import type { PlayedMatch } from "../../scripts/replay/types";

type ScriptSkill =
  | "beginner"
  | "lower_intermediate"
  | "intermediate"
  | "upper_intermediate"
  | "lower_advanced"
  | "advanced";
const SKILLS: ScriptSkill[] = [
  "beginner",
  "lower_intermediate",
  "intermediate",
  "upper_intermediate",
  "lower_advanced",
  "advanced",
];
const SKILL_INT: Record<ScriptSkill, number> = {
  beginner: 1,
  lower_intermediate: 2,
  intermediate: 3,
  upper_intermediate: 4,
  lower_advanced: 5,
  advanced: 6,
};

const MAX_PLAYERS = 38;
const HORIZON = 240;

interface SimConfig {
  id: string;
  label: string;
  players: number;
  courts: number;
  seeds: number[];
  autoPublish: boolean;
  publishDelayMin: [number, number];
  rematchDefer: boolean;
  /** Counts per skill level 1..6; must sum to players. */
  skillCounts: number[];
  arrivalFirst: number;
  arrivalSpanMin: number;
  durationMin: [number, number];
}

const DRAFT_DELAY: [number, number] = [0.4, 2.8];

const CONFIGS: SimConfig[] = [
  {
    id: "draft-2c-18p",
    label: "Draft mode · 2 courts · 18 players · production-shaped",
    players: 18,
    courts: 2,
    seeds: [1101, 1102, 1103, 1104, 1105],
    autoPublish: false,
    publishDelayMin: DRAFT_DELAY,
    rematchDefer: true,
    skillCounts: [1, 3, 5, 5, 3, 1],
    arrivalFirst: 9,
    arrivalSpanMin: 35,
    durationMin: [12, 20],
  },
  {
    id: "draft-2c-18p-flagoff",
    label: "Control: same as draft-2c-18p but MATCHMAKING_REMATCH_DEFER=off",
    players: 18,
    courts: 2,
    seeds: [1101, 1102, 1103],
    autoPublish: false,
    publishDelayMin: DRAFT_DELAY,
    rematchDefer: false,
    skillCounts: [1, 3, 5, 5, 3, 1],
    arrivalFirst: 9,
    arrivalSpanMin: 35,
    durationMin: [12, 20],
  },
  {
    id: "draft-4c-35p",
    label: "Draft mode · 4 courts · 35 players · production-shaped",
    players: 35,
    courts: 4,
    seeds: [1201, 1202, 1203, 1204, 1205],
    autoPublish: false,
    publishDelayMin: DRAFT_DELAY,
    rematchDefer: true,
    skillCounts: [2, 6, 10, 9, 5, 3],
    arrivalFirst: 18,
    arrivalSpanMin: 50,
    durationMin: [12, 20],
  },
  {
    id: "draft-4c-38p",
    label: "Draft mode · 4 courts · 38 players",
    players: 38,
    courts: 4,
    seeds: [1301, 1302, 1303, 1304, 1305],
    autoPublish: false,
    publishDelayMin: DRAFT_DELAY,
    rematchDefer: true,
    skillCounts: [2, 6, 11, 10, 6, 3],
    arrivalFirst: 19,
    arrivalSpanMin: 60,
    durationMin: [12, 20],
  },
  {
    id: "draft-4c-38p-flagoff",
    label: "Control: same as draft-4c-38p but MATCHMAKING_REMATCH_DEFER=off",
    players: 38,
    courts: 4,
    seeds: [1301, 1302, 1303],
    autoPublish: false,
    publishDelayMin: DRAFT_DELAY,
    rematchDefer: false,
    skillCounts: [2, 6, 11, 10, 6, 3],
    arrivalFirst: 19,
    arrivalSpanMin: 60,
    durationMin: [12, 20],
  },
  {
    id: "autopub-2c-18p",
    label: "Control: auto-publish · 2 courts · 18 players",
    players: 18,
    courts: 2,
    seeds: [1101, 1102, 1103],
    autoPublish: true,
    publishDelayMin: DRAFT_DELAY,
    rematchDefer: true,
    skillCounts: [1, 3, 5, 5, 3, 1],
    arrivalFirst: 9,
    arrivalSpanMin: 35,
    durationMin: [12, 20],
  },
  {
    id: "autopub-4c-38p",
    label: "Control: auto-publish · 4 courts · 38 players",
    players: 38,
    courts: 4,
    seeds: [1401, 1402],
    autoPublish: true,
    publishDelayMin: DRAFT_DELAY,
    rematchDefer: true,
    skillCounts: [2, 6, 11, 10, 6, 3],
    arrivalFirst: 19,
    arrivalSpanMin: 60,
    durationMin: [12, 20],
  },
];

function mulberry32(seed: number) {
  return () => {
    let t = (seed += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffledSkills(cfg: SimConfig, seed: number): ScriptSkill[] {
  const out: ScriptSkill[] = [];
  cfg.skillCounts.forEach((n, i) => {
    for (let k = 0; k < n; k++) out.push(SKILLS[i]!);
  });
  const rnd = mulberry32(seed * 131 + 17);
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

function arrivalTimes(cfg: SimConfig, seed: number): number[] {
  const rnd = mulberry32(seed * 17 + 3);
  const out: number[] = [];
  for (let i = 0; i < cfg.players; i++) {
    out.push(i < cfg.arrivalFirst ? 0 : 3 + rnd() * cfg.arrivalSpanMin);
  }
  return out.map((m) => Math.round(m * 10) / 10);
}

let organizer: { id: string };
let profiles: { id: string; displayName: string; email: string }[] = [];
const db = serviceClient();
const results: any[] = [];
let pg: Client;

const ORIGINAL_ENV: Record<string, string | undefined> = {};
const ENV_KEYS = [
  "MATCHMAKING_REMATCH_DEFER",
  "MATCHMAKING_DRAFT_TOTAL_CAP",
  "MATCHMAKING_FRESHNESS_REFRESH",
  "MATCHMAKING_NO_IMMEDIATE_REMATCH",
  "MATCHMAKING_SHARED_GAMES_PREFERENCE",
  "MATCHMAKING_LEAST_REMATCH_FALLBACK",
];

async function shiftClock(sessionId: string, minutes: number) {
  if (minutes <= 0) return;
  const secs = minutes * 60;
  for (const q of [
    `UPDATE queue_entries SET joined_at = joined_at - make_interval(secs => $1), created_at = created_at - make_interval(secs => $1), paused_at = paused_at - make_interval(secs => $1) WHERE session_id = $2`,
    `UPDATE matches SET created_at = created_at - make_interval(secs => $1), started_at = started_at - make_interval(secs => $1), completed_at = completed_at - make_interval(secs => $1), held_ready_at = held_ready_at - make_interval(secs => $1) WHERE session_id = $2`,
    `UPDATE engine_events SET created_at = created_at - make_interval(secs => $1) WHERE session_id = $2`,
    `UPDATE courts SET created_at = created_at - make_interval(secs => $1) WHERE session_id = $2`,
    `UPDATE sessions SET created_at = created_at - make_interval(secs => $1) WHERE id = $2`,
  ]) {
    await pg.query(q, [secs, sessionId]);
  }
}

async function runScenario(cfg: SimConfig, seed: number): Promise<any> {
  const rng = mulberry32(seed);
  const skills = shuffledSkills(cfg, seed);
  for (let i = 0; i < cfg.players; i++) {
    const { error } = await db
      .from("profiles")
      .update({ skill_level: skills[i] })
      .eq("id", profiles[i]!.id);
    if (error) throw new Error(`set skill: ${error.message}`);
  }

  mockAuthAs(organizer.id);
  process.env.MATCHMAKING_REMATCH_DEFER = cfg.rematchDefer ? "on" : "off";
  for (const k of [
    "MATCHMAKING_FRESHNESS_REFRESH",
    "MATCHMAKING_NO_IMMEDIATE_REMATCH",
    "MATCHMAKING_SHARED_GAMES_PREFERENCE",
    "MATCHMAKING_LEAST_REMATCH_FALLBACK",
  ]) {
    process.env[k] = "on";
  }
  const totalCapOn = process.env.SIM_TOTAL_CAP === "on";
  if (totalCapOn) process.env.MATCHMAKING_DRAFT_TOTAL_CAP = "on";
  else delete process.env.MATCHMAKING_DRAFT_TOTAL_CAP;

  const faker = new Faker({ locale: [en] });
  faker.seed(seed);
  const session = await makeSession({
    faker,
    organizer: organizer.id,
    name: `SIM ${cfg.id} ${seed}`,
  });
  const sessionId = session.id;
  const courts: { id: string; index: number }[] = [];
  for (let i = 0; i < cfg.courts; i++) {
    const c = await makeCourt({ sessionId, name: `Court ${i + 1}` });
    courts.push({ id: c.id, index: i });
  }

  const actionErrors: string[] = [];
  try {
    const { data: srow } = await db
      .from("sessions")
      .select("auto_publish, is_auto_matchmaking_on")
      .eq("id", sessionId)
      .single();
    let autoPublish = Boolean(srow?.auto_publish);
    if (cfg.autoPublish !== autoPublish) {
      const r = await toggleAutoPublish(sessionId, cfg.autoPublish);
      await flushAfterCallbacks();
      if (!r.success) actionErrors.push(`toggleAutoPublish: ${r.message}`);
      autoPublish = Boolean((r as any).isOn ?? cfg.autoPublish);
    }
    const t = await toggleAutoMatchmaking(sessionId);
    await flushAfterCallbacks();
    if (!t.success) actionErrors.push(`toggleAutoMatchmaking: ${t.message}`);
    const autoOn = t.isOn;

    let gameMin = 0;
    const arrivals = arrivalTimes(cfg, seed);
    const arrived = new Set<number>();

    type CourtState = {
      busy: boolean;
      matchId?: string;
      endMin?: number;
      freeSince: number | null;
    };
    const courtState = new Map<string, CourtState>(
      courts.map((c) => [c.id, { busy: false, freeSince: 0 }])
    );
    type Started = {
      matchId: string;
      courtId: string;
      startMin: number;
      endMin: number;
      teamA: string[];
      teamB: string[];
      isMixed: boolean;
    };
    const starts = new Map<string, Started>();
    const waits: { playerId: string; waitMin: number; startMin: number; matchId: string }[] = [];
    const fillDelays: { court: number; delayMin: number; atMin: number }[] = [];

    let organizerAt: number | null = null;

    const advanceTo = async (t: number) => {
      const delta = t - gameMin;
      if (delta > 1e-6) {
        await shiftClock(sessionId, delta);
        gameMin = t;
      }
    };

    const samplePool = async () => {
      const { data: qes } = await db
        .from("queue_entries")
        .select("status")
        .eq("session_id", sessionId);
      const q: Record<string, number> = {};
      for (const e of qes ?? []) q[(e as any).status] = (q[(e as any).status] ?? 0) + 1;
      const { data: ms } = await db
        .from("matches")
        .select("status, is_published, is_held")
        .eq("session_id", sessionId);
      const pending = (ms ?? []).filter((m: any) => m.status === "pending");
      return {
        t: gameMin,
        waiting: q.waiting ?? 0,
        drafted: q.drafted ?? 0,
        on_deck: q.on_deck ?? 0,
        playing: q.playing ?? 0,
        pending: pending.length,
        publishedPending: pending.filter((m: any) => m.is_published).length,
        unpublishedPending: pending.filter((m: any) => !m.is_published).length,
        heldPending: pending.filter((m: any) => m.is_held).length,
      };
    };
    const poolSamples: any[] = [];

    const registerStart = async (courtId: string) => {
      const { data: match } = await db
        .from("matches")
        .select("id, started_at, is_mixed_level")
        .eq("session_id", sessionId)
        .eq("court_id", courtId)
        .eq("status", "in_progress")
        .order("started_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (!match || starts.has(match.id)) return;
      const { data: mps } = await db
        .from("match_players")
        .select("player_id, team")
        .eq("match_id", match.id);
      const teamA = (mps ?? []).filter((p: any) => p.team === "a").map((p: any) => p.player_id);
      const teamB = (mps ?? []).filter((p: any) => p.team === "b").map((p: any) => p.player_id);
      if (teamA.length !== 2 || teamB.length !== 2) {
        actionErrors.push(`bad roster for match ${match.id}: ${teamA.length}v${teamB.length}`);
      }
      const dur = cfg.durationMin[0] + rng() * (cfg.durationMin[1] - cfg.durationMin[0]);
      const rec: Started = {
        matchId: match.id,
        courtId,
        startMin: gameMin,
        endMin: gameMin + dur,
        teamA,
        teamB,
        isMixed: Boolean(match.is_mixed_level),
      };
      starts.set(match.id, rec);
      const st = courtState.get(courtId)!;
      if (st.freeSince !== null) {
        fillDelays.push({
          court: courts.find((c) => c.id === courtId)!.index,
          delayMin: Math.max(0, gameMin - st.freeSince),
          atMin: gameMin,
        });
      }
      st.busy = true;
      st.matchId = match.id;
      st.endMin = rec.endMin;
      st.freeSince = null;

      if (gameMin < HORIZON - 1e-6) {
        const ids = [...teamA, ...teamB];
        const { data: qes } = await db
          .from("queue_entries")
          .select("player_id, joined_at")
          .eq("session_id", sessionId)
          .in("player_id", ids);
        const startedReal = match.started_at ? new Date(match.started_at).getTime() : Date.now();
        for (const qe of qes ?? []) {
          waits.push({
            playerId: (qe as any).player_id,
            waitMin: (startedReal - new Date((qe as any).joined_at).getTime()) / 60000,
            startMin: gameMin,
            matchId: match.id,
          });
        }
      }
    };

    const syncInProgress = async () => {
      for (const court of courts) {
        const { data: match } = await db
          .from("matches")
          .select("id")
          .eq("session_id", sessionId)
          .eq("court_id", court.id)
          .eq("status", "in_progress")
          .order("started_at", { ascending: false })
          .limit(1)
          .maybeSingle();
        if (match) {
          await registerStart(court.id);
        } else {
          const st = courtState.get(court.id)!;
          if (st.busy) {
            st.busy = false;
            st.freeSince = gameMin;
            st.matchId = undefined;
            st.endMin = undefined;
          }
          const { data: crow } = await db
            .from("courts")
            .select("status")
            .eq("id", court.id)
            .single();
          if (crow?.status === "in_use") {
            actionErrors.push(
              `court ${court.index + 1} in_use with no in_progress match at ${gameMin.toFixed(2)}`
            );
          }
        }
      }
    };

    const processArrivals = async (t: number) => {
      const due = profiles
        .slice(0, cfg.players)
        .map((p, i) => ({ p, i }))
        .filter(({ i }) => !arrived.has(i) && Math.abs(arrivals[i]! - t) < 1e-6);
      if (due.length === 0) return;
      for (const d of due) arrived.add(d.i);
      const rows = due.map((d) => ({
        session_id: sessionId,
        player_id: d.p.id,
        status: "waiting" as const,
        joined_at: new Date().toISOString(),
      }));
      const { error } = await db.from("queue_entries").insert(rows);
      if (error) actionErrors.push(`arrival insert: ${error.message}`);
      if (autoOn) {
        await runEngineForSession(sessionId);
        await flushAfterCallbacks();
      }
    };

    const endMatchesAt = async (t: number) => {
      for (const court of courts) {
        const st = courtState.get(court.id)!;
        if (!st.busy || st.endMin === undefined || st.endMin > t + 1e-6) continue;
        const matchId = st.matchId!;
        const aWins = rng() < 0.5;
        const loser = 10 + Math.floor(rng() * 10);
        const res = await endMatchAction(matchId, aWins ? 21 : loser, aWins ? loser : 21);
        await flushAfterCallbacks();
        if (!res.success) actionErrors.push(`endMatch(${matchId}): ${res.message}`);
        const rec = starts.get(matchId);
        if (rec) rec.endMin = gameMin;
        st.busy = false;
        st.freeSince = gameMin;
        st.matchId = undefined;
        st.endMin = undefined;
      }
    };

    const scheduleOrganizer = async () => {
      if (organizerAt !== null || gameMin >= HORIZON - 1e-6 || !autoOn) return;
      const anyFree = [...courtState.values()].some((s) => !s.busy);
      if (!anyFree) return;
      const d = cfg.publishDelayMin[0] + rng() * (cfg.publishDelayMin[1] - cfg.publishDelayMin[0]);
      organizerAt = gameMin + d;
    };

    const runOrganizerAction = async () => {
      if (gameMin >= HORIZON - 1e-6 || !autoOn) return;
      // Draft mode: organizer reviews/publishes when a court needs a match.
      if (!autoPublish) {
        const { data: drafts } = await db
          .from("matches")
          .select("id")
          .eq("session_id", sessionId)
          .eq("status", "pending")
          .eq("is_published", false)
          .limit(1);
        if ((drafts?.length ?? 0) > 0) {
          const pr = await publishAllDraftMatchesAction(sessionId);
          await flushAfterCallbacks();
          if (!pr.success) actionErrors.push(`publishAll: ${pr.message}`);
        }
      }
      poolSamples.push(await samplePool());
      await syncInProgress();
      for (const court of courts) {
        if (gameMin >= HORIZON - 1e-6) break;
        if (courtState.get(court.id)!.busy) continue;
        const { data: row } = await db.from("courts").select("status").eq("id", court.id).single();
        if (row?.status !== "available") continue;
        const res = await callNextMatch(sessionId, court.id);
        await flushAfterCallbacks();
        if (res.success) {
          await registerStart(court.id);
        } else if (
          /not available|marked in use/i.test(res.message ?? "") ||
          !/no on-deck|no match|no legal match|waiting|not enough|paused|auto-matchmaking|draft|review/i.test(
            res.message ?? ""
          )
        ) {
          actionErrors.push(`callNext: ${res.message}`);
        }
        await syncInProgress();
      }
      await scheduleOrganizer();
    };

    // ── run ────────────────────────────────────────────────────────
    await processArrivals(0);
    await syncInProgress();
    await scheduleOrganizer();

    let guard = 0;
    while (guard++ < 30000) {
      const eps = 1e-6;
      const times: number[] = [];
      for (let i = 0; i < cfg.players; i++) {
        if (!arrived.has(i)) {
          const t = arrivals[i]!;
          if (t > gameMin + eps && t < HORIZON - eps) times.push(t);
        }
      }
      for (const court of courts) {
        const st = courtState.get(court.id)!;
        if (
          st.busy &&
          st.endMin !== undefined &&
          st.endMin > gameMin + eps &&
          st.endMin < HORIZON - eps
        ) {
          times.push(st.endMin);
        }
      }
      if (organizerAt !== null && organizerAt > gameMin + eps && organizerAt < HORIZON - eps) {
        times.push(organizerAt);
      }
      if (times.length === 0) break;
      const next = Math.min(...times);
      await advanceTo(next);
      await processArrivals(next);
      await endMatchesAt(next);
      await syncInProgress();
      if (organizerAt !== null && Math.abs(organizerAt - next) < eps) {
        organizerAt = null;
        await runOrganizerAction();
      }
      await syncInProgress();
      await scheduleOrganizer();
    }

    // ── collect ────────────────────────────────────────────────────
    const played: PlayedMatch[] = [...starts.values()]
      .filter((s) => s.startMin < HORIZON)
      .sort((a, b) => a.startMin - b.startMin || a.matchId.localeCompare(b.matchId))
      .map((s, i) => ({
        seq: i,
        courtId: s.courtId,
        startMin: s.startMin,
        endMin: Math.min(s.endMin, HORIZON),
        teamA: s.teamA,
        teamB: s.teamB,
        matchId: s.matchId,
        isMixedLevel: s.isMixed,
      }));

    const metrics = computeMetrics(played, cfg.players, {
      courtCount: cfg.courts,
      horizonMin: HORIZON,
    });

    const { data: engineEvents } = await db
      .from("engine_events")
      .select("kind, payload, match_id")
      .eq("session_id", sessionId);
    const eventKinds: Record<string, number> = {};
    for (const e of engineEvents ?? []) {
      eventKinds[(e as any).kind] = (eventKinds[(e as any).kind] ?? 0) + 1;
    }

    // trailing court idle until the horizon
    for (const court of courts) {
      const st = courtState.get(court.id)!;
      if (!st.busy && st.freeSince !== null && st.freeSince < HORIZON) {
        fillDelays.push({
          court: court.index,
          delayMin: HORIZON - st.freeSince,
          atMin: HORIZON,
        });
      }
    }

    const games = new Map<string, number>(profiles.slice(0, cfg.players).map((p) => [p.id, 0]));
    for (const m of played)
      for (const id of [...m.teamA, ...m.teamB]) games.set(id, (games.get(id) ?? 0) + 1);
    const gameCounts = [...games.values()];
    const mean = gameCounts.reduce((a, b) => a + b, 0) / gameCounts.length;
    const std = Math.sqrt(gameCounts.reduce((a, b) => a + (b - mean) ** 2, 0) / gameCounts.length);
    const sortedGames = [...gameCounts].sort((a, b) => a - b);
    const median =
      (sortedGames[Math.floor((sortedGames.length - 1) / 2)]! +
        sortedGames[Math.ceil((sortedGames.length - 1) / 2)]!) /
      2;

    const waitsSorted = waits.map((w) => w.waitMin).sort((a, b) => a - b);
    const pct = (q: number) =>
      waitsSorted.length
        ? waitsSorted[Math.min(waitsSorted.length - 1, Math.floor(q * waitsSorted.length))]!
        : 0;
    const waitStats = {
      n: waits.length,
      avg: waitsSorted.length ? waitsSorted.reduce((a, b) => a + b, 0) / waitsSorted.length : 0,
      p50: pct(0.5),
      p90: pct(0.9),
      p95: pct(0.95),
      max: waitsSorted[waitsSorted.length - 1] ?? 0,
      over20: waits.filter((w) => w.waitMin > 20).length,
      over30: waits.filter((w) => w.waitMin > 30).length,
      over40: waits.filter((w) => w.waitMin > 40).length,
    };

    const perPlayerWaits = new Map<string, number[]>();
    const perPlayerFirst = new Map<string, number>();
    for (const w of waits) {
      if (!perPlayerWaits.has(w.playerId)) perPlayerWaits.set(w.playerId, []);
      perPlayerWaits.get(w.playerId)!.push(w.waitMin);
      if (!perPlayerFirst.has(w.playerId)) perPlayerFirst.set(w.playerId, w.startMin);
    }
    const perPlayer = profiles.slice(0, cfg.players).map((p, i) => {
      const ws = perPlayerWaits.get(p.id) ?? [];
      const first = perPlayerFirst.get(p.id) ?? null;
      const arrival = arrivals[i]!;
      return {
        index: i,
        id: p.id,
        skill: skills[i]!,
        arrivalMin: arrival,
        games: games.get(p.id) ?? 0,
        avgWait: ws.length ? ws.reduce((a, b) => a + b, 0) / ws.length : null,
        maxWait: ws.length ? Math.max(...ws) : null,
        firstGameMin: first,
        firstWaitMin: first === null ? null : first - arrival,
        gamesPerHourPresent: (games.get(p.id) ?? 0) / Math.max(0.5, (HORIZON - arrival) / 60),
      };
    });

    const teamGaps = played.map((m) => {
      const skillOf = (id: string) => SKILL_INT[skills[profiles.findIndex((p) => p.id === id)]!];
      const aMean = m.teamA.reduce((s, id) => s + skillOf(id), 0) / 2;
      const bMean = m.teamB.reduce((s, id) => s + skillOf(id), 0) / 2;
      return Math.abs(aMean - bMean);
    });
    const spreads = played.map((m) => {
      const skillOf = (id: string) => SKILL_INT[skills[profiles.findIndex((p) => p.id === id)]!];
      const ss = [...m.teamA, ...m.teamB].map(skillOf);
      return Math.max(...ss) - Math.min(...ss);
    });
    const bySkill: Record<string, { players: number; avgGames: number }> = {};
    for (const sk of SKILLS) {
      const ps = perPlayer.filter((p) => p.skill === sk);
      if (!ps.length) continue;
      bySkill[sk] = {
        players: ps.length,
        avgGames: ps.reduce((s, p) => s + p.games, 0) / ps.length,
      };
    }

    const fillSorted = fillDelays.map((f) => f.delayMin).sort((a, b) => a - b);
    const fillPct = (q: number) =>
      fillSorted.length
        ? fillSorted[Math.min(fillSorted.length - 1, Math.floor(q * fillSorted.length))]!
        : 0;
    const fillStats = {
      n: fillSorted.length,
      total: fillSorted.reduce((a, b) => a + b, 0),
      p50: fillPct(0.5),
      p90: fillPct(0.9),
      max: fillSorted[fillSorted.length - 1] ?? 0,
    };

    const arrivalsFirstHalf = perPlayer.filter((p) => p.arrivalMin < 30);
    const arrivalsLater = perPlayer.filter((p) => p.arrivalMin >= 30);

    return {
      config: cfg.id,
      seed,
      label: cfg.label,
      players: cfg.players,
      courts: cfg.courts,
      courtIds: courts.map((c) => c.id),
      autoPublish,
      publishDelayMin: cfg.publishDelayMin,
      rematchDefer: cfg.rematchDefer,
      draftTotalCap: totalCapOn && !cfg.autoPublish,
      matchesPlayed: played.length,
      metrics,
      games: {
        mean,
        std,
        min: Math.min(...gameCounts),
        max: Math.max(...gameCounts),
        median,
        distribution: [...gameCounts].sort((a, b) => a - b),
        histogram: gameCounts.reduce((acc: Record<string, number>, n) => {
          acc[n] = (acc[n] ?? 0) + 1;
          return acc;
        }, {}),
        zeroGames: gameCounts.filter((n) => n === 0).length,
      },
      waits: waitStats,
      fills: fillStats,
      firstGameWait: {
        max: Math.max(0, ...perPlayer.map((p) => p.firstWaitMin ?? 0)),
        avg:
          perPlayer
            .filter((p) => p.firstWaitMin !== null)
            .reduce((s, p) => s + (p.firstWaitMin ?? 0), 0) /
          Math.max(1, perPlayer.filter((p) => p.firstWaitMin !== null).length),
        never: perPlayer.filter((p) => p.firstGameMin === null).length,
      },
      teamSkillGap: {
        avg: teamGaps.length ? teamGaps.reduce((a, b) => a + b, 0) / teamGaps.length : 0,
        max: Math.max(0, ...teamGaps),
        balancedShare: teamGaps.length
          ? teamGaps.filter((g) => g <= 0.5).length / teamGaps.length
          : 0,
        spreadAvg: spreads.length ? spreads.reduce((a, b) => a + b, 0) / spreads.length : 0,
        spreadMax: Math.max(0, ...spreads),
      },
      mixedLevelMatches: played.filter((m) => m.isMixedLevel).length,
      bySkill,
      arrivalSplit: {
        early: {
          players: arrivalsFirstHalf.length,
          avgGames:
            arrivalsFirstHalf.reduce((s, p) => s + p.games, 0) /
            Math.max(1, arrivalsFirstHalf.length),
        },
        later: {
          players: arrivalsLater.length,
          avgGames:
            arrivalsLater.reduce((s, p) => s + p.games, 0) / Math.max(1, arrivalsLater.length),
        },
      },
      engineEvents: eventKinds,
      pool: {
        samples: poolSamples.length,
        avgWaiting: poolSamples.length
          ? poolSamples.reduce((a, x) => a + x.waiting, 0) / poolSamples.length
          : 0,
        maxPending: Math.max(0, ...poolSamples.map((x) => x.pending)),
        maxPublishedPending: Math.max(0, ...poolSamples.map((x) => x.publishedPending)),
        maxUnpublishedPending: Math.max(0, ...poolSamples.map((x) => x.unpublishedPending)),
        maxDrafted: Math.max(0, ...poolSamples.map((x) => x.drafted)),
        maxOnDeck: Math.max(0, ...poolSamples.map((x) => x.on_deck)),
      },
      actionErrors,
      perPlayer,
      playedMatches: played.map((m) => ({
        id: m.matchId,
        courtId: m.courtId,
        startMin: m.startMin,
        endMin: m.endMin,
        teamA: m.teamA,
        teamB: m.teamB,
        isMixed: m.isMixedLevel,
      })),
    };
  } finally {
    clearMockAuth();
    await db.from("engine_events").delete().eq("session_id", sessionId);
    await db.from("session_notifications").delete().eq("session_id", sessionId);
    const del = await db.from("sessions").delete().eq("id", sessionId);
    if (del.error) console.error("[sim] session cleanup failed:", del.error.message);
  }
}

describe("matchmaking simulations — opt-in, real DB, 240-minute sessions", () => {
  it("runs all configured production-shaped scenarios", async () => {
    pg = new Client({
      connectionString:
        process.env.SIM_DB_URL ?? "postgresql://postgres:postgres@127.0.0.1:54322/postgres",
    });
    await pg.connect();
    for (const k of ENV_KEYS) ORIGINAL_ENV[k] = process.env[k];
    const faker = new Faker({ locale: [en] });
    faker.seed(9001);
    organizer = await makeProfile({ faker, skill: "intermediate", displayName: "SIM Organizer" });
    profiles = [];
    for (let i = 0; i < MAX_PLAYERS; i++) {
      const p = await makeProfile({
        faker,
        skill: "intermediate",
        displayName: `SIM P${String(i + 1).padStart(2, "0")}`,
      });
      profiles.push(p);
    }
    const only = process.env.SIM_ONLY;
    const seedFilter = process.env.SIM_SEEDS
      ? new Set(process.env.SIM_SEEDS.split(",").map((s) => Number(s.trim())))
      : null;
    const outDir = process.env.SIM_OUT_DIR ?? "/tmp/sim-results";
    mkdirSync(outDir, { recursive: true });
    const configs = CONFIGS.filter((c) => !only || c.id.includes(only));
    for (const cfg of configs) {
      for (const seed of cfg.seeds) {
        if (seedFilter && !seedFilter.has(seed)) continue;
        const t0 = Date.now();
        try {
          const res = await runScenario(cfg, seed);
          res.perf = { wallMs: Date.now() - t0 };
          results.push(res);
          writeFileSync(path.join(outDir, `${cfg.id}-${seed}.json`), JSON.stringify(res, null, 2));
          console.log(
            `[SIM] ${cfg.id} seed=${seed}: matches=${res.matchesPlayed} games=${res.games.min}/${res.games.mean.toFixed(2)}/${res.games.max}σ${res.games.std.toFixed(2)} waits=${res.waits.p50.toFixed(1)}/${res.waits.p90.toFixed(1)}/${res.waits.max.toFixed(1)} consecOpp=${(res.metrics.consecutiveOpponentRate * 100).toFixed(1)}% idle=${res.metrics.courtIdleMinutes.toFixed(0)}m fill p50/p90=${res.fills.p50.toFixed(1)}/${res.fills.p90.toFixed(1)} cap=${res.draftTotalCap ? "on" : "off"} flag=${res.rematchDefer ? "on" : "off"} errors=${res.actionErrors.length} ${res.perf.wallMs}ms`
          );
        } catch (err) {
          const msg = err instanceof Error ? (err.stack ?? err.message) : String(err);
          console.error(`[SIM] ${cfg.id} seed=${seed} FAILED:`, msg);
          results.push({ config: cfg.id, seed, failed: true, error: msg });
        }
      }
    }
    writeFileSync(path.join(outDir, "all-results.json"), JSON.stringify(results, null, 2));
    expect(results.filter((r) => r.failed)).toEqual([]);
    expect(results.flatMap((r) => (r.failed ? [] : (r.actionErrors ?? [])))).toEqual([]);
    // A court that sits empty for half an hour while another court keeps
    // starting matches is a stall, not organizer delay (normal fill is ~3 min).
    const stalled = results.flatMap((r) => {
      if (r.failed) return [];
      const byCourt = new Map<string, number[]>();
      for (const courtId of r.courtIds ?? []) byCourt.set(courtId, []);
      for (const m of r.playedMatches ?? []) {
        const list = byCourt.get(m.courtId) ?? [];
        list.push(m.startMin);
        byCourt.set(m.courtId, list);
      }
      const gaps: string[] = [];
      for (const [courtId, starts] of byCourt) {
        const ordered = [...starts].sort((a, b) => a - b);
        const marks = [0, ...ordered, HORIZON];
        for (let i = 1; i < marks.length; i++) {
          const gap = marks[i]! - marks[i - 1]!;
          if (gap < 30) continue;
          const from = marks[i - 1]!;
          const to = marks[i]!;
          const otherStarted = (r.playedMatches ?? []).some(
            (m: { courtId: string; startMin: number }) =>
              m.courtId !== courtId && m.startMin > from && m.startMin < to
          );
          if (otherStarted) {
            gaps.push(
              `${r.config} seed ${r.seed} court ${courtId.slice(0, 8)} idle ${gap.toFixed(0)} min`
            );
          }
        }
      }
      return gaps;
    });
    expect(stalled).toEqual([]);
    await pg.end();
  }, 3600000);

  afterAll(async () => {
    clearMockAuth();
    for (const [k, v] of Object.entries(ORIGINAL_ENV)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await truncateTracked();
  });
});
