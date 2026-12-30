-- ============================================================
-- Year Wrapped: refresh inactive survivors on identity merges
-- ============================================================
-- The deferred identity refresh (20261231000002) calls
-- _year_wrapped_compute(..., true), which previously rebuilt only active
-- club members. If a guest's history merges into a keeper who already has
-- a snapshot but is inactive, _move_year_wrapped_identity deletes the
-- guest snapshot and the keeper row is left stale (zero-game or otherwise).
--
-- Include existing club/year snapshot rows in _yw_active, in addition to
-- active members. The normal ensure path cannot insert a row for a new
-- inactive player (it only reaches this function when a caller has no row),
-- but the full refresh used by the deferred identity trigger now updates
-- any existing snapshot the merge touched.
-- ============================================================

DO $migration$
DECLARE
  v_def text;
  v_old text := $old$
  CREATE TEMP TABLE _yw_active ON COMMIT DROP AS
    SELECT cm.player_id
    FROM public.club_members cm
    JOIN public.clubs c ON c.id = cm.club_id AND c.is_active
    WHERE cm.club_id = p_club_id
      AND cm.is_active;
$old$;
  v_new text := $new$
  CREATE TEMP TABLE _yw_active ON COMMIT DROP AS
    SELECT cm.player_id
    FROM public.club_members cm
    JOIN public.clubs c ON c.id = cm.club_id AND c.is_active
    WHERE cm.club_id = p_club_id
      AND cm.is_active
    UNION
    SELECT s.player_id
    FROM public.year_wrapped_stats s
    JOIN public.clubs c ON c.id = s.club_id AND c.is_active
    WHERE s.club_id = p_club_id
      AND s.year = p_year;
$new$;
BEGIN
  SELECT pg_get_functiondef(
    'public._year_wrapped_compute(uuid,integer,boolean)'::regprocedure
  )
  INTO v_def;

  IF position(v_old IN v_def) > 0 THEN
    v_def := replace(v_def, v_old, v_new);
    IF position(v_new IN v_def) = 0 THEN
      RAISE EXCEPTION 'Year Wrapped compute refresh patch did not apply';
    END IF;
    EXECUTE v_def;
  ELSIF position(v_new IN v_def) = 0 THEN
    RAISE EXCEPTION 'Year Wrapped compute body did not match the expected pre-migration form';
  END IF;
END
$migration$;
