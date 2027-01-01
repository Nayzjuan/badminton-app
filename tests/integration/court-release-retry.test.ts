// ============================================================
// Court release after a match ends or is cancelled
// ============================================================
// CR-1  one failed courts update is retried; the court ends available and
//       Call Next can start the next match (MATCHMAKING_REMATCH_DEFER on)
// CR-2  the same retry on cancel
// CR-3  every attempt fails: the score still saves, the court stays in_use,
//       and Call Next names the stuck court instead of "not available"
// CR-4  flag off: a stuck court still accepts Call Next (no claim)
// CR-8  a lost release response, then a claim before the retry, leaves
//       the claim in place (status_version moved)
// CR-9  bump_court_status_version increments on a status change and
//       ignores a client write of the counter
// CR-10 a claim during a lost release stays put even if the follow-up
//       court re-read fails
// CR-11 a failed seated-match check after the free write puts the court
//       back in_use when a match started in the gap
// CR-12 the same occupancy restore runs when the free write's response
//       is lost and the court already reads available
// CR-13 flag off: a match started between the live check and the free
//       write cannot be joined by a second match on that court
// CR-14 flag off: Call Next refuses a court that already has a live match
// CR-15 an uncommitted revert cannot overlap a start on the same court
// CR-16 an uncommitted revert cannot overlap a court release
// CR-17 a claim after revert does not detach the reverted match
// CR-18 a free after the RPC detached the revert does not reseat an empty court
// ============================================================

import { afterEach, describe, expect, it } from "vitest";
import pg from "pg";
import { Faker, en } from "@faker-js/faker";
import { makeProfile, makeSession, makeQueueEntry, makeCourt, makeMatch } from "./factories";
import { serviceClient, truncateTracked } from "./helpers/truncate";
import { mockAuthAs, clearMockAuth } from "./helpers/mock-auth";
import { flushAfterCallbacks } from "./helpers/after-queue";
import { callNextMatch } from "@/app/actions/matchmaking";
import {
  endMatchAction,
  cancelMatchAction,
  updateMatchDetails,
} from "@/app/actions/match-lifecycle";
import { toggleAutoMatchmaking } from "@/app/actions/sessions";
import { publishAllDraftMatchesAction } from "@/app/actions/match-drafts";
import { queryCommitted } from "./helpers/withTx";

const realFetch = globalThis.fetch;
const ORIGINAL_DEFER = process.env.MATCHMAKING_REMATCH_DEFER;

afterEach(async () => {
  globalThis.fetch = realFetch;
  if (ORIGINAL_DEFER === undefined) delete process.env.MATCHMAKING_REMATCH_DEFER;
  else process.env.MATCHMAKING_REMATCH_DEFER = ORIGINAL_DEFER;
  clearMockAuth();
  await truncateTracked();
});

/** Fail the next `times` court-release RPC calls. */
function failCourtUpdates(times: number): { failed: number } {
  const state = { failed: 0 };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    const method = (
      init?.method ?? (input instanceof Request ? input.method : "GET")
    ).toUpperCase();
    if (
      state.failed < times &&
      method === "POST" &&
      url.includes("/rest/v1/rpc/release_court_if_idle")
    ) {
      state.failed++;
      return new Response(JSON.stringify({ message: "injected court update failure" }), {
        status: 502,
        headers: { "content-type": "application/json" },
      });
    }
    return realFetch(input, init);
  }) as typeof fetch;
  return state;
}

function isReleaseRpc(method: string, url: string): boolean {
  return method === "POST" && url.includes("/rest/v1/rpc/release_court_if_idle");
}

