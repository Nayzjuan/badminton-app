// ============================================================
// Session Wrapped share card — pure model
// ============================================================
// Covers the values the PNG prints: W–L record, games, win %, rank,
// point difference, date in Manila, and at most three awards rarest
// first. Names are never truncated here (the canvas fitter handles
// long, emoji and CJK names with grapheme-safe fitting).
// ============================================================

import { describe, it, expect } from "vitest";
import {
  buildSessionShareCardModel,
  formatSessionShareDate,
  type SessionShareCardInput,
} from "@/lib/session-wrapped-share-card";

const BASE: SessionShareCardInput = {
  playerName: "Miggy",
  sessionName: "Friday Night",
  sessionDate: "2027-01-02T12:00:00Z",
  clubName: "Chillax",
  games: 8,
  wins: 5,
  losses: 3,
  pointDiff: 28,
  winPct: 62.5,
  sessionRank: 3,
  earnedAwards: [],
  awardData: {},
};

function model(overrides: Partial<SessionShareCardInput> = {}) {
  return buildSessionShareCardModel({ ...BASE, ...overrides });
}

describe("buildSessionShareCardModel — the numbers", () => {
  it("formats the record, games, win %, rank and point difference", () => {
    const card = model();
    expect(card.record).toBe("5–3");
    expect(card.games).toBe(8);
    expect(card.wins).toBe(5);
    expect(card.losses).toBe(3);
    expect(card.winPct).toBe("63%");
    expect(card.rank).toBe("#3");
    expect(card.pointDiff).toBe("+28");
    expect(card.hasGames).toBe(true);
    expect(card.dateLabel).toBe("2 Jan 2027");
    expect(card.clubName).toBe("Chillax");
    expect(card.sessionName).toBe("Friday Night");
  });

  it("a zero-game player gets zeroes and no image-eligible record", () => {
    const card = model({
      games: 0,
      wins: 0,
      losses: 0,
      winPct: 0,
      sessionRank: null,
      pointDiff: 0,
    });
    expect(card.hasGames).toBe(false);
    expect(card.record).toBe("0–0");
    expect(card.games).toBe(0);
    expect(card.winPct).toBe("—");
    expect(card.rank).toBe("—");
    expect(card.pointDiff).toBe("0");
    expect(card.awards).toEqual([]);
  });

  it("handles a negative point difference and an unranked player", () => {
    const card = model({ pointDiff: -7, sessionRank: null });
    expect(card.pointDiff).toBe("-7");
    expect(card.rank).toBe("—");
  });

  it("rounds win % to a whole number", () => {
    expect(model({ winPct: 62.4 }).winPct).toBe("62%");
    expect(model({ winPct: 100 }).winPct).toBe("100%");
    expect(model({ winPct: 0 }).winPct).toBe("0%");
  });

  it("keeps the card usable with missing names", () => {
    const card = model({ playerName: "  ", sessionName: " ", clubName: null });
    expect(card.playerName).toBe("Player");
    expect(card.sessionName).toBe("Badminton night");
    expect(card.clubName).toBe("");
  });
});

describe("buildSessionShareCardModel — awards", () => {
  it("includes one award with its rendered detail", () => {
    const card = model({
      earnedAwards: ["point_machine"],
      awardData: { point_machine: { total_points: 120 } },
    });
    expect(card.awards).toEqual([
      {
        slug: "point_machine",
        title: "Point Machine",
        detail: "120 points scored tonight. The scoreboard was basically your highlight reel.",
      },
    ]);
  });

  it("takes at most three awards, rarest first", () => {
    const card = model({
      earnedAwards: [
        "glass_half_full", // common
        "point_machine", // uncommon
        "dominant_night", // rare
        "session_mvp", // legendary
        "undefeated_champion", // legendary
        "solid_outing", // uncommon
        "battle_tested", // uncommon
      ],
      awardData: {},
    });
    expect(card.awards).toHaveLength(3);
    expect(card.awards.map((award) => award.title)).toEqual([
      "Session MVP",
      "Undefeated Champion",
      "Dominant Night",
    ]);
  });

  it("handles a player with no awards", () => {
    expect(model({ earnedAwards: [], awardData: {} }).awards).toEqual([]);
  });

  it("keeps an unknown future slug readable rather than dropping it", () => {
    const card = model({ earnedAwards: ["future_legend_award"], awardData: {} });
    expect(card.awards).toHaveLength(1);
    expect(card.awards[0]).toEqual({
      slug: "future_legend_award",
      title: "Future Legend Award",
      detail: "",
    });
  });
});

describe("Session share date — Asia/Manila", () => {
  it("prints the local Manila date, not the UTC date", () => {
    // 16:30Z on 1 Jan is 00:30 on 2 Jan in Manila.
    expect(formatSessionShareDate("2027-01-01T16:30:00Z")).toBe("2 Jan 2027");
    expect(formatSessionShareDate("2027-01-02T12:00:00Z")).toBe("2 Jan 2027");
    expect(formatSessionShareDate("2027-12-31T15:59:59Z")).toBe("31 Dec 2027");
  });

  it("is empty for null or an invalid date", () => {
    expect(formatSessionShareDate(null)).toBe("");
    expect(formatSessionShareDate("not-a-date")).toBe("");
  });
});

describe("buildSessionShareCardModel — long, emoji and CJK names", () => {
  it("preserves the exact names for the canvas fitter", () => {
    const playerName = "👨‍👩‍👧‍👦 王小明 Maximilian Alexander Ross";
    const sessionName = "🏸 星期五夜 Badminton Club Session";
    const clubName = "Chillax 羽毛球俱乐部 🏸";
    const card = model({ playerName, sessionName, clubName });
    expect(card.playerName).toBe(playerName);
    expect(card.sessionName).toBe(sessionName);
    expect(card.clubName).toBe(clubName);
  });
});
