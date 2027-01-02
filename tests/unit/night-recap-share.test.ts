// ============================================================
// Night Recap share copy — pure title / text / filename helpers
// ============================================================

import { describe, it, expect } from "vitest";
import {
  nightRecapFilename,
  nightRecapShareText,
  nightRecapShareTitle,
} from "@/components/recap/night-recap-share";
import { buildNightRecap, type NightRecapData } from "@/lib/night-recap";

const DATA: NightRecapData = {
  sessionId: "session-1",
  sessionName: "Friday Night",
  clubSlug: "chillax",
  clubName: "Chillax",
  sessionDate: "2027-01-02T12:00:00Z",
  endedAt: "2027-01-02T15:00:00Z",
  recap: buildNightRecap({ statsRows: [], matches: [] }),
};

describe("Night Recap share copy", () => {
  it("uses the club and night in the title and a safe ASCII filename", () => {
    expect(nightRecapShareTitle(DATA)).toBe("Chillax — Night Recap");
    expect(nightRecapFilename(DATA)).toBe("chillax-friday-night-recap.png");
  });

  it("pluralizes the share summary and can append the canonical URL", () => {
    expect(nightRecapShareText(DATA, "https://example.test/c/chillax/recap/session-1")).toBe(
      "Last night at Chillax: 0 players, 0 matches, 0 points. 🏸\nhttps://example.test/c/chillax/recap/session-1"
    );
    const one = {
      ...DATA,
      recap: { ...DATA.recap, playerCount: 1, matchCount: 1, totalPoints: 21 },
    };
    expect(nightRecapShareText(one)).toBe(
      "Last night at Chillax: 1 player, 1 match, 21 points. 🏸"
    );
  });

  it("falls back to an ASCII filename when the session name is not Latin", () => {
    const cjk = { ...DATA, sessionName: "星期五夜" };
    expect(nightRecapFilename(cjk)).toBe("chillax-player-recap.png");
  });
});
