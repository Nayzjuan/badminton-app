// ============================================================
// Matchup story — priority table and copy
// ============================================================
// The builder is pure: it receives the viewer's own oriented record
// (wins = the viewer's team won) and picks the strongest true fact.
// Every priority row, the tie rules, the name collision case and the
// empty-history line are pinned here.
// ============================================================

import { describe, it, expect } from "vitest";
import { buildMatchupStory, type MatchupExact, type MatchupStoryPerson } from "@/lib/matchup-story";

const EMPTY_EXACT: MatchupExact = { games: 0, wins: 0, lastResult: null };

function opponent(
  id: string,
  displayName: string,
  games: number,
  wins: number,
  lastPlayedAt: string | null = null
): MatchupStoryPerson {
  return {
    playerId: id,
    displayName,
    role: "opponent",
    games,
    wins,
    lastResult: games === 0 ? null : wins > 0 ? "win" : "loss",
    lastPlayedAt,
  };
}

function partner(
  id: string,
  displayName: string,
  games: number,
  wins: number,
  lastPlayedAt: string | null = null
): MatchupStoryPerson {
  return { ...opponent(id, displayName, games, wins, lastPlayedAt), role: "partner" };
}

function story(exact: Partial<MatchupExact>, people: MatchupStoryPerson[]) {
  return buildMatchupStory({ exact: { ...EMPTY_EXACT, ...exact }, people });
}

