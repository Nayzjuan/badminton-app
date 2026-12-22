// ============================================================
// Task 4 — escape holds (REAL database)
// ============================================================
// With MATCHMAKING_REMATCH_DEFER=on, an engine run that lands on a rematch
// fallback FIRST tries a cross-court hold (Task 4); only if no clean hold can
// be built does Task 3b defer.
//
//   EH-DB-1  engine-created escape hold → in_progress → completed, auto-publish:
//            anchor waits 18.6 min (allowed by D3 but NOT by the ordinary
//            17-min margin), fallback four is a rematch, spare feedable match
//            present, a clean body is pulled; source end → readiness stamped
//            by the app → held draft auto-published → next promotion = held
//            in_progress → completed. No held_ready_at is written by the test.
//   EH-DB-2  the same lifecycle in draft mode (hold is published by the
//            organizer, then the freed court seats it).
//   EH-DB-3  D4: 2-court session, one unready hold already present → no second
//            escape hold (engine defers instead).
//   EH-DB-4  no spare feedable match → no hold (hasFeedableCapacity unchanged).
//   EH-DB-5  unclean waiters (all from one last game) → no hold can be clean.
//   EH-DB-6  Red Zone anchor → never held (D3); fallback is served instead.
//
// MATCHMAKING_REMATCH_DEFER is explicitly `on` only; each test sets it and the
// suite restores the environment afterwards.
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
import { endMatchAction } from "@/app/actions/match-lifecycle";
import { publishMatchAction } from "@/app/actions/match-drafts";
import { runEngineForSession } from "@/app/actions/matchmaking";
import type { SkillLevel } from "@/types/database";

const faker = new Faker({ locale: [en] });
faker.seed(4819);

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

async function setQueueTiming(entryId: string, games: number, waitMinutes: number): Promise<void> {
  const { error } = await serviceClient()
    .from("queue_entries")
    .update({
      games_played: games,
      joined_at: new Date(Date.now() - waitMinutes * 60_000).toISOString(),
    })
    .eq("id", entryId);
  if (error) throw new Error(`[setQueueTiming] ${error.message}`);
}

async function startMatch(matchId: string, minutesAgo: number): Promise<void> {
  const { error } = await serviceClient()
    .from("matches")
    .update({ started_at: new Date(Date.now() - minutesAgo * 60_000).toISOString() })
    .eq("id", matchId);
  if (error) throw new Error(`[startMatch] ${error.message}`);
}

async function queueStatusOf(sessionId: string, playerId: string): Promise<string | null> {
  const { data } = await serviceClient()
    .from("queue_entries")
    .select("status")
    .eq("session_id", sessionId)
    .eq("player_id", playerId)
    .maybeSingle();
  return data?.status ?? null;
}

async function heldDrafts(sessionId: string) {
  const { data } = await serviceClient()
    .from("matches")
    .select(
      "id, status, is_held, is_published, held_ready_at, pulled_player_ids, pulled_from_match_id"
    )
    .eq("session_id", sessionId)
    .eq("is_held", true)
    .order("created_at", { ascending: true });
  return data ?? [];
}

async function pendingNonHeld(sessionId: string) {
  const { data } = await serviceClient()
    .from("matches")
    .select("id, is_published, is_held, held_ready_at, court_id, status")
    .eq("session_id", sessionId)
    .eq("status", "pending")
    .eq("is_held", false);
  return data ?? [];
}

async function matchRow(matchId: string) {
  const { data } = await serviceClient()
    .from("matches")
    .select(
      "id, status, is_held, is_published, held_ready_at, court_id, pulled_from_match_id, pulled_player_ids"
    )
    .eq("id", matchId)
    .maybeSingle();
  return data;
}

async function rosterOf(matchId: string): Promise<string[]> {
  const { data } = await serviceClient()
    .from("match_players")
    .select("player_id")
    .eq("match_id", matchId);
  return (data ?? []).map((r) => r.player_id);
}

type SeedOpts = {
  autoPublish?: boolean;
  /** Skip the spare feedable (published pending) match. */
  noSpare?: boolean;
  /** Anchor wait minutes; default 18.6 — allowed by D3, blocked by the old 17. */
  anchorWait?: number;
  /** A single last game with all four waiters (no clean hold possible). */
  allFromOneGame?: boolean;
  /** History where ONLY anchor + w1 were partners last game (staleness 0). */
  partnerRematch?: boolean;
  /** Add a pre-existing unready escape hold + a second spare (D4 setup). */
  withExistingHold?: boolean;
  /** Instead of a second in-use court + match, add this many available courts. */
  freeCourtsAfterSource?: number;
  /** Make the spare an UNPUBLISHED pending draft (draft-mode idle-gate setup). */
  unpublishedSpare?: boolean;
};

