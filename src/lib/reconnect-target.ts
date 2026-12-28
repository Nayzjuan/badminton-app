import "server-only";

// ============================================================
// Reconnect target picker — parallel profile/session selection
// ============================================================
// reconnectPlayer can match several profiles with the same display name + PIN
// (names are unique only among non-flagged profiles). This picks one target
// using the same phases as before and runs each phase's per-candidate
// `.limit(1)` reads concurrently:
//
//   1. a queue entry in waiting|drafted|on_deck|playing
//   2. a match assignment on a pending|in_progress match
//   3. the most recent queue history entry across candidates
//   4. otherwise profiles[0] with no session
//
// The old implementation awaited these per-candidate queries one after
// another. A single batched `.in(player_id, ids)` read would cut statement
// count but is unsafe here: PostgREST caps a response (max_rows = 1000), so
// an unbounded batch can silently drop a candidate's newest history row and
// change the selection. Per-candidate `.limit(1)` reads keep each candidate's
// row present regardless of another candidate's history volume, while
// Promise.allSettled collapses the sequential waits to at most one per phase.
// Results are then walked in profiles order so a later candidate's rejected
// query cannot fail a reconnect the old early-exit loop would have completed.
//
// Phases 1–2 intentionally do NOT filter by session activity; the phase-3
// logic also keeps its historical carry-over (a prior active session survives
// when a later candidate has a newer inactive-session entry). This helper is
// an execution-shape extraction, not a behaviour change.

import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";

export type ReconnectCandidate = { id: string };

export type ReconnectTarget = {
  profileId: string;
  sessionId: string | null;
};

type EntryRow = { session_id: string; joined_at?: string; sessions?: unknown };
type MatchRow = { matches: { session_id?: string; status?: string } | null };

const ACTIVE_QUEUE_STATUSES = ["waiting", "drafted", "on_deck", "playing"] as const;
const LIVE_MATCH_STATUSES = ["pending", "in_progress"] as const;

export async function pickReconnectTarget(
  svc: SupabaseClient<Database>,
  profiles: ReconnectCandidate[]
): Promise<ReconnectTarget> {
  if (profiles.length === 0) return { profileId: "", sessionId: null };

  // ── Phase 1: an active-status queue entry (no session-activity filter) ──
  const phase1 = await Promise.allSettled(
    profiles.map(async (profile) => {
      const { data } = await svc
        .from("queue_entries")
        .select("session_id, sessions!inner(is_active)")
        .eq("player_id", profile.id)
        .in("status", ACTIVE_QUEUE_STATUSES)
        .limit(1)
        .single();
      return { profile, entry: data as unknown as EntryRow | null };
    })
  );
  for (const result of phase1) {
    if (result.status === "rejected") throw result.reason;
    const { profile, entry } = result.value;
    if (entry) return { profileId: profile.id, sessionId: entry.session_id };
  }

  // ── Phase 2: a pending/in-progress match assignment (no session filter) ──
  const phase2 = await Promise.allSettled(
    profiles.map(async (profile) => {
      const { data } = await svc
        .from("match_players")
        .select("matches!inner(session_id, status)")
        .eq("player_id", profile.id)
        .in("matches.status", LIVE_MATCH_STATUSES)
        .limit(1)
        .maybeSingle();
      return { profile, match: (data as unknown as MatchRow | null)?.matches ?? null };
    })
  );
  for (const result of phase2) {
    if (result.status === "rejected") throw result.reason;
    const { profile, match } = result.value;
    if (match && (match.status === "pending" || match.status === "in_progress")) {
      return { profileId: profile.id, sessionId: match.session_id ?? null };
    }
  }

  // ── Phase 3: most recent queue history across all candidates ────────────
  const phase3 = await Promise.allSettled(
    profiles.map(async (profile) => {
      const { data } = await svc
        .from("queue_entries")
        .select("session_id, joined_at, sessions!inner(is_active)")
        .eq("player_id", profile.id)
        .order("joined_at", { ascending: false })
        .limit(1)
        .single();
      return { profile, entry: data as unknown as EntryRow | null };
    })
  );

  let targetProfileId = profiles[0].id;
  let targetSessionId: string | null = null;
  let bestJoinedAt: Date | null = null;
  for (const result of phase3) {
    // The old loop never returned early in this phase, so any candidate's
    // rejection surfaced. Walk in profile order to surface the same one.
    if (result.status === "rejected") throw result.reason;
    const { profile, entry } = result.value;
    if (!entry) continue;
    const joinedAt = new Date(entry.joined_at as string);
    if (!bestJoinedAt || joinedAt > bestJoinedAt) {
      bestJoinedAt = joinedAt;
      targetProfileId = profile.id;
      // Deliberate carry-over: only an active new best updates the session;
      // an older active target session is not cleared by a newer inactive one.
      const sessionMeta = entry.sessions as unknown as { is_active?: boolean } | undefined;
      if (sessionMeta?.is_active) targetSessionId = entry.session_id;
    }
  }

  return { profileId: targetProfileId, sessionId: targetSessionId };
}