async function draftSession(flag: "on" | "off") {
  process.env.MATCHMAKING_REMATCH_DEFER = flag;
  const faker = new Faker({ locale: [en] });
  faker.seed(flag === "on" ? 41 : 42);
  const org = await makeProfile({ faker, skill: "intermediate" });
  const session = await makeSession({ faker, organizer: org.id });
  const court = await makeCourt({ sessionId: session.id, name: "Court 1" });
  for (let i = 0; i < 16; i++) {
    const p = await makeProfile({ faker, skill: "intermediate" });
    await makeQueueEntry({ sessionId: session.id, playerId: p.id });
  }
  mockAuthAs(org.id);
  const db = serviceClient();
  await db.from("sessions").update({ auto_publish: false }).eq("id", session.id);
  await toggleAutoMatchmaking(session.id);
  await flushAfterCallbacks();
  await publishAllDraftMatchesAction(session.id);
  await flushAfterCallbacks();
  const started = await callNextMatch(session.id, court.id);
  await flushAfterCallbacks();
  expect(started.success).toBe(true);
  // Leave nothing published, so ending the live match takes the free-court path.
  await db
    .from("matches")
    .update({ is_published: false })
    .eq("session_id", session.id)
    .eq("status", "pending");
  const { data: live } = await db
    .from("matches")
    .select("id")
    .eq("session_id", session.id)
    .eq("status", "in_progress")
    .single();
  return { sessionId: session.id, courtId: court.id, matchId: live!.id as string, db };
}

async function courtStatus(courtId: string): Promise<string | undefined> {
  const { data } = await serviceClient().from("courts").select("status").eq("id", courtId).single();
  return data?.status;
}

