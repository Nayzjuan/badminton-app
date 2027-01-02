// ============================================================
// F-01 Matchup — get_player_matchup + getMyMatchup integration
// ============================================================
// Read RPC semantics against real Postgres:
//   * completed matches only, same club, hidden sessions skipped
//     except the current match's own session
//   * exact 2v2 pairing uses set equality (either team orientation)
//   * every number is oriented to the viewer (a Team B viewer wins
//     when their side has the higher score)
//   * partner and opponent records are split by the CURRENT role
//   * last result comes from the most recently completed game
//   * a game finished earlier in the current session is included
//
// Action gate:
//   * authenticated roster seat on a PUBLISHED match → ready
//   * unpublished draft, non-roster caller, logged out → unavailable
//
// Privileges: browser roles cannot execute the function.
// ============================================================

import { describe, it, expect, afterEach } from "vitest";
import { Faker, en } from "@faker-js/faker";
import { createClient } from "@supabase/supabase-js";
import {
  makeProfile,
  makeSession,
  makeMatch,
  makeCompletedMatch,
  TEST_USER_PASSWORD,
} from "./factories";
import { serviceClient, truncateTracked } from "./helpers/truncate";
import { mockAuthAs, clearMockAuth } from "./helpers/mock-auth";
import { queryCommitted } from "./helpers/withTx";
import { getMyMatchup } from "@/app/actions/matchup";
import type { MatchupData } from "@/lib/matchup-story";

const faker = new Faker({ locale: [en] });
faker.seed(43001);

const BOOTSTRAP_PROFILE_ID = "00000000-0000-0000-0000-000000000000";

type Players = {
  me: string;
  partner: string;
  opp1: string;
  opp2: string;
  outsider: string;
};

async function seedPlayers(): Promise<Players> {
  const me = await makeProfile({ faker, displayName: "Viewer" });
  const partner = await makeProfile({ faker, displayName: "Partner" });
  const opp1 = await makeProfile({ faker, displayName: "Opponent One" });
  const opp2 = await makeProfile({ faker, displayName: "Opponent Two" });
  const outsider = await makeProfile({ faker, displayName: "Outsider" });
  return {
    me: me.id,
    partner: partner.id,
    opp1: opp1.id,
    opp2: opp2.id,
    outsider: outsider.id,
  };
}

/** Pairings: me + partner (team B of the target), opponents together. */
function teamA(p: Players): [string, string] {
  return [p.opp1, p.opp2];
}
function teamB(p: Players): [string, string] {
  return [p.me, p.partner];
}

async function setCompletedAt(matchId: string, iso: string): Promise<void> {
  const { error } = await serviceClient()
    .from("matches")
    .update({ completed_at: iso })
    .eq("id", matchId);
  if (error) throw new Error(`[setCompletedAt] ${error.message}`);
}

async function setHidden(sessionId: string): Promise<void> {
  await queryCommitted("update public.sessions set is_hidden = true where id = $1", [sessionId]);
}

async function rpcMatchup(matchId: string, playerId: string): Promise<MatchupData | null> {
  const { data, error } = await serviceClient().rpc("get_player_matchup", {
    p_match_id: matchId,
    p_player_id: playerId,
  });
  if (error) throw new Error(`[get_player_matchup] ${error.message}`);
  return data as MatchupData | null;
}

afterEach(async () => {
  clearMockAuth();
  await truncateTracked();
});

