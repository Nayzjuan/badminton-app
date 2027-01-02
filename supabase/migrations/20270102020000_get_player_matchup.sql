-- ============================================================
-- F-01 Matchup Card: personal history for the other three players
-- ============================================================
-- WHY: MatchAlert tells a player the strongest true fact about the
-- people in their match. The ledger tables refresh at session close
-- and after some corrections, so they can lag behind or omit a game
-- finished earlier tonight. This reads completed matches directly.
--
-- The action authenticates the caller, refuses unpublished matches
-- and non-roster callers, then passes the caller's own id. The
-- function is service_role-only, so no browser role can execute it
-- or use it to probe another player's history.
--
-- Hidden sessions are skipped except the current match's own
-- session, so sandbox games never leak into a club night.
-- Returns NULL for an unknown match, a non-roster player, or a
-- match that is not a full 2v2.
-- ============================================================

CREATE OR REPLACE FUNCTION public.get_player_matchup(
  p_match_id uuid,
  p_player_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_session_id uuid;
  v_club_id uuid;
  v_my_team text;
  v_team_a uuid[];
  v_team_b uuid[];
  v_result jsonb;
BEGIN
  SELECT m.session_id, s.club_id
    INTO v_session_id, v_club_id
  FROM public.matches m
  JOIN public.sessions s ON s.id = m.session_id
  WHERE m.id = p_match_id;

  IF v_session_id IS NULL OR v_club_id IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT mp.team
    INTO v_my_team
  FROM public.match_players mp
  WHERE mp.match_id = p_match_id
    AND mp.player_id = p_player_id;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  SELECT
    COALESCE(array_agg(mp.player_id ORDER BY mp.player_id)
      FILTER (WHERE mp.team = 'a'), '{}'::uuid[]),
    COALESCE(array_agg(mp.player_id ORDER BY mp.player_id)
      FILTER (WHERE mp.team = 'b'), '{}'::uuid[])
    INTO v_team_a, v_team_b
  FROM public.match_players mp
  WHERE mp.match_id = p_match_id;

  IF cardinality(v_team_a) <> 2 OR cardinality(v_team_b) <> 2 THEN
    RETURN NULL;
  END IF;

  WITH others AS (
    SELECT
      mp.player_id AS other_id,
      CASE WHEN mp.team = v_my_team THEN 'partner' ELSE 'opponent' END AS role
    FROM public.match_players mp
    WHERE mp.match_id = p_match_id
      AND mp.player_id <> p_player_id
  ),
  my_matches AS (
    SELECT
      m.id,
      m.completed_at,
      me.team AS my_team,
      m.team_a_score,
      m.team_b_score
    FROM public.matches m
    JOIN public.sessions s ON s.id = m.session_id
    JOIN public.match_players me ON me.match_id = m.id
      AND me.player_id = p_player_id
    WHERE m.status = 'completed'
      AND m.id <> p_match_id
      AND s.club_id = v_club_id
      AND (s.is_hidden = false OR m.session_id = v_session_id)
  ),
  person_games AS (
    SELECT
      o.other_id,
      o.role,
      mm.id,
      mm.completed_at,
      CASE WHEN mm.my_team = 'a' THEN mm.team_a_score ELSE mm.team_b_score END AS my_score,
      CASE WHEN mm.my_team = 'a' THEN mm.team_b_score ELSE mm.team_a_score END AS their_score
    FROM others o
    JOIN my_matches mm ON true
    JOIN public.match_players other ON other.match_id = mm.id
      AND other.player_id = o.other_id
    WHERE CASE WHEN o.role = 'partner' THEN other.team = mm.my_team
               ELSE other.team <> mm.my_team END
  ),
  person_results AS (
    SELECT
      pg.other_id,
      pg.role,
      pg.id,
      pg.completed_at,
      CASE WHEN pg.my_score > pg.their_score THEN 'win'
           WHEN pg.my_score = pg.their_score THEN 'draw'
           ELSE 'loss' END AS result
    FROM person_games pg
  ),
  person_agg AS (
    SELECT
      pr.other_id,
      pr.role,
      COUNT(*)::int AS games,
      COUNT(*) FILTER (WHERE pr.result = 'win')::int AS wins,
      (array_agg(pr.result ORDER BY pr.completed_at DESC NULLS LAST, pr.id DESC))[1]
        AS last_result,
      MAX(pr.completed_at) AS last_played_at
    FROM person_results pr
    GROUP BY pr.other_id, pr.role
  ),
  exact_matches AS (
    SELECT
      mm.id,
      mm.completed_at,
      CASE WHEN mm.my_team = 'a' THEN mm.team_a_score ELSE mm.team_b_score END AS my_score,
      CASE WHEN mm.my_team = 'a' THEN mm.team_b_score ELSE mm.team_a_score END AS their_score
    FROM my_matches mm
    JOIN (
      SELECT
        mp.match_id,
        COUNT(*) AS players,
        COALESCE(array_agg(mp.player_id ORDER BY mp.player_id)
          FILTER (WHERE mp.team = 'a'), '{}'::uuid[]) AS ta,
        COALESCE(array_agg(mp.player_id ORDER BY mp.player_id)
          FILTER (WHERE mp.team = 'b'), '{}'::uuid[]) AS tb
      FROM public.match_players mp
      WHERE mp.match_id IN (SELECT id FROM my_matches)
      GROUP BY mp.match_id
    ) r ON r.match_id = mm.id
    WHERE r.players = 4
      AND (
        (r.ta = v_team_a AND r.tb = v_team_b)
        OR (r.ta = v_team_b AND r.tb = v_team_a)
      )
  ),
  exact_agg AS (
    SELECT
      COUNT(*)::int AS games,
      COUNT(*) FILTER (WHERE em.my_score > em.their_score)::int AS wins,
      (array_agg(
        CASE WHEN em.my_score > em.their_score THEN 'win'
             WHEN em.my_score = em.their_score THEN 'draw'
             ELSE 'loss' END
        ORDER BY em.completed_at DESC NULLS LAST, em.id DESC
      ))[1] AS last_result
    FROM exact_matches em
  ),
  people_json AS (
    SELECT COALESCE(
      jsonb_agg(
        jsonb_build_object(
          'playerId', o.other_id,
          'role', o.role,
          'games', COALESCE(a.games, 0),
          'wins', COALESCE(a.wins, 0),
          'lastResult', a.last_result,
          'lastPlayedAt', a.last_played_at
        )
        ORDER BY o.other_id
      ),
      '[]'::jsonb
    ) AS people
    FROM others o
    LEFT JOIN person_agg a ON a.other_id = o.other_id
  )
  SELECT jsonb_build_object(
    'exact', jsonb_build_object(
      'games', e.games,
      'wins', e.wins,
      'lastResult', e.last_result
    ),
    'people', p.people
  )
    INTO v_result
  FROM exact_agg e
  CROSS JOIN people_json p;

  RETURN v_result;
END;
$$;

GRANT EXECUTE ON FUNCTION public.get_player_matchup(uuid, uuid) TO service_role;
REVOKE ALL ON FUNCTION public.get_player_matchup(uuid, uuid)
  FROM PUBLIC, anon, authenticated;
