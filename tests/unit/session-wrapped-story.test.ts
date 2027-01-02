// ============================================================
// Session Wrapped story — pure chapter selection
// ============================================================
// Chapters are chosen from the stored snapshot; an empty chapter is
// never rendered. The night and the numbers always exist (even 0 games),
// the awards / people / matches chapters exist only when there is data.
// ============================================================

import { describe, it, expect } from "vitest";
import {
  buildSessionStory,
  SESSION_STORY_CHAPTER_LABELS,
  type SessionStoryInput,
} from "@/lib/session-wrapped-story";

const BASE: SessionStoryInput = {
  games: 8,
  wins: 5,
  losses: 3,
  pointsFor: 168,
  pointsAgainst: 140,
  pointDiff: 28,
  winPct: 62.5,
  sessionRank: 3,
  earnedAwards: [],
  awardData: {},
  matchCount: 0,
};

function story(overrides: Partial<SessionStoryInput> = {}) {
  return buildSessionStory({ ...BASE, ...overrides });
}

function ids(overrides: Partial<SessionStoryInput> = {}) {
  return story(overrides).chapters.map((chapter) => chapter.id);
}

describe("buildSessionStory — chapter selection", () => {
  it("always includes The night and The numbers, with their labels", () => {
    const result = story();
    expect(result.chapters).toEqual([
      { id: "night", label: SESSION_STORY_CHAPTER_LABELS.night },
      { id: "numbers", label: SESSION_STORY_CHAPTER_LABELS.numbers },
    ]);
    expect(result.chapters.map((chapter) => chapter.label)).toEqual(["The night", "The numbers"]);
  });

  it("0 games, no awards, no matches renders only the two always-on chapters", () => {
    const result = story({
      games: 0,
      wins: 0,
      losses: 0,
      pointsFor: 0,
      pointsAgainst: 0,
      pointDiff: 0,
      winPct: 0,
      sessionRank: null,
      earnedAwards: [],
      awardData: {},
      matchCount: 0,
    });
    expect(result.chapters.map((chapter) => chapter.id)).toEqual(["night", "numbers"]);
    expect(result.hasGames).toBe(false);
    expect(result.hasAwards).toBe(false);
    expect(result.hasPeople).toBe(false);
    expect(result.hasMatches).toBe(false);
    expect(result.awards).toEqual([]);
    expect(result.partner).toBeNull();
    expect(result.nemesis).toBeNull();
  });

  it("matches chapter only when at least one match exists", () => {
    expect(ids({ matchCount: 0 })).not.toContain("matches");
    expect(ids({ matchCount: 2 })).toEqual(["night", "numbers", "matches"]);
    expect(story({ matchCount: 2 }).hasMatches).toBe(true);
  });

  it("keeps chapter order: night, numbers, awards, people, matches", () => {
    const result = story({
      earnedAwards: ["session_mvp"],
      awardData: {
        loyal_partner: { partner_name: "Ana", shared_games: 5 },
        my_nemesis: { nemesis_name: "Marco", loss_count: 3 },
      },
      matchCount: 1,
    });
    expect(result.chapters.map((chapter) => chapter.id)).toEqual([
      "night",
      "numbers",
      "awards",
      "people",
      "matches",
    ]);
  });
});

describe("buildSessionStory — awards", () => {
  it("one award includes the awards chapter", () => {
    const result = story({ earnedAwards: ["point_machine"] });
    expect(result.chapters.map((chapter) => chapter.id)).toContain("awards");
    expect(result.awards).toEqual(["point_machine"]);
    expect(result.topAwards).toEqual(["point_machine"]);
    expect(result.hasAwards).toBe(true);
  });

  it("7+ awards keeps every award and caps the first page at three, rarest first", () => {
    const earnedAwards = [
      "glass_half_full", // common
      "point_machine", // uncommon
      "dominant_night", // rare
      "session_mvp", // legendary
      "undefeated_champion", // legendary
      "solid_outing", // uncommon
      "on_fire", // rare
    ];
    const result = story({ earnedAwards });
    expect(result.awards).toHaveLength(7);
    expect(result.topAwards).toHaveLength(3);
    expect(result.topAwards).toEqual(["session_mvp", "undefeated_champion", "dominant_night"]);
    // The full list remains available, in rarity order, for "See all".
    expect(new Set(result.awards)).toEqual(new Set(earnedAwards));
    expect(result.awards.slice(0, 3)).toEqual(result.topAwards);
  });

  it("awards are stable for equal rarity (input order kept)", () => {
    const result = story({ earnedAwards: ["solid_outing", "point_machine", "hot_streak"] });
    expect(result.awards).toEqual(["solid_outing", "point_machine", "hot_streak"]);
  });
});

describe("buildSessionStory — the people", () => {
  it("includes the people chapter only when award_data has a partner or nemesis", () => {
    expect(ids({ awardData: {} })).not.toContain("people");
    expect(
      ids({ awardData: { loyal_partner: { partner_name: "Ana", shared_games: 5 } } })
    ).toContain("people");
    expect(ids({ awardData: { my_nemesis: { nemesis_name: "Marco", loss_count: 3 } } })).toContain(
      "people"
    );
  });

  it("reads partner and nemesis from loyal_partner / my_nemesis award_data", () => {
    const result = story({
      awardData: {
        loyal_partner: { partner_name: "Ana", shared_games: 5 },
        my_nemesis: { nemesis_name: "Marco", loss_count: 3 },
      },
    });
    expect(result.partner).toEqual({ name: "Ana", games: 5 });
    expect(result.nemesis).toEqual({ name: "Marco", losses: 3 });
    expect(result.hasPeople).toBe(true);
  });

  it("keeps a missing count null rather than inventing zero", () => {
    const result = story({
      awardData: {
        loyal_partner: { partner_name: "Ana" },
        my_nemesis: { nemesis_name: "Marco" },
      },
    });
    expect(result.partner).toEqual({ name: "Ana", games: null });
    expect(result.nemesis).toEqual({ name: "Marco", losses: null });
  });

  it("only the partner (or only the nemesis) still renders the people chapter", () => {
    const partnerOnly = story({
      awardData: { loyal_partner: { partner_name: "Ana", shared_games: 4 } },
    });
    expect(partnerOnly.partner?.name).toBe("Ana");
    expect(partnerOnly.nemesis).toBeNull();
    expect(partnerOnly.hasPeople).toBe(true);

    const nemesisOnly = story({
      awardData: { my_nemesis: { nemesis_name: "Marco", loss_count: 2 } },
    });
    expect(nemesisOnly.partner).toBeNull();
    expect(nemesisOnly.nemesis?.name).toBe("Marco");
    expect(nemesisOnly.hasPeople).toBe(true);
  });

  it("finds the names in another award entry if the usual slug moved", () => {
    const result = story({
      awardData: {
        some_future_award: { partner_name: "Zed", shared_games: "2" },
        another_future_award: { nemesis_name: "Kai", loss_count: "1" },
      },
    });
    expect(result.partner).toEqual({ name: "Zed", games: 2 });
    expect(result.nemesis).toEqual({ name: "Kai", losses: 1 });
  });

  it("ignores blank names and non-string data", () => {
    const result = story({
      awardData: {
        loyal_partner: { partner_name: "  ", shared_games: 4 },
        my_nemesis: { nemesis_name: null, loss_count: 2 },
      },
    });
    expect(result.partner).toBeNull();
    expect(result.nemesis).toBeNull();
    expect(result.hasPeople).toBe(false);
  });
});
