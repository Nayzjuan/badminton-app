-- ============================================================
-- Year Wrapped: move launch writes behind the server action
-- ============================================================
-- The repository's schema-parity guard forbids volatile SECURITY DEFINER
-- functions from being EXECUTE-able by anon/authenticated. The launch writes
-- are still authorized by the server action (which resolves the signed-in
-- user from the session) and these functions validate the target player's
-- active membership and the released publication before writing anything.
--
-- The two client-callable overloads are removed. The server action calls
-- these with p_player_id = the authenticated user's id through the service
-- role, never with a client-supplied id.
-- ============================================================

DROP FUNCTION IF EXISTS public.ensure_year_wrapped(uuid, integer);
DROP FUNCTION IF EXISTS public.claim_year_wrapped_launch(uuid, integer);

CREATE OR REPLACE FUNCTION public.ensure_year_wrapped(
  p_club_id uuid,
  p_year integer,
  p_player_id uuid
)
RETURNS SETOF public.year_wrapped_stats
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF p_player_id IS NULL THEN
    RAISE EXCEPTION 'Player is required' USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.club_members cm
    JOIN public.clubs c ON c.id = cm.club_id AND c.is_active
    WHERE cm.club_id = p_club_id
      AND cm.player_id = p_player_id
      AND cm.is_active
  ) THEN
    RAISE EXCEPTION 'Not a club member' USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.year_wrapped_publications p
    JOIN public.clubs c ON c.id = p.club_id AND c.is_active
    WHERE p.club_id = p_club_id
      AND p.year = p_year
      AND p.published_at <= now()
  ) THEN
    RAISE EXCEPTION 'Year Wrapped is not published' USING ERRCODE = 'P0001';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.year_wrapped_stats s
    WHERE s.player_id = p_player_id
      AND s.club_id = p_club_id
      AND s.year = p_year
  ) THEN
    PERFORM pg_advisory_xact_lock(
      hashtextextended('year_wrapped:' || p_club_id::text || ':' || p_year::text, 0)
    );

    IF NOT EXISTS (
      SELECT 1 FROM public.year_wrapped_stats s
      WHERE s.player_id = p_player_id
        AND s.club_id = p_club_id
        AND s.year = p_year
    ) THEN
      PERFORM public._year_wrapped_compute(p_club_id, p_year, false);
    END IF;
  END IF;

  RETURN QUERY
    SELECT s.*
    FROM public.year_wrapped_stats s
    WHERE s.player_id = p_player_id
      AND s.club_id = p_club_id
      AND s.year = p_year;
END;
$function$;

REVOKE ALL ON FUNCTION public.ensure_year_wrapped(uuid, integer, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ensure_year_wrapped(uuid, integer, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.claim_year_wrapped_launch(
  p_club_id uuid,
  p_year integer,
  p_player_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_rows integer;
BEGIN
  IF p_player_id IS NULL THEN
    RAISE EXCEPTION 'Player is required' USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.club_members cm
    JOIN public.clubs c ON c.id = cm.club_id AND c.is_active
    WHERE cm.club_id = p_club_id
      AND cm.player_id = p_player_id
      AND cm.is_active
  ) THEN
    RAISE EXCEPTION 'Not a club member' USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.year_wrapped_publications p
    JOIN public.clubs c ON c.id = p.club_id AND c.is_active
    WHERE p.club_id = p_club_id
      AND p.year = p_year
      AND p.published_at <= now()
  ) THEN
    RAISE EXCEPTION 'Year Wrapped is not published' USING ERRCODE = 'P0001';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.year_wrapped_stats s
    WHERE s.player_id = p_player_id
      AND s.club_id = p_club_id
      AND s.year = p_year
  ) THEN
    RAISE EXCEPTION 'Year Wrapped snapshot is not ready' USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO public.year_wrapped_views (player_id, club_id, year)
  VALUES (p_player_id, p_club_id, p_year)
  ON CONFLICT DO NOTHING;

  GET DIAGNOSTICS v_rows = ROW_COUNT;
  RETURN v_rows > 0;
END;
$function$;

REVOKE ALL ON FUNCTION public.claim_year_wrapped_launch(uuid, integer, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_year_wrapped_launch(uuid, integer, uuid) TO service_role;

NOTIFY pgrst, 'reload schema';
