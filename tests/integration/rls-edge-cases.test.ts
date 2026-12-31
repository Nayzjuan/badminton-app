// ============================================================
// Suite E — RLS Edge Cases (Phase 3)
// ============================================================
// Two layers of access control are tested here:
//
// Layer 1 — DB-level RLS (via direct Supabase client with anon key):
//   Postgres RLS policies prevent anon users from reading/writing
//   private tables. These tests query the DB directly with the anon
//   key (NOT via server actions) to verify the policies are in place.
//
// Layer 2 — JS-level auth gates (via server actions):
//   Server actions have additional auth checks beyond RLS. These tests
//   verify that organizers can only modify their own sessions and that
//   unauthenticated callers are rejected.
//
// Isolation: Layer B — truncateTracked() in afterEach.
// ============================================================

import { describe, it, expect, afterEach } from "vitest";
import { Faker, en } from "@faker-js/faker";
import { createClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";
import {
  makeProfile,
  makeSession,
  makeQueueEntry,
  makeCompletedMatch,
  makeCourt,
  enableAutoMatchmaking,
  TEST_USER_PASSWORD,
} from "./factories";
import { serviceClient, truncateTracked } from "./helpers/truncate";
import { withTx } from "./helpers/withTx";
import { mockAuthAs, clearMockAuth } from "./helpers/mock-auth";
import { closeSession } from "@/app/actions/sessions";
import { publishMatchAction } from "@/app/actions/match-drafts";
import { runEngineForSession } from "@/app/actions/matchmaking";
import { makeMatch } from "./factories";

const faker = new Faker({ locale: [en] });
faker.seed(6001);

afterEach(async () => {
  clearMockAuth();
  await truncateTracked();
});

/** Returns a Supabase client authenticated as an anonymous user (no auth). */
function anonClient() {
  return createClient<Database>(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    { auth: { autoRefreshToken: false, persistSession: false } }
  );
}

describe("RLS Edge Cases — Suite E", () => {
  // ── DB Layer — anon reads ─────────────────────────────────

  it("anon client cannot read session_wrapped_stats (RLS: player_id = auth.uid())", async () => {
    // Seed a wrapped stats row so there IS data to potentially leak
    const organizer = await makeProfile({ faker });
    const session = await makeSession({ faker, organizer: organizer.id });
    const [p1, p2, p3, p4] = await Promise.all([
      makeProfile({ faker }),
      makeProfile({ faker }),
      makeProfile({ faker }),
      makeProfile({ faker }),
    ]);

    await Promise.all([
      makeQueueEntry({ sessionId: session.id, playerId: p1.id }),
      makeQueueEntry({ sessionId: session.id, playerId: p2.id }),
      makeQueueEntry({ sessionId: session.id, playerId: p3.id }),
      makeQueueEntry({ sessionId: session.id, playerId: p4.id }),
    ]);

    await makeCompletedMatch({
      sessionId: session.id,
      teamA: [p1.id, p2.id],
      teamB: [p3.id, p4.id],
    });

    // Close the session to populate wrapped stats
    const restore = mockAuthAs(organizer.id);
    await closeSession(session.id);
    restore();

    // An unauthenticated client should see 0 rows (RLS filters by auth.uid())
    const { data, error } = await anonClient()
      .from("session_wrapped_stats")
      .select("id")
      .eq("session_id", session.id);

    expect(error).toBeNull();
    expect(data).toHaveLength(0); // RLS hides all rows for anon users
  });

  it("anon client cannot read player_rivalries (RLS: player_id = auth.uid())", async () => {
    // Seed rivalry rows via a closed session
    const organizer = await makeProfile({ faker });
    const session = await makeSession({ faker, organizer: organizer.id });
    const [p1, p2, p3, p4] = await Promise.all([
      makeProfile({ faker }),
      makeProfile({ faker }),
      makeProfile({ faker }),
      makeProfile({ faker }),
    ]);

    await makeCompletedMatch({
      sessionId: session.id,
      teamA: [p1.id, p2.id],
      teamB: [p3.id, p4.id],
    });

    const restore = mockAuthAs(organizer.id);
    await closeSession(session.id);
    restore();

    // Anon client should see 0 rivalry rows
    const { data, error } = await anonClient().from("player_rivalries").select("player_id");

    expect(error).toBeNull();
    expect(data).toHaveLength(0);
  });

  it("anon client cannot insert into sessions (RLS blocks unauthenticated inserts)", async () => {
    const organizer = await makeProfile({ faker });

    // Attempt to insert a session as an unauthenticated user
    const { error } = await anonClient().from("sessions").insert({
      name: "Malicious Session",
      created_by: organizer.id,
    });

    // Blocked by RLS. Assert the code: `not.toBeNull()` would equally accept
    // PGRST205 ("sessions" not found), so a dropped or renamed table would
    // read as a successful denial.
    expect(error?.code).toBe("42501");
  });

  // ── JS Layer — auth gate cross-session isolation ──────────

  it("organizer of session A cannot close session B", async () => {
    const orgA = await makeProfile({ faker });
    const orgB = await makeProfile({ faker });

    await makeSession({ faker, organizer: orgA.id });
    const sessionB = await makeSession({ faker, organizer: orgB.id });

    // orgA tries to close sessionB — should be rejected
    const restore = mockAuthAs(orgA.id);
    try {
      const result = await closeSession(sessionB.id);
      expect(result.success).toBe(false);
      expect(result.message).toMatch(/not authorized|organizer/i);
    } finally {
      restore();
    }

    // sessionB should still be active
    const { data: s } = await serviceClient()
      .from("sessions")
      .select("is_active")
      .eq("id", sessionB.id)
      .single();
    expect(s?.is_active).toBe(true);
  });

  it("organizer of session A cannot publish a match in session B", async () => {
    const orgA = await makeProfile({ faker });
    const orgB = await makeProfile({ faker });

    await makeSession({ faker, organizer: orgA.id });
    const sessionB = await makeSession({ faker, organizer: orgB.id });

    const [p1, p2, p3, p4] = await Promise.all([
      makeProfile({ faker }),
      makeProfile({ faker }),
      makeProfile({ faker }),
      makeProfile({ faker }),
    ]);

    const match = await makeMatch({
      sessionId: sessionB.id,
      teamA: [p1.id, p2.id],
      teamB: [p3.id, p4.id],
      isPublished: false,
    });

    // orgA tries to publish a match in sessionB
    const restore = mockAuthAs(orgA.id);
    try {
      const result = await publishMatchAction(match.id);
      expect(result.success).toBe(false);
    } finally {
      restore();
    }

    // Match is still a draft
    const { data: m } = await serviceClient()
      .from("matches")
      .select("is_published")
      .eq("id", match.id)
      .single();
    expect(m?.is_published).toBe(false);
  });

  // ── JS Layer — unauthenticated callers ────────────────────

  it("unauthenticated caller cannot close a session", async () => {
    const organizer = await makeProfile({ faker });
    const session = await makeSession({ faker, organizer: organizer.id });

    clearMockAuth(); // no user set

    const result = await closeSession(session.id);
    expect(result.success).toBe(false);
    expect(result.message).toMatch(/not authenticated|not authenticated/i);
  });

  // NOTE ON THE NAME: this test was previously called "unauthenticated caller
  // cannot run the engine for a session", which claimed coverage that does not
  // and cannot exist here — runEngineForSession is fire-and-forget and has NO
  // auth gate (it trusts its callers; the gate lives on the actions that call
  // it). Nothing in src/ could be changed to make the old name come true, so
  // the test produced a false "yes" for anyone auditing "do we have a negative
  // test for engine auth?". What it actually asserts is the toggle.
  it("runEngineForSession is a no-op while auto-matchmaking is OFF, and creates matches once it is ON", async () => {
    const organizer = await makeProfile({ faker });
    const session = await makeSession({ faker, organizer: organizer.id });
    await makeCourt({ sessionId: session.id, name: "Court 1" });
    const players = await Promise.all(
      Array.from({ length: 8 }, () => makeProfile({ faker, skill: "intermediate" }))
    );
    await Promise.all(
      players.map((p) => makeQueueEntry({ sessionId: session.id, playerId: p.id }))
    );

    // ── Negative: toggle OFF (the sessions default) ──────────
    clearMockAuth(); // no auth gate to trip — asserted by the positive half below
    await runEngineForSession(session.id); // must not throw

    const { count: offCount } = await serviceClient()
      .from("matches")
      .select("id", { count: "exact", head: true })
      .eq("session_id", session.id);

    expect(offCount, "engine produced matches while auto-matchmaking was OFF").toBe(0);

    // ── Positive control: same queue, same court, same (absent) auth, toggle ON.
    // Without this half `toBe(0)` is satisfied by an engine that is simply dead —
    // an empty queue, a missing court, or a thrown-and-swallowed error all read
    // as "the toggle was honoured".
    await enableAutoMatchmaking(session.id);
    await runEngineForSession(session.id);

    const { count: onCount } = await serviceClient()
      .from("matches")
      .select("id", { count: "exact", head: true })
      .eq("session_id", session.id);

    expect(
      onCount ?? 0,
      "engine produced no matches with the toggle ON — the OFF assertion above proves nothing"
    ).toBeGreaterThan(0);
  });

  // ── DB Layer — leaderboard read surface (TENANCY_AUDIT_2026-07-21 #6) ──
  // These reproduce the audit finding through the same door an attacker used:
  // a plain `createClient(url, ANON_KEY)`, no login, no session id, no club.
  // Before 20260722010001 each of them returned the whole platform's data.

  it("anon client cannot read the leaderboard views or matview", async () => {
    // Seeded so the two VIEWS have something to leak. The matview is NOT
    // refreshed here, so its seed is inert — but the assertion that carries all
    // three cases is `error !== null`, which is purely grant-dependent: these
    // are owner-rights relations, so losing the revoke is a row dump, not an
    // empty set. The length check is a belt-and-braces trivial pass.
    const organizer = await makeProfile({ faker });
    const session = await makeSession({ faker, organizer: organizer.id });
    const [p1, p2, p3, p4] = await Promise.all([
      makeProfile({ faker }),
      makeProfile({ faker }),
      makeProfile({ faker }),
      makeProfile({ faker }),
    ]);
    await makeCompletedMatch({
      sessionId: session.id,
      teamA: [p1.id, p2.id],
      teamB: [p3.id, p4.id],
    });

    const anon = anonClient();
    // v_match_history and v_session_leaderboard are owner-rights views and
    // v_alltime_leaderboard_mat is a matview (which cannot carry RLS at all),
    // so for all three the GRANT is the only access control there is. Losing it
    // is a hard permission error, not an empty result set.
    for (const relation of [
      "v_match_history",
      "v_session_leaderboard",
      "v_alltime_leaderboard_mat",
    ] as const) {
      const { data, error } = await anon.from(relation).select("player_id").limit(1);
      // Assert the CODE, not merely that some error came back. Measured
      // against the local stack: a revoked grant answers 42501, but a
      // RENAMED OR DELETED relation answers PGRST205 — and `not.toBeNull()`
      // cannot tell those apart. So this loop stayed green if the view it
      // guards ceased to exist, which is the one outcome that makes the
      // guarantee meaningless.
      expect(error?.code, `${relation} answered anon (or does not exist)`).toBe("42501");
      expect(data ?? []).toHaveLength(0);
    }
  });

  it("anon client cannot call the leaderboard RPCs", async () => {
    const organizer = await makeProfile({ faker });
    const session = await makeSession({ faker, organizer: organizer.id });
    const [p1, p2, p3, p4] = await Promise.all([
      makeProfile({ faker }),
      makeProfile({ faker }),
      makeProfile({ faker }),
      makeProfile({ faker }),
    ]);
    await makeCompletedMatch({
      sessionId: session.id,
      teamA: [p1.id, p2.id],
      teamB: [p3.id, p4.id],
    });

    const anon = anonClient();

    // get_player_streaks has BOTH parameters defaulted, so `{}` is a legal call
    // that used to return every player in every club. Same for
    // get_alltime_snapshot_before. This is the exact request the audit made.
    const streaks = await anon.rpc("get_player_streaks", {});
    // 42501 = EXECUTE revoked; PGRST202 = the revoke also hides the signature
    // from the schema cache. Either is a real denial; a bare not.toBeNull()
    // would also accept PGRST202 for a function that was simply renamed away.
    expect(["42501", "PGRST202"], "get_player_streaks answered anon").toContain(
      streaks.error?.code
    );
    expect(streaks.data ?? []).toHaveLength(0);

    const snapshot = await anon.rpc("get_alltime_snapshot_before", {
      p_cutoff: new Date().toISOString(),
    });
    expect(["42501", "PGRST202"], "get_alltime_snapshot_before answered anon").toContain(
      snapshot.error?.code
    );
    expect(snapshot.data ?? []).toHaveLength(0);

    // Scoped, but still a full board for any session id — and session ids are
    // published in share URLs. The share page reads it server-side now.
    const board = await anon.rpc("get_session_leaderboard_public", {
      p_session_id: session.id,
    });
    expect(["42501", "PGRST202"], "get_session_leaderboard_public answered anon").toContain(
      board.error?.code
    );
    expect(board.data ?? []).toHaveLength(0);

    // The annual RPCs are service-only too. A valid UUID is enough to prove
    // the revoke: the permission check fails before the function body runs.
    const annualBoard = await anon.rpc("get_year_leaderboard", {
      p_year: 2026,
      p_club_ids: [session.id],
    });
    expect(["42501", "PGRST202"], "get_year_leaderboard answered anon").toContain(
      annualBoard.error?.code
    );
    expect(annualBoard.data ?? []).toHaveLength(0);

    const annualYears = await anon.rpc("get_leaderboard_years", {
      p_club_ids: [session.id],
    });
    expect(["42501", "PGRST202"], "get_leaderboard_years answered anon").toContain(
      annualYears.error?.code
    );
    expect(annualYears.data ?? []).toHaveLength(0);

    // The browser-callable replacement is authenticated-only: anon must not
    // reach it either, even though it would gate itself if it did.
    const scoped = await anon.rpc("get_session_player_streaks", {
      p_session_id: session.id,
    });
    expect(["42501", "PGRST202"], "get_session_player_streaks answered anon").toContain(
      scoped.error?.code
    );
    expect(scoped.data ?? []).toHaveLength(0);
  });

  it("get_session_player_streaks gates on session_access_level, not just on the grant", async () => {
    // The grant keeps anon out; this is the other half — an ordinary logged-in
    // user of some OTHER club must get zero rows rather than this session's
    // board. Asserted at the SQL layer because the integration harness mocks
    // createServerSupabaseClient to a service-role client, so nothing driven
    // through a server action can observe RLS or auth.uid() at all.
    const organizer = await makeProfile({ faker });
    const session = await makeSession({ faker, organizer: organizer.id });
    const [p1, p2, p3, p4] = await Promise.all([
      makeProfile({ faker }),
      makeProfile({ faker }),
      makeProfile({ faker }),
      makeProfile({ faker }),
    ]);
    // 21–15: team A wins, so p1 and p2 each carry a 1-match win streak.
    await makeCompletedMatch({
      sessionId: session.id,
      teamA: [p1.id, p2.id],
      teamB: [p3.id, p4.id],
    });
    const outsider = await makeProfile({ faker });

    /** Calls the RPC as `authenticated` with auth.uid() = userId. */
    async function streaksAs(userId: string): Promise<{ player_id: string }[]> {
      return withTx(async (db) => {
        await db.query("SET LOCAL ROLE authenticated");
        await db.query("SELECT set_config('request.jwt.claims', $1, true)", [
          JSON.stringify({ sub: userId, role: "authenticated" }),
        ]);
        const { rows } = await db.query<{ player_id: string }>(
          "SELECT player_id FROM public.get_session_player_streaks($1)",
          [session.id]
        );
        return rows;
      });
    }

    // The organizer matches session_access_level's created_by branch.
    const organizerRows = await streaksAs(organizer.id);
    expect(organizerRows.map((r) => r.player_id).sort()).toEqual([p1.id, p2.id].sort());

    // The outsider is neither an organizer nor an active member of the
    // session's club, so session_access_level() is NULL and the WHERE clause
    // matches nothing. Zero rows, not an error — the flames just don't light.
    const outsiderRows = await streaksAs(outsider.id);
    expect(outsiderRows).toEqual([]);

    // Granting club membership flips the same caller to 'member' and the rows
    // come back — proving the empty result above was the gate, not an empty
    // seed or a broken join.
    const { data: sessionRow } = await serviceClient()
      .from("sessions")
      .select("club_id")
      .eq("id", session.id)
      .single();
    await serviceClient()
      .from("club_members")
      .upsert(
        {
          club_id: sessionRow!.club_id,
          player_id: outsider.id,
          role: "member" as const,
          is_active: true,
        },
        { onConflict: "club_id,player_id" }
      );

    const memberRows = await streaksAs(outsider.id);
    expect(memberRows.map((r) => r.player_id).sort()).toEqual([p1.id, p2.id].sort());
  });
});

// ============================================================
// profiles_select — tenancy audit finding #8
// ============================================================
// `profiles_select` used to be USING (true): any signed-in user could
// enumerate every display name, skill level and VIP tag on the platform, and
// the unfiltered `profiles` postgres_changes subscription streamed every
// profile UPDATE platform-wide to every connected browser.
//
// 20260723200000 replaces it with `id = auth.uid() OR can_read_profile(id)`.
// These tests sign users in FOR REAL (mockAuthAs only fools the server
// actions, not Postgres) so the assertions run against the `authenticated`
// role with a genuine JWT, which is the only way RLS is actually exercised.
//
// One test per arm of the predicate. Every arm test pairs its positive
// assertion with a `not.toContain(stranger.id)` control, so a pass cannot be
// explained by "the policy lets everything through" — the exact bug being
// fixed. (The last two cases — the anon RPC revoke and the own-profile read —
// are not arm tests and need no control.)
// ============================================================

describe("profiles_select scope — finding #8", () => {
  /**
   * Signs a factory-made profile in for real and returns their client.
   *
   * makeProfile() creates the auth user with TEST_USER_PASSWORD and now
   * returns the generated email, so this is a plain password grant — the
   * resulting client carries a real `authenticated` JWT whose `sub` is the
   * profile id, which is what auth.uid() reads inside the policy.
   */
  async function signedInAs(profile: { id: string; email: string }) {
    const client = anonClient();
    const { data, error } = await client.auth.signInWithPassword({
      email: profile.email,
      password: TEST_USER_PASSWORD,
    });
    if (error || data.session?.user.id !== profile.id) {
      throw new Error(
        `[signedInAs] could not sign in ${profile.id}: ${error?.message ?? "no session"}`
      );
    }
    return client;
  }

  /** Every profile id the given user can actually SELECT. */
  async function visibleProfileIds(profile: { id: string; email: string }): Promise<string[]> {
    const client = await signedInAs(profile);
    const { data, error } = await client.from("profiles").select("id");
    if (error) throw new Error(`[visibleProfileIds] select failed: ${error.message}`);
    return (data ?? []).map((row) => row.id).sort();
  }

  /** The club a factory session lands in (the column default). */
  async function clubIdOf(sessionId: string): Promise<string> {
    const { data, error } = await serviceClient()
      .from("sessions")
      .select("club_id")
      .eq("id", sessionId)
      .single();
    if (error || !data?.club_id) {
      throw new Error(`[clubIdOf] no club_id for ${sessionId}: ${error?.message ?? "null"}`);
    }
    return data.club_id;
  }

  async function addClubMember(clubId: string, playerId: string) {
    // club_members.player_id is ON DELETE CASCADE from profiles, so these rows
    // are cleaned up by truncateTracked() along with the auth users — the club
    // itself is the shared bootstrap club and must survive.
    const { error } = await serviceClient()
      .from("club_members")
      .upsert(
        { club_id: clubId, player_id: playerId, role: "member" as const, is_active: true },
        { onConflict: "club_id,player_id" }
      );
    if (error) throw new Error(`[addClubMember] ${error.message}`);
  }

  // ── The finding itself ──────────────────────────────────────

  it("a signed-in user who shares no club or session sees only their own profile", async () => {
    const alice = await makeProfile({ faker });
    await makeProfile({ faker }); // a stranger, in no shared scope
    await makeProfile({ faker }); // and another

    expect(await visibleProfileIds(alice)).toEqual([alice.id]);
  });

  it("the platform-wide enumeration this closes is gone: count(*) is 1, not the table", async () => {
    const alice = await makeProfile({ faker });
    await Promise.all([makeProfile({ faker }), makeProfile({ faker }), makeProfile({ faker })]);

    const client = await signedInAs(alice);
    const { count, error } = await client
      .from("profiles")
      .select("id", { count: "exact", head: true });

    expect(error).toBeNull();
    expect(count).toBe(1);
  });

  // ── Arm 1 — shared active club ──────────────────────────────

  it("arm 1: active club-mates can read each other, and only each other", async () => {
    const organizer = await makeProfile({ faker });
    const session = await makeSession({ faker, organizer: organizer.id });
    const clubId = await clubIdOf(session.id);

    const alice = await makeProfile({ faker });
    const bob = await makeProfile({ faker });
    const stranger = await makeProfile({ faker }); // deliberately not in the club

    await addClubMember(clubId, alice.id);
    await addClubMember(clubId, bob.id);

    const visible = await visibleProfileIds(alice);
    expect(visible).toContain(bob.id);
    expect(visible).not.toContain(stranger.id);
  });

  it("arm 1 respects is_active: a deactivated member goes dark", async () => {
    const organizer = await makeProfile({ faker });
    const session = await makeSession({ faker, organizer: organizer.id });
    const clubId = await clubIdOf(session.id);

    const alice = await makeProfile({ faker });
    const bob = await makeProfile({ faker });
    await addClubMember(clubId, alice.id);
    await addClubMember(clubId, bob.id);

    expect(await visibleProfileIds(alice)).toContain(bob.id);

    await serviceClient()
      .from("club_members")
      .update({ is_active: false })
      .eq("club_id", clubId)
      .eq("player_id", bob.id);

    expect(await visibleProfileIds(alice)).not.toContain(bob.id);
  });

  // ── Arm 2 — target queued in a session I can reach ──────────

  it("arm 2: an organizer sees a walk-in queued in their session who has no club membership", async () => {
    const organizer = await makeProfile({ faker });
    const session = await makeSession({ faker, organizer: organizer.id });
    const walkIn = await makeProfile({ faker });
    const stranger = await makeProfile({ faker });

    await makeQueueEntry({ sessionId: session.id, playerId: walkIn.id });

    const visible = await visibleProfileIds(organizer);
    expect(visible).toContain(walkIn.id);
    expect(visible).not.toContain(stranger.id);
  });

  // ── Arm 3 — target played a match in a session I can reach ──

  it("arm 3: players whose queue row is gone stay readable through their completed match", async () => {
    const organizer = await makeProfile({ faker });
    const session = await makeSession({ faker, organizer: organizer.id });
    const [p1, p2, p3, p4] = await Promise.all([
      makeProfile({ faker }),
      makeProfile({ faker }),
      makeProfile({ faker }),
      makeProfile({ faker }),
    ]);
    const stranger = await makeProfile({ faker });

    await Promise.all(
      [p1, p2, p3, p4].map((p) => makeQueueEntry({ sessionId: session.id, playerId: p.id }))
    );
    await makeCompletedMatch({
      sessionId: session.id,
      teamA: [p1.id, p2.id],
      teamB: [p3.id, p4.id],
    });

    // Delete the queue rows so arm 2 cannot fire and this test isolates arm 3:
    // if arm 3 were missing, useMatchHistory would render blank names here.
    //
    // NOTE: this state is MANUFACTURED, and an earlier version of this comment
    // claimed checkout produces it. It does not — checkout UPDATEs the row to
    // status='left' (queue.ts:166), and queue_delete_own / queue_delete_organizer
    // are DELETE *policies*, not code paths. Because arm 2 carries no status
    // filter, a checked-out player is still covered by arm 2 (measured on prod
    // 2026-08-13: of 638 (player, session) pairs holding a completed match, 0
    // lacked a queue_entries row in that same session).
    // No application or hand-run path in this repo actually produces the state
    // below: clearSessionData deletes match_players and matches BEFORE
    // queue_entries (dev.ts:465-477), so arm 3 dies first; and the hand-run
    // duplicate-merge fix reassigns match rows to the winner AND moves the
    // loser's queue row to the winner too (guarded NOT EXISTS, at :113-116 of
    // supabase/data-fixes/20260608_duplicate_name_data_fix.sql — spell the path
    // out: three migrations also start `20260608`, and 113-116 of
    // 20260608000000 is unrelated RETURN/EXCEPTION code)
    // before deleting the remainder and the loser's profile, so the winner ends
    // up holding a queue row wherever they gained match rows — that is what
    // forecloses this state there. This test manufactures the state on
    // purpose. Arm 3 is retained as fail-safe depth — it is the one arm that
    // would survive a queue row being removed on its own — and this is its only
    // coverage.
    await serviceClient().from("queue_entries").delete().eq("session_id", session.id);

    const visible = await visibleProfileIds(organizer);
    for (const p of [p1, p2, p3, p4]) {
      expect(visible).toContain(p.id);
    }
    expect(visible).not.toContain(stranger.id);
  });

  // ── Arms 4 & 5 — the people running the session ─────────────

  it("arm 4: a delegated organizer is visible to the room they are running", async () => {
    const creator = await makeProfile({ faker });
    const session = await makeSession({ faker, organizer: creator.id });
    const clubId = await clubIdOf(session.id);

    // Delegated via QR invite: a session_organizers row and nothing else — no
    // club membership, never queued, never played.
    const delegated = await makeProfile({ faker });
    const { error } = await serviceClient()
      .from("session_organizers")
      .insert({ session_id: session.id, user_id: delegated.id });
    expect(error).toBeNull();

    // A player who can reach the session because they belong to its club.
    const member = await makeProfile({ faker });
    await addClubMember(clubId, member.id);

    const stranger = await makeProfile({ faker });

    const visible = await visibleProfileIds(member);
    expect(visible).toContain(delegated.id);
    expect(visible).not.toContain(stranger.id);
  });

  it("arm 5: the session creator is visible to the club even with no organizer row", async () => {
    const creator = await makeProfile({ faker });
    const session = await makeSession({ faker, organizer: creator.id });
    const clubId = await clubIdOf(session.id);

    // Production has a session whose creator has no session_organizers row, so
    // arm 5 is not implied by arm 4. Reproduce that state exactly.
    await serviceClient()
      .from("session_organizers")
      .delete()
      .eq("session_id", session.id)
      .eq("user_id", creator.id);

    const member = await makeProfile({ faker });
    await addClubMember(clubId, member.id);

    const stranger = await makeProfile({ faker });

    const visible = await visibleProfileIds(member);
    expect(visible).toContain(creator.id);
    expect(visible).not.toContain(stranger.id);
  });

  // ── The helper must not become an anonymous oracle ──────────

  it("can_read_profile is not callable over /rest/v1/rpc as anon", async () => {
    const target = await makeProfile({ faker });

    const { error } = await anonClient().rpc("can_read_profile", { p_profile_id: target.id });

    // EXECUTE is revoked from PUBLIC/anon: PostgREST answers PGRST202 (function
    // not exposed in the schema cache) or 42501 (permission denied) depending
    // on cache state. Assert the code rather than merely "some error", so a
    // typo'd argument name or a renamed function cannot keep this green while
    // the revoke silently regresses.
    expect(error).not.toBeNull();
    expect(["PGRST202", "42501"]).toContain(error?.code);
  });

  it("a user can always read their own profile", async () => {
    const alice = await makeProfile({ faker });
    const client = await signedInAs(alice);

    const { data, error } = await client
      .from("profiles")
      .select("id, display_name")
      .eq("id", alice.id)
      .single();

    expect(error).toBeNull();
    expect(data?.id).toBe(alice.id);
  });
});

// ============================================================
// has_match_access draft firewall — tenancy audit finding #11
// ============================================================
// `matches` has carried a draft firewall for a long time; `match_players` did
// not. Its policy delegates entirely to `has_match_access(match_id)`, which
// only ever asked "can this caller see the SESSION?" — so any club member could
// read the full named roster of an UNPUBLISHED draft, and postgres_changes
// pushed those rows to them live as the organizer generated them.
//
// 20260810000001 folds the `matches_select` CASE into the helper. These tests
// sign users in FOR REAL (mockAuthAs only fools the server actions, not
// Postgres), because the `authenticated` role with a genuine JWT is the only
// way auth.uid() inside session_access_level is actually exercised.
//
// Every denial assertion is paired with a positive control on the SAME client,
// so "0 rows" can never be explained by a broken seed or a blanket denial —
// which is the exact failure mode a firewall change risks introducing.
// ============================================================

describe("has_match_access draft firewall — finding #11", () => {
  async function signedInAs(profile: { id: string; email: string }) {
    const client = anonClient();
    const { data, error } = await client.auth.signInWithPassword({
      email: profile.email,
      password: TEST_USER_PASSWORD,
    });
    if (error || data.session?.user.id !== profile.id) {
      throw new Error(
        `[signedInAs] could not sign in ${profile.id}: ${error?.message ?? "no session"}`
      );
    }
    return client;
  }

  async function clubIdOf(sessionId: string): Promise<string> {
    const { data, error } = await serviceClient()
      .from("sessions")
      .select("club_id")
      .eq("id", sessionId)
      .single();
    if (error || !data?.club_id) {
      throw new Error(`[clubIdOf] no club_id for ${sessionId}: ${error?.message ?? "null"}`);
    }
    return data.club_id;
  }

  async function addClubMember(clubId: string, playerId: string) {
    const { error } = await serviceClient()
      .from("club_members")
      .upsert(
        { club_id: clubId, player_id: playerId, role: "member" as const, is_active: true },
        { onConflict: "club_id,player_id" }
      );
    if (error) throw new Error(`[addClubMember] ${error.message}`);
  }

  /** How many match_players rows this client can SELECT for one match. */
  async function rosterSizeFor(
    client: Awaited<ReturnType<typeof signedInAs>>,
    matchId: string
  ): Promise<number> {
    const { data, error } = await client
      .from("match_players")
      .select("player_id")
      .eq("match_id", matchId);
    if (error) throw new Error(`[rosterSizeFor] select failed: ${error.message}`);
    return (data ?? []).length;
  }

  /**
   * One session, six players, and one match per visibility state.
   *
   * The four players are seeded as club members so their PROFILES are readable
   * under profiles_select — this suite must fail on the roster policy, not on a
   * profile join.
   */
  async function seedSession() {
    const organizer = await makeProfile({ faker });
    const member = await makeProfile({ faker });
    const coOrganizer = await makeProfile({ faker });
    const p1 = await makeProfile({ faker });
    const p2 = await makeProfile({ faker });
    const p3 = await makeProfile({ faker });
    const p4 = await makeProfile({ faker });

    const session = await makeSession({ faker, organizer: organizer.id });
    const clubId = await clubIdOf(session.id);
    for (const p of [member, p1, p2, p3, p4]) await addClubMember(clubId, p.id);

    // The delegated co-organizer deliberately gets NO club_members row — this is
    // the QR/passcode path, and session_access_level's session_organizers arm is
    // the only thing that can admit them.
    const { error: soError } = await serviceClient()
      .from("session_organizers")
      .insert({ session_id: session.id, user_id: coOrganizer.id });
    if (soError) throw new Error(`[seedSession] session_organizers: ${soError.message}`);

    const teamA: [string, string] = [p1.id, p2.id];
    const teamB: [string, string] = [p3.id, p4.id];

    const draft = await makeMatch({ sessionId: session.id, teamA, teamB });
    const published = await makeMatch({
      sessionId: session.id,
      teamA,
      teamB,
      status: "pending",
      isPublished: true,
    });
    const completed = await makeMatch({
      sessionId: session.id,
      teamA,
      teamB,
      status: "completed",
    });

    return { organizer, member, coOrganizer, session, draft, published, completed };
  }

  // ── The finding itself ──────────────────────────────────────

  it("a club member cannot read the roster of an unpublished draft", async () => {
    const { member, draft, published } = await seedSession();
    const client = await signedInAs(member);

    expect(await rosterSizeFor(client, draft.id)).toBe(0);
    // Control on the SAME client: the published on-deck roster still arrives, so
    // the zero above is the firewall and not a blanket denial.
    expect(await rosterSizeFor(client, published.id)).toBe(4);
  });

  it("a club member still reads published and completed rosters", async () => {
    const { member, published, completed } = await seedSession();
    const client = await signedInAs(member);

    expect(await rosterSizeFor(client, published.id)).toBe(4);
    expect(await rosterSizeFor(client, completed.id)).toBe(4);
  });

  it("the session creator reads the draft roster", async () => {
    const { organizer, draft } = await seedSession();
    const client = await signedInAs(organizer);

    expect(await rosterSizeFor(client, draft.id)).toBe(4);
  });

  it("a delegated co-organizer with no club_members row reads the draft roster", async () => {
    const { coOrganizer, draft } = await seedSession();
    const client = await signedInAs(coOrganizer);

    // The QR/passcode co-organizer is the case a naive "shared club" firewall
    // breaks: they run the session but belong to no club.
    expect(await rosterSizeFor(client, draft.id)).toBe(4);
  });

  it("publishing a draft opens its roster to the member", async () => {
    const { member, draft } = await seedSession();
    const client = await signedInAs(member);

    expect(await rosterSizeFor(client, draft.id)).toBe(0);

    const { error } = await serviceClient()
      .from("matches")
      .update({ is_published: true })
      .eq("id", draft.id);
    expect(error).toBeNull();

    expect(await rosterSizeFor(client, draft.id)).toBe(4);
  });

  it("an outsider in no shared club reads no roster at all", async () => {
    const { draft, published, completed } = await seedSession();
    const outsider = await makeProfile({ faker });
    const client = await signedInAs(outsider);

    // session_access_level is NULL for them, so the CASE falls to ELSE false on
    // every match regardless of status — the pre-existing behaviour, asserted
    // here so the new CASE cannot quietly widen it.
    expect(await rosterSizeFor(client, draft.id)).toBe(0);
    expect(await rosterSizeFor(client, published.id)).toBe(0);
    expect(await rosterSizeFor(client, completed.id)).toBe(0);
  });

  it("anon reads no roster at all", async () => {
    const { published } = await seedSession();

    const { data, error } = await anonClient()
      .from("match_players")
      .select("player_id")
      .eq("match_id", published.id);

    // match_players_select is TO authenticated, so anon was already shut out —
    // the old helper returned `NULL IS NOT NULL` = false and the new one falls
    // to ELSE false. Whether that surfaces as a permission error or as an empty
    // result depends on the table GRANT, not on this migration; assert the
    // invariant that actually matters (no roster rows) rather than pinning a
    // shape a future grant change could flip without a real regression.
    expect(data ?? []).toEqual([]);
    if (error) expect(["42501", "PGRST301"]).toContain(error.code);
  });
});