describe("get_player_matchup — records oriented to the viewer", () => {
  it("counts a game finished in the current session and reports the latest result", async () => {
    const p = await seedPlayers();
    const session = await makeSession({ faker, organizer: p.me });

    // Target: the viewer sits on TEAM B. History stores them on TEAM A,
    // so every win here must still be the viewer's team's win.
    const target = await makeMatch({
      sessionId: session.id,
      teamA: teamA(p),
      teamB: teamB(p),
      isPublished: true,
      status: "pending",
    });

    const win = await makeCompletedMatch({
      sessionId: session.id,
      teamA: teamB(p),
      teamB: teamA(p),
      scoreA: 21,
      scoreB: 15,
    });
    const loss = await makeCompletedMatch({
      sessionId: session.id,
      teamA: teamB(p),
      teamB: teamA(p),
      scoreA: 15,
      scoreB: 21,
    });
    await setCompletedAt(win.id, "2027-01-02T09:00:00Z");
    await setCompletedAt(loss.id, "2027-01-02T10:00:00Z");

    const data = await rpcMatchup(target.id, p.me);
    expect(data).not.toBeNull();
    expect(data!.exact).toMatchObject({ games: 2, wins: 1, lastResult: "loss" });

    const byId = new Map(data!.people.map((person) => [person.playerId, person]));
    expect(byId.get(p.partner)).toMatchObject({
      role: "partner",
      games: 2,
      wins: 1,
      lastResult: "loss",
    });
    expect(new Date(byId.get(p.partner)!.lastPlayedAt!).toISOString()).toBe(
      "2027-01-02T10:00:00.000Z"
    );
    expect(byId.get(p.opp1)).toMatchObject({
      role: "opponent",
      games: 2,
      wins: 1,
      lastResult: "loss",
    });
    expect(byId.get(p.opp2)).toMatchObject({
      role: "opponent",
      games: 2,
      wins: 1,
      lastResult: "loss",
    });
    expect(data!.people).toHaveLength(3);
  });

  it("splits a person's record by their role in the current match", async () => {
    const p = await seedPlayers();
    const session = await makeSession({ faker, organizer: p.me });
    const target = await makeMatch({
      sessionId: session.id,
      teamA: teamA(p),
      teamB: teamB(p),
      isPublished: true,
    });

    // me played WITH partner against opp1+opp2 twice (won both).
    await makeCompletedMatch({
      sessionId: session.id,
      teamA: teamB(p),
      teamB: teamA(p),
      scoreA: 21,
      scoreB: 10,
    });
    await makeCompletedMatch({
      sessionId: session.id,
      teamA: teamB(p),
      teamB: teamA(p),
      scoreA: 21,
      scoreB: 12,
    });
    // me played AGAINST opp1 (with another partner) and lost.
    const other = await makeProfile({ faker, displayName: "Filler" });
    await makeCompletedMatch({
      sessionId: session.id,
      teamA: [p.me, other.id],
      teamB: [p.opp1, p.opp2],
      scoreA: 11,
      scoreB: 21,
    });

    const data = await rpcMatchup(target.id, p.me);
    const byId = new Map(data!.people.map((person) => [person.playerId, person]));

    // partner: only the two games together count.
    expect(byId.get(p.partner)).toMatchObject({ role: "partner", games: 2, wins: 2 });
    // opponents: the two losses TO them plus the extra match where opp1
    // and opp2 were together on the other side (a third game against each).
    expect(byId.get(p.opp1)).toMatchObject({ role: "opponent", games: 3, wins: 2 });
    expect(byId.get(p.opp2)).toMatchObject({ role: "opponent", games: 3, wins: 2 });
    // The exact pairing is the two games with these two teams.
    expect(data!.exact).toMatchObject({ games: 2, wins: 2 });
  });

  it("does not count the target match itself when it is already completed", async () => {
    const p = await seedPlayers();
    const session = await makeSession({ faker, organizer: p.me });
    const target = await makeCompletedMatch({
      sessionId: session.id,
      teamA: teamB(p),
      teamB: teamA(p),
      scoreA: 21,
      scoreB: 15,
    });

    const empty = await rpcMatchup(target.id, p.me);
    expect(empty!.exact).toMatchObject({ games: 0, wins: 0 });
    expect(empty!.people.every((person) => person.games === 0)).toBe(true);

    // A genuinely earlier game still counts; the target stays out of its own history.
    await makeCompletedMatch({
      sessionId: session.id,
      teamA: teamB(p),
      teamB: teamA(p),
      scoreA: 21,
      scoreB: 10,
    });
    const withHistory = await rpcMatchup(target.id, p.me);
    expect(withHistory!.exact).toMatchObject({ games: 1, wins: 1 });
  });
});

