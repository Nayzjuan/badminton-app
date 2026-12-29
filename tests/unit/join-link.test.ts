// ============================================================
// join-link parser — only known internal join links are accepted
// ============================================================
import { describe, it, expect } from "vitest";
import { parseJoinLinkInput } from "@/lib/join-link";

const SID = "00000000-0000-4000-8000-000000000001";
const COORG = "abcdefghijklmnopqrstuvwxyz012345";
const ORIGIN = "https://app.example";

describe("parseJoinLinkInput", () => {
  it("JL-1: accepts a short session link and canonicalizes it", () => {
    expect(parseJoinLinkInput("  /j/" + SID + "  ", ORIGIN)).toEqual({
      kind: "session",
      path: "/j/" + SID,
    });
  });

  it("JL-2: accepts the legacy query/path join forms", () => {
    expect(parseJoinLinkInput("/play/join?session=" + SID, ORIGIN)).toEqual({
      kind: "session",
      path: "/j/" + SID,
    });
    expect(parseJoinLinkInput("/play/join/" + SID, ORIGIN)).toEqual({
      kind: "session",
      path: "/j/" + SID,
    });
  });

  it("JL-3: accepts club join + club session links", () => {
    expect(parseJoinLinkInput("/c/chillax/join", ORIGIN)).toEqual({
      kind: "club_join",
      path: "/c/chillax/join",
    });
    expect(parseJoinLinkInput("/c/chillax/join/" + SID, ORIGIN)).toEqual({
      kind: "session",
      path: "/c/chillax/join/" + SID,
    });
  });

  it("JL-4: accepts a club invite link with a valid-looking token", () => {
    const invite = "0123456789abcdef0123456789abcdef";
    expect(parseJoinLinkInput("/clubs/join?invite=" + invite, ORIGIN)).toEqual({
      kind: "club_invite",
      path: "/clubs/join?invite=" + invite,
    });
    expect(parseJoinLinkInput("/clubs/join?invite=short", ORIGIN)).toBeNull();
  });

  it("JL-5: accepts a co-organizer invite link only in token shape", () => {
    expect(parseJoinLinkInput("/o/" + COORG, ORIGIN)).toEqual({
      kind: "co_organizer",
      path: "/o/" + COORG,
    });
    expect(parseJoinLinkInput("/o/not-a-token", ORIGIN)).toBeNull();
  });

  it("JL-6: accepts a full URL on the same origin and rejects other origins", () => {
    expect(parseJoinLinkInput(ORIGIN + "/j/" + SID, ORIGIN)).toEqual({
      kind: "session",
      path: "/j/" + SID,
    });
    expect(parseJoinLinkInput("https://evil.example/j/" + SID, ORIGIN)).toBeNull();
    expect(parseJoinLinkInput("javascript:alert(1)", ORIGIN)).toBeNull();
  });

  it("JL-7: rejects protocol-relative, backslash, unknown routes and bad ids", () => {
    expect(parseJoinLinkInput("//evil.example/j/" + SID, ORIGIN)).toBeNull();
    expect(parseJoinLinkInput("/\\evil.example/j/" + SID, ORIGIN)).toBeNull();
    expect(parseJoinLinkInput("/play", ORIGIN)).toBeNull();
    expect(parseJoinLinkInput("/admin", ORIGIN)).toBeNull();
    expect(parseJoinLinkInput("/j/not-a-uuid", ORIGIN)).toBeNull();
    expect(parseJoinLinkInput("/c/chillax/join/not-a-uuid", ORIGIN)).toBeNull();
    expect(parseJoinLinkInput("", ORIGIN)).toBeNull();
  });
});
