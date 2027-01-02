// ============================================================
// Score correction → ledgers / Wrapped refresh (C13)
// ============================================================
// A confirmed score correction on a CLOSED session must refresh the
// cross-session ledgers and recompute the stored Wrapped row; one on an
// OPEN session must wait for closeSession (which refreshes everything).
// The score is saved before any refresh, so a refresh failure cannot undo it.
// ============================================================

import { describe, it, expect, afterEach } from "vitest";
import { Faker, en } from "@faker-js/faker";
import { makeProfile, makeSession, makeCompletedMatch } from "./factories";
import { serviceClient, truncateTracked } from "./helpers/truncate";
import { mockAuthAs, clearMockAuth } from "./helpers/mock-auth";
import { flushAfterCallbacks } from "./helpers/after-queue";
import { closeSession } from "@/app/actions/sessions";
import { requestScoreCorrection, resolveScoreCorrection } from "@/app/actions/notifications";

const faker = new Faker({ locale: [en] });
faker.seed(44001);

afterEach(async () => {
  clearMockAuth();
  await truncateTracked();
});

async function setup() {
  const organizer = await makeProfile({ faker });
  const [p1, p2, p3, p4] = await Promise.all([
    makeProfile({ faker }),
    makeProfile({ faker }),
    makeProfile({ faker }),
    makeProfile({ faker }),
  ]);
  const session = await makeSession({ faker, organizer: organizer.id });
  const match = await makeCompletedMatch({
    sessionId: session.id,
    teamA: [p1.id, p2.id],
    teamB: [p3.id, p4.id],
    scoreA: 21,
    scoreB: 15,
  });
  return { organizer, p1, p2, p3, p4, session, match };
}

async function pendingCorrection(matchId: string, requesterId: string): Promise<string> {
  mockAuthAs(requesterId);
  const requested = await requestScoreCorrection(matchId, 15, 21);
  expect(requested.success).toBe(true);
  const { data, error } = await serviceClient()
    .from("session_notifications")
    .select("id, kind, status")
    .eq("match_id", matchId)
    .eq("kind", "score_correction")
    .eq("status", "unread")
    .order("created_at", { ascending: false })
    .limit(1);
  if (error || !data?.[0]) throw new Error(error?.message ?? "no pending correction");
  return data[0].id;
}

describe("score correction on an open vs closed session", () => {
  it("an open-session correction saves the score but does not refresh ledgers", async () => {
    const { organizer, p1, p2, match } = await setup();
    const noticeId = await pendingCorrection(match.id, p1.id);

    mockAuthAs(organizer.id);
    const resolved = await resolveScoreCorrection(noticeId, 15, 21);
    expect(resolved.success).toBe(true);
    await flushAfterCallbacks();

    const { data: updated } = await serviceClient()
      .from("matches")
      .select("team_a_score, team_b_score")
      .eq("id", match.id)
      .single();
    expect(updated).toMatchObject({ team_a_score: 15, team_b_score: 21 });

    // closeSession is what refreshes this match's session-ledger contribution;
    // the correction must not have run refresh_cross_session_stats early.
    const { data: partnership } = await serviceClient()
      .from("player_partnerships")
      .select("games_together")
      .eq("player_id", p1.id)
      .eq("partner_id", p2.id)
      .maybeSingle();
    expect(partnership).toBeNull();
  });

  it("a closed-session correction refreshes ledgers and recomputes Wrapped", async () => {
    const { organizer, p1, p2, p3, p4, session, match } = await setup();
    const noticeId = await pendingCorrection(match.id, p1.id);

    mockAuthAs(organizer.id);
    const closed = await closeSession(session.id);
    expect(closed).toMatchObject({ success: true });

    const before = await serviceClient()
      .from("session_wrapped_stats")
      .select("player_id, wins, losses")
      .eq("session_id", session.id);
    if (before.error) throw new Error(before.error.message);
    const winsBefore = new Map((before.data ?? []).map((row) => [row.player_id, row.wins]));
    expect(winsBefore.get(p1.id)).toBe(1);
    expect(winsBefore.get(p3.id)).toBe(0);

    const resolved = await resolveScoreCorrection(noticeId, 15, 21);
    expect(resolved.success).toBe(true);
    await flushAfterCallbacks();

    // Wait for the after()-scheduled recompute to land.
    let winsAfter = new Map<string, number>();
    for (let attempt = 0; attempt < 40; attempt++) {
      const { data, error } = await serviceClient()
        .from("session_wrapped_stats")
        .select("player_id, wins, losses")
        .eq("session_id", session.id);
      if (error) throw new Error(error.message);
      winsAfter = new Map((data ?? []).map((row) => [row.player_id, row.wins]));
      if (winsAfter.get(p1.id) === 0 && winsAfter.get(p3.id) === 1) break;
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    expect(winsAfter.get(p1.id)).toBe(0);
    expect(winsAfter.get(p2.id)).toBe(0);
    expect(winsAfter.get(p3.id)).toBe(1);
    expect(winsAfter.get(p4.id)).toBe(1);

    const { data: partnership } = await serviceClient()
      .from("player_partnerships")
      .select("games_together, wins_together, losses_together")
      .eq("player_id", p1.id)
      .eq("partner_id", p2.id)
      .maybeSingle();
    expect(partnership).toEqual({
      games_together: 1,
      wins_together: 0,
      losses_together: 1,
    });
  });
});
