// ============================================================
// Auth entry handoff helpers — pure and client-safe
// ============================================================
// Every login / registration / QR-join finalizer lands on /start first.
// /start is a server-side redirector: it preserves the destination in
// `next`, resolves the club context, and runs the one-time Year Wrapped
// gate. Keeping the gate here (instead of a layout) avoids router.refresh
// re-running it during a live session.
// ============================================================

import { clubYearWrapped } from "@/lib/club-paths";
import { safeNext } from "@/lib/safe-next";

const LOCAL_ORIGIN = "https://app.invalid";

function pathnameOf(path: string): string | null {
  try {
    return new URL(path, LOCAL_ORIGIN).pathname;
  } catch {
    return null;
  }
}

/** Send a post-login destination through the /start handoff. */
export function loginStartPath(next: string): string {
  const target = safeNext(next, "/play");
  return `/start?next=${encodeURIComponent(target)}`;
}

/**
 * True for destinations that must finish their join/invite/token write
 * before Year Wrapped. /start redirects these straight through; the
 * finalizer re-enters /start after the write.
 */
export function isAuthJoinPath(path: string): boolean {
  const pathname = pathnameOf(path);
  if (!pathname) return false;

  if (pathname === "/start" || pathname.startsWith("/start/")) return true;
  if (pathname === "/rename" || pathname.startsWith("/rename/")) return true;
  if (pathname === "/j" || pathname.startsWith("/j/")) return true;
  if (pathname === "/o" || pathname.startsWith("/o/")) return true;
  if (pathname === "/play/join" || pathname.startsWith("/play/join/")) return true;
  if (pathname === "/clubs/join" || pathname.startsWith("/clubs/join/")) return true;
  if (/^\/c\/[^/]+\/join(?:\/|$)/.test(pathname)) return true;

  return false;
}

/**
 * True for pages that should run the Year Wrapped gate on a full document
 * mount. Entry/finalizer paths, auth callbacks, the login page, TV scoreboards,
 * Wrapped itself, sandbox/preview routes, club creation, and the offline shell
 * are excluded so refreshes cannot interrupt joining, rename, login, a court
 * display, or an already-open Wrapped.
 */
export function isYearWrappedRefreshPath(path: string): boolean {
  const pathname = pathnameOf(path);
  if (!pathname) return false;
  if (isAuthJoinPath(path)) return false;
  if (pathname === "/") return false;
  if (pathname === "/auth" || pathname.startsWith("/auth/")) return false;
  if (pathname === "/offline") return false;
  if (pathname === "/tv" || pathname.startsWith("/tv/")) return false;
  if (/^\/c\/[^/]+\/tv(?:\/|$)/.test(pathname)) return false;
  if (pathname === "/sandbox" || pathname.startsWith("/sandbox/")) return false;
  if (pathname === "/vip-preview" || pathname.startsWith("/vip-preview/")) return false;
  if (pathname === "/clubs/new" || pathname.startsWith("/clubs/new/")) return false;
  if (pathname === "/wrapped" || pathname.startsWith("/wrapped/")) return false;
  if (/^\/c\/[^/]+\/wrapped(?:\/|$)/.test(pathname)) return false;
  if (/^\/c\/[^/]+\/recap(?:\/|$)/.test(pathname)) return false;
  return true;
}

/** True when a path is a self Year Wrapped route (not a public share). */
export function isYearWrappedSelfPath(path: string): boolean {
  const pathname = pathnameOf(path);
  if (!pathname) return false;
  const segments = pathname.split("/").filter(Boolean);
  if (segments[0] === "wrapped" && segments[1] === "year") {
    // /wrapped/year/<year> is the self route; an extra player id is a share.
    return segments.length <= 3;
  }
  if (segments[0] === "c" && segments[2] === "wrapped" && segments[3] === "year") {
    // /c/<slug>/wrapped/year/<year> is self; the share route has a player id.
    return segments.length <= 5;
  }
  return false;
}

/**
 * Next-path validation for Year Wrapped.
 *
 * safeNext blocks off-origin and scheme-bearing values. This adds the
 * redirect-loop guards: a `next` into /start, /rename, or the Year
 * Wrapped route itself is replaced with the safe fallback.
 */
export function safeYearWrappedNext(raw: string | null | undefined, fallback = "/play"): string {
  const candidate = safeNext(raw, fallback);
  const pathname = pathnameOf(candidate);
  if (!pathname) return fallback;

  if (pathname === "/start" || pathname.startsWith("/start/")) return fallback;
  if (pathname === "/rename" || pathname.startsWith("/rename/")) return fallback;
  if (isYearWrappedSelfPath(pathname)) return fallback;

  return candidate;
}

/** Final launch URL. `next` always survives the validation above. */
export function yearWrappedLaunchPath(
  clubSlug: string,
  year: number | string,
  next: string | null | undefined
): string {
  const params = new URLSearchParams({
    launch: "1",
    next: safeYearWrappedNext(next),
  });
  return `${clubYearWrapped(clubSlug, year)}?${params.toString()}`;
}

/** Club slug carried by a canonical club route, if any. */
export function clubSlugFromPath(path: string): string | null {
  const pathname = pathnameOf(path);
  if (!pathname) return null;
  const match = /^\/c\/([^/]+)(?:\/|$)/.exec(pathname);
  if (!match) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return null;
  }
}

/** Session id carried by the legacy /play/[sessionId] shim. */
export function sessionIdFromPlayPath(path: string): string | null {
  const pathname = pathnameOf(path);
  if (!pathname) return null;
  const match = /^\/play\/([^/]+)\/?$/.exec(pathname);
  if (!match) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return null;
  }
}
