// ============================================================
// Task 3 — rematch deferral + late-draft seating (REAL database)
// ============================================================
// The unit half (tests/unit/rematch-defer.test.ts) pins the decision table
// against a mocked client. This suite proves the wiring to a real DB, in the
// exact shapes the plan requires:
//
//   RD-DB-1  auto-publish: defer while all courts are busy → a match ends with
//            nothing on deck → the engine's new draft reaches `in_progress` on
//            that same court with NO extra press.
//   RD-DB-2  a competing start on the same court leaves exactly ONE in_progress
//            match (the atomic available → in_use claim).
//   RD-DB-3  draft mode, the full lifecycle: deferral → match end → draft →
//            publish → start → completed. Nothing is stamped by hand.
//   RD-DB-4  cancel follows the same path as end (auto-publish late seat).
//   RD-DB-5  flag off = today's behaviour: the fallback is committed while all
//            courts are busy (no deferral).
//
// MATCHMAKING_REMATCH_DEFER is explicitly `on` only; each test sets it and
// restores the environment afterwards.
// ============================================================

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Faker, en } from "@faker-js/faker";
import {
  makeProfile,
  makeSession,
  makeQueueEntry,
  makeCourt,
  makeMatch,
  makeMatchViaRpc,
  makeCompletedMatch,
  enableAutoMatchmaking,
} from "./factories";
import { serviceClient, truncateTracked } from "./helpers/truncate";
import { flushAfterCallbacks } from "./helpers/after-queue";
import { mockAuthAs, clearMockAuth } from "./helpers/mock-auth";
import { endMatchAction, cancelMatchAction } from "@/app/actions/match-lifecycle";
import { publishMatchAction } from "@/app/actions/match-drafts";
import { runEngineForSession, callNextMatch } from "@/app/actions/matchmaking";
import type { SkillLevel } from "@/types/database";

const faker = new Faker({ locale: [en] });
faker.seed(7313);

const ORIGINAL_DEFER = process.env.MATCHMAKING_REMATCH_DEFER;

beforeEach(() => {
  process.env.MATCHMAKING_REMATCH_DEFER = "on";
});

afterEach(async () => {
  clearMockAuth();
  await flushAfterCallbacks();
  await truncateTracked();
  if (ORIGINAL_DEFER === undefined) delete process.env.MATCHMAKING_REMATCH_DEFER;
  else process.env.MATCHMAKING_REMATCH_DEFER = ORIGINAL_DEFER;
});

// ── Local helpers ─────────────────────────────────────────────

async function players(n: number, skill: SkillLevel = "intermediate") {
  return Promise.all(Array.from({ length: n }, () => makeProfile({ faker, skill })));
}

async function setAutoPublish(sessionId: string, on: boolean): Promise<void> {
  const { error } = await serviceClient()
    .from("sessions")
    .update({ auto_publish: on })
    .eq("id", sessionId);
  if (error) throw new Error(`[setAutoPublish] ${error.message}`);
}

async function setGamesAndWait(entryId: string, games: number, minutesAgo: number) {
  const { error } = await serviceClient()
    .from("queue_entries")
    .update({
      games_played: games,
      joined_at: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
    })
    .eq("id", entryId);
  if (error) throw new Error(`[setGamesAndWait] ${error.message}`);
}

/**
 * Four waiting players whose last game was together (a completed foursome).
 * Every pair in this pool is a last-game pair → the only proposal is the
 * rematch fallback, which is exactly the input Task 3's deferral guards.
 */
async function seedStaleWaiters(
  sessionId: string,
  waits: [number, number, number, number] = [14, 12, 12, 12]
) {
  const ps = await players(4);
  await makeCompletedMatch({
    sessionId,
    teamA: [ps[0].id, ps[1].id],
    teamB: [ps[2].id, ps[3].id],
    createdAt: new Date(Date.now() - 35 * 60_000).toISOString(),
  });
  for (let i = 0; i < 4; i++) {
    const entry = await makeQueueEntry({ sessionId, playerId: ps[i].id });
    await setGamesAndWait(entry.id, 1, waits[i]);
  }
  return ps;
}

/** A live in-progress match on `courtId` with its roster `playing` in the queue. */
async function seedInProgressMatch(sessionId: string, courtId: string, minutesAgo = 10) {
  const ps = await players(4);
  for (const p of ps) {
    const entry = await makeQueueEntry({ sessionId, playerId: p.id, status: "playing" });
    await setGamesAndWait(entry.id, 1, minutesAgo);
  }
  const match = await makeMatch({
    sessionId,
    teamA: [ps[0].id, ps[1].id],
    teamB: [ps[2].id, ps[3].id],
    courtId,
    status: "in_progress",
    isPublished: true,
  });
  const { error } = await serviceClient()
    .from("matches")
    .update({ started_at: new Date(Date.now() - minutesAgo * 60_000).toISOString() })
    .eq("id", match.id);
  if (error) throw new Error(`[seedInProgressMatch] ${error.message}`);
  return { matchId: match.id, players: ps };
}