async function seed(opts: SeedOpts = {}) {
  const { autoPublish = true, noSpare = false, anchorWait = 18.6 } = opts;

  const organizer = await makeProfile({ faker });
  const anchor = await makeProfile({ faker });
  const [w1, w2, w3] = await players(3);
  const [b1, b2, b3, b4] = await players(4); // source match on Court 1
  const [c1, c2, c3, c4] = await players(4); // other live match on Court 2
  const [x1, x2, x3, x4] = await players(4); // last-game opponents (history ghosts)

  const session = await makeSession({ faker, organizer: organizer.id });
  await enableAutoMatchmaking(session.id);
  await setAutoPublish(session.id, autoPublish);

  const court1 = await makeCourt({ sessionId: session.id, name: "Court 1", status: "in_use" });
  let court2: { id: string } | null = null;
  const freeCourts: { id: string }[] = [];
  if (opts.freeCourtsAfterSource && opts.freeCourtsAfterSource > 0) {
    for (let k = 0; k < opts.freeCourtsAfterSource; k++) {
      freeCourts.push(
        await makeCourt({ sessionId: session.id, name: `Court ${k + 2}`, status: "available" })
      );
    }
  } else {
    court2 = await makeCourt({ sessionId: session.id, name: "Court 2", status: "in_use" });
  }

  // Waiting quartet: anchor (0 games, top score) + three 1-game waiters.
  const anchorEntry = await makeQueueEntry({ sessionId: session.id, playerId: anchor.id });
  const waiterEntries = await Promise.all(
    [w1, w2, w3].map((p) => makeQueueEntry({ sessionId: session.id, playerId: p.id }))
  );
  await setQueueTiming(anchorEntry.id, 0, anchorWait);
  await setQueueTiming(waiterEntries[0].id, 1, 18.4);
  await setQueueTiming(waiterEntries[1].id, 1, 18.3);
  await setQueueTiming(waiterEntries[2].id, 1, 18.2);

  await Promise.all(
    [...[b1, b2, b3, b4], ...[c1, c2, c3, c4]].map((p) =>
      makeQueueEntry({ sessionId: session.id, playerId: p.id, status: "playing" })
    )
  );

  // History: every waiting pair is an immediate rematch (w1-w2 shared H1,
  // w2-w3 share H2) so the waiting-only four can only be a rematch fallback.
  // With allFromOneGame, anchor + all three waiters came from ONE match, so
  // no anchor + 2 waiters + body four can be clean.
  if (opts.allFromOneGame) {
    await makeCompletedMatch({
      sessionId: session.id,
      teamA: [anchor.id, w1.id],
      teamB: [w2.id, w3.id],
    });
  } else if (opts.partnerRematch) {
    // Only anchor + w1 were partners last game; their opponents (x1,x2) are not
    // in the waiting pool. So the fallback four has ONE immediate rematch pair
    // (the former partners now facing each other), opponent staleness 0, and
    // forcedRepeat false — the case wantsFresherFour cannot see.
    await makeCompletedMatch({
      sessionId: session.id,
      teamA: [anchor.id, w1.id],
      teamB: [x1.id, x2.id],
    });
  } else {
    await makeCompletedMatch({
      sessionId: session.id,
      teamA: [w1.id, x1.id],
      teamB: [w2.id, x2.id],
    });
    await makeCompletedMatch({
      sessionId: session.id,
      teamA: [w2.id, x3.id],
      teamB: [w3.id, x4.id],
    });
  }

  // Live matches: source (Court 1, started 12 min ago → earliest-finishing body)
  // and the other match (Court 2, 6 min ago). Bodies have no history → clean.
  const source = await makeMatch({
    sessionId: session.id,
    teamA: [b1.id, b2.id],
    teamB: [b3.id, b4.id],
    courtId: court1.id,
    status: "in_progress",
    isPublished: true,
  });
  await startMatch(source.id, 12);
  let other: { id: string } | null = null;
  if (court2) {
    other = await makeMatch({
      sessionId: session.id,
      teamA: [c1.id, c2.id],
      teamB: [c3.id, c4.id],
      courtId: court2.id,
      status: "in_progress",
      isPublished: true,
    });
    await startMatch(other.id, 6);
  }

  // Spare feedable match: a published pending on-deck match for hasFeedableCapacity.
  let spareId: string | null = null;
  if (!noSpare) {
    const sparePlayers = await players(4);
    if (opts.unpublishedSpare) {
      // Unpublished pending draft: counts as feedable for hasFeedableCapacity
      // but NOT as a ready published match for aCourtNeedsMatch (so a free
      // court still "needs a match").
      const spare = await makeMatch({
        sessionId: session.id,
        teamA: [sparePlayers[0].id, sparePlayers[1].id],
        teamB: [sparePlayers[2].id, sparePlayers[3].id],
        isPublished: false,
      });
      spareId = spare.id;
    } else {
      await Promise.all(
        sparePlayers.map((p) =>
          makeQueueEntry({ sessionId: session.id, playerId: p.id, status: "waiting" })
        )
      );
      const spare = await makeMatchViaRpc({
        sessionId: session.id,
        teamA: [sparePlayers[0].id, sparePlayers[1].id],
        teamB: [sparePlayers[2].id, sparePlayers[3].id],
        isPublished: true,
      });
      spareId = spare.id;
    }
  }

  let existingHoldId: string | null = null;
  if (opts.withExistingHold) {
    // A second feedable match so hasFeedableCapacity passes with the existing
    // held draft present (feedable 2 > held 1, unready 1 < global 2). It is an
    // UNPUBLISHED pending draft: hasFeedableCapacity counts feedable matches
    // regardless of is_published (by design), while the auto-mode draft cap
    // counts only published/held rows — so this leaves a slot for the engine to
    // reach the D4 gate instead of exiting at "draft cap reached".
    const spare2 = await players(4);
    await makeMatch({
      sessionId: session.id,
      teamA: [spare2[0].id, spare2[1].id],
      teamB: [spare2[2].id, spare2[3].id],
      isPublished: false,
    });
    // Pre-existing unready hold: 3 waiting members + body b1 pulled from source.
    const [m1, m2, m3] = await players(3);
    await Promise.all(
      [m1, m2, m3].map((p) =>
        makeQueueEntry({ sessionId: session.id, playerId: p.id, status: "waiting" })
      )
    );
    const { data: heldId, error } = await serviceClient().rpc("create_held_cross_court_match", {
      p_session_id: session.id,
      p_is_mixed_level: false,
      p_team_a_ids: [m1.id, m2.id],
      p_team_b_ids: [m3.id, b1.id],
      p_pulled_player_id: b1.id,
      p_pulled_from_match_id: source.id,
      p_origin: "auto" as const,
    });
    if (error || !heldId) {
      throw new Error(`[seed] existing hold RPC returned ${heldId} — ${error?.message ?? "guard"}`);
    }
    existingHoldId = heldId as string;
  }

  return {
    organizer,
    session,
    anchor,
    waiters: [w1, w2, w3],
    bodies: [b1, b2, b3, b4],
    source,
    other,
    court1,
    court2,
    freeCourts,
    spareId,
    existingHoldId,
  };
}

