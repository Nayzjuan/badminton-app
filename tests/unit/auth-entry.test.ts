import { describe, expect, it } from "vitest";
import {
  clubSlugFromPath,
  isAuthJoinPath,
  isYearWrappedRefreshPath,
  loginStartPath,
  safeYearWrappedNext,
  sessionIdFromPlayPath,
  yearWrappedLaunchPath,
} from "@/lib/auth-entry";

const SID = "00000000-0000-4000-8000-000000000001";

describe("auth entry helpers", () => {
  it("wraps every post-login destination through /start", () => {
    expect(loginStartPath(`/j/${SID}`)).toBe(`/start?next=${encodeURIComponent(`/j/${SID}`)}`);
    expect(loginStartPath(`/play/${SID}`)).toBe(
      `/start?next=${encodeURIComponent(`/play/${SID}`)}`
    );
    expect(loginStartPath("/play")).toBe("/start?next=%2Fplay");
    expect(loginStartPath("/clubs")).toBe("/start?next=%2Fclubs");
  });

  it("drops an unsafe login destination onto /play before wrapping", () => {
    expect(loginStartPath("https://evil.example/x")).toBe("/start?next=%2Fplay");
    expect(loginStartPath("//evil.example/x")).toBe("/start?next=%2Fplay");
    expect(loginStartPath("javascript:alert(1)")).toBe("/start?next=%2Fplay");
  });

  it("recognizes unfinished join, invite, token, and rename paths", () => {
    expect(isAuthJoinPath(`/j/${SID}`)).toBe(true);
    expect(isAuthJoinPath(`/play/join/${SID}`)).toBe(true);
    expect(isAuthJoinPath("/c/chillax/join")).toBe(true);
    expect(isAuthJoinPath(`/c/chillax/join/${SID}`)).toBe(true);
    expect(isAuthJoinPath("/clubs/join?invite=abcdef")).toBe(true);
    expect(isAuthJoinPath("/o/token-123")).toBe(true);
    expect(isAuthJoinPath("/rename?next=%2Fplay")).toBe(true);
  });

  it("does not classify normal member and Wrapped destinations as unfinished joins", () => {
    expect(isAuthJoinPath("/play")).toBe(false);
    expect(isAuthJoinPath(`/c/chillax/play/${SID}`)).toBe(false);
    expect(isAuthJoinPath("/c/chillax")).toBe(false);
    expect(isAuthJoinPath("/c/chillax/wrapped/year/2026")).toBe(false);
    expect(isAuthJoinPath("/c/chillax/joinery")).toBe(false);
  });

  it("classifies member pages as refresh-gate candidates but not entries, joins, auth, TV, login or Wrapped", () => {
    expect(isYearWrappedRefreshPath(`/c/chillax/play/${SID}?joined=1`)).toBe(true);
    expect(isYearWrappedRefreshPath("/play")).toBe(true);
    expect(isYearWrappedRefreshPath(`/play/${SID}`)).toBe(true);
    expect(isYearWrappedRefreshPath("/organizer")).toBe(true);
    expect(isYearWrappedRefreshPath("/clubs")).toBe(true);
    expect(isYearWrappedRefreshPath("/start")).toBe(false);
    expect(isYearWrappedRefreshPath("/start?next=%2Fplay")).toBe(false);
    expect(isYearWrappedRefreshPath(`/j/${SID}`)).toBe(false);
    expect(isYearWrappedRefreshPath("/c/chillax/join")).toBe(false);
    expect(isYearWrappedRefreshPath("/play/join")).toBe(false);
    expect(isYearWrappedRefreshPath("/o/token-1")).toBe(false);
    expect(isYearWrappedRefreshPath("/rename?next=%2Fplay")).toBe(false);
    expect(isYearWrappedRefreshPath("/auth/callback")).toBe(false);
    expect(isYearWrappedRefreshPath("/wrapped/year/2026")).toBe(false);
    expect(isYearWrappedRefreshPath("/c/chillax/wrapped/year/2026")).toBe(false);
    expect(isYearWrappedRefreshPath("/c/chillax/wrapped/session-1/player-1")).toBe(false);
    expect(isYearWrappedRefreshPath("/c/chillax/recap/session-1")).toBe(false);
    expect(isYearWrappedRefreshPath("/c/chillax/recap")).toBe(false);
    expect(isYearWrappedRefreshPath("/c/chillax/recap-notes")).toBe(true);
    expect(isYearWrappedRefreshPath("/offline")).toBe(false);
    expect(isYearWrappedRefreshPath("/")).toBe(false);
    expect(isYearWrappedRefreshPath("/?next=%2Fplay")).toBe(false);
    expect(isYearWrappedRefreshPath("/tv")).toBe(false);
    expect(isYearWrappedRefreshPath(`/tv/${SID}`)).toBe(false);
    expect(isYearWrappedRefreshPath("/c/chillax/tv")).toBe(false);
    expect(isYearWrappedRefreshPath(`/c/chillax/tv/${SID}`)).toBe(false);
    expect(isYearWrappedRefreshPath("/sandbox")).toBe(false);
    expect(isYearWrappedRefreshPath("/sandbox/player-alert")).toBe(false);
    expect(isYearWrappedRefreshPath("/vip-preview")).toBe(false);
    expect(isYearWrappedRefreshPath("/clubs/new")).toBe(false);
  });

  it("preserves safe next paths and query strings for the launch screen", () => {
    const next = `/c/chillax/play/${SID}?joined=1`;
    expect(safeYearWrappedNext(next)).toBe(next);
    expect(safeYearWrappedNext("/play/leaderboard?x=1")).toBe("/play/leaderboard?x=1");
  });

  it("refuses redirect loops and off-origin next paths", () => {
    expect(safeYearWrappedNext("/start?next=%2Fplay")).toBe("/play");
    expect(safeYearWrappedNext("/start")).toBe("/play");
    expect(safeYearWrappedNext("/rename?next=%2Fplay")).toBe("/play");
    expect(safeYearWrappedNext("/wrapped/year/2026")).toBe("/play");
    expect(safeYearWrappedNext("/c/chillax/wrapped/year/2026?launch=1")).toBe("/play");
    expect(safeYearWrappedNext("/c/chillax/wrapped/year/2026/player-1")).toBe(
      "/c/chillax/wrapped/year/2026/player-1"
    );
    expect(safeYearWrappedNext("/wrapped/year/2026/player-1")).toBe("/wrapped/year/2026/player-1");
    expect(safeYearWrappedNext("https://evil.example/c/chillax")).toBe("/play");
    expect(safeYearWrappedNext("//evil.example/c/chillax")).toBe("/play");
    expect(safeYearWrappedNext(null, "/c/chillax")).toBe("/c/chillax");
  });

  it("builds the launch URL with a validated next target", () => {
    const next = `/c/chillax/play/${SID}?joined=1`;
    expect(yearWrappedLaunchPath("chillax", 2026, next)).toBe(
      `/c/chillax/wrapped/year/2026?launch=1&next=${encodeURIComponent(next)}`
    );
    expect(yearWrappedLaunchPath("chillax", 2026, "/start")).toBe(
      "/c/chillax/wrapped/year/2026?launch=1&next=%2Fplay"
    );
  });

  it("extracts the owning club slug from a club route", () => {
    expect(clubSlugFromPath(`/c/chillax/play/${SID}?joined=1`)).toBe("chillax");
    expect(clubSlugFromPath("/c/my%20club/wrapped/year/2026")).toBe("my club");
    expect(clubSlugFromPath(`/play/${SID}`)).toBeNull();
    expect(clubSlugFromPath("/clubs/chillax")).toBeNull();
  });

  it("extracts only the legacy /play/[sessionId] shim", () => {
    expect(sessionIdFromPlayPath(`/play/${SID}?joined=1`)).toBe(SID);
    expect(sessionIdFromPlayPath(`/play/${SID}/extra`)).toBeNull();
    expect(sessionIdFromPlayPath(`/c/chillax/play/${SID}`)).toBeNull();
  });
});