async function pendingMatches(sessionId: string) {
  const { data } = await serviceClient()
    .from("matches")
    .select("id, status, is_published, court_id, created_method")
    .eq("session_id", sessionId)
    .eq("status", "pending")
    .order("created_at", { ascending: true });
  return data ?? [];
}

async function inProgressMatches(sessionId: string) {
  const { data } = await serviceClient()
    .from("matches")
    .select("id, status, is_published, court_id, created_method")
    .eq("session_id", sessionId)
    .eq("status", "in_progress")
    .order("created_at", { ascending: true });
  return data ?? [];
}

async function courtStatus(courtId: string): Promise<string | null> {
  const { data } = await serviceClient()
    .from("courts")
    .select("status")
    .eq("id", courtId)
    .maybeSingle();
  return (data?.status as string | null) ?? null;
}

async function baseSetup(opts: { autoPublish?: boolean; courts?: number } = {}) {
  const organizer = await makeProfile({ faker, skill: "intermediate" });
  const session = await makeSession({ faker, organizer: organizer.id });
  await enableAutoMatchmaking(session.id);
  if (opts.autoPublish) await setAutoPublish(session.id, true);
  const courtRows = [];
  for (let i = 0; i < (opts.courts ?? 1); i++) {
    courtRows.push(await makeCourt({ sessionId: session.id, name: `Court ${i + 1}` }));
  }
  return { organizer, session, court: courtRows[0], courts: courtRows };
}

// ── RD-DB-1: auto-publish late seat ───────────────────────────

describe("RD-DB-1 — auto-publish: end a match with nothing on deck → in_progress on that court", () => {
  it("defers first, then endMatchAction seats the new draft on the freed court with no extra press", async () => {
    const { organizer, session, court } = await baseSetup({ autoPublish: true });
    // Freeze the court as busy: the match about to end is in_progress on it.
    const live = await seedInProgressMatch(session.id, court.id);
    await serviceClient().from("courts").update({ status: "in_use" }).eq("id", court.id);
    await seedStaleWaiters(session.id);

    // 1. All courts busy → the rematch fallback is DEFERRED (nothing on deck).
    await runEngineForSession(session.id);
    expect(await pendingMatches(session.id)).toHaveLength(0);

    // 2. End the live match. Promotion before the engine finds nothing on deck;
    //    Task 3a then runs the engine inline, claims the freed court and
    //    promotes the new draft on THAT court — no organizer press.
    const restore = mockAuthAs(organizer.id);
    try {
      expect(await endMatchAction(live.matchId, 21, 15)).toMatchObject({ success: true });
      await flushAfterCallbacks();
    } finally {
      restore();
    }

    const liveAfter = await inProgressMatches(session.id);
    expect(
      liveAfter,
      JSON.stringify({
        pending: await pendingMatches(session.id),
        court: await courtStatus(court.id),
      })
    ).toHaveLength(1);
    expect(liveAfter[0].court_id).toBe(court.id);
    expect(liveAfter[0].is_published).toBe(true);
    // The match that just ended is not the one in progress.
    expect(liveAfter[0].id).not.toBe(live.matchId);
    expect(await courtStatus(court.id)).toBe("in_use");
    // No extra pending rows are left behind by the late-seat retry.
    expect(await pendingMatches(session.id)).toHaveLength(0);
  });
});

// ── RD-DB-2: competing start on the same court ────────────────

describe("RD-DB-2 — competing starts on the same court leave exactly one in_progress match", () => {
  it("two concurrent Call Next requests: the atomic available → in_use claim lets exactly one win", async () => {
    const { organizer, session, court } = await baseSetup();
    // Two published on-deck matches waiting for the one free court.
    const a = await players(4);
    const b = await players(4);
    for (const p of [...a, ...b]) await makeQueueEntry({ sessionId: session.id, playerId: p.id });
    await makeMatchViaRpc({
      sessionId: session.id,
      teamA: [a[0].id, a[1].id],
      teamB: [a[2].id, a[3].id],
      isPublished: true,
    });
    await makeMatchViaRpc({
      sessionId: session.id,
      teamA: [b[0].id, b[1].id],
      teamB: [b[2].id, b[3].id],
      isPublished: true,
    });

    let results: Array<{ success: boolean; message: string }> = [];
    const restore = mockAuthAs(organizer.id);
    try {
      results = await Promise.all([
        callNextMatch(session.id, court.id),
        callNextMatch(session.id, court.id),
      ]);
      await flushAfterCallbacks();
    } finally {
      restore();
    }

    // The source of truth is the DB: exactly one match reached the court.
    // (At most one Call Next may report success; a response can be lost after
    // the RPC committed, so the result count is NOT the invariant.)
    const inProgress = await inProgressMatches(session.id);
    expect(inProgress, JSON.stringify(results)).toHaveLength(1);
    expect(inProgress[0].court_id).toBe(court.id);
    expect(await courtStatus(court.id)).toBe("in_use");
    expect(results.filter((r) => r.success).length).toBeLessThanOrEqual(1);
    // The loser's attempted promote did not consume the other on-deck match.
    expect(await pendingMatches(session.id)).toHaveLength(1);
  });
});

