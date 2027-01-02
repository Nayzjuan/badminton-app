-- ============================================================
-- queue_entries.ready_at — "I'm ready" acknowledgement
-- ============================================================
-- A player on deck taps once to tell the organizer they are ready for the
-- next call. Readiness is per call, not per session:
--   * an UPDATE that leaves on_deck (playing, waiting, drafted, left) clears it;
--   * pausing the row clears it;
--   * the organizer view (v_queue_full_with_wait_time) exposes it read-only.
--
-- The trigger fires only when status/is_paused are in the UPDATE's SET list,
-- so a player's own ready_at-only update is not rewritten. Every exit from
-- on_deck (checkout, kick, close, match start) and every pause goes through
-- those columns.
--
-- CREATE OR REPLACE VIEW can only append columns, so ready_at is trailing and
-- re-applies security_invoker + the SELECT grants the view carries now.
-- ============================================================

ALTER TABLE public.queue_entries
  ADD COLUMN IF NOT EXISTS ready_at timestamptz;

CREATE OR REPLACE FUNCTION public.clear_queue_ready_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM 'on_deck' OR NEW.is_paused IS TRUE THEN
    NEW.ready_at := NULL;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.clear_queue_ready_at() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_clear_queue_ready_at ON public.queue_entries;
CREATE TRIGGER trg_clear_queue_ready_at
BEFORE UPDATE OF status, is_paused ON public.queue_entries
FOR EACH ROW
EXECUTE FUNCTION public.clear_queue_ready_at();

CREATE OR REPLACE VIEW public.v_queue_full_with_wait_time AS
SELECT
  qe.id,
  qe.session_id,
  qe.player_id,
  qe.joined_at,
  qe.games_played,
  qe.status,
  qe.position,
  qe.is_paused,
  qe.created_at,
  p.display_name,
  p.skill_level,
  public.skill_level_to_int(p.skill_level) AS skill_level_int,
  EXTRACT(EPOCH FROM now() - qe.joined_at) / 60 AS wait_minutes,
  CASE
    WHEN (EXTRACT(EPOCH FROM now() - qe.joined_at) / 60) > 20 THEN true
    ELSE false
  END AS is_bottleneck,
  CASE qe.status
    WHEN 'on_deck'  THEN 0
    WHEN 'drafted'  THEN 1
    ELSE                 2
  END AS status_priority,
  qe.paused_at,
  qe.ready_at
FROM public.queue_entries qe
JOIN public.profiles p ON p.id = qe.player_id
WHERE qe.status IN ('waiting', 'drafted', 'on_deck')
ORDER BY
  CASE qe.status WHEN 'on_deck' THEN 0 WHEN 'drafted' THEN 1 ELSE 2 END,
  qe.games_played,
  qe.joined_at;

ALTER VIEW public.v_queue_full_with_wait_time SET (security_invoker = true);
GRANT SELECT ON public.v_queue_full_with_wait_time TO anon, authenticated, service_role;
