// ============================================================
// Durable matchmaking trial log
// ============================================================
// Writes one row to public.engine_events per interesting engine
// decision. Fail-open: a missing table, a grant miss, a thrown
// client, or a hung insert must NEVER stall matchmaking. The
// table is applied by hand (20261223000000); this module ships
// independently and no-ops until the relation exists.
//
// Call from the orchestrator (`runEngineInternal`,
// `refillFreedCourtAfterPromotion`) — never from matchmaking-core
// (pure / replay). Orchestrator call sites schedule via Next `after()`
// and MUST return this function's promise so waitUntil keeps the
// isolate alive until the insert settles. `after(() => { void
// recordEngineEvent(...) })` is the defect that drops rows on freeze.
// This function still times out so a direct await cannot hang either.
//
// A rematch deferral also records why the preceding hold was skipped
// (`HoldSkipReason` on `rematch_deferred.payload.holdSkipReason`).
// ============================================================

import { createServiceClient } from "@/utils/supabase/service";
import type { EngineEventKind, EngineEventPayload } from "@/types/database";

export const ENGINE_EVENTS_INSERT_TIMEOUT_MS = 2_000;

/**
 * Why an escape hold was not created before a rematch deferral. Stamped on
 * `rematch_deferred.payload.holdSkipReason` (jsonb — no new kind, no
 * migration). `no_clean_four` / `held_still_rematch` are the "one body was
 * not enough" cases; `no_capacity` / `d4` / `no_body` are gate misses.
 */
export type HoldSkipReason =
  | "no_capacity"
  | "d4"
  | "no_body"
  | "no_clean_four"
  | "held_still_rematch"
  | "missing_source"
  | "execute_failed";

let missingTableLogged = false;

function isMissingRelation(error: { message?: string; code?: string }): boolean {
  const code = error.code ?? "";
  if (code === "42P01" || code === "PGRST205") return true;
  const message = error.message ?? "";
  return /engine_events/i.test(message) && /does not exist|schema cache/i.test(message);
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(label)), ms);
    promise.then(
      (value) => {
        clearTimeout(t);
        resolve(value);
      },
      (err) => {
        clearTimeout(t);
        reject(err);
      }
    );
  });
}

export async function recordEngineEvent(args: {
  sessionId: string;
  kind: EngineEventKind;
  matchId?: string | null;
  payload?: EngineEventPayload;
}): Promise<void> {
  try {
    const supabase = createServiceClient();
    const insert = Promise.resolve(
      supabase.from("engine_events").insert({
        session_id: args.sessionId,
        kind: args.kind,
        match_id: args.matchId ?? null,
        payload: args.payload ?? {},
      })
    );
    const { error } = await withTimeout(
      insert,
      ENGINE_EVENTS_INSERT_TIMEOUT_MS,
      "engine-events insert timed out"
    );
    if (!error) return;
    if (isMissingRelation(error)) {
      if (!missingTableLogged) {
        missingTableLogged = true;
        console.warn(
          "[engine-events] public.engine_events is missing — trial writes skipped until migration 20261223000000 is applied"
        );
      }
      return;
    }
    console.warn("[engine-events] insert failed:", error.message);
  } catch (err) {
    console.warn("[engine-events] insert threw (non-fatal):", err);
  }
}