describe("court release retry", () => {
  it("CR-1: endMatch retries a failed court release and Call Next can start", async () => {
    const s = await draftSession("on");
    const injected = failCourtUpdates(1);
    const ended = await endMatchAction(s.matchId, 21, 12);
    await flushAfterCallbacks();
    globalThis.fetch = realFetch;

    expect(ended.success).toBe(true);
    expect(injected.failed).toBe(1);
    expect(await courtStatus(s.courtId)).toBe("available");

    const published = await publishAllDraftMatchesAction(s.sessionId);
    await flushAfterCallbacks();
    expect(published.success).toBe(true);
    const next = await callNextMatch(s.sessionId, s.courtId);
    await flushAfterCallbacks();
    expect(next.success).toBe(true);
  });

  it("CR-2: cancelMatch retries a failed court release", async () => {
    const s = await draftSession("on");
    const injected = failCourtUpdates(1);
    const cancelled = await cancelMatchAction(s.matchId);
    await flushAfterCallbacks();
    globalThis.fetch = realFetch;

    expect(cancelled.success).toBe(true);
    expect(injected.failed).toBe(1);
    expect(await courtStatus(s.courtId)).toBe("available");
  });

  it("CR-3: a court that never releases stays in_use and Call Next names it", async () => {
    const s = await draftSession("on");
    failCourtUpdates(COURT_RELEASE_FAILS);
    const ended = await endMatchAction(s.matchId, 21, 8);
    await flushAfterCallbacks();
    globalThis.fetch = realFetch;

    expect(ended.success).toBe(true);
    expect(await courtStatus(s.courtId)).toBe("in_use");

    const published = await publishAllDraftMatchesAction(s.sessionId);
    await flushAfterCallbacks();
    expect((published.publishedCount ?? 0) > 0).toBe(true);
    const next = await callNextMatch(s.sessionId, s.courtId);
    await flushAfterCallbacks();
    expect(next.success).toBe(false);
    expect(next.message).toMatch(/marked in use but has no match yet/i);
    expect(next.message).toMatch(/close and reopen/i);
    expect(await courtStatus(s.courtId)).toBe("in_use");
  });

  it("CR-5: a successful release is not repeated after the next match has started", async () => {
    const s = await draftSession("on");
    let released = false;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const res = await realFetch(input, init);
      const url = String(input instanceof Request ? input.url : input);
      const method = (
        init?.method ?? (input instanceof Request ? input.method : "GET")
      ).toUpperCase();
      if (!released && isReleaseRpc(method, url) && res.ok) {
        released = true;
        // The next match starts in the gap after the court is freed.
        await s.db
          .from("matches")
          .update({ is_published: true })
          .eq("session_id", s.sessionId)
          .eq("status", "pending");
        const next = await callNextMatch(s.sessionId, s.courtId);
        expect(next.success).toBe(true);
      }
      return res;
    }) as typeof fetch;
    const ended = await endMatchAction(s.matchId, 21, 11);
    await flushAfterCallbacks();
    globalThis.fetch = realFetch;

    expect(ended.success).toBe(true);
    expect(released).toBe(true);
    expect(await courtStatus(s.courtId)).toBe("in_use");
    const { data: live } = await s.db
      .from("matches")
      .select("id")
      .eq("session_id", s.sessionId)
      .eq("court_id", s.courtId)
      .eq("status", "in_progress");
    expect(live ?? []).toHaveLength(1);
  });

  it("CR-6: a failed live-match read is retried and the court is still released", async () => {
    const s = await draftSession("on");
    let failedReads = 0;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (
        init?.method ?? (input instanceof Request ? input.method : "GET")
      ).toUpperCase();
      if (
        failedReads === 0 &&
        method === "GET" &&
        url.includes("/rest/v1/matches") &&
        url.includes("court_id=eq.") &&
        url.includes("status=eq.in_progress")
      ) {
        failedReads++;
        return new Response(JSON.stringify({ message: "injected live-match read failure" }), {
          status: 500,
          headers: { "content-type": "application/json" },
        });
      }
      return realFetch(input, init);
    }) as typeof fetch;
    const ended = await endMatchAction(s.matchId, 21, 7);
    await flushAfterCallbacks();
    globalThis.fetch = realFetch;

    expect(ended.success).toBe(true);
    expect(failedReads).toBe(1);
    expect(await courtStatus(s.courtId)).toBe("available");
  });

  it("CR-7: a lost response after the court was freed does not free it again", async () => {
    const s = await draftSession("on");
    let lost = false;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (
        init?.method ?? (input instanceof Request ? input.method : "GET")
      ).toUpperCase();
      if (!lost && isReleaseRpc(method, url)) {
        lost = true;
        const res = await realFetch(input, init);
        expect(res.ok).toBe(true);
        return new Response(JSON.stringify({ message: "injected lost response" }), {
          status: 502,
          headers: { "content-type": "application/json" },
        });
      }
      return realFetch(input, init);
    }) as typeof fetch;
    const ended = await endMatchAction(s.matchId, 21, 6);
    await flushAfterCallbacks();
    globalThis.fetch = realFetch;

    expect(ended.success).toBe(true);
    expect(lost).toBe(true);
    expect(await courtStatus(s.courtId)).toBe("available");
  });

  it("CR-8: a claim during a lost release response is not cleared by the retry", async () => {
    const s = await draftSession("on");
    let lost = false;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (
        init?.method ?? (input instanceof Request ? input.method : "GET")
      ).toUpperCase();
      if (!lost && isReleaseRpc(method, url)) {
        lost = true;
        const res = await realFetch(input, init);
        expect(res.ok).toBe(true);
        // Call Next can claim the freed court before the release sees the
        // response. The claim has no match row yet, so status alone still
        // reads in_use.
        const { error: claimErr } = await s.db
          .from("courts")
          .update({ status: "in_use" })
          .eq("id", s.courtId)
          .eq("status", "available");
        expect(claimErr).toBeNull();
        return new Response(JSON.stringify({ message: "injected lost response" }), {
          status: 502,
          headers: { "content-type": "application/json" },
        });
      }
      return realFetch(input, init);
    }) as typeof fetch;
    const ended = await endMatchAction(s.matchId, 21, 6);
    await flushAfterCallbacks();
    globalThis.fetch = realFetch;

    expect(ended.success).toBe(true);
    expect(lost).toBe(true);
    expect(await courtStatus(s.courtId)).toBe("in_use");
    const { data: live } = await s.db
      .from("matches")
      .select("id")
      .eq("session_id", s.sessionId)
      .eq("court_id", s.courtId)
      .eq("status", "in_progress");
    expect(live ?? []).toHaveLength(0);
  });

  it("CR-10: a failed court re-read after a lost release does not clear a later claim", async () => {
    const s = await draftSession("on");
    let lost = false;
    let failNextCourtRead = false;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (
        init?.method ?? (input instanceof Request ? input.method : "GET")
      ).toUpperCase();
      if (!lost && isReleaseRpc(method, url)) {
        lost = true;
        const res = await realFetch(input, init);
        expect(res.ok).toBe(true);
        const { error: claimErr } = await s.db
          .from("courts")
          .update({ status: "in_use" })
          .eq("id", s.courtId)
          .eq("status", "available");
        expect(claimErr).toBeNull();
        failNextCourtRead = true;
        return new Response(JSON.stringify({ message: "injected lost response" }), {
          status: 502,
          headers: { "content-type": "application/json" },
        });
      }
      if (failNextCourtRead && method === "GET" && url.includes("/rest/v1/courts")) {
        failNextCourtRead = false;
        return new Response(JSON.stringify({ message: "injected court re-read failure" }), {
          status: 500,
          headers: { "content-type": "application/json" },
        });
      }
      return realFetch(input, init);
    }) as typeof fetch;
    const ended = await endMatchAction(s.matchId, 21, 6);
    await flushAfterCallbacks();
    globalThis.fetch = realFetch;

    expect(ended.success).toBe(true);
    expect(lost).toBe(true);
    expect(await courtStatus(s.courtId)).toBe("in_use");
  });

  it("CR-11: a failed seated-match check restores in_use when a match started during release", async () => {
    const s = await draftSession("off");
    let liveChecks = 0;
    let failSeatedRead = false;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (
        init?.method ?? (input instanceof Request ? input.method : "GET")
      ).toUpperCase();
      const liveMatchRead =
        method === "GET" &&
        url.includes("/rest/v1/matches") &&
        url.includes("court_id=eq.") &&
        url.includes("status=eq.in_progress");
      if (liveMatchRead) {
        liveChecks++;
        if (liveChecks === 1) {
          const res = await realFetch(input, init);
          await s.db
            .from("matches")
            .update({ is_published: true })
            .eq("session_id", s.sessionId)
            .eq("status", "pending");
          const next = await callNextMatch(s.sessionId, s.courtId);
          expect(next.success).toBe(true);
          failSeatedRead = true;
          return res;
        }
        if (failSeatedRead) {
          failSeatedRead = false;
          return new Response(JSON.stringify({ message: "injected seated-match read failure" }), {
            status: 500,
            headers: { "content-type": "application/json" },
          });
        }
      }
      return realFetch(input, init);
    }) as typeof fetch;
    const ended = await endMatchAction(s.matchId, 21, 5);
    await flushAfterCallbacks();
    globalThis.fetch = realFetch;

    expect(ended.success).toBe(true);
    expect(liveChecks).toBeGreaterThanOrEqual(2);
    expect(await courtStatus(s.courtId)).toBe("in_use");
    const { data: live } = await s.db
      .from("matches")
      .select("id")
      .eq("session_id", s.sessionId)
      .eq("court_id", s.courtId)
      .eq("status", "in_progress");
    expect(live ?? []).toHaveLength(1);
  });

  it("CR-12: a lost free-write response still restores a match that started in the gap", async () => {
    const s = await draftSession("off");
    let lost = false;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (
        init?.method ?? (input instanceof Request ? input.method : "GET")
      ).toUpperCase();
      if (!lost && isReleaseRpc(method, url)) {
        lost = true;
        const res = await realFetch(input, init);
        expect(res.ok).toBe(true);
        await s.db
          .from("matches")
          .update({ is_published: true })
          .eq("session_id", s.sessionId)
          .eq("status", "pending");
        const next = await callNextMatch(s.sessionId, s.courtId);
        expect(next.success).toBe(true);
        return new Response(JSON.stringify({ message: "injected lost response" }), {
          status: 502,
          headers: { "content-type": "application/json" },
        });
      }
      return realFetch(input, init);
    }) as typeof fetch;
    const ended = await endMatchAction(s.matchId, 21, 4);
    await flushAfterCallbacks();
    globalThis.fetch = realFetch;

    expect(ended.success).toBe(true);
    expect(lost).toBe(true);
    expect(await courtStatus(s.courtId)).toBe("in_use");
    const { data: live } = await s.db
      .from("matches")
      .select("id")
      .eq("session_id", s.sessionId)
      .eq("court_id", s.courtId)
      .eq("status", "in_progress");
    expect(live ?? []).toHaveLength(1);
  });

  it("CR-13: release_court_if_idle does not free a court seated during the release", async () => {
    const s = await draftSession("off");
    let liveChecks = 0;
    let secondStart: boolean | null = null;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (
        init?.method ?? (input instanceof Request ? input.method : "GET")
      ).toUpperCase();
      const liveMatchRead =
        method === "GET" &&
        url.includes("/rest/v1/matches") &&
        url.includes("court_id=eq.") &&
        url.includes("status=eq.in_progress");
      if (liveMatchRead && liveChecks === 0) {
        liveChecks++;
        const res = await realFetch(input, init);
        await s.db
          .from("matches")
          .update({ is_published: true })
          .eq("session_id", s.sessionId)
          .eq("status", "pending");
        const first = await callNextMatch(s.sessionId, s.courtId);
        expect(first.success).toBe(true);
        return res;
      }
      const releaseCall = method === "POST" && url.includes("/rest/v1/rpc/release_court_if_idle");
      if (releaseCall && secondStart === null) {
        const res = await realFetch(input, init);
        const next = await callNextMatch(s.sessionId, s.courtId);
        secondStart = next.success;
        return res;
      }
      return realFetch(input, init);
    }) as typeof fetch;

    const ended = await endMatchAction(s.matchId, 21, 11);
    await flushAfterCallbacks();
    globalThis.fetch = realFetch;

    expect(ended.success).toBe(true);
    expect(secondStart).toBe(false);
    const { data: live } = await s.db
      .from("matches")
      .select("id")
      .eq("session_id", s.sessionId)
      .eq("court_id", s.courtId)
      .eq("status", "in_progress");
    expect(live ?? []).toHaveLength(1);
    expect(await courtStatus(s.courtId)).toBe("in_use");
  });

  it("CR-14: flag-off Call Next refuses a court that already has a live match", async () => {
    const s = await draftSession("off");
    await s.db
      .from("matches")
      .update({ is_published: true })
      .eq("session_id", s.sessionId)
      .eq("status", "pending");
    const second = await callNextMatch(s.sessionId, s.courtId);
    await flushAfterCallbacks();
    expect(second.success).toBe(false);
    expect(second.message).toMatch(/already has a match/i);
    const { data: live } = await s.db
      .from("matches")
      .select("id")
      .eq("session_id", s.sessionId)
      .eq("court_id", s.courtId)
      .eq("status", "in_progress");
    expect(live ?? []).toHaveLength(1);
  });

  it("CR-15: a revert in flight blocks a start until the reverted match is visible", async () => {
    const faker = new Faker({ locale: [en] });
    faker.seed(91);
    const org = await makeProfile({ faker, skill: "intermediate" });
    const session = await makeSession({ faker, organizer: org.id });
    const court = await makeCourt({ sessionId: session.id, name: "Court 1", status: "available" });
    const players = await Promise.all(
      Array.from({ length: 8 }, () => makeProfile({ faker, skill: "intermediate" }))
    );
    const finished = await makeMatch({
      sessionId: session.id,
      teamA: [players[0].id, players[1].id],
      teamB: [players[2].id, players[3].id],
      courtId: court.id,
      status: "completed",
      isPublished: true,
    });
    const pending = await makeMatch({
      sessionId: session.id,
      teamA: [players[4].id, players[5].id],
      teamB: [players[6].id, players[7].id],
      status: "pending",
      isPublished: true,
    });

    const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
    const revertConn = await pool.connect();
    const startConn = await pool.connect();
    try {
      await revertConn.query("BEGIN");
      await revertConn.query("SELECT public.revert_match_to_active($1, $2)", [
        finished.id,
        session.id,
      ]);
      const startPromise = startConn.query<{
        start_match_on_court: { success: boolean; code?: string };
      }>(
        `SELECT public.start_match_on_court($1, $2, $3, 'call_next', 'organizer', $4, 'Org', NULL, NULL, NULL)`,
        [pending.id, session.id, court.id, org.id]
      );
      await revertConn.query("COMMIT");
      const started = await startPromise;
      expect(started.rows[0]?.start_match_on_court.success).toBe(false);
      expect(started.rows[0]?.start_match_on_court.code).toBe("court_occupied");
      const live = await startConn.query<{ id: string }>(
        `SELECT id FROM public.matches WHERE court_id = $1 AND status = 'in_progress'`,
        [court.id]
      );
      expect(live.rows).toHaveLength(1);
      expect(live.rows[0]?.id).toBe(finished.id);
    } finally {
      revertConn.release();
      startConn.release();
      await pool.end();
    }
  });

  it("CR-16: a revert in flight blocks a court release until the match is live", async () => {
    const faker = new Faker({ locale: [en] });
    faker.seed(92);
    const org = await makeProfile({ faker, skill: "intermediate" });
    const session = await makeSession({ faker, organizer: org.id });
    const court = await makeCourt({ sessionId: session.id, name: "Court 1", status: "in_use" });
    const players = await Promise.all(
      Array.from({ length: 4 }, () => makeProfile({ faker, skill: "intermediate" }))
    );
    const finished = await makeMatch({
      sessionId: session.id,
      teamA: [players[0].id, players[1].id],
      teamB: [players[2].id, players[3].id],
      courtId: court.id,
      status: "completed",
      isPublished: true,
    });
    const { data: courtRow } = await serviceClient()
      .from("courts")
      .select("status_version")
      .eq("id", court.id)
      .single();

    const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
    const revertConn = await pool.connect();
    const releaseConn = await pool.connect();
    try {
      await revertConn.query("BEGIN");
      await revertConn.query("SELECT public.revert_match_to_active($1, $2)", [
        finished.id,
        session.id,
      ]);
      const releasePromise = releaseConn.query<{ release_court_if_idle: boolean }>(
        "SELECT public.release_court_if_idle($1, $2, $3)",
        [session.id, court.id, courtRow!.status_version]
      );
      await revertConn.query("COMMIT");
      const released = await releasePromise;
      expect(released.rows[0]?.release_court_if_idle).toBe(false);
      expect(await courtStatus(court.id)).toBe("in_use");
      const live = await releaseConn.query<{ id: string }>(
        `SELECT id FROM public.matches WHERE court_id = $1 AND status = 'in_progress'`,
        [court.id]
      );
      expect(live.rows).toHaveLength(1);
    } finally {
      revertConn.release();
      releaseConn.release();
      await pool.end();
    }
  });

  it("CR-17: a claim after revert leaves the reverted match on the court", async () => {
    const faker = new Faker({ locale: [en] });
    faker.seed(93);
    const org = await makeProfile({ faker, skill: "intermediate" });
    const session = await makeSession({ faker, organizer: org.id });
    const court = await makeCourt({ sessionId: session.id, name: "Court 1", status: "available" });
    const players = await Promise.all(
      Array.from({ length: 4 }, () => makeProfile({ faker, skill: "intermediate" }))
    );
    const finished = await makeMatch({
      sessionId: session.id,
      teamA: [players[0].id, players[1].id],
      teamB: [players[2].id, players[3].id],
      courtId: court.id,
      status: "completed",
      isPublished: true,
    });
    mockAuthAs(org.id);
    let claimed = false;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (
        init?.method ?? (input instanceof Request ? input.method : "GET")
      ).toUpperCase();
      if (
        !claimed &&
        method === "GET" &&
        url.includes("/rest/v1/courts") &&
        url.includes("status")
      ) {
        claimed = true;
        await serviceClient()
          .from("courts")
          .update({ status: "in_use" })
          .eq("id", court.id)
          .eq("status", "available");
      }
      return realFetch(input, init);
    }) as typeof fetch;

    const result = await updateMatchDetails(finished.id, 0, 0, true);
    globalThis.fetch = realFetch;
    expect(result.success).toBe(true);
    const { data: match } = await serviceClient()
      .from("matches")
      .select("status, court_id")
      .eq("id", finished.id)
      .single();
    expect(match?.status).toBe("in_progress");
    expect(match?.court_id).toBe(court.id);
    expect(await courtStatus(court.id)).toBe("in_use");
    const { data: live } = await serviceClient()
      .from("matches")
      .select("id")
      .eq("court_id", court.id)
      .eq("status", "in_progress");
    expect(live ?? []).toHaveLength(1);
  });

  it("CR-18: a free after the revert detached does not mark an empty court in_use", async () => {
    const faker = new Faker({ locale: [en] });
    faker.seed(94);
    const org = await makeProfile({ faker, skill: "intermediate" });
    const session = await makeSession({ faker, organizer: org.id });
    const court = await makeCourt({ sessionId: session.id, name: "Court 1", status: "in_use" });
    const players = await Promise.all(
      Array.from({ length: 8 }, () => makeProfile({ faker, skill: "intermediate" }))
    );
    const finished = await makeMatch({
      sessionId: session.id,
      teamA: [players[0].id, players[1].id],
      teamB: [players[2].id, players[3].id],
      courtId: court.id,
      status: "completed",
      isPublished: true,
    });
    const occupying = await makeMatch({
      sessionId: session.id,
      teamA: [players[4].id, players[5].id],
      teamB: [players[6].id, players[7].id],
      courtId: court.id,
      status: "in_progress",
      isPublished: true,
    });
    mockAuthAs(org.id);
    let freed = false;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (
        init?.method ?? (input instanceof Request ? input.method : "GET")
      ).toUpperCase();
      if (!freed && method === "POST" && url.includes("/rest/v1/rpc/revert_match_to_active")) {
        const res = await realFetch(input, init);
        freed = true;
        await serviceClient()
          .from("matches")
          .update({ status: "completed", team_a_score: 21, team_b_score: 8 })
          .eq("id", occupying.id);
        await serviceClient().from("courts").update({ status: "available" }).eq("id", court.id);
        return res;
      }
      return realFetch(input, init);
    }) as typeof fetch;

    const result = await updateMatchDetails(finished.id, 0, 0, true);
    globalThis.fetch = realFetch;
    expect(result.success).toBe(true);
    const { data: match } = await serviceClient()
      .from("matches")
      .select("status, court_id")
      .eq("id", finished.id)
      .single();
    expect(match?.status).toBe("in_progress");
    expect(match?.court_id).toBeNull();
    expect(await courtStatus(court.id)).toBe("available");
  });

  it("CR-9: bump_court_status_version owns the counter and ignores a client write", async () => {
    const faker = new Faker({ locale: [en] });
    faker.seed(43);
    const org = await makeProfile({ faker, skill: "intermediate" });
    const session = await makeSession({ faker, organizer: org.id });
    const court = await makeCourt({ sessionId: session.id, name: "Court 1" });
    const db = serviceClient();

    const fn = await queryCommitted(
      `select p.proname
         from pg_proc p
         join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.proname = 'bump_court_status_version'`
    );
    expect(fn.rows).toHaveLength(1);

    const { data: born } = await db
      .from("courts")
      .select("status_version")
      .eq("id", court.id)
      .single();
    expect(born?.status_version).toBe(0);

    await db.from("courts").update({ status: "in_use" }).eq("id", court.id);
    const { data: claimed } = await db
      .from("courts")
      .select("status, status_version")
      .eq("id", court.id)
      .single();
    expect(claimed?.status).toBe("in_use");
    expect(claimed?.status_version).toBe(1);

    await queryCommitted(`update public.courts set status_version = 99 where id = '${court.id}'`);
    const { data: ignored } = await db
      .from("courts")
      .select("status_version")
      .eq("id", court.id)
      .single();
    expect(ignored?.status_version).toBe(1);
  });

  it("CR-4: with the rematch flag off, Call Next still starts on a stuck court", async () => {
    const s = await draftSession("off");
    failCourtUpdates(COURT_RELEASE_FAILS);
    const ended = await endMatchAction(s.matchId, 21, 9);
    await flushAfterCallbacks();
    globalThis.fetch = realFetch;
    expect(ended.success).toBe(true);
    expect(await courtStatus(s.courtId)).toBe("in_use");

    await publishAllDraftMatchesAction(s.sessionId);
    await flushAfterCallbacks();
    const next = await callNextMatch(s.sessionId, s.courtId);
    await flushAfterCallbacks();
    expect(next.success).toBe(true);
  });
});

/** More failures than the release helper will retry. */
const COURT_RELEASE_FAILS = 5;
