-- ============================================================
-- Court release and match start share one court lock
-- ============================================================
-- WHY: releaseCourtAfterMatch checked for a live match and then wrote
-- the court available in a later statement. status_version does not
-- change when start_match_on_court sets an already in_use court back
-- to in_use, because the trigger increments only when status changes.
-- With MATCHMAKING_REMATCH_DEFER off, Call Next can seat a match on
-- that in_use court between the live-match check and the free write.
-- The free write then marks the court available while that match is
-- live, and a second Call Next can seat another match on the same court.
--
-- Start, release, and revert now lock the court row first. The release
-- frees the court only when the locked row is still in_use at the
-- observed version and no in_progress match is on it. A start refuses
-- when the locked court already has a different in_progress match. A
-- stuck in_use court with no live match can still be started, which is
-- the flag-off recovery path. A revert that would put a second live
-- match on the court detaches that reverted match in the same
-- transaction.
--
-- start_match_on_court and revert_match_to_active keep their
-- signatures, so CREATE OR REPLACE preserves the service_role grant.
-- ============================================================

CREATE OR REPLACE FUNCTION public.release_court_if_idle(
  p_session_id uuid,
  p_court_id uuid,
  p_status_version integer
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_status public.court_status;
  v_version integer;
BEGIN
  SELECT status, status_version
    INTO v_status, v_version
  FROM public.courts
  WHERE id = p_court_id
    AND session_id = p_session_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN false;
  END IF;

  IF v_status IS DISTINCT FROM 'in_use' OR v_version IS DISTINCT FROM p_status_version THEN
    RETURN false;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.matches
    WHERE session_id = p_session_id
      AND court_id = p_court_id
      AND status = 'in_progress'
  ) THEN
    RETURN false;
  END IF;

  UPDATE public.courts
  SET status = 'available'
  WHERE id = p_court_id
    AND session_id = p_session_id;

  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.release_court_if_idle(uuid, uuid, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.release_court_if_idle(uuid, uuid, integer)
  TO service_role;

CREATE OR REPLACE FUNCTION public.start_match_on_court(
  p_match_id          uuid,
  p_session_id        uuid,
  p_court_id          uuid,
  p_trigger           text,
  p_actor_type        text,
  p_actor_id          uuid,
  p_actor_name        text,
  p_trigger_match_id  uuid,
  p_trigger_actor_id  uuid,
  p_trigger_actor_name text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_match      public.matches%ROWTYPE;
  v_updated    int;
  v_court_flip int;
  v_event_id   uuid;
  v_roster     jsonb;
  v_court_name text;
BEGIN
  IF p_trigger IS NULL OR p_trigger NOT IN ('call_next', 'after_score', 'after_cancel') THEN
    RETURN jsonb_build_object('success', false, 'error', 'Invalid trigger.');
  END IF;

  IF p_trigger = 'call_next' THEN
    IF p_actor_type IS DISTINCT FROM 'organizer' OR p_actor_id IS NULL THEN
      RETURN jsonb_build_object('success', false, 'error', 'Call next requires an organizer actor.');
    END IF;
  ELSE
    IF p_actor_type IS DISTINCT FROM 'system' OR p_actor_id IS NOT NULL THEN
      RETURN jsonb_build_object('success', false, 'error', 'Automatic start must be system with a null actor id.');
    END IF;
    IF p_trigger_match_id IS NULL THEN
      RETURN jsonb_build_object('success', false, 'error', 'Automatic start requires the triggering match.');
    END IF;
  END IF;

  -- Lock the court before the match so this start and release_court_if_idle
  -- take the same lock order. The occupancy check is under that lock.
  PERFORM 1
  FROM public.courts
  WHERE id = p_court_id AND session_id = p_session_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'code', 'court_mismatch', 'error', 'Court does not belong to this session.');
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.matches
    WHERE session_id = p_session_id
      AND court_id = p_court_id
      AND status = 'in_progress'
      AND id IS DISTINCT FROM p_match_id
  ) THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'court_occupied',
      'error', 'That court already has a match.'
    );
  END IF;

  SELECT * INTO v_match
  FROM public.matches
  WHERE id = p_match_id
    AND session_id = p_session_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Match not found.');
  END IF;

  IF v_match.status IS DISTINCT FROM 'pending' OR v_match.is_published IS NOT TRUE THEN
    RETURN jsonb_build_object('success', false, 'code', 'already_promoted', 'error', 'Match is not a published pending match.');
  END IF;

  UPDATE public.matches
  SET court_id   = p_court_id,
      status     = 'in_progress',
      started_at = now()
  WHERE id = p_match_id
    AND session_id = p_session_id
    AND status = 'pending'
    AND is_published = true;

  GET DIAGNOSTICS v_updated = ROW_COUNT;
  IF v_updated = 0 THEN
    RETURN jsonb_build_object('success', false, 'code', 'already_promoted', 'error', 'Match was already promoted.');
  END IF;

  UPDATE public.courts
  SET status = 'in_use'
  WHERE id = p_court_id
    AND session_id = p_session_id;
  GET DIAGNOSTICS v_court_flip = ROW_COUNT;
  IF v_court_flip = 0 THEN
    RAISE EXCEPTION 'COURT_MISMATCH';
  END IF;

  UPDATE public.queue_entries qe
  SET status = 'playing'
  FROM public.match_players mp
  WHERE mp.match_id = p_match_id
    AND qe.session_id = p_session_id
    AND qe.player_id = mp.player_id
    AND qe.status <> 'left';

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'team', mp.team,
        'player_id', mp.player_id,
        'player_name', public._player_name(mp.player_id)
      )
      ORDER BY mp.team, mp.player_id
    ),
    '[]'::jsonb
  )
  INTO v_roster
  FROM public.match_players mp
  WHERE mp.match_id = p_match_id;

  SELECT c.name INTO v_court_name
  FROM public.courts c
  WHERE c.id = p_court_id;

  BEGIN
    v_event_id := public.record_match_event(
      p_match_id,
      p_session_id,
      'started',
      'draft',
      p_actor_type,
      p_actor_id,
      p_actor_name,
      '[]'::jsonb,
      jsonb_build_object(
        'trigger', p_trigger,
        'court_id', p_court_id,
        'court_name', v_court_name,
        'roster', v_roster,
        'trigger_match_id', p_trigger_match_id,
        'trigger_actor_id', p_trigger_actor_id,
        'trigger_actor_name', p_trigger_actor_name
      )
    );
  EXCEPTION WHEN unique_violation THEN
    v_event_id := public.record_match_event(
      p_match_id,
      p_session_id,
      'started',
      'draft',
      p_actor_type,
      p_actor_id,
      p_actor_name,
      '[]'::jsonb,
      jsonb_build_object(
        'trigger', p_trigger,
        'court_id', p_court_id,
        'court_name', v_court_name,
        'roster', v_roster,
        'trigger_match_id', p_trigger_match_id,
        'trigger_actor_id', p_trigger_actor_id,
        'trigger_actor_name', p_trigger_actor_name
      )
    );
  END;

  RETURN jsonb_build_object(
    'success', true,
    'match_id', p_match_id,
    'event_id', v_event_id
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.revert_match_to_active(
  p_match_id uuid,
  p_session_id uuid
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_court_id uuid;
  v_locked_court uuid;
BEGIN
  SELECT court_id
    INTO v_court_id
  FROM public.matches
  WHERE id = p_match_id
    AND session_id = p_session_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'MATCH_NOT_FOUND';
  END IF;

  -- Lock the court before the match, the same order start_match_on_court
  -- and release_court_if_idle use. An uncommitted revert used to be
  -- invisible to those occupancy checks.
  IF v_court_id IS NOT NULL THEN
    PERFORM 1
    FROM public.courts
    WHERE id = v_court_id
      AND session_id = p_session_id
    FOR UPDATE;
  END IF;

  PERFORM id
  FROM public.matches
  WHERE id = p_match_id
    AND session_id = p_session_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'MATCH_NOT_FOUND';
  END IF;

  SELECT court_id
    INTO v_locked_court
  FROM public.matches
  WHERE id = p_match_id
    AND session_id = p_session_id;

  IF v_locked_court IS NOT NULL AND v_locked_court IS DISTINCT FROM v_court_id THEN
    PERFORM 1
    FROM public.courts
    WHERE id = v_locked_court
      AND session_id = p_session_id
    FOR UPDATE;
    v_court_id := v_locked_court;
  ELSE
    v_court_id := v_locked_court;
  END IF;

  UPDATE public.matches
  SET status = 'in_progress',
      team_a_score = NULL,
      team_b_score = NULL,
      completed_at = NULL,
      started_at = now()
  WHERE id = p_match_id;

  IF v_court_id IS NOT NULL AND EXISTS (
    SELECT 1
    FROM public.matches
    WHERE session_id = p_session_id
      AND court_id = v_court_id
      AND status = 'in_progress'
      AND id IS DISTINCT FROM p_match_id
  ) THEN
    UPDATE public.matches
    SET court_id = NULL
    WHERE id = p_match_id;
  ELSIF v_court_id IS NOT NULL THEN
    -- Seat the court in the same locked transaction. Leaving it available
    -- lets Call Next claim it; the follow-up JS then sees in_use and
    -- detaches this live match.
    UPDATE public.courts
    SET status = 'in_use'
    WHERE id = v_court_id
      AND session_id = p_session_id
      AND status IS DISTINCT FROM 'closed';
  END IF;

  UPDATE public.queue_entries qe
  SET status = 'playing',
      games_played = GREATEST(0, qe.games_played - 1)
  FROM public.match_players mp
  WHERE mp.match_id = p_match_id
    AND qe.session_id = p_session_id
    AND qe.player_id = mp.player_id
    AND qe.status = 'waiting';

  RETURN 'ok';
END;
$$;
