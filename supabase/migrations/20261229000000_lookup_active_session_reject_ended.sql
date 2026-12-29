-- ============================================================
-- 2026-12-29: lookup_active_session excludes close-in-flight sessions
-- ============================================================
-- closeSession stamps sessions.ended_at while is_active stays true until
-- Wrapped finishes. join_queue already rejects (is_active IS NOT TRUE OR
-- ended_at IS NOT NULL), but the public QR lookup only checked is_active, so
-- a scan during that window rendered the join form and then failed at the
-- queue write with "This session has ended.".
--
-- Now lookup returns nothing for an ended_at-bearing row, so /j/<id> and
-- /c/<slug>/join/<id> render the explicit dead-link state instead.
--
-- is_hidden is intentionally NOT filtered: hiding is a listing concern, not
-- access control (the E2E sandbox is hidden and is driven directly by id).
--
-- CREATE OR REPLACE keeps SECURITY DEFINER / SET search_path / the return
-- shape / the existing grants. In-body comments are ASCII only (apply_migration
-- strips non-ASCII from stored function bodies).
-- ============================================================

CREATE OR REPLACE FUNCTION public.lookup_active_session(p_session_id uuid)
 RETURNS TABLE(id uuid, name text, is_active boolean, club_slug text)
 LANGUAGE sql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT s.id, s.name, s.is_active, c.slug
  FROM public.sessions s
  LEFT JOIN public.clubs c ON c.id = s.club_id
  WHERE s.id = p_session_id
    AND s.is_active = true
    AND s.ended_at IS NULL;
$function$;