// ── RD-DB-3: draft mode, full lifecycle ───────────────────────

describe("RD-DB-3 — draft mode: deferral → match end → draft → publish → start → completed", () => {
  it("drives a real match from a deferred fallback all the way to completed", async () => {
    const { organizer, session, court } = await baseSetup({ autoPublish: false });
    const live = await seedInProgressMatch(session.id, court.id);
    await serviceClient().from("courts").update({ status: "in_use" }).eq("id", court.id);
    await seedStaleWaiters(session.id);

    // 1. Deferral: all courts busy + one live match + a rematch fallback only.
    await runEngineForSession(session.id);
    expect(await pendingMatches(session.id)).toHaveLength(0);
    const { data: stillWaiting } = await serviceClient()
      .from("queue_entries")
      .select("status")
      .eq("session_id", session.id)
      .in("status", ["waiting", "drafted"]);
    expect(stillWaiting?.every((r) => r.status === "waiting")).toBe(true);

    const restore = mockAuthAs(organizer.id);
    try {
      // 2. Match ends in draft mode: the engine is scheduled (after) and
      //    composes a DRAFT — no automatic seating in draft mode.
      expect(await endMatchAction(live.matchId, 21, 15)).toMatchObject({ success: true });
      await flushAfterCallbacks();

      const drafts = await pendingMatches(session.id);
      expect(drafts).toHaveLength(1);
      expect(drafts[0].is_published).toBe(false);
      // The court was freed; only an explicit publish + Call Next will seat it.
      expect(await inProgressMatches(session.id)).toHaveLength(0);
      expect(await courtStatus(court.id)).toBe("available");

      // 3. Publish the draft.
      expect(await publishMatchAction(drafts[0].id)).toMatchObject({ success: true });

      // 4. Start (the existing Call Next) — claims the free court and promotes.
      const started = await callNextMatch(session.id, court.id);
      expect(started).toMatchObject({ success: true });
      await flushAfterCallbacks();

      const liveNow = await inProgressMatches(session.id);
      expect(liveNow).toHaveLength(1);
      expect(liveNow[0].court_id).toBe(court.id);

      // 5. Complete it.
      expect(await endMatchAction(liveNow[0].id, 21, 18)).toMatchObject({ success: true });
      await flushAfterCallbacks();

      const { data: finalRow } = await serviceClient()
        .from("matches")
        .select("status")
        .eq("id", liveNow[0].id)
        .maybeSingle();
      expect(finalRow?.status).toBe("completed");
      expect(await courtStatus(court.id)).toBe("available");
    } finally {
      restore();
    }
  });
});

// ── RD-DB-4: cancel follows the same path as end ──────────────

describe("RD-DB-4 — cancel: seat a late draft on the freed court", () => {
  it("cancelling the live match on an auto-publish session seats the new draft on that court", async () => {
    const { organizer, session, court } = await baseSetup({ autoPublish: true });
    const live = await seedInProgressMatch(session.id, court.id);
    await serviceClient().from("courts").update({ status: "in_use" }).eq("id", court.id);
    await seedStaleWaiters(session.id);

    const restore = mockAuthAs(organizer.id);
    try {
      expect(await cancelMatchAction(live.matchId)).toMatchObject({ success: true });
      await flushAfterCallbacks();
    } finally {
      restore();
    }

    const inProgress = await inProgressMatches(session.id);
    expect(inProgress).toHaveLength(1);
    expect(inProgress[0].court_id).toBe(court.id);
    expect(inProgress[0].id).not.toBe(live.matchId);
    expect(await courtStatus(court.id)).toBe("in_use");
    // The cancelled match is not in progress any more.
    const { data: cancelled } = await serviceClient()
      .from("matches")
      .select("status")
      .eq("id", live.matchId)
      .maybeSingle();
    expect(cancelled?.status).toBe("cancelled");
  });
});

// ── RD-DB-5: flag off = today's behaviour ─────────────────────

describe("RD-DB-5 — flag off: no deferral, no late-seat", () => {
  it("all courts busy + rematch fallback → committed exactly as before", async () => {
    process.env.MATCHMAKING_REMATCH_DEFER = "off";
    const { session, court } = await baseSetup({ autoPublish: false });
    await seedInProgressMatch(session.id, court.id);
    await serviceClient().from("courts").update({ status: "in_use" }).eq("id", court.id);
    await seedStaleWaiters(session.id);

    await runEngineForSession(session.id);

    // Without the flag the fallback is committed even though every court is busy.
    expect(await pendingMatches(session.id)).toHaveLength(1);
    expect(await inProgressMatches(session.id)).toHaveLength(1); // only the seed match
  });
});