describe("get_player_matchup — session and club boundaries", () => {
  it("skips a hidden session, an incomplete match and another club", async () => {
    const p = await seedPlayers();
    const current = await makeSession({ faker, organizer: p.me });
    const target = await makeMatch({
      sessionId: current.id,
      teamA: teamA(p),
      teamB: teamB(p),
      isPublished: true,
    });

    // One counted game in the current session.
    await makeCompletedMatch({
      sessionId: current.id,
      teamA: teamB(p),
      teamB: teamA(p),
      scoreA: 21,
      scoreB: 10,
    });
    // A pending match does not count.
    await makeMatch({
      sessionId: current.id,
      teamA: teamB(p),
      teamB: teamA(p),
      isPublished: true,
      status: "pending",
    });
    // A cancelled match does not count.
    await makeMatch({
      sessionId: current.id,
      teamA: teamB(p),
      teamB: teamA(p),
      isPublished: true,
      status: "cancelled",
    });

    // A hidden session's completed game is excluded.
    const hidden = await makeSession({ faker, organizer: p.me });
    await makeCompletedMatch({
      sessionId: hidden.id,
      teamA: teamB(p),
      teamB: teamA(p),
      scoreA: 21,
      scoreB: 10,
    });
    await setHidden(hidden.id);

    // A different club's session is excluded even when it is not hidden.
    const club = await serviceClient()
      .from("clubs")
      .insert({
        name: "Other Club",
        slug: `other-${faker.string.numeric(8)}`,
        created_by: BOOTSTRAP_PROFILE_ID,
      })
      .select("id")
      .single();
    if (club.error || !club.data) throw new Error(club.error?.message ?? "no club");
    const otherSession = await makeSession({ faker, organizer: p.me });
    await queryCommitted("update public.sessions set club_id = $1 where id = $2", [
      club.data.id,
      otherSession.id,
    ]);
    await makeCompletedMatch({
      sessionId: otherSession.id,
      teamA: teamB(p),
      teamB: teamA(p),
      scoreA: 21,
      scoreB: 10,
    });

    const data = await rpcMatchup(target.id, p.me);
    expect(data!.exact).toMatchObject({ games: 1, wins: 1 });
    expect(data!.people.every((person) => person.games === 1)).toBe(true);
  });

  it("includes a hidden session when it is the current match's own session", async () => {
    const p = await seedPlayers();
    const hidden = await makeSession({ faker, organizer: p.me });
    await setHidden(hidden.id);
    const target = await makeMatch({
      sessionId: hidden.id,
      teamA: teamA(p),
      teamB: teamB(p),
      isPublished: true,
    });
    await makeCompletedMatch({
      sessionId: hidden.id,
      teamA: teamB(p),
      teamB: teamA(p),
      scoreA: 21,
      scoreB: 10,
    });

    const data = await rpcMatchup(target.id, p.me);
    expect(data!.exact).toMatchObject({ games: 1, wins: 1 });
  });

  it("returns null for a non-roster player or an unknown match", async () => {
    const p = await seedPlayers();
    const session = await makeSession({ faker, organizer: p.me });
    const target = await makeMatch({
      sessionId: session.id,
      teamA: teamA(p),
      teamB: teamB(p),
      isPublished: true,
    });
    await makeCompletedMatch({
      sessionId: session.id,
      teamA: teamB(p),
      teamB: teamA(p),
      scoreA: 21,
      scoreB: 10,
    });

    expect(await rpcMatchup(target.id, p.outsider)).toBeNull();
    expect(await rpcMatchup("00000000-0000-4000-8000-0000000000ff", p.me)).toBeNull();
  });
});

describe("getMyMatchup — action gate", () => {
  it("returns ready for an authenticated player on a published match", async () => {
    const p = await seedPlayers();
    const session = await makeSession({ faker, organizer: p.me });
    const target = await makeMatch({
      sessionId: session.id,
      teamA: teamA(p),
      teamB: teamB(p),
      isPublished: true,
    });
    await makeCompletedMatch({
      sessionId: session.id,
      teamA: teamB(p),
      teamB: teamA(p),
      scoreA: 21,
      scoreB: 10,
    });

    mockAuthAs(p.me);
    const result = await getMyMatchup(target.id);
    expect(result.status).toBe("ready");
    if (result.status !== "ready") throw new Error("expected ready");
    expect(result.data.exact).toMatchObject({ games: 1, wins: 1 });
  });

  it("refuses an unpublished draft, a non-roster caller and a logged-out caller", async () => {
    const p = await seedPlayers();
    const session = await makeSession({ faker, organizer: p.me });
    const draft = await makeMatch({
      sessionId: session.id,
      teamA: teamA(p),
      teamB: teamB(p),
      isPublished: false,
    });
    const published = await makeMatch({
      sessionId: session.id,
      teamA: teamA(p),
      teamB: teamB(p),
      isPublished: true,
    });

    mockAuthAs(p.me);
    expect(await getMyMatchup(draft.id)).toEqual({ status: "unavailable" });

    mockAuthAs(p.outsider);
    expect(await getMyMatchup(published.id)).toEqual({ status: "unavailable" });

    clearMockAuth();
    expect(await getMyMatchup(published.id)).toEqual({ status: "unavailable" });
  });
});

describe("get_player_matchup — privileges", () => {
  it("cannot be executed by anon or authenticated browser roles", async () => {
    const p = await seedPlayers();
    const session = await makeSession({ faker, organizer: p.me });
    const target = await makeMatch({
      sessionId: session.id,
      teamA: teamA(p),
      teamB: teamB(p),
      isPublished: true,
    });

    const url = process.env.NEXT_PUBLIC_SUPABASE_URL!;
    const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;

    const anon = createClient(url, anonKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const anonResult = await anon.rpc("get_player_matchup", {
      p_match_id: target.id,
      p_player_id: p.me,
    });
    expect(anonResult.error).not.toBeNull();

    const authed = createClient(url, anonKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const signIn = await authed.auth.signInWithPassword({
      email: (await serviceClient().auth.admin.getUserById(p.me)).data.user?.email ?? "",
      password: TEST_USER_PASSWORD,
    });
    expect(signIn.error).toBeNull();
    const authedResult = await authed.rpc("get_player_matchup", {
      p_match_id: target.id,
      p_player_id: p.me,
    });
    expect(authedResult.error).not.toBeNull();
  });
});
