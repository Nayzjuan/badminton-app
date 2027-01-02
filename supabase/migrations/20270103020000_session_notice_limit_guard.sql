-- ============================================================
-- session_notices limit guard — atomic cap + cooldown
-- ============================================================
-- sendSessionNotice checks these limits before inserting so the organizer gets
-- friendly messages, but a read-then-insert is racy under parallel requests.
-- This BEFORE INSERT trigger serializes inserts per session with a
-- transaction-scoped advisory lock and raises if the new row would breach the
-- three-active-notice cap or the 10-second cooldown.
-- ============================================================

CREATE OR REPLACE FUNCTION public.guard_session_notice_limits()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_now timestamptz := now();
  v_active integer;
  v_last timestamptz;
BEGIN
  PERFORM pg_advisory_xact_lock(
    hashtext('session_notices:' || NEW.session_id::text)::bigint
  );

  SELECT count(*) FILTER (WHERE expires_at > v_now)
    INTO v_active
    FROM public.session_notices
    WHERE session_id = NEW.session_id
      AND removed_at IS NULL;
  IF v_active >= 3 THEN
    RAISE EXCEPTION 'session_notice_cap';
  END IF;

  SELECT max(created_at)
    INTO v_last
    FROM public.session_notices
    WHERE session_id = NEW.session_id;
  IF v_last IS NOT NULL AND v_last > v_now - interval '10 seconds' THEN
    RAISE EXCEPTION 'session_notice_cooldown';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.guard_session_notice_limits() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_guard_session_notice_limits ON public.session_notices;
CREATE TRIGGER trg_guard_session_notice_limits
BEFORE INSERT ON public.session_notices
FOR EACH ROW
EXECUTE FUNCTION public.guard_session_notice_limits();
