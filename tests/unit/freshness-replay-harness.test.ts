// ============================================================
// Freshness replay harness — unit tests
// ============================================================
// Intent: the pre-deploy gate's inputs are deterministic and the
// draft-queue simulator actually composes matches. The numeric
// G-1…G-11 table is scripts/replay-freshness-gate.ts (not CI).
// ============================================================

import { describe, expect, it } from "vitest";
import { replaySession } from "../../scripts/replay/simulate";
import { syntheticFixture } from "../../scripts/replay/synthetic";
import { computeMetrics } from "../../scripts/replay/metrics";
import type { PlayedMatch } from "../../scripts/replay/types";

describe("synthetic fixtures", () => {
  it("same seed is byte-identical", () => {
    expect(syntheticFixture(7)).toEqual(syntheticFixture(7));
    expect(syntheticFixture(7).sessionId).not.toBe(syntheticFixture(8).sessionId);
  });

  it("has 16–30 players, 2–4 courts, and at least one duration per court", () => {
    const f = syntheticFixture(3);
    expect(f.players.length).toBeGreaterThanOrEqual(16);
    expect(f.players.length).toBeLessThanOrEqual(30);
    expect(f.courts.length).toBeGreaterThanOrEqual(2);
    expect(f.courts.length).toBeLessThanOrEqual(4);
    for (const c of f.courts) expect(c.durationsMin.length).toBeGreaterThan(0);
  });
});

describe("draft-queue replay", () => {
  it("composes matches and never stalls the whole synthetic session", () => {
    const fixture = syntheticFixture(1);
    const off = replaySession(fixture, { freshness: false, draftQueue: true });
    const on = replaySession(fixture, { freshness: true, draftQueue: true });
    expect(off.matches.length).toBeGreaterThan(0);
    expect(on.matches.length).toBeGreaterThan(0);
    expect(on.diagnostics.stallEpisodes).toBeLessThanOrEqual(off.diagnostics.stallEpisodes + 1);
  });

  it("draft-queue waitingCount is unfiltered so both courts refill together", () => {
    const players = Array.from({ length: 16 }, (_, i) => ({
      player_id: `p${i}`,
      display_name: `P${i}`,
      skill_level_int: 3,
      skill_level: "intermediate",
      joinMin: 0,
    }));
    const fixture = {
      sessionId: "pair-refill",
      name: "pair-refill",
      day: "synthetic",
      t0: "2026-01-01T00:00:00.000Z",
      players,
      courts: [
        { id: "c0", name: "C0", durationsMin: Array(10).fill(20) },
        { id: "c1", name: "C1", durationsMin: Array(10).fill(20) },
      ],
      horizonMin: 80,
      realMatches: [],
    };
    const result = replaySession(fixture, { freshness: false, draftQueue: true });
    expect(result.matches.filter((m) => Math.abs(m.startMin - 40) < 1e-6).length).toBe(2);
  });

  it("ON cannot return a match when OFF cannot (per-call fail-open on a thin tick)", () => {
    const fixture = syntheticFixture(2);
    fixture.players = fixture.players.slice(0, 3);
    const off = replaySession(fixture, { freshness: false, draftQueue: true });
    const on = replaySession(fixture, { freshness: true, draftQueue: true });
    expect(off.matches.length).toBe(0);
    expect(on.matches.length).toBe(0);
  });
});

describe("production-shape replay option", () => {
  // 8 players, 1 court, 20-minute games. At t=0 four are composed and seated;
  // the other four wait. At t=20 the court frees and the engine composes a
  // second four AFTER the pre-fill promote found nothing on deck. The
  // historical replay promoted again after the fill and seated it; production
  // does not, so with `noPromoteAfterFill` that court must stay idle.
  function eightPlayerFixture() {
    return {
      sessionId: "no-promote-after-fill",
      name: "no-promote-after-fill",
      day: "synthetic",
      t0: "2026-01-01T00:00:00.000Z",
      players: Array.from({ length: 8 }, (_, i) => ({
        player_id: `p${i}`,
        display_name: `P${i}`,
        skill_level_int: 3,
        skill_level: "intermediate",
        joinMin: 0,
      })),
      courts: [{ id: "c0", name: "C0", durationsMin: Array(10).fill(20) }],
      horizonMin: 60,
      realMatches: [],
    };
  }

  it("noPromoteAfterFill leaves the late-composed draft on deck instead of seating it", () => {
    const fixture = eightPlayerFixture();
    const historical = replaySession(fixture, {
      freshness: false,
      draftQueue: true,
      noPromoteAfterFill: false,
    });
    const production = replaySession(fixture, {
      freshness: false,
      draftQueue: true,
      noPromoteAfterFill: true,
    });
    expect(historical.matches.map((m) => m.startMin)).toEqual([0, 20, 40, 60]);
    expect(production.matches.map((m) => m.startMin)).toEqual([0]);
  });

  it("reports court idle minutes and rematch pairs served from the match list", () => {
    const match = (seq: number, startMin: number, endMin: number, ids: string[]): PlayedMatch => ({
      seq,
      courtId: "c0",
      startMin,
      endMin,
      teamA: ids.slice(0, 2),
      teamB: ids.slice(2),
    });
    // Match 2 repeats three of the four players from match 1 (p1, p2, p3):
    // pair (p1,p2), (p1,p3), (p2,p3) = 3 immediate-rematch pairs.
    const matches = [
      match(1, 0, 20, ["p1", "p2", "p3", "p4"]),
      match(2, 30, 50, ["p1", "p2", "p3", "p5"]),
    ];
    const m = computeMetrics(matches, 5, { courtCount: 1, horizonMin: 60 });
    expect(m.rematchPairsServed).toBe(3);
    expect(m.rematchMatches).toBe(1);
    // Busy time is 20 + 20 = 40 of 60 court-minutes.
    expect(m.courtIdleMinutes).toBe(20);
  });
});
