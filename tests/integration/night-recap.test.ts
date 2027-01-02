// ============================================================
// Night Recap loader — real DB (closed/hidden/wrong club/empty)
// ============================================================
// The public route has no auth gate; the privacy boundary is the
// session↔club pair plus the session being closed. Only names are
// read from profiles; milestones come from stored award_data.
// ============================================================

import { describe, it, expect, afterEach } from "vitest";
import { Faker, en } from "@faker-js/faker";
import { makeProfile, makeSession, makeCompletedMatch } from "./factories";
import { serviceClient, truncateTracked } from "./helpers/truncate";
import { queryCommitted } from "./helpers/withTx";
import { loadNightRecap } from "@/lib/night-recap-data";

const faker = new Faker({ locale: [en] });
faker.seed(55001);

const DEFAULT_CLUB_ID = "00000000-0000-0000-0000-000000000001";
const ZERO_UUID = "00000000-0000-0000-0000-000000000000";

afterEach(async () => {
  await truncateTracked();
});

async function defaultClubSlug(): Promise<string> {
  const { data, error } = await serviceClient()
    .from("clubs")
    .select("slug")
    .eq("id", DEFAULT_CLUB_ID)
    .single();
  if (error || !data) throw new Error(error?.message ?? "default club missing");
  return data.slug;
}

async function closeSession(sessionId: string): Promise<void> {
  await queryCommitted(
    "update public.sessions set is_active = false, ended_at = now() where id = $1",
    [sessionId]
  );
}

async function seedClosedNight() {
  const organizer = await makeProfile({ faker });
  const [p1, p2, p3, p4] = await Promise.all([
    makeProfile({ faker, displayName: "Ana" }),
    makeProfile({ faker, displayName: "Ben" }),
    makeProfile({ faker, displayName: "Cid" }),
    makeProfile({ faker, displayName: "Dee" }),
  ]);
  const session = await makeSession({ faker, organizer: organizer.id });
  await makeCompletedMatch({
    sessionId: session.id,
    teamA: [p1.id, p2.id],
    teamB: [p3.id, p4.id],
    scoreA: 21,
    scoreB: 15,
  });

  const { error: statsErr } = await serviceClient()
    .from("session_wrapped_stats")
    .insert([
      {
        session_id: session.id,
        player_id: p1.id,
        games_played: 2,
        wins: 2,
        losses: 0,
        points_for: 42,
        points_against: 30,
        win_pct: 100,
        win_streak: 2,
        session_rank: 1,
        earned_awards: ["session_mvp"],
        award_data: { first_to_100: { alltime_games: 120 } },
      },
      {
        session_id: session.id,
        player_id: p2.id,
        games_played: 2,
        wins: 2,
        losses: 0,
        points_for: 42,
        points_against: 30,
        win_pct: 100,
        win_streak: 2,
        session_rank: 2,
        earned_awards: [],
        award_data: {},
      },
      {
        session_id: session.id,
        player_id: p3.id,
        games_played: 2,
        wins: 0,
        losses: 2,
        points_for: 30,
        points_against: 42,
        win_pct: 0,
        win_streak: 0,
        session_rank: 3,
        earned_awards: [],
        award_data: {},
      },
      {
        session_id: session.id,
        player_id: p4.id,
        games_played: 2,
        wins: 0,
        losses: 2,
        points_for: 30,
        points_against: 42,
        win_pct: 0,
        win_streak: 0,
        session_rank: 4,
        earned_awards: ["dominant_night"],
        award_data: {},
      },
    ]);
  if (statsErr) throw new Error(statsErr.message);

  await closeSession(session.id);
  return { organizer, p1, p2, p3, p4, session };
}

describe("loadNightRecap against the real database", () => {
  it("loads a closed session (logged out) with names, totals, widest win and award_data milestone", async () => {
    const clubSlug = await defaultClubSlug();
    const { session, p1, p2, p3, p4 } = await seedClosedNight();

    const data = await loadNightRecap(session.id, clubSlug);
    expect(data).not.toBeNull();
    expect(data!.sessionId).toBe(session.id);
    expect(data!.sessionName).toBe(session.name);
    expect(data!.clubSlug).toBe(clubSlug);
    expect(data!.recap.playerCount).toBe(4);
    expect(data!.recap.matchCount).toBe(1);
    expect(data!.recap.totalPoints).toBe(36);
    expect(data!.recap.widestWin).toMatchObject({
      margin: 6,
      winnerScore: 21,
      loserScore: 15,
      winnerNames: ["Ana", "Ben"],
      loserNames: ["Cid", "Dee"],
    });
    expect(new Set(data!.recap.players.map((player) => player.playerId))).toEqual(
      new Set([p1.id, p2.id, p3.id, p4.id])
    );
    expect(data!.recap.milestones).toEqual([
      {
        slug: "first_to_100",
        title: "First to 100",
        playerId: p1.id,
        playerName: "Ana",
        alltimeGames: 120,
      },
    ]);
    expect(data!.recap.rareAwards.some((award) => award.slug === "session_mvp")).toBe(true);
  });

  it("refuses an open session and a session under a different club", async () => {
    const clubSlug = await defaultClubSlug();
    const { session } = await seedClosedNight();

    await queryCommitted("update public.sessions set is_active = true where id = $1", [session.id]);
    expect(await loadNightRecap(session.id, clubSlug)).toBeNull();

    await closeSession(session.id);
    const other = await serviceClient()
      .from("clubs")
      .insert({
        name: "Other Club",
        slug: `other-${faker.string.numeric(8)}`,
        created_by: ZERO_UUID,
      })
      .select("slug")
      .single();
    if (other.error || !other.data) throw new Error(other.error?.message ?? "club insert failed");
    expect(await loadNightRecap(session.id, other.data.slug)).toBeNull();
  });

  it("still opens a hidden closed session by link", async () => {
    const clubSlug = await defaultClubSlug();
    const { session } = await seedClosedNight();
    await queryCommitted("update public.sessions set is_hidden = true where id = $1", [session.id]);
    const data = await loadNightRecap(session.id, clubSlug);
    expect(data).not.toBeNull();
    expect(data!.recap.matchCount).toBe(1);
  });

  it("returns an empty recap (not null) for a closed night with no matches and no stored rows", async () => {
    const clubSlug = await defaultClubSlug();
    const organizer = await makeProfile({ faker });
    const session = await makeSession({ faker, organizer: organizer.id });
    await closeSession(session.id);

    const data = await loadNightRecap(session.id, clubSlug);
    expect(data).not.toBeNull();
    expect(data!.recap.isEmpty).toBe(true);
    expect(data!.recap.playerCount).toBe(0);
  });
});
