// ============================================================
// MATCHMAKING_DRAFT_TOTAL_CAP — real-engine integration (DTC-INT)
// ============================================================
// DTC-INT-1  flag OFF: draft mode still drafts to its unpublished-draft cap
//            (three drafts with 20 waiting; published on-deck rows ignored)
// DTC-INT-2  flag ON: one published on-deck match + 20 waiting => total pending
//            capped at the dynamic 3, so only 2 new drafts are created
// DTC-INT-3  flag ON + override 2 + one published on-deck match: the override
//            still allows 2 UNPUBLISHED drafts (published does not consume it)
// DTC-INT-4  flag ON: total cap leaves draft count alone once published matches
//            are removed — control proves DTC-INT-2/3 are about pending total
// The env var is restored after every test.
// ============================================================
import { describe, it, expect, afterEach } from "vitest";
import { Faker, en } from "@faker-js/faker";
import {
  makeProfile,
  makeSession,
  makeQueueEntry,
  makeCourt,
  makeMatchViaRpc,
  enableAutoMatchmaking,
} from "./factories";
import { serviceClient, truncateTracked } from "./helpers/truncate";
import { clearMockAuth } from "./helpers/mock-auth";
import { flushAfterCallbacks } from "./helpers/after-queue";
import { runEngineForSession } from "@/app/actions/matchmaking";

const PREV = process.env.MATCHMAKING_DRAFT_TOTAL_CAP;

afterEach(async () => {
  if (PREV === undefined) delete process.env.MATCHMAKING_DRAFT_TOTAL_CAP;
  else process.env.MATCHMAKING_DRAFT_TOTAL_CAP = PREV;
  clearMockAuth();
  await truncateTracked();
});

/**
 * Creates 24 players: the first 4 are seated on one PUBLISHED pending on-deck
 * match, leaving 20 waiting. waitingCount 20 => dynamic cap 3 (>= 25 would be 5).
 */
async function setup(opts: { override: number | null; publishOnDeck: boolean }) {
  const faker = new Faker({ locale: [en] });
  faker.seed(7101);
  const organizer = await makeProfile({ faker, skill: "intermediate" });
  const session = await makeSession({ faker, organizer: organizer.id });
  await makeCourt({ sessionId: session.id, name: "Court 1" });
  const db = serviceClient();
  if (opts.override !== null) {
    await db
      .from("sessions")
      .update({ max_auto_drafts_override: opts.override })
      .eq("id", session.id);
  }
  await enableAutoMatchmaking(session.id);
  const players = [];
  for (let i = 0; i < 24; i++) {
    players.push(await makeProfile({ faker, skill: "intermediate" }));
  }
  for (const p of players) await makeQueueEntry({ sessionId: session.id, playerId: p.id });
  if (opts.publishOnDeck) {
    await makeMatchViaRpc({
      sessionId: session.id,
      teamA: [players[0]!.id, players[1]!.id],
      teamB: [players[2]!.id, players[3]!.id],
      isPublished: true,
    });
  }
  return { session, db, players };
}

async function draftCount(sessionId: string) {
  const db = serviceClient();
  const { data } = await db
    .from("matches")
    .select("id, is_published, status")
    .eq("session_id", sessionId)
    .eq("status", "pending");
  return {
    total: (data ?? []).length,
    drafts: (data ?? []).filter((m) => m.is_published === false).length,
    published: (data ?? []).filter((m) => m.is_published === true).length,
  };
}

describe("MATCHMAKING_DRAFT_TOTAL_CAP — real engine (draft mode)", () => {
  it("DTC-INT-1: flag off keeps the old cap (published on-deck rows ignored)", async () => {
    delete process.env.MATCHMAKING_DRAFT_TOTAL_CAP;
    const { session } = await setup({ override: null, publishOnDeck: true });
    await runEngineForSession(session.id);
    await flushAfterCallbacks();
    const counts = await draftCount(session.id);
    // 20 waiting -> dynamic cap 3; the published on-deck row does not count.
    expect(counts).toEqual({ total: 4, drafts: 3, published: 1 });
  });

  it("DTC-INT-2: flag on caps TOTAL pending at the dynamic cap (3) — only 2 new drafts", async () => {
    process.env.MATCHMAKING_DRAFT_TOTAL_CAP = "on";
    const { session } = await setup({ override: null, publishOnDeck: true });
    await runEngineForSession(session.id);
    await flushAfterCallbacks();
    const counts = await draftCount(session.id);
    expect(counts).toEqual({ total: 3, drafts: 2, published: 1 });
  });

  it("DTC-INT-3: flag on + override 2 keeps 2 unpublished drafts despite one published on-deck", async () => {
    process.env.MATCHMAKING_DRAFT_TOTAL_CAP = "on";
    const { session } = await setup({ override: 2, publishOnDeck: true });
    await runEngineForSession(session.id);
    await flushAfterCallbacks();
    const counts = await draftCount(session.id);
    // draftCap=min(override 2, dynamic 3)-0 = 2; totalCap=3-1=2 => 2 drafts.
    expect(counts).toEqual({ total: 3, drafts: 2, published: 1 });
  });

  it("DTC-INT-4: with the same flag on but no published row, three drafts still fit", async () => {
    process.env.MATCHMAKING_DRAFT_TOTAL_CAP = "on";
    const { session } = await setup({ override: null, publishOnDeck: false });
    await runEngineForSession(session.id);
    await flushAfterCallbacks();
    const counts = await draftCount(session.id);
    expect(counts).toEqual({ total: 3, drafts: 3, published: 0 });
  });
});
