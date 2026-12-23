-- ============================================================
-- engine_events: durable trial log for the matchmaking engine
-- ============================================================
-- WHY: Tasks 3 and 4 (rematch deferral, escape holds, late seat) are
-- non-writes on the happy path — a deferral is the absence of a match,
-- an escape hold is indistinguishable from an ordinary held draft
-- (`created_method = 'held'`), and least-rematch replacements only
-- `console.warn`. Vercel logs and organizer toasts vanish overnight.
-- The next session-night trial cannot be scored from `matches` alone.
--
-- This table is written by the APP (service_role), not a trigger.
-- INSERT is therefore GRANTED to service_role, unlike
-- queue_status_events (20260818120000), whose only writer is a
-- SECURITY DEFINER trigger that needs no grant.
--
-- Fail-open is the TypeScript writer's job (`recordEngineEvent`): a
-- missing table, a grant miss, or a check-constraint rejection must
-- NEVER stall matchmaking. This migration is the durable half; the
-- writer ships independently and no-ops until the table exists.
--
-- GRANTS: environments disagree on ALTER DEFAULT PRIVILEGES
-- (prod `arwdDxtm` vs local `Dxtm` — see 20260818120000). A grant-less
-- CREATE TABLE would hand anon full DML on prod and SELECT-nothing
-- locally. REVOKE ALL from every role, then GRANT only what is meant.
-- service_role is NAMED in the REVOKE so a subsequent GRANT cannot
-- be a no-op against an inherited arwdDxtm.
--
--   service_role SELECT  — read the trail after a session
--   service_role INSERT  — the app is the writer
--   service_role DELETE  — retention + E2E/integration teardown
--   UPDATE / TRUNCATE withheld. No rewrite-in-place, no one-shot drop.
--   anon and authenticated hold nothing; RLS-with-no-policies is the
--   second defence, not the only one.
--
-- No foreign keys. session_id / match_id are plain uuids so a deferral
-- (no match) and a teardown that deletes matches first cannot strand
-- or block the trail. The E2E teardown deletes by session_id.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.engine_events (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id  uuid NOT NULL,
  kind        text NOT NULL,
  match_id    uuid,
  payload     jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT engine_events_kind_check CHECK (kind IN (
    'engine_run',
    'least_rematch_refresh',
    'escape_hold',
    'rematch_deferred',
    'rematch_fallback_committed',
    'late_seat'
  ))
);

CREATE INDEX IF NOT EXISTS idx_engine_events_session
  ON public.engine_events (session_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_engine_events_kind
  ON public.engine_events (session_id, kind, created_at DESC);

COMMENT ON TABLE public.engine_events IS
  'Append-only matchmaking trial log. Written by recordEngineEvent (service_role). RLS on, no policies.';

ALTER TABLE public.engine_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.engine_events
  FROM PUBLIC, anon, authenticated, service_role;

GRANT SELECT, INSERT, DELETE ON TABLE public.engine_events TO service_role;
