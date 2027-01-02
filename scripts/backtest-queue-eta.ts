#!/usr/bin/env -S npx tsx
/**
 * backtest-queue-eta.ts — read-only gate for the player queue ETA.
 * ─────────────────────────────────────────────────────────────────────────────
 * Replays past sessions from production `matches`, `match_players`,
 * `queue_entries`, `queue_status_events`, `courts` and `sessions`, and scores
 * `estimateQueueEta` against what actually happened.
 *
 *   npx tsx scripts/backtest-queue-eta.ts                 # all sessions
 *   npx tsx scripts/backtest-queue-eta.ts --half first    # tuning half only
 *   npx tsx scripts/backtest-queue-eta.ts --half second   # holdout half only
 *
 * The audit trail begins 2026-08-20. First waiting spells start at
 * queue_entries.created_at; later ones start at the completion of a completed
 * match (the waiting status event is recorded a fraction of a second later).
 * Pauses were never logged, so waits over 60 minutes are dropped and counted.
 * One sample is scored per waiting spell: the state at spell start versus the
 * next match that actually started for that player.
 *
 * Gate (do not loosen):
 *   - actual start inside the range      >= 70%
 *   - median range width                 <= 12 minutes
 *   - called >5 min before the range     <= 10%
 *
 * SELECT-only. Production service key comes from .env.local; output contains
 * aggregate counts only — no names, player ids or session ids.
 */

import { createClient } from "@supabase/supabase-js";
import dotenv from "dotenv";
import path from "path";
import {
  estimateQueueEta,
  summarizeMatchDurations,
  type QueueEtaCourt,
  type QueueEtaReason,
} from "../src/lib/queue-eta";

const REPO = path.resolve(__dirname, "..");
dotenv.config({ path: path.join(REPO, ".env.local"), quiet: true });
const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
if (!url?.includes("usxftpexoimletqmrggb")) {
  throw new Error("backtest-queue-eta reads the production project (wrong host in .env.local)");
}
const PROD_HOST = new URL(url).hostname;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!serviceKey) throw new Error("SUPABASE_SERVICE_ROLE_KEY missing from .env.local");
const db = createClient(url, serviceKey, { auth: { persistSession: false } });

const AUDIT_START_MS = Date.parse("2026-08-20T00:00:00.000Z");
const DROP_WAIT_MS = 60 * 60 * 1000;
const WAIT_EVENT_TOLERANCE_MS = 5_000;
const IN_RANGE_PASS = 0.7;
const MEDIAN_WIDTH_PASS = 12;
const EARLY_PASS = 0.1;

const HALF =
  process.argv.includes("--half") && process.argv[process.argv.indexOf("--half") + 1] === "first"
    ? "first"
    : process.argv.includes("--half") &&
        process.argv[process.argv.indexOf("--half") + 1] === "second"
      ? "second"
      : "all";

type SessionRow = { id: string; created_at: string };
type QueueRow = {
  id: string;
  session_id: string;
  player_id: string;
  created_at: string;
  joined_at: string;
  games_played: number;
  status: string;
};
type EventRow = {
  id: string;
  session_id: string;
  player_id: string;
  old_status: string | null;
  new_status: string;
  changed_at: string;
};
type MatchRow = {
  id: string;
  session_id: string;
  court_id: string | null;
  status: string;
  is_published: boolean;
  created_at: string;
  started_at: string | null;
  completed_at: string | null;
};
type MatchPlayerRow = { id: string; match_id: string; player_id: string };
type CourtRow = { id: string; session_id: string; status: string; created_at: string };

type Sample = {
  sessionIndex: number;
  actualWait: number;
  min: number;
  max: number;
  width: number;
  inRange: boolean;
  early: boolean;
  below: boolean;
  above: boolean;
};

type GroupMetrics = {
  estimates: number;
  inRange: number;
  early: number;
  below: number;
  above: number;
  medianWidth: number;
};

const keyOf = (sessionId: string, playerId: string) => `${sessionId}:${playerId}`;
const ms = (value: string) => Date.parse(value);

