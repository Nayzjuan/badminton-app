// ============================================================
// Year Wrapped — real database behavior
// ============================================================
// Two checks that only a live Postgres can give us:
//   1. year boundaries, hidden sessions, zero-game members, service ensure/claim,
//      authenticated gate/replay reads, and insert-only ensure vs. service refresh
//   2. guest-merge keeps the combined snapshot (deferred identity refresh)
//
// Isolation: Layer B — truncateTracked() in afterEach. The RPCs and triggers
// are real, including the authenticated client's auth.uid().
// ============================================================

import { describe, it, expect, afterEach } from "vitest";
import { Faker, en } from "@faker-js/faker";
import { createClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import type { Database } from "@/types/database";
import { makeProfile, makeCompletedMatch, TEST_USER_PASSWORD } from "./factories";
import { serviceClient, truncateTracked } from "./helpers/truncate";
import { queryCommitted } from "./helpers/withTx";

const faker = new Faker({ locale: [en] });
faker.seed(20261231);

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const SUPABASE_ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;

afterEach(async () => {
  await truncateTracked();
});

function expectData<T>(
  result: { data: T; error: { message: string } | null },
  label: string
): NonNullable<T> {
  if (result.error) throw new Error(`[${label}] ${result.error.message}`);
  if (result.data === null || result.data === undefined) {
    throw new Error(`[${label}] returned no data`);
  }
  return result.data as NonNullable<T>;
}

type Club = { id: string; slug: string };

async function makeTestPlayers(names: string[]) {
  const suffix = randomUUID().slice(0, 4);
  return Promise.all(
    names.map((name) => makeProfile({ faker, displayName: `YW ${name} ${suffix}` }))
  );
}

async function makeTestClub(players: { id: string }[]): Promise<Club> {
  const db = serviceClient();
  const club = expectData(
    await db
      .from("clubs")
      .insert({
        name: `YW Integration ${randomUUID().slice(0, 8)}`,
        slug: `yw-${randomUUID().slice(0, 8)}`,
        created_by: players[0].id,
      })
      .select("id, slug")
      .single(),
    "create club"
  );
  expectData(
    await db
      .from("club_members")
      .insert(
        players.map((player, i) => ({
          club_id: club.id,
          player_id: player.id,
          role: i === 0 ? ("owner" as const) : ("member" as const),
          is_active: true,
        }))
      )
      .select("club_id"),
    "add club members"
  );
  return club;
}

async function makeTestSession(
  clubId: string,
  creatorId: string,
  opts: { hidden?: boolean } = {}
): Promise<string> {
  const db = serviceClient();
  const session = expectData(
    await db
      .from("sessions")
      .insert({
        name: `YW Session ${randomUUID().slice(0, 8)}`,
        created_by: creatorId,
        club_id: clubId,
        scoring: "single",
        is_auto_matchmaking_on: false,
      })
      .select("id")
      .single(),
    "create session"
  );
  if (opts.hidden) {
    await queryCommitted("update public.sessions set is_hidden = true where id = $1", [session.id]);
  }
  return session.id;
}

async function makeDatedMatch(
  sessionId: string,
  teamA: [string, string],
  teamB: [string, string],
  completedAt: string
): Promise<string> {
  const match = await makeCompletedMatch({ sessionId, teamA, teamB });
  const { error } = await serviceClient()
    .from("matches")
    .update({ completed_at: completedAt })
    .eq("id", match.id);
  if (error) throw new Error(`[dated match] ${error.message}`);
  return match.id;
}

async function publishYear(clubId: string, year: number): Promise<void> {
  const { error } = await serviceClient()
    .from("year_wrapped_publications")
    .insert({ club_id: clubId, year, published_at: "2020-01-01T00:00:00Z" });
  if (error) throw new Error(`[publish year] ${error.message}`);
}

function ensureYearFor(
  db: ReturnType<typeof serviceClient>,
  clubId: string,
  playerId: string,
  year = 2026
) {
  return db.rpc("ensure_year_wrapped", {
    p_club_id: clubId,
    p_year: year,
    p_player_id: playerId,
  });
}

function claimYearFor(
  db: ReturnType<typeof serviceClient>,
  clubId: string,
  playerId: string,
  year = 2026
) {
  return db.rpc("claim_year_wrapped_launch", {
    p_club_id: clubId,
    p_year: year,
    p_player_id: playerId,
  });
}

describe("Year Wrapped database behavior", () => {
  it("computes only visible completed 2026 matches, then serves service ensure/claim and authenticated gate/replay", async () => {
    const players = await makeTestPlayers(["Alice", "Bob", "Carol", "Dana", "Erin"]);
    const [alice, bob, carol, dana] = players;
    const club = await makeTestClub(players);
    const db = serviceClient();

    const visible = await makeTestSession(club.id, alice.id);
    await makeDatedMatch(
      visible,
      [alice.id, bob.id],
      [carol.id, dana.id],
      "2026-06-01T19:00:00+08:00"
    );

    const hidden = await makeTestSession(club.id, alice.id, { hidden: true });
    await makeDatedMatch(
      hidden,
      [alice.id, bob.id],
      [carol.id, dana.id],
      "2026-07-01T19:00:00+08:00"
    );

    const nextYear = await makeTestSession(club.id, alice.id);
    await makeDatedMatch(
      nextYear,
      [alice.id, bob.id],
      [carol.id, dana.id],
      "2027-01-01T00:00:00+08:00"
    );

    const priorYear = await makeTestSession(club.id, alice.id);
    await makeDatedMatch(
      priorYear,
      [alice.id, bob.id],
      [carol.id, dana.id],
      "2025-12-31T23:59:59+08:00"
    );

    // Completed but with a null score: the predicate must exclude it.
    const nullScoreSession = await makeTestSession(club.id, alice.id);
    const nullScoreMatch = await makeDatedMatch(
      nullScoreSession,
      [alice.id, bob.id],
      [carol.id, dana.id],
      "2026-08-01T19:00:00+08:00"
    );
    const { error: nullScoreError } = await db
      .from("matches")
      .update({ team_a_score: null })
      .eq("id", nullScoreMatch);
    expect(nullScoreError).toBeNull();

    await publishYear(club.id, 2026);

    // Authenticated browser client: auth.uid() is Alice for the read RPCs.
    const authed = createClient<Database>(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const signIn = await authed.auth.signInWithPassword({
      email: alice.email,
      password: TEST_USER_PASSWORD,
    });
    expect(signIn.error).toBeNull();

    const directEnsure = await authed.rpc("ensure_year_wrapped", {
      p_club_id: club.id,
      p_year: 2026,
      p_player_id: alice.id,
    });
    expect(directEnsure.error).not.toBeNull();
    const directClaim = await authed.rpc("claim_year_wrapped_launch", {
      p_club_id: club.id,
      p_year: 2026,
      p_player_id: alice.id,
    });
    expect(directClaim.error).not.toBeNull();

    const ensured = expectData(await ensureYearFor(db, club.id, alice.id), "ensure");
    expect(ensured).toHaveLength(1);
    expect(ensured[0]).toMatchObject({ games_played: 1, wins: 1, losses: 0 });

    const stats = expectData(
      await db
        .from("year_wrapped_stats")
        .select("player_id, games_played, wins, losses, earned_honors")
        .eq("club_id", club.id)
        .eq("year", 2026),
      "stats rows"
    );
    expect(stats).toHaveLength(5);
    const aliceRow = stats.find((row) => row.player_id === alice.id);
    const erinRow = stats.find((row) => row.player_id === players[4].id);
    expect(aliceRow).toMatchObject({ games_played: 1, wins: 1, losses: 0 });
    expect(erinRow).toMatchObject({ games_played: 0, wins: 0, losses: 0 });
    expect(erinRow?.earned_honors).toEqual([]);

    // ensure is insert-only: an existing (even stale) row is returned unchanged.
    const { error: staleError } = await db
      .from("year_wrapped_stats")
      .update({ games_played: 999 })
      .eq("club_id", club.id)
      .eq("year", 2026)
      .eq("player_id", alice.id);
    expect(staleError).toBeNull();
    const repeated = expectData(await ensureYearFor(db, club.id, alice.id), "ensure again");
    expect(repeated[0]?.games_played).toBe(999);

    // compute is the service-role repair/refresh path.
    const computed = expectData(
      await db.rpc("compute_year_wrapped", { p_club_id: club.id, p_year: 2026 }),
      "compute"
    );
    expect(computed).toBe(5);
    const { data: refreshed } = await db
      .from("year_wrapped_stats")
      .select("games_played")
      .eq("club_id", club.id)
      .eq("year", 2026)
      .eq("player_id", alice.id)
      .single();
    expect(refreshed?.games_played).toBe(1);

    const firstClaim = expectData(await claimYearFor(db, club.id, alice.id), "first claim");
    const secondClaim = expectData(await claimYearFor(db, club.id, alice.id), "second claim");
    expect(firstClaim).toBe(true);
    expect(secondClaim).toBe(false);

    const gate = expectData(
      await authed.rpc("get_year_wrapped_gate", { p_club_id: club.id }),
      "gate"
    );
    expect(gate[0]).toMatchObject({ year: 2026, launched: true });

    const replays = expectData(await authed.rpc("get_year_wrapped_replays"), "replays");
    expect(replays).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          year: 2026,
          club_id: club.id,
          club_slug: club.slug,
        }),
      ])
    );

    // Reset the view and race two claims: the unique key must let one win.
    const { error: resetError } = await db
      .from("year_wrapped_views")
      .delete()
      .eq("club_id", club.id)
      .eq("year", 2026)
      .eq("player_id", alice.id);
    expect(resetError).toBeNull();
    const [raceA, raceB] = await Promise.all([
      claimYearFor(db, club.id, alice.id),
      claimYearFor(db, club.id, alice.id),
    ]);
    expect(raceA.error).toBeNull();
    expect(raceB.error).toBeNull();
    expect([raceA.data, raceB.data].sort()).toEqual([false, true]);
  });

  it("recomputes the survivor's snapshot after a guest merge instead of keeping a stale zero row", async () => {
    const players = await makeTestPlayers(["Keeper", "Guest", "P2", "P3", "P4"]);
    const [keeper, guest, p2, p3, p4] = players;
    const club = await makeTestClub(players);
    const db = serviceClient();
    const session = await makeTestSession(club.id, p2.id);

    await makeDatedMatch(session, [guest.id, p2.id], [p3.id, p4.id], "2026-04-01T19:00:00+08:00");
    await publishYear(club.id, 2026);
    expectData(
      await db.rpc("compute_year_wrapped", { p_club_id: club.id, p_year: 2026 }),
      "compute before merge"
    );

    const before = expectData(
      await db
        .from("year_wrapped_stats")
        .select("player_id, games_played")
        .eq("club_id", club.id)
        .eq("year", 2026)
        .in("player_id", [guest.id, keeper.id]),
      "stats before merge"
    );
    expect(before.find((row) => row.player_id === guest.id)?.games_played).toBe(1);
    expect(before.find((row) => row.player_id === keeper.id)?.games_played).toBe(0);

    const { error: viewsError } = await db.from("year_wrapped_views").insert([
      {
        player_id: keeper.id,
        club_id: club.id,
        year: 2026,
        launched_at: "2026-12-29T00:00:00Z",
      },
      {
        player_id: guest.id,
        club_id: club.id,
        year: 2026,
        launched_at: "2026-12-30T00:00:00Z",
      },
    ]);
    expect(viewsError).toBeNull();

    const merge = expectData(
      await db.rpc("merge_guest_play_into_profile", {
        p_guest_id: guest.id,
        p_keeper_id: keeper.id,
      }),
      "guest merge"
    );
    expect(merge).toMatchObject({ success: true });

    const keeperStats = expectData(
      await db
        .from("year_wrapped_stats")
        .select("games_played")
        .eq("club_id", club.id)
        .eq("year", 2026)
        .eq("player_id", keeper.id)
        .single(),
      "keeper stats"
    );
    expect(keeperStats.games_played).toBe(1);

    const keeperView = expectData(
      await db
        .from("year_wrapped_views")
        .select("launched_at")
        .eq("club_id", club.id)
        .eq("year", 2026)
        .eq("player_id", keeper.id)
        .single(),
      "keeper view"
    );
    expect(new Date(keeperView.launched_at).toISOString()).toBe("2026-12-29T00:00:00.000Z");

    const { data: oldProfile } = await db
      .from("profiles")
      .select("id")
      .eq("id", guest.id)
      .maybeSingle();
    expect(oldProfile).toBeNull();
  });

  it("recomputes an inactive keeper's existing snapshot after guest merge", async () => {
    const players = await makeTestPlayers(["Keeper", "Guest", "P2", "P3", "P4"]);
    const [keeper, guest, p2, p3, p4] = players;
    const club = await makeTestClub(players);
    const db = serviceClient();
    const session = await makeTestSession(club.id, p2.id);

    await makeDatedMatch(session, [guest.id, p2.id], [p3.id, p4.id], "2026-04-02T19:00:00+08:00");
    await publishYear(club.id, 2026);
    expectData(
      await db.rpc("compute_year_wrapped", { p_club_id: club.id, p_year: 2026 }),
      "compute before inactive merge"
    );

    const { error: deactivateError } = await db
      .from("club_members")
      .update({ is_active: false })
      .eq("club_id", club.id)
      .eq("player_id", keeper.id);
    expect(deactivateError).toBeNull();

    const merge = expectData(
      await db.rpc("merge_guest_play_into_profile", {
        p_guest_id: guest.id,
        p_keeper_id: keeper.id,
      }),
      "inactive guest merge"
    );
    expect(merge).toMatchObject({ success: true });

    const keeperStats = expectData(
      await db
        .from("year_wrapped_stats")
        .select("games_played")
        .eq("club_id", club.id)
        .eq("year", 2026)
        .eq("player_id", keeper.id)
        .single(),
      "inactive keeper stats"
    );
    expect(keeperStats.games_played).toBe(1);
  });

  it("moves Year Wrapped rows to the new identity while an active organizer tombstone stays", async () => {
    const players = await makeTestPlayers(["Organizer", "B", "C", "D"]);
    const [organizer, b, c, d] = players;
    const club = await makeTestClub(players);
    const db = serviceClient();
    const session = await makeTestSession(club.id, organizer.id);
    const { error: activeError } = await db
      .from("sessions")
      .update({ is_active: true })
      .eq("id", session);
    expect(activeError).toBeNull();

    await makeDatedMatch(session, [organizer.id, b.id], [c.id, d.id], "2026-05-01T19:00:00+08:00");
    await publishYear(club.id, 2026);
    expectData(
      await db.rpc("compute_year_wrapped", { p_club_id: club.id, p_year: 2026 }),
      "compute before reconnect"
    );
    const { error: viewError } = await db.from("year_wrapped_views").insert({
      player_id: organizer.id,
      club_id: club.id,
      year: 2026,
      launched_at: "2026-12-29T00:00:00Z",
    });
    expect(viewError).toBeNull();

    const newPlayer = await makeProfile({
      faker,
      displayName: `YW Reconnected ${randomUUID().slice(0, 4)}`,
    });
    const newId = newPlayer.id;
    const migrated = expectData(
      await db.rpc("migrate_player_identity", {
        p_old_user_id: organizer.id,
        p_new_user_id: newId,
      }),
      "migrate identity"
    );
    expect(migrated).toBe(true);

    const oldProfile = await db.from("profiles").select("id").eq("id", organizer.id).maybeSingle();
    const newProfile = await db.from("profiles").select("id").eq("id", newId).maybeSingle();
    expect(oldProfile.data).not.toBeNull();
    expect(newProfile.data).not.toBeNull();

    const stats = expectData(
      await db
        .from("year_wrapped_stats")
        .select("games_played")
        .eq("player_id", newId)
        .eq("club_id", club.id)
        .eq("year", 2026)
        .single(),
      "reconnected stats"
    );
    expect(stats.games_played).toBe(1);

    const view = expectData(
      await db
        .from("year_wrapped_views")
        .select("launched_at")
        .eq("player_id", newId)
        .eq("club_id", club.id)
        .eq("year", 2026)
        .single(),
      "reconnected view"
    );
    expect(new Date(view.launched_at).toISOString()).toBe("2026-12-29T00:00:00.000Z");

    const newAuthed = createClient<Database>(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const newSignIn = await newAuthed.auth.signInWithPassword({
      email: newPlayer.email,
      password: TEST_USER_PASSWORD,
    });
    expect(newSignIn.error).toBeNull();
    const newGate = expectData(
      await newAuthed.rpc("get_year_wrapped_gate", { p_club_id: club.id }),
      "reconnected gate"
    );
    expect(newGate[0]).toMatchObject({ year: 2026, launched: true });
  });

  it("rejects ensure/claim for non-members and unauthenticated callers", async () => {
    const [owner, outsider] = await makeTestPlayers(["Owner", "Outsider"]);
    const club = await makeTestClub([owner]);
    await publishYear(club.id, 2026);

    const authed = createClient<Database>(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const signIn = await authed.auth.signInWithPassword({
      email: outsider.email,
      password: TEST_USER_PASSWORD,
    });
    expect(signIn.error).toBeNull();
    const db = serviceClient();

    const authedEnsure = await authed.rpc("ensure_year_wrapped", {
      p_club_id: club.id,
      p_year: 2026,
      p_player_id: outsider.id,
    });
    expect(authedEnsure.error).not.toBeNull();
    const authedClaim = await authed.rpc("claim_year_wrapped_launch", {
      p_club_id: club.id,
      p_year: 2026,
      p_player_id: outsider.id,
    });
    expect(authedClaim.error).not.toBeNull();

    const nonMemberEnsure = await ensureYearFor(db, club.id, outsider.id);
    expect(nonMemberEnsure.error).not.toBeNull();
    const nonMemberClaim = await claimYearFor(db, club.id, outsider.id);
    expect(nonMemberClaim.error).not.toBeNull();

    const gate = await authed.rpc("get_year_wrapped_gate", { p_club_id: club.id });
    expect(gate.error).toBeNull();
    expect(gate.data).toEqual([]);
    const replays = await authed.rpc("get_year_wrapped_replays");
    expect(replays.error).toBeNull();
    expect(replays.data).toEqual([]);

    // No direct table access for client roles.
    const direct = await authed.from("year_wrapped_stats").select("games_played").limit(1);
    expect(direct.error).not.toBeNull();
    const directViews = await authed.from("year_wrapped_views").select("player_id").limit(1);
    expect(directViews.error).not.toBeNull();
    const directPublications = await authed
      .from("year_wrapped_publications")
      .select("club_id")
      .limit(1);
    expect(directPublications.error).not.toBeNull();

    const authedCompute = await authed.rpc("compute_year_wrapped", {
      p_club_id: club.id,
      p_year: 2026,
    });
    expect(authedCompute.error).not.toBeNull();

    const noSession = createClient<Database>(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const unauthEnsure = await noSession.rpc("ensure_year_wrapped", {
      p_club_id: club.id,
      p_year: 2026,
      p_player_id: outsider.id,
    });
    expect(unauthEnsure.error).not.toBeNull();
    const unauthClaim = await noSession.rpc("claim_year_wrapped_launch", {
      p_club_id: club.id,
      p_year: 2026,
      p_player_id: outsider.id,
    });
    expect(unauthClaim.error).not.toBeNull();
    const unauthGate = await noSession.rpc("get_year_wrapped_gate", {
      p_club_id: club.id,
    });
    expect(unauthGate.error).not.toBeNull();
    const unauthReplays = await noSession.rpc("get_year_wrapped_replays");
    expect(unauthReplays.error).not.toBeNull();
  });

  it("enforces publication release and the claim-without-snapshot guard", async () => {
    const [owner] = await makeTestPlayers(["Publisher"]);
    const club = await makeTestClub([owner]);
    const db = serviceClient();
    const authed = createClient<Database>(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const signIn = await authed.auth.signInWithPassword({
      email: owner.email,
      password: TEST_USER_PASSWORD,
    });
    expect(signIn.error).toBeNull();

    const unpublishedEnsure = await ensureYearFor(db, club.id, owner.id);
    expect(unpublishedEnsure.error).not.toBeNull();
    const unpublishedClaim = await claimYearFor(db, club.id, owner.id);
    expect(unpublishedClaim.error).not.toBeNull();
    const unpublishedGate = await authed.rpc("get_year_wrapped_gate", {
      p_club_id: club.id,
    });
    expect(unpublishedGate.error).toBeNull();
    expect(unpublishedGate.data).toEqual([]);
    const unpublishedReplays = await authed.rpc("get_year_wrapped_replays");
    expect(unpublishedReplays.error).toBeNull();
    expect(unpublishedReplays.data).toEqual([]);

    const { error: futureError } = await db.from("year_wrapped_publications").insert({
      club_id: club.id,
      year: 2026,
      published_at: "2099-01-01T00:00:00Z",
    });
    expect(futureError).toBeNull();

    const futureEnsure = await ensureYearFor(db, club.id, owner.id);
    expect(futureEnsure.error).not.toBeNull();
    const futureClaim = await claimYearFor(db, club.id, owner.id);
    expect(futureClaim.error).not.toBeNull();
    const futureGate = await authed.rpc("get_year_wrapped_gate", {
      p_club_id: club.id,
    });
    expect(futureGate.error).toBeNull();
    expect(futureGate.data).toEqual([]);

    const { error: releaseError } = await db
      .from("year_wrapped_publications")
      .update({ published_at: "2020-01-01T00:00:00Z" })
      .eq("club_id", club.id)
      .eq("year", 2026);
    expect(releaseError).toBeNull();

    const claimBeforeSnapshot = await claimYearFor(db, club.id, owner.id);
    expect(claimBeforeSnapshot.error).not.toBeNull();

    const ensured = expectData(await ensureYearFor(db, club.id, owner.id), "ensure after release");
    expect(ensured[0]?.games_played).toBe(0);

    const claim = expectData(await claimYearFor(db, club.id, owner.id), "claim after snapshot");
    expect(claim).toBe(true);
  });
});
