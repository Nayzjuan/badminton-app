// ============================================================
// Annual leaderboard RPCs — local database behavior
// ============================================================
// Exercises the actual service-only SQL functions. The pure scoring and rank
// tests live in tests/unit/annual-leaderboard.test.ts.
//
// Isolation: Layer B — truncateTracked() in afterEach.

import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { Faker, en } from "@faker-js/faker";
import { makeCompletedMatch, makeProfile, makeSession } from "./factories";
import { serviceClient, truncateTracked } from "./helpers/truncate";
import { queryCommitted } from "./helpers/withTx";

const faker = new Faker({ locale: [en] });

afterEach(async () => {
  await truncateTracked();
});

beforeAll(() => {
  faker.seed(20261231);
});

describe("annual leaderboard RPCs", () => {
  it("uses Manila calendar-year boundaries and includes one-game players", async () => {
    const organizer = await makeProfile({ faker });
    const session = await makeSession({ faker, organizer: organizer.id });
    const players = await Promise.all(Array.from({ length: 4 }, () => makeProfile({ faker })));
    const client = serviceClient();
    const { data: sessionRow } = await client
      .from("sessions")
      .select("club_id")
      .eq("id", session.id)
      .single();
    const clubId = sessionRow!.club_id;

    const seedAt = async (completedAt: string) => {
      const match = await makeCompletedMatch({
        sessionId: session.id,
        teamA: [players[0].id, players[1].id],
        teamB: [players[2].id, players[3].id],
        scoreA: 21,
        scoreB: 15,
      });
      const { error } = await client
        .from("matches")
        .update({ completed_at: completedAt })
        .eq("id", match.id);
      expect(error).toBeNull();
    };

    // 23:59:59.999 Manila on Dec 31 2025 (15:59:59.999Z) is still 2025.
    await seedAt("2025-12-31T15:59:59.999Z");
    // 00:00 Manila on Jan 1 2026 (16:00Z on Dec 31) is the first instant of 2026.
    await seedAt("2025-12-31T16:00:00.000Z");
    // 23:59:59.999 Manila on Dec 31 2026 (15:59:59.999Z) is still 2026.
    await seedAt("2026-12-31T15:59:59.999Z");
    // 00:00 Manila on Jan 1 2027 (16:00Z on Dec 31) is 2027.
    await seedAt("2026-12-31T16:00:00.000Z");

    const year2025 = await client.rpc("get_year_leaderboard", {
      p_year: 2025,
      p_club_ids: [clubId],
    });
    const year2026 = await client.rpc("get_year_leaderboard", {
      p_year: 2026,
      p_club_ids: [clubId],
    });
    const year2027 = await client.rpc("get_year_leaderboard", {
      p_year: 2027,
      p_club_ids: [clubId],
    });

    expect(year2025.error).toBeNull();
    expect(year2026.error).toBeNull();
    expect(year2027.error).toBeNull();
    expect(year2025.data).toHaveLength(4);
    expect(year2026.data).toHaveLength(4);
    expect(year2027.data).toHaveLength(4);

    for (const row of year2025.data ?? []) {
      expect(row.games_played).toBe(1);
    }
    for (const row of year2026.data ?? []) {
      expect(row.games_played).toBe(2);
      expect(row.losses).toBe(row.wins === 2 ? 0 : 2);
    }
    expect((year2026.data ?? []).filter((row) => row.wins === 0)).toHaveLength(2);
    for (const row of year2027.data ?? []) {
      expect(row.games_played).toBe(1);
    }

    const years = await client.rpc("get_leaderboard_years", { p_club_ids: [clubId] });
    expect(years.error).toBeNull();
    expect((years.data ?? []).map((row) => row.year)).toEqual([2027, 2026, 2025]);
  });

  it("excludes hidden sessions and combines a player's totals across scoped clubs", async () => {
    const organizer = await makeProfile({ faker });
    const sessionA = await makeSession({ faker, organizer: organizer.id });
    const sessionB = await makeSession({ faker, organizer: organizer.id });
    const hiddenSession = await makeSession({ faker, organizer: organizer.id });
    const players = await Promise.all(Array.from({ length: 4 }, () => makeProfile({ faker })));
    const hiddenPlayers = await Promise.all(
      Array.from({ length: 4 }, () => makeProfile({ faker }))
    );
    const client = serviceClient();

    const { data: sessionARow } = await client
      .from("sessions")
      .select("club_id")
      .eq("id", sessionA.id)
      .single();
    const clubA = sessionARow!.club_id;
    const { data: clubB, error: clubError } = await client
      .from("clubs")
      .insert({
        name: "Annual Integration Club B",
        slug: `annual-integration-${Date.now()}`,
        created_by: organizer.id,
      })
      .select("id")
      .single();
    expect(clubError).toBeNull();
    await queryCommitted("update public.sessions set club_id = $1 where id = $2", [
      clubB!.id,
      sessionB.id,
    ]);

    const seedMatch = async (sessionId: string, roster: typeof players, at: string) => {
      const match = await makeCompletedMatch({
        sessionId,
        teamA: [roster[0].id, roster[1].id],
        teamB: [roster[2].id, roster[3].id],
      });
      const { error } = await client
        .from("matches")
        .update({ completed_at: at })
        .eq("id", match.id);
      expect(error).toBeNull();
    };

    await seedMatch(sessionA.id, players, "2026-06-01T00:00:00.000Z");
    await seedMatch(sessionB.id, players, "2026-07-01T00:00:00.000Z");
    await seedMatch(hiddenSession.id, hiddenPlayers, "2026-08-01T00:00:00.000Z");
    await queryCommitted("update public.sessions set is_hidden = true where id = $1", [
      hiddenSession.id,
    ]);

    const visible = await client.rpc("get_year_leaderboard", {
      p_year: 2026,
      p_club_ids: [clubA, clubB!.id],
    });
    expect(visible.error).toBeNull();
    expect(visible.data).toHaveLength(4);
    for (const row of visible.data ?? []) {
      expect(row.games_played).toBe(2);
    }

    const clubOnly = await client.rpc("get_year_leaderboard", {
      p_year: 2026,
      p_club_ids: [clubA],
    });
    expect(clubOnly.error).toBeNull();
    expect(clubOnly.data).toHaveLength(4);
    expect((clubOnly.data ?? [])[0].games_played).toBe(1);
  });
});
