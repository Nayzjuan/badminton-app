// ============================================================
// Club-scoped route path builders — single source of truth
// ============================================================
// Every club route lives under /c/[clubSlug]/... (routing decision locked,
// MULTI_TENANT_PLAN.md §3). These pure builders are the ONLY place that
// interpolates a slug into a path, so the ~25 client navigation sites that
// move under /c/[clubSlug] in Phase 2 cannot drift or typo the prefix.
//
// Pure + dependency-free → unit-testable and safe to import anywhere
// (server components, client components, hooks, server actions).
// ============================================================

/** Club lobby — /c/[slug] */
export function clubBase(slug: string): string {
  return `/c/${slug}`;
}

/** Player dashboard — /c/[slug]/play[/sessionId] */
export function clubPlay(slug: string, sessionId?: string): string {
  return sessionId ? `/c/${slug}/play/${sessionId}` : `/c/${slug}/play`;
}

/** Organizer dashboard / entry — /c/[slug]/organizer[/sessionId] */
export function clubOrganizer(slug: string, sessionId?: string): string {
  return sessionId ? `/c/${slug}/organizer/${sessionId}` : `/c/${slug}/organizer`;
}

/** Club admin panel — /c/[slug]/admin */
export function clubAdmin(slug: string): string {
  return `/c/${slug}/admin`;
}

/** TV scoreboard — /c/[slug]/tv/[sessionId] */
export function clubTv(slug: string, sessionId: string): string {
  return `/c/${slug}/tv/${sessionId}`;
}

/** Session Wrapped — /c/[slug]/wrapped/[sessionId]/[playerId] */
export function clubWrapped(slug: string, sessionId: string, playerId: string): string {
  return `/c/${slug}/wrapped/${sessionId}/${playerId}`;
}

/**
 * Canonical share link for Session Wrapped. On a club route it is the club
 * path; on the public root route it is /wrapped/... . Never built from
 * window.location, so a `?recap=1` visit cannot leak into a shared link.
 */
export function sessionWrappedSharePath(
  clubSlug: string | null,
  sessionId: string,
  playerId: string
): string {
  return clubSlug
    ? clubWrapped(clubSlug, sessionId, playerId)
    : `/wrapped/${sessionId}/${playerId}`;
}

/** Night Recap — public summary of a closed session at /c/[slug]/recap/[sessionId] */
export function clubRecap(slug: string, sessionId: string): string {
  return `/c/${slug}/recap/${sessionId}`;
}

/** Year Wrapped self launch/replay — /c/[slug]/wrapped/year/[year] */
export function clubYearWrapped(slug: string, year: number | string): string {
  return `/c/${slug}/wrapped/year/${year}`;
}

/** Public Year Wrapped share — /c/[slug]/wrapped/year/[year]/[playerId] */
export function clubYearWrappedPublic(
  slug: string,
  year: number | string,
  playerId: string
): string {
  return `/c/${slug}/wrapped/year/${year}/${playerId}`;
}

/** Leaderboard — /c/[slug]/leaderboard[/sessionId] */
export function clubLeaderboard(slug: string, sessionId?: string): string {
  return sessionId ? `/c/${slug}/leaderboard/${sessionId}` : `/c/${slug}/leaderboard`;
}

/** QR / club join entry — /c/[slug]/join[/sessionId] */
export function clubJoin(slug: string, sessionId?: string): string {
  return sessionId ? `/c/${slug}/join/${encodeURIComponent(sessionId)}` : `/c/${slug}/join`;
}

/**
 * External share / QR URL. Session id lives in the path so in-app browsers
 * that encode or strip `?` cannot turn the link into a 404.
 */
export function sessionShare(sessionId: string): string {
  return `/j/${encodeURIComponent(sessionId)}`;
}

/**
 * Co-organizer QR / share URL. Token lives in the path (no query string)
 * for the same in-app-browser reason as sessionShare. Must NOT be derived
 * from the session UUID — player /j/[id] already publishes that.
 */
export function sessionCoOrgShare(token: string): string {
  return `/o/${encodeURIComponent(token)}`;
}
