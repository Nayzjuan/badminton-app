// ============================================================
// join-link.ts — recognize and normalize player join links
// ============================================================
// Used by the /welcome recovery form: a clubless player can paste the
// link their organizer sent them instead of needing the QR scanner.
// Only known internal join routes are accepted; external origins and
// arbitrary paths are rejected so this cannot become an open redirect.

import { isValidSlug, isValidUUID } from "@/lib/validate";
import { decodeInviteTokenParam, isCoOrganizerInviteTokenShape } from "@/lib/co-organizer-invite";

export type JoinLinkKind = "session" | "club_join" | "club_invite" | "co_organizer";

export type ParsedJoinLink = {
  kind: JoinLinkKind;
  /** Canonical same-origin path to navigate to. */
  path: string;
};

// Club invite tokens are opaque URL-safe strings (the generator mints
// 32 hex chars). Accept a generous shape, reject path/query metacharacters.
const CLUB_INVITE_TOKEN_RE = /^[A-Za-z0-9_-]{8,200}$/;

function parseInternalPath(rawPath: string): ParsedJoinLink | null {
  if (!rawPath.startsWith("/") || rawPath.startsWith("//")) return null;
  // URL parsers treat backslashes as path separators; never accept them.
  if (rawPath.includes("\\")) return null;

  let url: URL;
  try {
    url = new URL(rawPath, "https://join-link.invalid");
  } catch {
    return null;
  }

  const segments = url.pathname.split("/").filter(Boolean);

  // /j/<sessionId>
  if (segments.length === 2 && segments[0] === "j") {
    return isValidUUID(segments[1]) ? { kind: "session", path: "/j/" + segments[1] } : null;
  }

  // Legacy /play/join?session=<id> and /play/join/<id>
  if (segments[0] === "play" && segments[1] === "join") {
    if (segments.length > 3) return null;
    const sid = segments[2] ?? url.searchParams.get("session");
    return sid && isValidUUID(sid) ? { kind: "session", path: "/j/" + sid } : null;
  }

  // /c/<slug>/join[/<sessionId>]
  if (segments[0] === "c" && segments[2] === "join") {
    const slug = segments[1];
    if (!isValidSlug(slug)) return null;
    if (segments.length === 3) {
      const sid = url.searchParams.get("session");
      if (sid === null) return { kind: "club_join", path: "/c/" + slug + "/join" };
      return isValidUUID(sid) ? { kind: "session", path: "/c/" + slug + "/join/" + sid } : null;
    }
    if (segments.length === 4 && isValidUUID(segments[3])) {
      return { kind: "session", path: "/c/" + slug + "/join/" + segments[3] };
    }
    return null;
  }

  // /clubs/join?invite=<token>
  if (segments.length === 2 && segments[0] === "clubs" && segments[1] === "join") {
    const invite = url.searchParams.get("invite");
    if (invite && CLUB_INVITE_TOKEN_RE.test(invite)) {
      return { kind: "club_invite", path: "/clubs/join?invite=" + encodeURIComponent(invite) };
    }
    return null;
  }

  // /o/<token>
  if (segments.length === 2 && segments[0] === "o") {
    const token = decodeInviteTokenParam(segments[1]);
    return isCoOrganizerInviteTokenShape(token)
      ? { kind: "co_organizer", path: "/o/" + encodeURIComponent(token) }
      : null;
  }

  return null;
}

/**
 * Parse a pasted join link. Accepts rooted internal paths or a full URL
 * on the same origin, then restricts the result to known join routes.
 */
export function parseJoinLinkInput(raw: string, origin: string): ParsedJoinLink | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("/")) return parseInternalPath(trimmed);

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.origin !== origin) return null;
  return parseInternalPath(url.pathname + url.search);
}