describe("buildMatchupStory — priority table", () => {
  it("priority 1: exact pairing with a lead", () => {
    const result = story({ games: 3, wins: 2, lastResult: "win" }, [
      partner("p2", "Ana", 8, 5, "2027-01-01T10:00:00Z"),
      opponent("o1", "Marco", 6, 4, "2027-01-01T10:00:00Z"),
      opponent("o2", "Lee", 5, 2, "2027-01-01T10:00:00Z"),
    ]);
    expect(result?.primary).toBe("Same four as before. You lead 2–1.");
    // One supporting line, the next strongest fact (opponent 3+ outranks partner 3+).
    expect(result?.supporting).toBe("You're 4–2 against Marco.");
  });

  it("priority 1: exact pairing when trailing and when level", () => {
    const people = [
      partner("p2", "Ana", 0, 0),
      opponent("o1", "Marco", 0, 0),
      opponent("o2", "Lee", 0, 0),
    ];
    expect(story({ games: 3, wins: 1, lastResult: "loss" }, people)?.primary).toBe(
      "Same four as before. You trail 1–2."
    );
    expect(story({ games: 2, wins: 1, lastResult: "win" }, people)?.primary).toBe(
      "Same four as before. You're level 1–1."
    );
  });

  it("priority 2: an opponent with 3+ games, before a long-serving partner", () => {
    const result = story({}, [
      partner("p2", "Ana", 9, 8, "2027-01-01T10:00:00Z"),
      opponent("o1", "Marco", 6, 4, "2027-01-01T10:00:00Z"),
      opponent("o2", "Lee", 1, 0, "2027-01-01T10:00:00Z"),
    ]);
    expect(result?.primary).toBe("You're 4–2 against Marco.");
    expect(result?.supporting).toBe("You and Ana: 8 wins in 9.");
  });

  it("priority 2: several qualifying opponents pick most games, then most recent", () => {
    const result = story({}, [
      partner("p2", "Ana", 0, 0),
      opponent("o1", "Marco", 4, 3, "2026-12-01T10:00:00Z"),
      opponent("o2", "Lee", 4, 1, "2027-01-01T10:00:00Z"),
    ]);
    // Same games; Lee was played most recently.
    expect(result?.primary).toBe("You're 1–3 against Lee.");
    expect(result?.supporting).toBe("You're 3–1 against Marco.");
  });

  it("priority 2: more games beats recency; ties fall to name then id", () => {
    const moreGames = story({}, [
      partner("p2", "Ana", 0, 0),
      opponent("o2", "Lee", 5, 2, "2027-01-01T10:00:00Z"),
      opponent("o1", "Marco", 4, 3, "2027-01-02T10:00:00Z"),
    ]);
    expect(moreGames?.primary).toBe("You're 2–3 against Lee.");

    const tied = story({}, [
      partner("p2", "Ana", 0, 0),
      opponent("a-id", "Zoe", 4, 2, "2027-01-01T10:00:00Z"),
      opponent("b-id", "Marco", 4, 1, "2027-01-01T10:00:00Z"),
    ]);
    expect(tied?.primary).toBe("You're 1–3 against Marco.");
    expect(tied?.supporting).toBe("You're 2–2 against Zoe.");
  });

  it("priority 3: partner with 3+ games when no opponent has 3+", () => {
    const result = story({}, [
      partner("p2", "Ana", 8, 5, "2027-01-01T10:00:00Z"),
      opponent("o1", "Marco", 2, 1, "2027-01-01T10:00:00Z"),
      opponent("o2", "Lee", 1, 0, "2027-01-01T10:00:00Z"),
    ]);
    expect(result?.primary).toBe("You and Ana: 5 wins in 8.");
    expect(result?.supporting).toBe("Met Marco twice. You split.");
  });

  it("priority 3: one win reads 'win', not 'wins'", () => {
    const result = story({}, [
      partner("p2", "Ana", 4, 1),
      opponent("o1", "Marco", 0, 0),
      opponent("o2", "Lee", 0, 0),
    ]);
    expect(result?.primary).toBe("You and Ana: 1 win in 4.");
  });

  it("priority 4: 1–2 games with either, one game won and lost", () => {
    const won = story({}, [
      partner("p2", "Ana", 0, 0),
      opponent("o1", "Marco", 1, 1),
      opponent("o2", "Lee", 0, 0),
    ]);
    expect(won?.primary).toBe("Met Marco once. You won.");
    expect(won?.supporting).toBeNull();

    const lost = story({}, [
      partner("p2", "Ana", 0, 0),
      opponent("o1", "Marco", 1, 0),
      opponent("o2", "Lee", 0, 0),
    ]);
    expect(lost?.primary).toBe("Met Marco once. You lost.");
  });

  it("priority 4: two games won, split and lost", () => {
    const withMarcos = (wins: number) =>
      story({}, [
        partner("p2", "Ana", 0, 0),
        opponent("o1", "Marco", 2, wins),
        opponent("o2", "Lee", 0, 0),
      ])?.primary;

    expect(withMarcos(2)).toBe("Met Marco twice. You won both.");
    expect(withMarcos(1)).toBe("Met Marco twice. You split.");
    expect(withMarcos(0)).toBe("Met Marco twice. You lost both.");
  });

  it("priority 4: applies to the partner too", () => {
    const result = story({}, [
      partner("p2", "Ana", 2, 2),
      opponent("o1", "Marco", 0, 0),
      opponent("o2", "Lee", 0, 0),
    ]);
    expect(result?.primary).toBe("Met Ana twice. You won both.");
  });

  it("priority 5: history read and empty says first time", () => {
    const result = story({}, [
      partner("p2", "Ana", 0, 0),
      opponent("o1", "Marco", 0, 0),
      opponent("o2", "Lee", 0, 0),
    ]);
    expect(result).toEqual({
      primary: "First time on court with these three.",
      supporting: null,
    });
  });

  it("keeps two people with the same name separate", () => {
    const result = story({}, [
      partner("p2", "Ana", 0, 0),
      opponent("id-one", "Marco", 4, 3, "2027-01-02T10:00:00Z"),
      opponent("id-two", "Marco", 3, 0, "2027-01-01T10:00:00Z"),
    ]);
    // Both records exist; the best one leads and the other is the supporting line.
    expect(result?.primary).toBe("You're 3–1 against Marco.");
    expect(result?.supporting).toBe("You're 0–3 against Marco.");
  });

  it("returns null when the roster is not a full 2v2 (not three others)", () => {
    expect(story({}, [partner("p2", "Ana", 0, 0), opponent("o1", "Marco", 0, 0)])).toBeNull();
    expect(
      story({ games: 2, wins: 2 }, [
        partner("p2", "Ana", 0, 0),
        opponent("o1", "Marco", 0, 0),
        opponent("o2", "Lee", 0, 0),
        opponent("o3", "Kai", 0, 0),
      ])
    ).toBeNull();
  });

  it("never returns more than one supporting line", () => {
    const result = story({ games: 3, wins: 2 }, [
      partner("p2", "Ana", 8, 5),
      opponent("o1", "Marco", 6, 4),
      opponent("o2", "Lee", 6, 3),
    ]);
    expect(result?.supporting).toBeTypeOf("string");
    expect(Object.keys(result ?? {}).sort()).toEqual(["primary", "supporting"]);
  });

  it("orients every record to the viewer's team, even when they are Team B", () => {
    // The RPC has already flipped wins to the viewer's side. A viewer on
    // Team B who won 2 of 3 must read the same story as a Team A viewer.
    const result = story({ games: 3, wins: 2 }, [
      partner("p2", "Ana", 0, 0),
      opponent("o1", "Marco", 3, 2),
      opponent("o2", "Lee", 0, 0),
    ]);
    expect(result?.primary).toBe("Same four as before. You lead 2–1.");
    expect(result?.supporting).toBe("You're 2–1 against Marco.");
  });
});
