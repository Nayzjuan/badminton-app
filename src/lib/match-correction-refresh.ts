// ============================================================
// match-correction-refresh — post-correction ledger / Wrapped refresh
// ============================================================
// Shared by the organizer's score edit / revert (updateMatchDetails) and
// by a resolved player score-correction notice (resolveScoreCorrection).
//
// Why this lives outside app/actions/match-lifecycle.ts: that file is
// "use server", so exporting this helper there would turn it into an
// unauthenticated server action endpoint. Importing this module makes
// the server-only boundary explicit.
//
// Every failure is logged and swallowed: the score is already saved and
// must not be rolled back by a stale-ledger or Wrapped refresh failure.
// ============================================================

import "server-only";

import { after } from "next/server";
import { shouldRefreshLeaderboard } from "@/lib/leaderboard-refresh";
import type { createServiceClient } from "@/utils/supabase/service";

type ServiceClient = ReturnType<typeof createServiceClient>;

/**
 * Rebuild cross-session ledgers after a score edit / revert, refresh the
 * all-time leaderboard, and (when the session is closed) recompute Wrapped.
 *
 * `logPrefix` only changes the warning label so the two callers remain
 * distinguishable in logs.
 */
export async function refreshLedgersAfterMatchCorrection(
  db: ServiceClient,
  sessionId: string,
  logPrefix = "updateMatchDetails"
): Promise<void> {
  try {
    const { error: ledgerErr } = await db.rpc("refresh_cross_session_stats", {
      p_session_id: sessionId,
    });
    if (ledgerErr) {
      console.warn(
        `[${logPrefix}] refresh_cross_session_stats failed (non-fatal):`,
        ledgerErr.message
      );
    }
  } catch (err) {
    console.warn(`[${logPrefix}] refresh_cross_session_stats threw (non-fatal):`, err);
  }

  if (shouldRefreshLeaderboard()) {
    try {
      void Promise.resolve(db.rpc("refresh_alltime_leaderboard"))
        .then(({ error }) => {
          if (error) {
            console.warn(`[${logPrefix}] leaderboard refresh failed:`, error.message);
          }
        })
        .catch((err) => {
          console.warn(`[${logPrefix}] leaderboard refresh threw:`, err);
        });
    } catch (err) {
      console.warn(`[${logPrefix}] leaderboard refresh threw:`, err);
    }
  }

  let isActive: boolean | null = null;
  try {
    const { data: sessionRow, error: sessionErr } = await db
      .from("sessions")
      .select("is_active")
      .eq("id", sessionId)
      .maybeSingle();
    if (sessionErr) {
      console.warn(`[${logPrefix}] session read failed:`, sessionErr.message);
      return;
    }
    isActive = sessionRow?.is_active ?? null;
  } catch (err) {
    console.warn(`[${logPrefix}] session read threw:`, err);
    return;
  }

  if (isActive === false) {
    after(() =>
      Promise.resolve(db.rpc("compute_session_wrapped", { p_session_id: sessionId }))
        .then(({ error: wrappedErr }) => {
          if (wrappedErr) {
            console.warn(
              `[${logPrefix}] compute_session_wrapped failed (non-fatal):`,
              wrappedErr.message
            );
          }
        })
        .catch((err) => console.error(`[${logPrefix}] compute_session_wrapped threw:`, err))
    );
  }
}
