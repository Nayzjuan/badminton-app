-- ============================================================
-- Year Wrapped: refresh snapshots after identity migrations
-- ============================================================
-- 20261231000000 moved Year rows between identities immediately, which is
-- necessary before a profile delete can cascade. That is not enough when
-- BOTH identities already have snapshots: the keeper row may be stale or
-- zero-game while the guest owns real games. Recomputing at commit (after
-- migrate_player_identity / merge_guest_play_into_profile have repointed
-- match_players and club_members) rebuilds the merged snapshot from the
-- actual combined history. It never keeps a contradictory zero-game row.
--
-- Constraint triggers are DEFERRABLE INITIALLY DEFERRED specifically so
-- this runs after the identity function's history moves, not at the early
-- profile INSERT / DELETE statement.
-- ============================================================

CREATE OR REPLACE FUNCTION public._refresh_year_wrapped_identity(
  p_old uuid,
  p_new uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_pair record;
BEGIN
  IF p_old IS NULL OR p_new IS NULL THEN
    RETURN;
  END IF;

  FOR v_pair IN
    SELECT DISTINCT from_old.club_id, from_old.year
    FROM (
      SELECT s.club_id, s.year
      FROM public.year_wrapped_stats s
      WHERE s.player_id IN (p_old, p_new)
      UNION
      SELECT v.club_id, v.year
      FROM public.year_wrapped_views v
      WHERE v.player_id IN (p_old, p_new)
    ) from_old
  LOOP
    PERFORM public._year_wrapped_compute(v_pair.club_id, v_pair.year, true);
  END LOOP;
END;
$function$;

REVOKE ALL ON FUNCTION public._refresh_year_wrapped_identity(uuid, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._refresh_year_wrapped_identity(uuid, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.defer_year_wrapped_identity_refresh()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_old uuid;
  v_new uuid;
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT im.old_id, im.new_id
      INTO v_old, v_new
      FROM public.identity_migrations im
     WHERE im.new_id = NEW.id
     ORDER BY im.migrated_at DESC
     LIMIT 1;
  ELSIF TG_OP = 'DELETE' THEN
    SELECT im.old_id, im.new_id
      INTO v_old, v_new
      FROM public.identity_migrations im
     WHERE im.old_id = OLD.id
     ORDER BY im.migrated_at DESC
     LIMIT 1;
  END IF;

  IF v_old IS NOT NULL AND v_new IS NOT NULL THEN
    PERFORM public._refresh_year_wrapped_identity(v_old, v_new);
  END IF;

  RETURN NULL;
END;
$function$;

REVOKE ALL ON FUNCTION public.defer_year_wrapped_identity_refresh()
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.defer_year_wrapped_identity_refresh() TO service_role;

DROP TRIGGER IF EXISTS trg_year_wrapped_profile_insert_refresh ON public.profiles;
CREATE CONSTRAINT TRIGGER trg_year_wrapped_profile_insert_refresh
  AFTER INSERT ON public.profiles
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  EXECUTE FUNCTION public.defer_year_wrapped_identity_refresh();

DROP TRIGGER IF EXISTS trg_year_wrapped_profile_delete_refresh ON public.profiles;
CREATE CONSTRAINT TRIGGER trg_year_wrapped_profile_delete_refresh
  AFTER DELETE ON public.profiles
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  EXECUTE FUNCTION public.defer_year_wrapped_identity_refresh();
