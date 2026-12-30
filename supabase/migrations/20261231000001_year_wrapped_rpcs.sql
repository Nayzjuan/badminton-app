-- ============================================================
-- Year Wrapped: computation, gate, claim, replay, and RPC grants
-- ============================================================
-- All client reads/writes are through these SECURITY DEFINER functions.
-- The underlying tables are deny-all to anon/authenticated.
--
-- A player is eligible for a club/year when:
--   * they are an active club member
--   * the club/year is published with published_at <= now()
--   * no year_wrapped_views row exists for (player, club, year)
--
-- The client-facing launch sequence is:
--     ensure_year_wrapped(club, year)   (compute if missing)
--     claim_year_wrapped_launch(club, year)
-- The first call computes the whole club set once, inserting only missing
-- rows. Existing snapshots are never overwritten by a client call. A
-- service-role `compute_year_wrapped` is the explicit refresh operation.
-- ============================================================

CREATE OR REPLACE FUNCTION public._year_wrapped_compute(
  p_club_id uuid,
  p_year integer,
  p_overwrite boolean
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_rows integer;
  v_year_start timestamptz := make_timestamptz(p_year, 1, 1, 0, 0, 0, 'Asia/Manila');
  v_year_end   timestamptz := make_timestamptz(p_year + 1, 1, 1, 0, 0, 0, 'Asia/Manila');
BEGIN
  -- One writer per club/year. Re-entrant for ensure -> compute.
  PERFORM pg_advisory_xact_lock(
    hashtextextended('year_wrapped:' || p_club_id::text || ':' || p_year::text, 0)
  );

  DROP TABLE IF EXISTS _yw_active,
    _yw_mr, _yw_monthly, _yw_streaks, _yw_totals, _yw_sessions,
    _yw_partner_stats, _yw_rival_stats, _yw_top_partners, _yw_top_rivals,
    _yw_club_totals, _yw_honor_rows, _yw_honors;

  -- Active club members, including players with zero games.
  CREATE TEMP TABLE _yw_active ON COMMIT DROP AS
    SELECT cm.player_id
    FROM public.club_members cm
    JOIN public.clubs c ON c.id = cm.club_id AND c.is_active
    WHERE cm.club_id = p_club_id
      AND cm.is_active;

  -- Every participant row for every qualifying match in the club/year.
  CREATE TEMP TABLE _yw_mr ON COMMIT DROP AS
    SELECT
      m.id AS match_id,
      m.session_id,
      s.name AS session_name,
      m.completed_at,
      (m.completed_at AT TIME ZONE 'Asia/Manila')::date AS played_date,
      EXTRACT(MONTH FROM (m.completed_at AT TIME ZONE 'Asia/Manila'))::int AS month,
      mp.player_id,
      mp.team,
      CASE
        WHEN mp.team = 'a' AND m.team_a_score > m.team_b_score THEN true
        WHEN mp.team = 'b' AND m.team_b_score > m.team_a_score THEN true
        ELSE false
      END AS won,
      CASE WHEN mp.team = 'a' THEN m.team_a_score ELSE m.team_b_score END AS pts_for,
      CASE WHEN mp.team = 'a' THEN m.team_b_score ELSE m.team_a_score END AS pts_against
    FROM public.matches m
    JOIN public.sessions s ON s.id = m.session_id
    JOIN public.match_players mp ON mp.match_id = m.id
    WHERE s.club_id = p_club_id
      AND s.is_hidden = false
      AND m.status = 'completed'
      AND m.team_a_score IS NOT NULL
      AND m.team_b_score IS NOT NULL
      AND m.completed_at >= v_year_start
      AND m.completed_at < v_year_end;

  -- One entry per month so the chart always has twelve months.
  CREATE TEMP TABLE _yw_monthly ON COMMIT DROP AS
    SELECT
      a.player_id,
      jsonb_agg(
        jsonb_build_object(
          'month',           gs.month,
          'games',           COALESCE(mm.games, 0),
          'wins',            COALESCE(mm.wins, 0),
          'losses',          COALESCE(mm.games, 0) - COALESCE(mm.wins, 0),
          'points_for',      COALESCE(mm.points_for, 0),
          'points_against',  COALESCE(mm.points_against, 0),
          'win_pct',         CASE
                               WHEN COALESCE(mm.games, 0) > 0
                               THEN round(100.0 * mm.wins / mm.games, 2)
                               ELSE 0
                             END
        )
        ORDER BY gs.month
      ) AS monthly,
      count(*) FILTER (WHERE COALESCE(mm.games, 0) > 0)::int AS active_months
    FROM _yw_active a
    CROSS JOIN generate_series(1, 12) AS gs(month)
    LEFT JOIN (
      SELECT
        r.player_id,
        r.month,
        count(*)::int AS games,
        sum(r.won::int)::int AS wins,
        sum(r.pts_for)::int AS points_for,
        sum(r.pts_against)::int AS points_against
      FROM _yw_mr r
      GROUP BY r.player_id, r.month
    ) mm
      ON mm.player_id = a.player_id
     AND mm.month = gs.month
    GROUP BY a.player_id;

  -- Longest run of wins, with its Manila date range.
  CREATE TEMP TABLE _yw_streaks ON COMMIT DROP AS
    WITH ordered AS (
      SELECT
        r.player_id,
        r.match_id,
        r.won,
        r.completed_at,
        r.played_date,
        row_number() OVER (
          PARTITION BY r.player_id ORDER BY r.completed_at, r.match_id
        ) AS rn,
        row_number() OVER (
          PARTITION BY r.player_id, r.won ORDER BY r.completed_at, r.match_id
        ) AS won_rn
      FROM _yw_mr r
    ),
    groups AS (
      SELECT
        o.player_id,
        (o.rn - o.won_rn) AS grp,
        count(*)::int AS len,
        min(o.played_date) AS start_date,
        max(o.played_date) AS end_date,
        min(o.completed_at) AS first_at
      FROM ordered o
      WHERE o.won = true
      GROUP BY o.player_id, (o.rn - o.won_rn)
    ),
    ranked AS (
      SELECT
        g.player_id,
        g.len,
        g.start_date,
        g.end_date,
        row_number() OVER (
          PARTITION BY g.player_id
          ORDER BY g.len DESC, g.first_at ASC
        ) AS rnk
      FROM groups g
    )
    SELECT player_id, len AS longest_win_streak, start_date, end_date
    FROM ranked
    WHERE rnk = 1;

  CREATE TEMP TABLE _yw_totals ON COMMIT DROP AS
    SELECT
      a.player_id,
      COALESCE(t.games_played, 0)::int AS games_played,
      COALESCE(t.wins, 0)::int AS wins,
      COALESCE(t.losses, 0)::int AS losses,
      COALESCE(t.points_for, 0)::int AS points_for,
      COALESCE(t.points_against, 0)::int AS points_against,
      CASE
        WHEN COALESCE(t.games_played, 0) > 0
        THEN round(100.0 * t.wins / t.games_played, 2)
        ELSE 0
      END AS win_pct,
      COALESCE(t.sessions, 0)::int AS sessions_played,
      COALESCE(m.active_months, 0)::int AS active_months,
      COALESCE(s.longest_win_streak, 0)::int AS longest_win_streak,
      s.start_date AS streak_start,
      s.end_date AS streak_end
    FROM _yw_active a
    LEFT JOIN (
      SELECT
        r.player_id,
        count(*)::int AS games_played,
        sum(r.won::int)::int AS wins,
        (count(*) - sum(r.won::int))::int AS losses,
        sum(r.pts_for)::int AS points_for,
        sum(r.pts_against)::int AS points_against,
        count(DISTINCT r.session_id)::int AS sessions
      FROM _yw_mr r
      GROUP BY r.player_id
    ) t ON t.player_id = a.player_id
    LEFT JOIN _yw_monthly m ON m.player_id = a.player_id
    LEFT JOIN _yw_streaks s ON s.player_id = a.player_id;

  -- Per-session results drive Night of the Year and Longest Night.
  CREATE TEMP TABLE _yw_sessions ON COMMIT DROP AS
    SELECT
      r.player_id,
      r.session_id,
      min(r.session_name) AS session_name,
      min(r.played_date) AS played_date,
      count(*)::int AS games,
      sum(r.won::int)::int AS wins,
      (count(*) - sum(r.won::int))::int AS losses,
      round(100.0 * sum(r.won::int) / count(*), 2) AS win_pct
    FROM _yw_mr r
    GROUP BY r.player_id, r.session_id;

  -- Partner / rival aggregates.
  CREATE TEMP TABLE _yw_partner_stats ON COMMIT DROP AS
    SELECT
      r.player_id,
      p2.id AS other_id,
      p2.display_name AS name,
      count(*)::int AS games,
      sum(r.won::int)::int AS wins,
      sum(r.pts_for)::int AS points_for,
      sum(r.pts_against)::int AS points_against,
      count(DISTINCT r.session_id)::int AS sessions
    FROM _yw_mr r
    JOIN _yw_active a ON a.player_id = r.player_id
    JOIN public.match_players mp2
      ON mp2.match_id = r.match_id
     AND mp2.player_id <> r.player_id
     AND mp2.team = r.team
    JOIN public.profiles p2 ON p2.id = mp2.player_id
    GROUP BY r.player_id, p2.id, p2.display_name;

  CREATE TEMP TABLE _yw_rival_stats ON COMMIT DROP AS
    SELECT
      r.player_id,
      p2.id AS other_id,
      p2.display_name AS name,
      count(*)::int AS games,
      sum(r.won::int)::int AS wins,
      sum(r.pts_for)::int AS points_for,
      sum(r.pts_against)::int AS points_against,
      count(DISTINCT r.session_id)::int AS sessions
    FROM _yw_mr r
    JOIN _yw_active a ON a.player_id = r.player_id
    JOIN public.match_players mp2
      ON mp2.match_id = r.match_id
     AND mp2.team <> r.team
    JOIN public.profiles p2 ON p2.id = mp2.player_id
    GROUP BY r.player_id, p2.id, p2.display_name;

  CREATE TEMP TABLE _yw_top_partners ON COMMIT DROP AS
    SELECT
      player_id,
      jsonb_agg(
        jsonb_build_object(
          'player_id',  other_id,
          'name',       name,
          'games',      games,
          'wins',       wins,
          'losses',     games - wins,
          'win_pct',    round(100.0 * wins / NULLIF(games, 0), 2),
          'sessions',   sessions
        )
        ORDER BY rnk
      ) AS top_partners
    FROM (
      SELECT
        ps.*,
        row_number() OVER (
          PARTITION BY ps.player_id
          ORDER BY ps.games DESC, ps.wins DESC,
                   (ps.points_for - ps.points_against) DESC, ps.other_id ASC
        ) AS rnk
      FROM _yw_partner_stats ps
    ) ranked
    WHERE rnk <= 3
    GROUP BY player_id;

  CREATE TEMP TABLE _yw_top_rivals ON COMMIT DROP AS
    SELECT
      player_id,
      jsonb_agg(
        jsonb_build_object(
          'player_id',  other_id,
          'name',       name,
          'games',      games,
          'wins',       wins,
          'losses',     games - wins,
          'win_pct',    round(100.0 * wins / NULLIF(games, 0), 2),
          'sessions',   sessions
        )
        ORDER BY rnk
      ) AS top_rivals
    FROM (
      SELECT
        rs.*,
        row_number() OVER (
          PARTITION BY rs.player_id
          ORDER BY rs.games DESC, rs.wins DESC,
                   (rs.points_for - rs.points_against) DESC, rs.other_id ASC
        ) AS rnk
      FROM _yw_rival_stats rs
    ) ranked
    WHERE rnk <= 3
    GROUP BY player_id;

  CREATE TEMP TABLE _yw_club_totals ON COMMIT DROP AS
    SELECT
      count(DISTINCT r.match_id)::int AS club_matches,
      count(DISTINCT r.player_id)::int AS club_players,
      count(DISTINCT r.month)::int AS club_active_months
    FROM _yw_mr r;

  -- Honors are per-player and in deterministic family order.
  CREATE TEMP TABLE _yw_honor_rows ON COMMIT DROP AS
    SELECT * FROM (
      SELECT
        t.player_id,
        1 AS ord,
        'volume'::text AS slug,
        jsonb_build_object(
          'tier', CASE
                    WHEN t.games_played >= 300 THEN 'iron_court'
                    WHEN t.games_played >= 200 THEN 'double_century'
                    WHEN t.games_played >= 100 THEN 'century_season'
                    WHEN t.games_played >= 50  THEN 'on_the_board'
                    ELSE 'season_starter'
                  END,
          'games', t.games_played
        ) AS data
      FROM _yw_totals t
      WHERE t.games_played > 0
    ) volume
    UNION ALL
    SELECT * FROM (
      SELECT
        s.player_id,
        2 AS ord,
        'night_of_year'::text AS slug,
        jsonb_build_object(
          'session_id',   s.session_id,
          'session_name', s.session_name,
          'date',         s.played_date,
          'games',        s.games,
          'wins',         s.wins,
          'losses',       s.losses,
          'win_pct',      s.win_pct
        ) AS data
      FROM (
        SELECT
          ss.*,
          row_number() OVER (
            PARTITION BY ss.player_id
            ORDER BY ss.win_pct DESC, ss.games DESC, ss.played_date ASC, ss.session_id ASC
          ) AS rnk
        FROM _yw_sessions ss
        WHERE ss.games >= 3
      ) s
      WHERE s.rnk = 1
    ) night
    UNION ALL
    SELECT * FROM (
      SELECT
        s.player_id,
        3 AS ord,
        'longest_night'::text AS slug,
        jsonb_build_object(
          'session_id',   s.session_id,
          'session_name', s.session_name,
          'date',         s.played_date,
          'games',        s.games,
          'wins',         s.wins,
          'losses',       s.losses
        ) AS data
      FROM (
        SELECT
          ss.*,
          row_number() OVER (
            PARTITION BY ss.player_id
            ORDER BY ss.games DESC, ss.wins DESC, ss.played_date ASC, ss.session_id ASC
          ) AS rnk
        FROM _yw_sessions ss
        WHERE ss.games > 0
      ) s
      WHERE s.rnk = 1
    ) longest
    UNION ALL
    SELECT * FROM (
      SELECT
        bm.player_id,
        4 AS ord,
        'best_month'::text AS slug,
        jsonb_build_object(
          'month',   bm.month,
          'games',   bm.games,
          'wins',    bm.wins,
          'losses',  bm.games - bm.wins,
          'win_pct', bm.win_pct
        ) AS data
      FROM (
        SELECT
          t.player_id,
          (e.elem ->> 'month')::int AS month,
          (e.elem ->> 'games')::int AS games,
          (e.elem ->> 'wins')::int AS wins,
          (e.elem ->> 'win_pct')::numeric AS win_pct,
          row_number() OVER (
            PARTITION BY t.player_id
            ORDER BY (e.elem ->> 'win_pct')::numeric DESC,
                     (e.elem ->> 'games')::int DESC,
                     (e.elem ->> 'month')::int ASC
          ) AS rnk
        FROM _yw_monthly t
        CROSS JOIN LATERAL jsonb_array_elements(t.monthly) AS e(elem)
        WHERE (e.elem ->> 'games')::int >= 10
      ) bm
      WHERE bm.rnk = 1
    ) best_month
    UNION ALL
    SELECT * FROM (
      SELECT
        w.player_id,
        5 AS ord,
        'closest_win'::text AS slug,
        jsonb_build_object(
          'match_id',      w.match_id,
          'date',          w.played_date,
          'points_for',    w.pts_for,
          'points_against',w.pts_against,
          'margin',        (w.pts_for - w.pts_against)
        ) AS data
      FROM (
        SELECT
          r.*,
          row_number() OVER (
            PARTITION BY r.player_id
            ORDER BY (r.pts_for - r.pts_against) ASC, r.completed_at ASC, r.match_id ASC
          ) AS rnk
        FROM _yw_mr r
        WHERE r.won = true
      ) w
      WHERE w.rnk = 1
    ) closest
    UNION ALL
    SELECT * FROM (
      SELECT
        w.player_id,
        6 AS ord,
        'biggest_blowout'::text AS slug,
        jsonb_build_object(
          'match_id',       w.match_id,
          'date',           w.played_date,
          'points_for',     w.pts_for,
          'points_against', w.pts_against,
          'margin',         (w.pts_for - w.pts_against)
        ) AS data
      FROM (
        SELECT
          r.*,
          row_number() OVER (
            PARTITION BY r.player_id
            ORDER BY (r.pts_for - r.pts_against) DESC, r.completed_at ASC, r.match_id ASC
          ) AS rnk
        FROM _yw_mr r
        WHERE r.won = true
      ) w
      WHERE w.rnk = 1
    ) blowout;

  CREATE TEMP TABLE _yw_honors ON COMMIT DROP AS
    SELECT
      h.player_id,
      array_agg(h.slug ORDER BY h.ord) AS earned_honors,
      jsonb_object_agg(h.slug, h.data) AS honor_data
    FROM _yw_honor_rows h
    GROUP BY h.player_id;

  INSERT INTO public.year_wrapped_stats (
    player_id, club_id, year,
    games_played, wins, losses, points_for, points_against, win_pct,
    sessions_played, active_months,
    club_active_months, club_players, club_matches,
    longest_win_streak, streak_start, streak_end,
    monthly, top_partners, top_rivals,
    earned_honors, honor_data, computed_at
  )
  SELECT
    a.player_id,
    p_club_id,
    p_year,
    t.games_played, t.wins, t.losses, t.points_for, t.points_against, t.win_pct,
    t.sessions_played, t.active_months,
    ct.club_active_months, ct.club_players, ct.club_matches,
    t.longest_win_streak, t.streak_start, t.streak_end,
    COALESCE(m.monthly, '[]'::jsonb),
    COALESCE(tp.top_partners, '[]'::jsonb),
    COALESCE(tr.top_rivals, '[]'::jsonb),
    COALESCE(h.earned_honors, '{}'::text[]),
    COALESCE(h.honor_data, '{}'::jsonb),
    now()
  FROM _yw_active a
  JOIN _yw_totals t ON t.player_id = a.player_id
  JOIN _yw_monthly m ON m.player_id = a.player_id
  LEFT JOIN _yw_top_partners tp ON tp.player_id = a.player_id
  LEFT JOIN _yw_top_rivals tr ON tr.player_id = a.player_id
  LEFT JOIN _yw_honors h ON h.player_id = a.player_id
  CROSS JOIN _yw_club_totals ct
  ON CONFLICT (player_id, club_id, year) DO UPDATE SET
    computed_at        = EXCLUDED.computed_at,
    games_played       = EXCLUDED.games_played,
    wins               = EXCLUDED.wins,
    losses             = EXCLUDED.losses,
    points_for         = EXCLUDED.points_for,
    points_against     = EXCLUDED.points_against,
    win_pct            = EXCLUDED.win_pct,
    sessions_played    = EXCLUDED.sessions_played,
    active_months      = EXCLUDED.active_months,
    club_active_months = EXCLUDED.club_active_months,
    club_players       = EXCLUDED.club_players,
    club_matches       = EXCLUDED.club_matches,
    longest_win_streak = EXCLUDED.longest_win_streak,
    streak_start       = EXCLUDED.streak_start,
    streak_end         = EXCLUDED.streak_end,
    monthly            = EXCLUDED.monthly,
    top_partners       = EXCLUDED.top_partners,
    top_rivals         = EXCLUDED.top_rivals,
    earned_honors      = EXCLUDED.earned_honors,
    honor_data         = EXCLUDED.honor_data
  WHERE p_overwrite;

  GET DIAGNOSTICS v_rows = ROW_COUNT;
  RETURN v_rows;
END;
$function$;

REVOKE ALL ON FUNCTION public._year_wrapped_compute(uuid, integer, boolean)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._year_wrapped_compute(uuid, integer, boolean) TO service_role;

-- Explicit full refresh, used by the service role for publication/warm-up.
CREATE OR REPLACE FUNCTION public.compute_year_wrapped(
  p_club_id uuid,
  p_year integer
)
RETURNS integer
LANGUAGE sql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT public._year_wrapped_compute(p_club_id, p_year, true);
$function$;

REVOKE ALL ON FUNCTION public.compute_year_wrapped(uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.compute_year_wrapped(uuid, integer) TO service_role;

-- Client-callable ensure: insert only. The first caller materializes the
-- club/year for every active member (including zero-game members).
CREATE OR REPLACE FUNCTION public.ensure_year_wrapped(
  p_club_id uuid,
  p_year integer
)
RETURNS SETOF public.year_wrapped_stats
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Not authenticated' USING ERRCODE = '42501';
  END IF;

  IF NOT public.is_club_member(p_club_id) THEN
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
    WHERE s.player_id = v_uid
      AND s.club_id = p_club_id
      AND s.year = p_year
  ) THEN
    PERFORM pg_advisory_xact_lock(
      hashtextextended('year_wrapped:' || p_club_id::text || ':' || p_year::text, 0)
    );

    IF NOT EXISTS (
      SELECT 1 FROM public.year_wrapped_stats s
      WHERE s.player_id = v_uid
        AND s.club_id = p_club_id
        AND s.year = p_year
    ) THEN
      PERFORM public._year_wrapped_compute(p_club_id, p_year, false);
    END IF;
  END IF;

  RETURN QUERY
    SELECT s.*
    FROM public.year_wrapped_stats s
    WHERE s.player_id = v_uid
      AND s.club_id = p_club_id
      AND s.year = p_year;
END;
$function$;

REVOKE ALL ON FUNCTION public.ensure_year_wrapped(uuid, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ensure_year_wrapped(uuid, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.ensure_year_wrapped(uuid, integer) TO authenticated;

-- Claim writes the one-time launch row only after a snapshot exists.
CREATE OR REPLACE FUNCTION public.claim_year_wrapped_launch(
  p_club_id uuid,
  p_year integer
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_rows integer;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Not authenticated' USING ERRCODE = '42501';
  END IF;

  IF NOT public.is_club_member(p_club_id) THEN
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
    WHERE s.player_id = v_uid
      AND s.club_id = p_club_id
      AND s.year = p_year
  ) THEN
    RAISE EXCEPTION 'Year Wrapped snapshot is not ready' USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO public.year_wrapped_views (player_id, club_id, year)
  VALUES (v_uid, p_club_id, p_year)
  ON CONFLICT DO NOTHING;

  GET DIAGNOSTICS v_rows = ROW_COUNT;
  RETURN v_rows > 0;
END;
$function$;

REVOKE ALL ON FUNCTION public.claim_year_wrapped_launch(uuid, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.claim_year_wrapped_launch(uuid, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.claim_year_wrapped_launch(uuid, integer) TO authenticated;

-- Latest published year + whether this caller has launched it.
CREATE OR REPLACE FUNCTION public.get_year_wrapped_gate(
  p_club_id uuid
)
RETURNS TABLE (year integer, launched boolean)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT
    p.year,
    EXISTS (
      SELECT 1
      FROM public.year_wrapped_views v
      WHERE v.player_id = auth.uid()
        AND v.club_id = p.club_id
        AND v.year = p.year
    ) AS launched
  FROM public.year_wrapped_publications p
  JOIN public.clubs c ON c.id = p.club_id AND c.is_active
  WHERE p.club_id = p_club_id
    AND p.published_at <= now()
    AND auth.uid() IS NOT NULL
    AND public.is_club_member(p_club_id)
  ORDER BY p.year DESC
  LIMIT 1;
$function$;

REVOKE ALL ON FUNCTION public.get_year_wrapped_gate(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_year_wrapped_gate(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.get_year_wrapped_gate(uuid) TO authenticated;

-- Replay list: latest published year for every active club of the caller.
CREATE OR REPLACE FUNCTION public.get_year_wrapped_replays()
RETURNS TABLE (
  year integer,
  club_id uuid,
  club_slug text,
  club_name text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  WITH latest AS (
    SELECT DISTINCT ON (p.club_id)
      p.club_id,
      p.year
    FROM public.year_wrapped_publications p
    JOIN public.clubs c ON c.id = p.club_id AND c.is_active
    JOIN public.club_members cm
      ON cm.club_id = p.club_id
     AND cm.player_id = auth.uid()
     AND cm.is_active
    WHERE p.published_at <= now()
      AND auth.uid() IS NOT NULL
    ORDER BY p.club_id, p.year DESC
  )
  SELECT latest.year, c.id, c.slug, c.name
  FROM latest
  JOIN public.clubs c ON c.id = latest.club_id
  ORDER BY latest.year DESC, c.name ASC;
$function$;

REVOKE ALL ON FUNCTION public.get_year_wrapped_replays() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_year_wrapped_replays() TO service_role;
GRANT EXECUTE ON FUNCTION public.get_year_wrapped_replays() TO authenticated;