async function fetchAll<T>(table: string, select: string): Promise<T[]> {
  const pageSize = 1000;
  const rows: T[] = [];
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await db
      .from(table)
      .select(select)
      .order("id", { ascending: true })
      .range(from, from + pageSize - 1);
    if (error) throw new Error(`[backtest-queue-eta] ${table}: ${error.message}`);
    const page = (data ?? []) as unknown as T[];
    rows.push(...page);
    if (page.length < pageSize) break;
  }
  return rows;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function metricsFor(samples: Sample[]): GroupMetrics | null {
  if (samples.length === 0) return null;
  return {
    estimates: samples.length,
    inRange: samples.filter((s) => s.inRange).length,
    early: samples.filter((s) => s.early).length,
    below: samples.filter((s) => s.below).length,
    above: samples.filter((s) => s.above).length,
    medianWidth: median(samples.map((s) => s.width)),
  };
}

function passes(metrics: GroupMetrics | null): boolean {
  if (!metrics || metrics.estimates === 0) return false;
  return (
    metrics.inRange / metrics.estimates >= IN_RANGE_PASS &&
    metrics.medianWidth <= MEDIAN_WIDTH_PASS &&
    metrics.early / metrics.estimates <= EARLY_PASS
  );
}

function printMetrics(label: string, metrics: GroupMetrics | null): void {
  if (!metrics) {
    console.log(`${label}: no estimate samples`);
    return;
  }
  const inRangeRate = metrics.inRange / metrics.estimates;
  const earlyRate = metrics.early / metrics.estimates;
  console.log(`${label}:`);
  console.log(`  estimates:                  ${metrics.estimates}`);
  console.log(
    `  actual start in range:      ${(inRangeRate * 100).toFixed(1)}%  (gate >= ${(IN_RANGE_PASS * 100).toFixed(0)}%)`
  );
  console.log(
    `  median range width:         ${metrics.medianWidth.toFixed(1)} min  (gate <= ${MEDIAN_WIDTH_PASS} min)`
  );
  console.log(
    `  called >5 min early:        ${(earlyRate * 100).toFixed(1)}%  (gate <= ${(EARLY_PASS * 100).toFixed(0)}%)`
  );
  console.log(
    `  below / above range:        ${((metrics.below / metrics.estimates) * 100).toFixed(1)}% / ${((metrics.above / metrics.estimates) * 100).toFixed(1)}%`
  );
  console.log(`  verdict:                    ${passes(metrics) ? "PASS" : "FAIL"}`);
}

