// ============================================================
// queue-eta — deterministic estimator + pace median
// ============================================================

import { describe, it, expect } from "vitest";
import {
  DEFAULT_MATCH_MINUTES,
  estimateQueueEta,
  summarizeMatchDurations,
  type QueueEtaInput,
} from "@/lib/queue-eta";

const NOW = Date.parse("2027-01-03T12:00:00.000Z");
const isoFromNow = (minutes: number) => new Date(NOW + minutes * 60_000).toISOString();
const WAITING = ["me", "p2", "p3", "p4"];

function input(overrides: Partial<QueueEtaInput> = {}): QueueEtaInput {
  return {
    now: NOW,
    myPlayerId: "me",
    myStatus: "waiting",
    isPaused: false,
    waitingPlayerIds: WAITING,
    courts: [{ status: "available" }],
    onDeckMatchCount: 0,
    medianMatchMinutes: 15,
    ...overrides,
  };
}

describe("summarizeMatchDurations", () => {
  it("drops matches under 3 or over 45 minutes and takes the median", () => {
    expect(summarizeMatchDurations([1, 60, 10, 12, 14, 16, 18])).toEqual({
      medianMinutes: 14,
      sampleCount: 5,
    });
  });

  it("keeps the exact 3 and 45 minute boundaries", () => {
    expect(summarizeMatchDurations([3, 45, 2.9, 45.1])).toEqual({
      medianMinutes: DEFAULT_MATCH_MINUTES,
      sampleCount: 2,
    });
  });

  it("uses the 15-minute default with fewer than five usable samples", () => {
    expect(summarizeMatchDurations([10, 12, 14, 16])).toEqual({
      medianMinutes: 15,
      sampleCount: 4,
    });
  });

  it("averages the two middle values for an even number of samples", () => {
    expect(summarizeMatchDurations([10, 10, 20, 20, 30, 30])).toEqual({
      medianMinutes: 20,
      sampleCount: 6,
    });
  });

  it("ignores null, undefined and non-finite durations", () => {
    expect(summarizeMatchDurations([3, 4, 5, 6, 7, null, undefined, Number.NaN, Infinity])).toEqual(
      { medianMinutes: 5, sampleCount: 5 }
    );
  });
});

describe("estimateQueueEta", () => {
  it("uses one open, available court and covers this group plus the next", () => {
    expect(estimateQueueEta(input())).toEqual({
      status: "estimate",
      minMinutes: 0,
      maxMinutes: 15,
    });
  });

  it("uses four open courts without manufacturing a wait", () => {
    expect(
      estimateQueueEta(
        input({
          courts: [
            { status: "available" },
            { status: "available" },
            { status: "available" },
            { status: "available" },
          ],
        })
      )
    ).toEqual({ status: "estimate", minMinutes: 0, maxMinutes: 5 });
  });

  it("seats on-deck matches before the waiting groups", () => {
    expect(
      estimateQueueEta(
        input({
          medianMatchMinutes: 10,
          onDeckMatchCount: 1,
        })
      )
    ).toEqual({ status: "estimate", minMinutes: 10, maxMinutes: 20 });
  });

  it("accounts for groups ahead of the player in display order", () => {
    const waiting = ["p1", "p2", "p3", "p4", "me", "p6", "p7", "p8"];
    expect(estimateQueueEta(input({ waitingPlayerIds: waiting, medianMatchMinutes: 10 }))).toEqual({
      status: "estimate",
      minMinutes: 10,
      maxMinutes: 20,
    });
  });

  it("projects an in-use court from its started_at + duration", () => {
    expect(
      estimateQueueEta(
        input({
          courts: [{ status: "in_use", startedAt: isoFromNow(-10) }],
          medianMatchMinutes: 15,
        })
      )
    ).toEqual({ status: "estimate", minMinutes: 5, maxMinutes: 20 });
  });

  it("gives an overdue match a 2-minute grace instead of a negative wait", () => {
    expect(
      estimateQueueEta(
        input({
          courts: [
            { status: "in_use", startedAt: isoFromNow(-120) },
            { status: "in_use", startedAt: isoFromNow(-90) },
            { status: "in_use", startedAt: isoFromNow(-60) },
            { status: "in_use", startedAt: isoFromNow(-30) },
          ],
        })
      )
    ).toEqual({ status: "estimate", minMinutes: 0, maxMinutes: 5 });
  });

  it("recomputes from a fresh clock as an in-progress match ages", () => {
    const courts = [{ status: "in_use" as const, startedAt: isoFromNow(-1) }];
    const early = estimateQueueEta(input({ courts, now: NOW }));
    const later = estimateQueueEta(input({ courts, now: NOW + 10 * 60_000 }));
    expect(early).toEqual({ status: "estimate", minMinutes: 10, maxMinutes: 30 });
    expect(later).toEqual({ status: "estimate", minMinutes: 0, maxMinutes: 20 });
  });

  it("normalizes an invalid or outlier median to the 15-minute default", () => {
    expect(estimateQueueEta(input({ medianMatchMinutes: 90 }))).toEqual({
      status: "estimate",
      minMinutes: 0,
      maxMinutes: 15,
    });
  });

  it("suppresses every unsupported state with a reason", () => {
    expect(estimateQueueEta(input({ isPaused: true }))).toEqual({
      status: "suppressed",
      reason: "paused",
    });
    expect(estimateQueueEta(input({ myStatus: "drafted" }))).toEqual({
      status: "suppressed",
      reason: "drafted",
    });
    expect(estimateQueueEta(input({ myStatus: "on_deck" }))).toEqual({
      status: "suppressed",
      reason: "on_deck",
    });
    expect(estimateQueueEta(input({ myStatus: "playing" }))).toEqual({
      status: "suppressed",
      reason: "not_waiting",
    });
    expect(estimateQueueEta(input({ myPlayerId: "absent" }))).toEqual({
      status: "suppressed",
      reason: "not_waiting",
    });
    expect(estimateQueueEta(input({ courts: [] }))).toEqual({
      status: "suppressed",
      reason: "no_open_courts",
    });
    expect(estimateQueueEta(input({ courts: [{ status: "closed" }] }))).toEqual({
      status: "suppressed",
      reason: "no_open_courts",
    });
    expect(estimateQueueEta(input({ waitingPlayerIds: ["me", "p2", "p3"] }))).toEqual({
      status: "suppressed",
      reason: "fewer_than_four_waiting",
    });
  });

  it("suppresses an incomplete player group, not just a short overall list", () => {
    expect(estimateQueueEta(input({ waitingPlayerIds: ["p1", "p2", "p3", "p4", "me"] }))).toEqual({
      status: "suppressed",
      reason: "fewer_than_four_waiting",
    });
  });

  it("suppresses a non-finite clock", () => {
    expect(estimateQueueEta(input({ now: Number.NaN }))).toEqual({
      status: "suppressed",
      reason: "invalid_clock",
    });
  });

  it("treats an in-use court with no start time as an overdue match", () => {
    expect(
      estimateQueueEta(
        input({
          courts: [{ status: "in_use", startedAt: null }, { status: "available" }],
        })
      )
    ).toEqual({ status: "estimate", minMinutes: 0, maxMinutes: 5 });
  });
});
