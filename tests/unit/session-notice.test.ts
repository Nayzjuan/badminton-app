// ============================================================
// session-notice — pure validation / active / age helpers
// ============================================================

import { describe, it, expect } from "vitest";
import {
  SESSION_NOTICE_MAX_LENGTH,
  filterActiveNotices,
  formatNoticeAge,
  isAllowedNoticeDuration,
  isNoticeActive,
  noticeCharacterCount,
  sanitizeNoticeBody,
  validateNoticeBody,
} from "@/lib/session-notice";

const NOW = Date.parse("2027-01-03T12:00:00.000Z");

describe("sanitizeNoticeBody", () => {
  it("strips control characters, replaces tabs and collapses line breaks", () => {
    expect(sanitizeNoticeBody("  Court\u00072\tclosed\r\n\n  early\u0000  ")).toBe(
      "Court2 closed early"
    );
  });

  it("trims and preserves ordinary single-line text and emoji", () => {
    expect(sanitizeNoticeBody("  New players grab me 🏸  ")).toBe("New players grab me 🏸");
  });

  it("never emits multiple lines", () => {
    expect(sanitizeNoticeBody("first\nsecond\r\nthird")).toBe("first second third");
    expect(sanitizeNoticeBody("first\nsecond")).not.toContain("\n");
  });

  it("can become empty when only controls/whitespace are present", () => {
    expect(sanitizeNoticeBody("\u0000\u0007\n\t  ")).toBe("");
  });
});

describe("validateNoticeBody", () => {
  it("accepts a cleaned notice and returns the stored body", () => {
    expect(validateNoticeBody("  Court 2\nclosing early  ")).toEqual({
      ok: true,
      body: "Court 2 closing early",
    });
  });

  it("refuses an empty or control-only body", () => {
    expect(validateNoticeBody("   \n\t")).toEqual({ ok: false, error: "Write a notice first." });
    expect(validateNoticeBody("\u0000\u0007")).toEqual({
      ok: false,
      error: "Write a notice first.",
    });
  });

  it("allows exactly 280 characters and rejects 281 (code points, so emoji count once)", () => {
    expect(validateNoticeBody("a".repeat(SESSION_NOTICE_MAX_LENGTH)).ok).toBe(true);
    expect(validateNoticeBody("a".repeat(SESSION_NOTICE_MAX_LENGTH + 1)).ok).toBe(false);
    expect(noticeCharacterCount("🏸".repeat(SESSION_NOTICE_MAX_LENGTH))).toBe(
      SESSION_NOTICE_MAX_LENGTH
    );
    expect(validateNoticeBody("🏸".repeat(SESSION_NOTICE_MAX_LENGTH)).ok).toBe(true);
  });
});

describe("durations", () => {
  it("allows only 15 minutes, 1 hour and the 12-hour until-close value", () => {
    expect(isAllowedNoticeDuration(15)).toBe(true);
    expect(isAllowedNoticeDuration(60)).toBe(true);
    expect(isAllowedNoticeDuration(720)).toBe(true);
    for (const minutes of [0, 10, 30, 721, -15, Number.NaN]) {
      expect(isAllowedNoticeDuration(minutes)).toBe(false);
    }
  });
});

describe("active notices", () => {
  const active = {
    id: "a",
    expiresAt: new Date(NOW + 60_000).toISOString(),
    removedAt: null,
  };

  it("keeps unremoved notices whose expiry is in the future", () => {
    expect(isNoticeActive(active, NOW)).toBe(true);
    expect(isNoticeActive({ ...active, removedAt: "2027-01-03T11:59:00.000Z" }, NOW)).toBe(false);
  });

  it("treats expiry at exactly now and invalid expiry as inactive", () => {
    expect(isNoticeActive({ ...active, expiresAt: new Date(NOW).toISOString() }, NOW)).toBe(false);
    expect(isNoticeActive({ ...active, expiresAt: "not-a-date" }, NOW)).toBe(false);
  });

  it("filters a mixed list without mutating the input", () => {
    const notices = [
      active,
      { ...active, id: "expired", expiresAt: new Date(NOW - 1).toISOString() },
      { ...active, id: "removed", removedAt: new Date(NOW - 1000).toISOString() },
    ];
    const original = [...notices];
    expect(filterActiveNotices(notices, NOW).map((n) => n.id)).toEqual(["a"]);
    expect(notices).toEqual(original);
  });
});

describe("formatNoticeAge", () => {
  it("formats just now, minutes, hours and days", () => {
    expect(formatNoticeAge(new Date(NOW - 30_000).toISOString(), NOW)).toBe("just now");
    expect(formatNoticeAge(new Date(NOW - 2 * 60_000).toISOString(), NOW)).toBe("2m ago");
    expect(formatNoticeAge(new Date(NOW - 3 * 3_600_000).toISOString(), NOW)).toBe("3h ago");
    expect(formatNoticeAge(new Date(NOW - 2 * 86_400_000).toISOString(), NOW)).toBe("2d ago");
  });

  it("clamps future creates to just now and ignores invalid dates", () => {
    expect(formatNoticeAge(new Date(NOW + 60_000).toISOString(), NOW)).toBe("just now");
    expect(formatNoticeAge("nope", NOW)).toBe("");
  });
});
