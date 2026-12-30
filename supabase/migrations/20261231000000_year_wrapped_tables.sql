-- ============================================================
-- Year Wrapped: snapshot, publication, and per-player launch state
-- ============================================================
-- Client roles get no direct table access. Reads/writes go through the
-- SECURITY DEFINER RPCs in 20261231000001_year_wrapped_rpcs.sql.
--
-- Identity migrations (PIN reconnect / Google guest merge) keep year
-- rows attached to the surviving profile. Two small triggers cover every
-- current path, including the active-organizer tombstone path where the
-- old profile is kept:
--   * AFTER INSERT on profiles moves rows when a new identity was just
--     created for an existing one doing an identity migration.
--   * BEFORE DELETE moves them before the old profile cascades.
-- The helper keeps the earliest launched_at when both ids have a view
-- row, and keeps the surviving keeper's stats row if both have one.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.year_wrapped_publications (
  club_id      uuid        NOT NULL REFERENCES public.clubs(id) ON DELETE CASCADE,
  year         integer     NOT NULL CHECK (year >= 2000),
  published_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (club_id, year)
);

CREATE INDEX IF NOT EXISTS idx_year_wrapped_publications_release
  ON public.year_wrapped_publications (club_id, published_at DESC);

CREATE TABLE IF NOT EXISTS public.year_wrapped_stats (
  player_id           uuid        NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  club_id             uuid        NOT NULL REFERENCES public.clubs(id)    ON DELETE CASCADE,
  year                integer     NOT NULL CHECK (year >= 2000),
  computed_at         timestamptz NOT NULL DEFAULT now(),
  games_played        integer     NOT NULL DEFAULT 0,
  wins                integer     NOT NULL DEFAULT 0,
  losses              integer     NOT NULL DEFAULT 0,
  points_for          integer     NOT NULL DEFAULT 0,
  points_against      integer     NOT NULL DEFAULT 0,
  point_diff          integer     GENERATED ALWAYS AS (points_for - points_against) STORED,
  win_pct             numeric(5,2) NOT NULL DEFAULT 0,
  sessions_played     integer     NOT NULL DEFAULT 0,
  active_months       integer     NOT NULL DEFAULT 0,
  club_active_months  integer     NOT NULL DEFAULT 0,
  club_players        integer     NOT NULL DEFAULT 0,
  club_matches        integer     NOT NULL DEFAULT 0,
  longest_win_streak  integer     NOT NULL DEFAULT 0,
  streak_start        date,
  streak_end          date,
  monthly             jsonb       NOT NULL DEFAULT '[]'::jsonb,
  top_partners        jsonb       NOT NULL DEFAULT '[]'::jsonb,
  top_rivals          jsonb       NOT NULL DEFAULT '[]'::jsonb,
  earned_honors       text[]      NOT NULL DEFAULT '{}'::text[],
  honor_data          jsonb       NOT NULL DEFAULT '{}'::jsonb,
  PRIMARY KEY (player_id, club_id, year),
  CHECK (games_played >= 0 AND wins >= 0 AND losses >= 0),
  CHECK (points_for >= 0 AND points_against >= 0)
);

CREATE INDEX IF NOT EXISTS idx_year_wrapped_stats_club_year
  ON public.year_wrapped_stats (club_id, year);

CREATE TABLE IF NOT EXISTS public.year_wrapped_views (
  player_id   uuid        NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  club_id     uuid        NOT NULL REFERENCES public.clubs(id)    ON DELETE CASCADE,
  year        integer     NOT NULL CHECK (year >= 2000),
  launched_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (player_id, club_id, year)
);

CREATE INDEX IF NOT EXISTS idx_year_wrapped_views_club_year
  ON public.year_wrapped_views (club_id, year);

ALTER TABLE public.year_wrapped_publications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.year_wrapped_stats        ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.year_wrapped_views        ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.year_wrapped_publications FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.year_wrapped_stats        FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.year_wrapped_views        FROM PUBLIC, anon, authenticated;

GRANT ALL ON TABLE public.year_wrapped_publications TO service_role;
GRANT ALL ON TABLE public.year_wrapped_stats        TO service_role;
GRANT ALL ON TABLE public.year_wrapped_views        TO service_role;

-- ── Identity migration bridge ────────────────────────────────
CREATE OR REPLACE FUNCTION public._move_year_wrapped_identity(
  p_old uuid,
  p_new uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  IF p_old IS NULL OR p_new IS NULL OR p_old = p_new THEN
    RETURN;
  END IF;

  -- Views: keep the first time the player saw the Wrapped.
  UPDATE public.year_wrapped_views n
     SET launched_at = LEAST(n.launched_at, o.launched_at)
    FROM public.year_wrapped_views o
   WHERE n.player_id = p_new
     AND o.player_id = p_old
     AND n.club_id = o.club_id
     AND n.year = o.year;

  DELETE FROM public.year_wrapped_views o
   USING public.year_wrapped_views n
   WHERE o.player_id = p_old
     AND n.player_id = p_new
     AND o.club_id = n.club_id
     AND o.year = n.year;

  UPDATE public.year_wrapped_views
     SET player_id = p_new
   WHERE player_id = p_old;

  -- Snapshots: the surviving keeper's row wins if it already exists.
  DELETE FROM public.year_wrapped_stats o
   USING public.year_wrapped_stats n
   WHERE o.player_id = p_old
     AND n.player_id = p_new
     AND o.club_id = n.club_id
     AND o.year = n.year;

  UPDATE public.year_wrapped_stats
     SET player_id = p_new
   WHERE player_id = p_old;
END;
$$;

REVOKE ALL ON FUNCTION public._move_year_wrapped_identity(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._move_year_wrapped_identity(uuid, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.sync_year_wrapped_identity()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_old uuid;
  v_new uuid;
BEGIN
  IF TG_OP = 'INSERT' THEN
    -- migrate_player_identity inserts the new profile after logging the
    -- old -> new mapping. Move any year rows to the new identity now,
    -- including the active-organizer path that keeps the old profile.
    SELECT im.old_id, im.new_id
      INTO v_old, v_new
      FROM public.identity_migrations im
     WHERE im.new_id = NEW.id
     ORDER BY im.migrated_at DESC
     LIMIT 1;
    IF FOUND THEN
      PERFORM public._move_year_wrapped_identity(v_old, v_new);
    END IF;
    RETURN NEW;
  ELSIF TG_OP = 'DELETE' THEN
    -- merge_guest_play_into_profile deletes the guest after logging the
    -- mapping; the keeper is already present.
    SELECT im.old_id, im.new_id
      INTO v_old, v_new
      FROM public.identity_migrations im
     WHERE im.old_id = OLD.id
     ORDER BY im.migrated_at DESC
     LIMIT 1;
    IF FOUND THEN
      PERFORM public._move_year_wrapped_identity(v_old, v_new);
    END IF;
    RETURN OLD;
  END IF;

  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.sync_year_wrapped_identity() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sync_year_wrapped_identity() TO service_role;

DROP TRIGGER IF EXISTS trg_year_wrapped_profile_insert ON public.profiles;
CREATE TRIGGER trg_year_wrapped_profile_insert
  AFTER INSERT ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.sync_year_wrapped_identity();

DROP TRIGGER IF EXISTS trg_year_wrapped_profile_delete ON public.profiles;
CREATE TRIGGER trg_year_wrapped_profile_delete
  BEFORE DELETE ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.sync_year_wrapped_identity();
