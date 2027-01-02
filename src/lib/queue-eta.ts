// ============================================================
// queue-eta — deterministic "when will I play?" range
// ============================================================
// Pure and clock-injected. The caller passes the current time and tonight's
// already-filtered median match duration; this module never reads the clock,
// database or React state. It seats on-deck matches before waiting groups of
// four, returns a rounded range covering the player's group and the next one,
// and suppresses rather than guessing when the inputs cannot support a range.
// ============================================================

import type { QueueStatus } from "@/types/database";

export const DEFAULT_MATCH_MINUTES = 15;
export const MIN_MATCH_MINUTES = 3;
export const MAX_MATCH_MINUTES = 45;
export const MIN_MATCH_SAMPLES = 5;
export const OVERDUE_GRACE_MINUTES = 2;
export const GROUP_SIZE = 4;
export const ROUND_MINUTES = 5;

export type MatchPace = {
  medianMinutes: number;
  /** Usable samples after dropping durations under 3 or over 45 minutes. */
  sampleCount: number;
};

/**
 * Tonight's pace from completed-match durations: drop <3 and >45 minutes,
 * take the median, and use the 15-minute default when fewer than 5 samples
 * remain (or when an outlier-only run leaves nothing).
 */
export function summarizeMatchDurations(
  durations: ReadonlyArray<number | null | undefined>
): MatchPace {
  const kept = durations
    .filter(
      (duration): duration is number =>
        typeof duration === "number" &&
        Number.isFinite(duration) &&
        duration >= MIN_MATCH_MINUTES &&
        duration <= MAX_MATCH_MINUTES
    )
    .sort((a, b) => a - b);

  if (kept.length < MIN_MATCH_SAMPLES) {
    return { medianMinutes: DEFAULT_MATCH_MINUTES, sampleCount: kept.length };
  }
  const middle = Math.floor(kept.length / 2);
  const median = kept.length % 2 === 1 ? kept[middle] : (kept[middle - 1] + kept[middle]) / 2;
  return { medianMinutes: median, sampleCount: kept.length };
}

export type QueueEtaCourt = {
  status: "available" | "in_use" | "closed";
  /** started_at of the match on this court while it is in_use. */
  startedAt?: string | null;
};

export type QueueEtaInput = {
  now: number | string | Date;
  myPlayerId: string;
  myStatus: QueueStatus | null;
  isPaused: boolean;
  /** Eligible waiting rows in displayed order, including the caller. */
  waitingPlayerIds: string[];
  /** Every court in the session. */
  courts: QueueEtaCourt[];
  /** Published pending matches waiting for a court, in on-deck order. */
  onDeckMatchCount: number;
  /** Tonight's median duration (after outlier filtering, or the default). */
  medianMatchMinutes: number;
};

export type QueueEtaReason =
  | "paused"
  | "drafted"
  | "on_deck"
  | "not_waiting"
  | "no_open_courts"
  | "fewer_than_four_waiting"
  | "invalid_clock";

export type QueueEtaResult =
  | { status: "estimate"; minMinutes: number; maxMinutes: number }
  | { status: "suppressed"; reason: QueueEtaReason };

function normalizeNow(now: number | string | Date): number | null {
  const ms = now instanceof Date ? now.getTime() : typeof now === "string" ? Date.parse(now) : now;
  return typeof ms === "number" && Number.isFinite(ms) ? ms : null;
}

function normalizePace(minutes: number): number {
  if (
    typeof minutes !== "number" ||
    !Number.isFinite(minutes) ||
    minutes < MIN_MATCH_MINUTES ||
    minutes > MAX_MATCH_MINUTES
  ) {
    return DEFAULT_MATCH_MINUTES;
  }
  return minutes;
}

function insertSorted(values: number[], value: number): void {
  let index = values.length;
  while (index > 0 && values[index - 1] > value) {
    values[index] = values[index - 1];
    index -= 1;
  }
  values[index] = value;
}

function seatGroup(freeTimes: number[], durationMs: number): number {
  // Caller guarantees a non-empty sorted list.
  const start = freeTimes.shift() as number;
  insertSorted(freeTimes, start + durationMs);
  return start;
}

export function estimateQueueEta(input: QueueEtaInput): QueueEtaResult {
  if (input.isPaused) return { status: "suppressed", reason: "paused" };
  if (input.myStatus === "drafted") return { status: "suppressed", reason: "drafted" };
  if (input.myStatus === "on_deck") return { status: "suppressed", reason: "on_deck" };
  if (input.myStatus !== "waiting") return { status: "suppressed", reason: "not_waiting" };

  const nowMs = normalizeNow(input.now);
  if (nowMs === null) return { status: "suppressed", reason: "invalid_clock" };

  const openCourts = input.courts.filter((court) => court.status !== "closed");
  if (openCourts.length === 0) {
    return { status: "suppressed", reason: "no_open_courts" };
  }

  const myIndex = input.waitingPlayerIds.indexOf(input.myPlayerId);
  if (myIndex === -1) return { status: "suppressed", reason: "not_waiting" };

  const groupIndex = Math.floor(myIndex / GROUP_SIZE);
  if (input.waitingPlayerIds.length < (groupIndex + 1) * GROUP_SIZE) {
    return { status: "suppressed", reason: "fewer_than_four_waiting" };
  }

  const paceMinutes = normalizePace(input.medianMatchMinutes);
  const durationMs = paceMinutes * 60_000;
  const graceMs = OVERDUE_GRACE_MINUTES * 60_000;

  const freeTimes = openCourts
    .map((court) => {
      if (court.status === "available") return nowMs;
      const startedMs = court.startedAt ? Date.parse(court.startedAt) : Number.NaN;
      if (!Number.isFinite(startedMs)) return nowMs + graceMs;
      const projectedEnd = startedMs + durationMs;
      // A court whose recorded start is already past its match duration is
      // stale: give it the fixed 2-minute grace, never a negative wait.
      return projectedEnd <= nowMs ? nowMs + graceMs : projectedEnd;
    })
    .sort((a, b) => a - b);

  const onDeck = Math.max(0, Math.floor(input.onDeckMatchCount));
  for (let i = 0; i < onDeck; i += 1) seatGroup(freeTimes, durationMs);
  for (let group = 0; group < groupIndex; group += 1) seatGroup(freeTimes, durationMs);

  const targetStart = seatGroup(freeTimes, durationMs);
  const nextStart = seatGroup(freeTimes, durationMs);
  const rawMin = Math.max(0, (targetStart - nowMs) / 60_000);
  const rawMax = Math.max(0, (nextStart - nowMs) / 60_000);
  const minMinutes = Math.max(0, Math.floor(rawMin / ROUND_MINUTES) * ROUND_MINUTES);
  const maxMinutes = Math.max(
    minMinutes + ROUND_MINUTES,
    Math.ceil(rawMax / ROUND_MINUTES) * ROUND_MINUTES
  );

  return { status: "estimate", minMinutes, maxMinutes };
}
