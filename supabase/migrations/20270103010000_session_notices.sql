-- ============================================================
-- session_notices — live organizer announcements
-- ============================================================
-- Authoritative notice store read through server actions and the TV's
-- service-role data fetch. Realtime delivery is on the existing private
-- session-events broadcast channel; this table is deliberately NOT added to
-- the Realtime publication.
--
-- RLS is enabled with no client policies. Table privileges are revoked from
-- every client role, so only the service role can read or write rows.
-- ============================================================

CREATE TABLE public.session_notices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL REFERENCES public.sessions(id) ON DELETE CASCADE,
  body text NOT NULL CHECK (char_length(btrim(body)) BETWEEN 1 AND 280),
  created_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  removed_at timestamptz
);

CREATE INDEX session_notices_active_idx
  ON public.session_notices (session_id, created_at DESC)
  WHERE removed_at IS NULL;

ALTER TABLE public.session_notices ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.session_notices FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.session_notices TO service_role;