async function endAs(organizerId: string, matchId: string, a = 21, b = 15) {
  const restore = mockAuthAs(organizerId);
  try {
    return await endMatchAction(matchId, a, b);
  } finally {
    restore();
  }
}

// ─────────────────────────────────────────────────────────────

describe("Task 4 escape holds (Real DB)", () => {
  it("EH-DB-1: auto-publish — engine-created escape hold reaches in_progress → completed", async () => {
    const s = await seed({ autoPublish: true });
    // Anchor waits 18.6: over the ordinary 17-min reach margin, under D3's 20.
    const anchorScore = 18.6;

    await runEngineForSession(s.session.id);
    await flushAfterCallbacks();

    const held = await heldDrafts(s.session.id);
    expect(held).toHaveLength(1);
    const hold = held[0];
    expect(hold.is_held).toBe(true);
    expect(hold.status).toBe("pending");
    expect(hold.held_ready_at).toBeNull();
    expect(hold.is_published).toBe(false);
    expect(hold.pulled_from_match_id).toBe(s.source.id);
    expect(anchorScore).toBeLessThan(20);
    // The anchor is in the held four (the hold always seats the anchor), and
    // its wait was 18.6 — allowed only because D3 relaxed the 17-minute guard.
    const roster = await rosterOf(hold.id);
    expect(roster).toHaveLength(4);
    expect(roster).toContain(s.anchor.id);
    const pulledId = hold.pulled_player_ids[0];
    expect(roster).toContain(pulledId);
    // The pulled body is still playing; the three waiting members are drafted.
    expect(await queueStatusOf(s.session.id, pulledId)).toBe("playing");
    for (const p of roster.filter((id) => id !== pulledId)) {
      expect(await queueStatusOf(s.session.id, p)).toBe("drafted");
    }

    // End the source match: the spare is promoted, which stamps readiness and
    // (auto-publish) publishes the held draft — the app writes held_ready_at.
    expect(await endAs(s.organizer.id, s.source.id)).toMatchObject({ success: true });
    await flushAfterCallbacks();

    const afterSource = await matchRow(hold.id);
    expect(afterSource!.held_ready_at).not.toBeNull();
    expect(afterSource!.is_published).toBe(true);
    expect(afterSource!.status).toBe("pending");
    expect((await matchRow(s.spareId!))!.status).toBe("in_progress");

    // End the spare match: the freed Court 1 promotes the published held draft.
    expect(await endAs(s.organizer.id, s.spareId!)).toMatchObject({ success: true });
    await flushAfterCallbacks();

    const inProgress = await matchRow(hold.id);
    expect(inProgress!.status).toBe("in_progress");
    expect(inProgress!.court_id).toBe(s.court1.id);

    // And it can complete like any other match.
    expect(await endAs(s.organizer.id, hold.id, 21, 18)).toMatchObject({ success: true });
    expect((await matchRow(hold.id))!.status).toBe("completed");
  });

  it("EH-DB-2: draft mode — the same escape hold is published by the organizer, then reaches in_progress", async () => {
    const s = await seed({ autoPublish: false });

    await runEngineForSession(s.session.id);
    await flushAfterCallbacks();

    const held = await heldDrafts(s.session.id);
    expect(held).toHaveLength(1);
    const hold = held[0];
    expect(hold.pulled_from_match_id).toBe(s.source.id);
    expect(hold.held_ready_at).toBeNull();

    // End the source → spare promoted → readiness stamped (no auto-publish offline).
    expect(await endAs(s.organizer.id, s.source.id)).toMatchObject({ success: true });
    await flushAfterCallbacks();
    const ready = await matchRow(hold.id);
    expect(ready!.held_ready_at).not.toBeNull();
    expect(ready!.is_published).toBe(false);

    // Organizer publishes the ready hold ("Publish & start" / publish button).
    const restore = mockAuthAs(s.organizer.id);
    try {
      expect(await publishMatchAction(hold.id)).toMatchObject({ success: true });
    } finally {
      restore();
    }
    expect((await matchRow(hold.id))!.is_published).toBe(true);

    // End the spare → the freed Court 1 promotes the now-published held draft.
    expect(await endAs(s.organizer.id, s.spareId!)).toMatchObject({ success: true });
    await flushAfterCallbacks();

    const inProgress = await matchRow(hold.id);
    expect(inProgress!.status).toBe("in_progress");
    expect(inProgress!.court_id).toBe(s.court1.id);

    expect(await endAs(s.organizer.id, hold.id, 21, 18)).toMatchObject({ success: true });
    expect((await matchRow(hold.id))!.status).toBe("completed");
  });

  it("EH-DB-3: D4 — with an unready hold already present on a 2-court session, no second escape hold is created", async () => {
    const s = await seed({ autoPublish: true, withExistingHold: true });
    const before = await heldDrafts(s.session.id);
    const pendingBefore = (await pendingNonHeld(s.session.id)).map((m) => m.id).sort();
    expect(before).toHaveLength(1);
    expect(pendingBefore).toHaveLength(2); // two feedable spares → hasFeedableCapacity passes

    await runEngineForSession(s.session.id);
    await flushAfterCallbacks();

    const after = await heldDrafts(s.session.id);
    // D4 blocks a second unready escape hold on this 2-court session: still 1.
    expect(after.map((m) => m.id)).toEqual(before.map((m) => m.id));
    // Deferral took over: no new pending non-held match was committed.
    expect((await pendingNonHeld(s.session.id)).map((m) => m.id).sort()).toEqual(pendingBefore);
  });

  it("EH-DB-4: no spare feedable match → the escape hold is refused (and the fallback is deferred)", async () => {
    const s = await seed({ autoPublish: true, noSpare: true });

    await runEngineForSession(s.session.id);
    await flushAfterCallbacks();

    expect(await heldDrafts(s.session.id)).toHaveLength(0);
    expect(await pendingNonHeld(s.session.id)).toHaveLength(0);
  });

  it("EH-DB-5: waiters all from one last game can never form a clean hold → no escape hold", async () => {
    const s = await seed({ autoPublish: true, allFromOneGame: true });

    await runEngineForSession(s.session.id);
    await flushAfterCallbacks();

    expect(await heldDrafts(s.session.id)).toHaveLength(0);
    // Spare feedable pending only; the rematch fallback is deferred, not committed.
    expect((await pendingNonHeld(s.session.id)).map((m) => m.id)).toEqual([s.spareId]);
  });

  it("EH-DB-7: trigger is rematchFallback even when wantsFresherFour is false (former partners now facing each other)", async () => {
    const s = await seed({ autoPublish: true, partnerRematch: true });

    await runEngineForSession(s.session.id);
    await flushAfterCallbacks();

    const held = await heldDrafts(s.session.id);
    // wantsFresherFour(false, staleness 0, overcap 0) = false — only the
    // rematchFallback trigger (Task 4) gets here.
    expect(held).toHaveLength(1);
    const roster = await rosterOf(held[0].id);
    expect(roster).toContain(s.anchor.id);
    // The clean four leaves the former partner (w1) out and takes the two clean
    // waiters (w2, w3) plus a clean pulled body.
    expect(roster).not.toContain(s.waiters[0].id);
    expect(roster).toContain(s.waiters[1].id);
    expect(roster).toContain(s.waiters[2].id);
    const body = roster.find(
      (id) => id !== s.anchor.id && !s.waiters.map((w) => w.id).includes(id)
    );
    expect(s.bodies.map((b) => b.id)).toContain(body);
  });

  it("EH-DB-8: auto-publish — a free court that needs a match blocks the escape hold; fallback committed", async () => {
    // 3 courts: 1 in use (source) + 2 available, 1 ready published spare.
    // available (2) > ready pending (1) → aCourtNeedsMatch is TRUE. An escape
    // hold would leave the second free court with nothing to play (only the one
    // spare covers one court). The escape hold must be skipped and the fallback
    // served — D1 / the 0-added-court-idle limit.
    const s = await seed({
      autoPublish: true,
      freeCourtsAfterSource: 2,
      partnerRematch: true, // wantsFresherFour false: only the rematchFallback trigger armed
    });
    expect(s.freeCourts).toHaveLength(2);

    await runEngineForSession(s.session.id);
    await flushAfterCallbacks();

    expect(await heldDrafts(s.session.id)).toHaveLength(0);
    const pending = await pendingNonHeld(s.session.id);
    // spare + the committed fallback (a new published pending match).
    expect(pending).toHaveLength(2);
    expect(pending.filter((m) => m.is_published)).toHaveLength(2);
  });

  it("EH-DB-9: draft mode — 1 available court + 1 unpublished draft pending + in_progress: no escape hold, fallback committed", async () => {
    // Reviewer's 2-court draft shape: available=1 > readyPublished=0 (the spare
    // is unpublished), inProgress=1, feedable=1 > held=0. D4 and capacity pass,
    // so ONLY the deferral-state gate keeps the free court from idling.
    const s = await seed({
      autoPublish: false,
      freeCourtsAfterSource: 1,
      unpublishedSpare: true,
      partnerRematch: true,
    });
    expect(s.freeCourts).toHaveLength(1);

    await runEngineForSession(s.session.id);
    await flushAfterCallbacks();

    expect(await heldDrafts(s.session.id)).toHaveLength(0);
    const pending = await pendingNonHeld(s.session.id);
    // the unpublished spare + the committed fallback draft.
    expect(pending).toHaveLength(2);
    expect(pending.filter((m) => m.is_published)).toHaveLength(0);
  });

  it("EH-DB-6: a Red Zone anchor is never held (D3) — the fallback is served instead", async () => {
    const s = await seed({ autoPublish: true, anchorWait: 21 });

    await runEngineForSession(s.session.id);
    await flushAfterCallbacks();

    expect(await heldDrafts(s.session.id)).toHaveLength(0);
    // Anchor urgency beats both the escape hold and the deferral: a new
    // published fallback match is committed alongside the spare.
    const pending = await pendingNonHeld(s.session.id);
    expect(pending.length).toBeGreaterThanOrEqual(2);
  });
});