async function main(): Promise<void> {
  const allSessions = await fetchAll<SessionRow>("sessions", "id, created_at");
  const sessions = allSessions
    .filter((session) => ms(session.created_at) >= AUDIT_START_MS)
    .sort((a, b) => ms(a.created_at) - ms(b.created_at));
  const sessionIds = new Set(sessions.map((s) => s.id));

  const [allQueue, allEvents, allMatches, allMatchPlayers, allCourts] = await Promise.all([
    fetchAll<QueueRow>(
      "queue_entries",
      "id, session_id, player_id, created_at, joined_at, games_played, status"
    ),
    fetchAll<EventRow>(
      "queue_status_events",
      "id, session_id, player_id, old_status, new_status, changed_at"
    ),
    fetchAll<MatchRow>(
      "matches",
      "id, session_id, court_id, status, is_published, created_at, started_at, completed_at"
    ),
    fetchAll<MatchPlayerRow>("match_players", "id, match_id, player_id"),
    fetchAll<CourtRow>("courts", "id, session_id, status, created_at"),
  ]);

  const queueRows = allQueue.filter((row) => sessionIds.has(row.session_id));
  const events = allEvents.filter((row) => sessionIds.has(row.session_id));
  const matches = allMatches.filter((row) => sessionIds.has(row.session_id));
  const matchIdSet = new Set(matches.map((m) => m.id));
  const matchPlayers = allMatchPlayers.filter((row) => matchIdSet.has(row.match_id));
  const courts = allCourts.filter((row) => sessionIds.has(row.session_id));

  const queueBySession = new Map<string, QueueRow[]>();
  const queueByPlayer = new Map<string, QueueRow>();
  for (const row of queueRows) {
    const list = queueBySession.get(row.session_id) ?? [];
    list.push(row);
    queueBySession.set(row.session_id, list);
    queueByPlayer.set(keyOf(row.session_id, row.player_id), row);
  }

  const playersByMatch = new Map<string, string[]>();
  for (const row of matchPlayers) {
    const list = playersByMatch.get(row.match_id) ?? [];
    list.push(row.player_id);
    playersByMatch.set(row.match_id, list);
  }

  const matchesBySession = new Map<string, MatchRow[]>();
  for (const match of matches) {
    const list = matchesBySession.get(match.session_id) ?? [];
    list.push(match);
    matchesBySession.set(match.session_id, list);
  }

  const courtsBySession = new Map<string, CourtRow[]>();
  for (const court of courts) {
    const list = courtsBySession.get(court.session_id) ?? [];
    list.push(court);
    courtsBySession.set(court.session_id, list);
  }

  const eventsByPlayer = new Map<string, EventRow[]>();
  for (const event of events) {
    const key = keyOf(event.session_id, event.player_id);
    const list = eventsByPlayer.get(key) ?? [];
    list.push(event);
    eventsByPlayer.set(key, list);
  }

  const completedByPlayer = new Map<string, string[]>();
  const startedByPlayer = new Map<string, number[]>();
  for (const match of matches) {
    const players = playersByMatch.get(match.id) ?? [];
    for (const playerId of players) {
      const key = keyOf(match.session_id, playerId);
      if (match.status === "completed" && match.completed_at) {
        const list = completedByPlayer.get(key) ?? [];
        list.push(match.completed_at);
        completedByPlayer.set(key, list);
      }
      if (match.started_at) {
        const list = startedByPlayer.get(key) ?? [];
        list.push(ms(match.started_at));
        startedByPlayer.set(key, list);
      }
    }
  }
  for (const list of completedByPlayer.values()) list.sort((a, b) => ms(a) - ms(b));
  for (const list of startedByPlayer.values()) list.sort((a, b) => a - b);

  const waitingStartsByPlayer = new Map<string, number[]>();
  const leftEventsByPlayer = new Map<string, number[]>();
  const timelinesByPlayer = new Map<string, Array<{ at: number; status: string; seq: number }>>();
  for (const [key, rows] of eventsByPlayer) {
    const completed = (completedByPlayer.get(key) ?? []).map(ms);
    const sorted = [...rows].sort((a, b) => {
      const atA = ms(a.changed_at);
      const atB = ms(b.changed_at);
      return atA - atB || a.id.localeCompare(b.id);
    });
    const leftTimes: number[] = [];
    for (const event of sorted) {
      if (event.new_status === "left") leftTimes.push(ms(event.changed_at));
    }
    leftTimes.sort((a, b) => a - b);
    leftEventsByPlayer.set(key, leftTimes);
    const timeline: Array<{ at: number; status: string; seq: number }> = [];
    let seq = 0;
    const queueRow = queueByPlayer.get(key);
    if (queueRow) {
      timeline.push({ at: ms(queueRow.created_at), status: "waiting", seq: seq++ });
    }
    const starts: number[] = queueRow ? [ms(queueRow.created_at)] : [];
    for (const event of sorted) {
      const at = ms(event.changed_at);
      let effectiveAt = at;
      if (
        event.old_status === "playing" &&
        (event.new_status === "waiting" ||
          event.new_status === "drafted" ||
          event.new_status === "on_deck")
      ) {
        const completion = completed.find(
          (candidate) => Math.abs(candidate - at) <= WAIT_EVENT_TOLERANCE_MS
        );
        if (completion !== undefined) effectiveAt = completion;
      }
      timeline.push({ at: effectiveAt, status: event.new_status, seq: seq++ });
      if (event.new_status === "waiting" && event.old_status === "left") {
        // A rejoin resets the wait timer (the only waiting-status transition
        // that does so). Draft/on-deck → waiting clears preserve it.
        starts.push(at);
      }
    }
    timeline.sort((a, b) => a.at - b.at || a.seq - b.seq);
    timelinesByPlayer.set(key, timeline);
    waitingStartsByPlayer.set(
      key,
      [...new Set(starts)].sort((a, b) => a - b)
    );
  }

  // A player whose queue row exists but never had a status event still starts
  // waiting at created_at.
  for (const row of queueRows) {
    const key = keyOf(row.session_id, row.player_id);
    if (!timelinesByPlayer.has(key)) {
      const at = ms(row.created_at);
      timelinesByPlayer.set(key, [{ at, status: "waiting", seq: 0 }]);
      waitingStartsByPlayer.set(key, [at]);
    }
  }

  function statusAt(key: string, atMs: number): string | null {
    const timeline = timelinesByPlayer.get(key) ?? [];
    let status: string | null = null;
    for (const entry of timeline) {
      if (entry.at > atMs) break;
      status = entry.status;
    }
    return status;
  }

  // requeue_finished_players resets joined_at for every non-left finisher at
  // the match's completed_at, even when their resulting status is drafted or
  // on_deck (held/pulled players). Add those timer resets directly from the
  // completed-match rows, not only from waiting-status events.
  for (const [key, completedTimes] of completedByPlayer) {
    const row = queueByPlayer.get(key);
    if (!row) continue;
    const createdAt = ms(row.created_at);
    const starts = waitingStartsByPlayer.get(key) ?? [createdAt];
    for (const completedAt of completedTimes) {
      const completedMs = ms(completedAt);
      if (completedMs < createdAt) continue;
      if (statusAt(key, completedMs) === "left") continue;
      starts.push(completedMs);
    }
    waitingStartsByPlayer.set(
      key,
      [...new Set(starts)].sort((a, b) => a - b)
    );
  }

  function latestStartAt(key: string, atMs: number): number {
    const starts = waitingStartsByPlayer.get(key) ?? [];
    let latest = 0;
    for (const start of starts) {
      if (start > atMs) break;
      latest = start;
    }
    return latest;
  }

  function completedAfter(key: string, atMs: number): number {
    const completed = completedByPlayer.get(key) ?? [];
    let count = 0;
    for (const completedAt of completed) {
      if (ms(completedAt) > atMs) count += 1;
    }
    return count;
  }

  const samples: Sample[] = [];
  const suppressed: Record<string, number> = {};
  let droppedOver60 = 0;
  let noActualStart = 0;
  let leftInterrupted = 0;
  let superseded = 0;
  let missingTarget = 0;
  let totalWaits = 0;
  let duplicateSamples = 0;
  const seenSampleKeys = new Set<string>();

  for (const [sessionIndex, session] of sessions.entries()) {
    const sessionMatches = matchesBySession.get(session.id) ?? [];
    const sessionQueue = queueBySession.get(session.id) ?? [];
    const sessionCourts = courtsBySession.get(session.id) ?? [];
    const sessionMatchIds = new Set(sessionMatches.map((m) => m.id));

    for (const row of sessionQueue) {
      const key = keyOf(session.id, row.player_id);
      const starts = startedByPlayer.get(key) ?? [];
      const waitStarts = waitingStartsByPlayer.get(key) ?? [];

      for (const waitStart of waitStarts) {
        if (waitStart < AUDIT_START_MS) continue;
        const actualStart = starts.find((start) => start >= waitStart);
        if (actualStart === undefined) {
          noActualStart += 1;
          continue;
        }
        const leftTimes = leftEventsByPlayer.get(key) ?? [];
        if (leftTimes.some((t) => t > waitStart && t <= actualStart)) {
          leftInterrupted += 1;
          continue;
        }
        if (waitStarts.some((t) => t > waitStart && t < actualStart)) {
          superseded += 1;
          continue;
        }
        const waitMs = actualStart - waitStart;
        if (waitMs <= 0) continue;
        totalWaits += 1;
        if (waitMs > DROP_WAIT_MS) {
          droppedOver60 += 1;
          continue;
        }

        const waitingStates: Array<{ id: string; games: number; start: number }> = [];
        let onDeckPlayers = 0;
        for (const candidate of sessionQueue) {
          if (ms(candidate.created_at) > waitStart) continue;
          const candidateKey = keyOf(session.id, candidate.player_id);
          const status = statusAt(candidateKey, waitStart);
          const isTarget = candidateKey === key;
          if (status === "on_deck" && !isTarget) {
            onDeckPlayers += 1;
          }
          // The target may be requeued into drafted/on_deck after a completion;
          // the wait timer still reset at that completion, so keep the target in
          // its own spell even when its current status is not waiting.
          if (status === "left" || (status !== "waiting" && !isTarget)) continue;
          const games = Math.max(
            0,
            candidate.games_played - completedAfter(candidateKey, waitStart)
          );
          waitingStates.push({
            id: candidate.player_id,
            games,
            start: latestStartAt(candidateKey, waitStart),
          });
        }
        waitingStates.sort(
          (a, b) => a.games - b.games || a.start - b.start || a.id.localeCompare(b.id)
        );
        const waitingPlayerIds = waitingStates.map((state) => state.id);
        if (!waitingPlayerIds.includes(row.player_id)) {
          missingTarget += 1;
          continue;
        }

        // courts.status is only the final live state (past sessions end with
        // every court closed), not history. Only court rows that already
        // existed at waitStart are open; whether one is busy comes from the
        // match intervals.
        const etaCourts: QueueEtaCourt[] = sessionCourts
          .filter((court) => ms(court.created_at) <= waitStart)
          .map((court) => {
            const busy = sessionMatches.find((match) => {
              if (match.court_id !== court.id || !match.started_at) return false;
              const startedMs = ms(match.started_at);
              return (
                startedMs <= waitStart &&
                (match.completed_at === null || ms(match.completed_at) > waitStart)
              );
            });
            return busy
              ? { status: "in_use", startedAt: busy.started_at }
              : { status: "available" };
          });

        const completedDurations = sessionMatches
          .filter((match) => {
            if (match.status !== "completed" || !match.started_at || !match.completed_at) {
              return false;
            }
            return ms(match.completed_at) <= waitStart && sessionMatchIds.has(match.id);
          })
          .map(
            (match) => (ms(match.completed_at as string) - ms(match.started_at as string)) / 60_000
          );
        const pace = summarizeMatchDurations(completedDurations);

        const eta = estimateQueueEta({
          now: waitStart,
          myPlayerId: row.player_id,
          myStatus: "waiting",
          isPaused: false,
          waitingPlayerIds,
          courts: etaCourts,
          onDeckMatchCount: Math.floor(onDeckPlayers / 4),
          medianMatchMinutes: pace.medianMinutes,
        });
        if (eta.status === "suppressed") {
          const reason: QueueEtaReason = eta.reason;
          suppressed[reason] = (suppressed[reason] ?? 0) + 1;
          continue;
        }

        const actualWait = waitMs / 60_000;
        const sampleKey = `${session.id}:${row.player_id}:${actualStart}`;
        if (seenSampleKeys.has(sampleKey)) {
          duplicateSamples += 1;
          continue;
        }
        seenSampleKeys.add(sampleKey);
        samples.push({
          sessionIndex,
          actualWait,
          min: eta.minMinutes,
          max: eta.maxMinutes,
          width: eta.maxMinutes - eta.minMinutes,
          inRange: actualWait >= eta.minMinutes && actualWait <= eta.maxMinutes,
          early: eta.minMinutes - actualWait > 5,
          below: actualWait < eta.minMinutes,
          above: actualWait > eta.maxMinutes,
        });
      }
    }
  }

  const halfIndex = Math.floor(sessions.length / 2);
  const allMetrics = metricsFor(samples);
  const firstMetrics = metricsFor(samples.filter((sample) => sample.sessionIndex < halfIndex));
  const secondMetrics = metricsFor(samples.filter((sample) => sample.sessionIndex >= halfIndex));
  const selected = HALF === "first" ? firstMetrics : HALF === "second" ? secondMetrics : allMetrics;

  console.log("Queue ETA backtest (read-only; audit starts 2026-08-20)");
  console.log(`host: ${PROD_HOST}`);
  console.log(
    `sessions: ${sessions.length} (first half ${halfIndex}, second half ${sessions.length - halfIndex})`
  );
  console.log(
    `waiting spells: ${totalWaits} · samples: ${samples.length} · dropped >60 min: ${droppedOver60} · no actual start: ${noActualStart} · left-interrupted: ${leftInterrupted} · superseded: ${superseded} · duplicate sample keys: ${duplicateSamples}`
  );
  console.log(
    `suppressed: ${JSON.stringify(suppressed)} · missing target at sample time: ${missingTarget}`
  );
  console.log("");
  printMetrics("ALL", allMetrics);
  printMetrics("FIRST HALF", firstMetrics);
  printMetrics("SECOND HALF", secondMetrics);
  console.log("");
  console.log(`selected half: ${HALF} · gate: ${passes(selected) ? "PASS" : "FAIL"}`);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
