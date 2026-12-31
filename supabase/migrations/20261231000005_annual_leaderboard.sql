-- ============================================================================
-- Annual leaderboard read path.
--
-- The leaderboard's former All-Time tab becomes a Manila-calendar-year board.
-- These are live, additive reads over completed matches. The lifetime
-- v_alltime_leaderboard_mat and refresh_alltime_leaderboard() stay untouched:
-- Wrapped awards still consume them.
--
-- Both functions are service-role-only. The calling server action authorizes
-- the user and resolves the explicit club allowlist before calling them; the
-- functions never accept a null or empty scope as "all clubs".
-- ============================================================================

create or replace function public.get_year_leaderboard(
  p_year integer,
  p_club_ids uuid[]
)
returns table (
  player_id uuid,
  display_name text,
  games_played integer,
  wins integer,
  losses integer,
  points_for integer,
  points_against integer,
  point_diff integer
)
language sql
stable
security invoker
set search_path to 'public', 'pg_temp'
as $function$
  with bounds as (
    select make_timestamptz(p_year, 1, 1, 0, 0, 0, 'Asia/Manila') as start_at,
           make_timestamptz(p_year + 1, 1, 1, 0, 0, 0, 'Asia/Manila') as end_at
  ),
  match_results as (
    select
      mh.player_id,
      case
        when (mh.team = 'a'::bpchar and mh.team_a_score > mh.team_b_score)
          or (mh.team = 'b'::bpchar and mh.team_b_score > mh.team_a_score)
        then 1 else 0
      end as won,
      case
        when mh.team = 'a'::bpchar then coalesce(mh.team_a_score, 0)
        else coalesce(mh.team_b_score, 0)
      end as pts_for,
      case
        when mh.team = 'a'::bpchar then coalesce(mh.team_b_score, 0)
        else coalesce(mh.team_a_score, 0)
      end as pts_against
    from public.v_match_history mh
    join public.sessions s on s.id = mh.session_id
    cross join bounds b
    where p_year between 2000 and 2100
      and coalesce(cardinality(p_club_ids), 0) > 0
      and mh.match_status = 'completed'::public.match_status
      and mh.club_id = any(p_club_ids)
      and s.is_hidden = false
      and mh.completed_at >= b.start_at
      and mh.completed_at < b.end_at
  )
  select
    mr.player_id,
    p.display_name,
    count(*)::integer as games_played,
    sum(mr.won)::integer as wins,
    (count(*) - sum(mr.won))::integer as losses,
    sum(mr.pts_for)::integer as points_for,
    sum(mr.pts_against)::integer as points_against,
    (sum(mr.pts_for) - sum(mr.pts_against))::integer as point_diff
  from match_results mr
  join public.profiles p on p.id = mr.player_id
  group by mr.player_id, p.display_name;
$function$;

create or replace function public.get_leaderboard_years(
  p_club_ids uuid[]
)
returns table (
  year integer
)
language sql
stable
security invoker
set search_path to 'public', 'pg_temp'
as $function$
  with scope as (
    select distinct club_id
    from unnest(p_club_ids) as club_id
    where coalesce(cardinality(p_club_ids), 0) > 0
  ),
  data_years as (
    select distinct
      extract(year from (mh.completed_at at time zone 'Asia/Manila'))::integer as year
    from public.v_match_history mh
    join public.sessions s on s.id = mh.session_id
    join scope sc on sc.club_id = mh.club_id
    where mh.match_status = 'completed'::public.match_status
      and s.is_hidden = false
      and mh.completed_at is not null
  ),
  all_years as (
    select year from data_years
    union
    select extract(year from (now() at time zone 'Asia/Manila'))::integer as year
    where exists (select 1 from scope)
  )
  select year from all_years order by year desc;
$function$;

-- Grant-first ordering is deliberate. On a from-scratch database a function
-- is created with proacl NULL, so PUBLIC is its only grantee; revoking PUBLIC
-- before granting service_role would take service_role's only EXECUTE away.
grant execute on function public.get_year_leaderboard(integer, uuid[]) to service_role;
revoke execute on function public.get_year_leaderboard(integer, uuid[]) from public, anon, authenticated;

grant execute on function public.get_leaderboard_years(uuid[]) to service_role;
revoke execute on function public.get_leaderboard_years(uuid[]) from public, anon, authenticated;

do $$
begin
  if not has_function_privilege(
    'service_role',
    'public.get_year_leaderboard(integer, uuid[])'::regprocedure,
    'EXECUTE'
  ) then
    raise exception 'service_role lost EXECUTE on get_year_leaderboard';
  end if;

  if not has_function_privilege(
    'service_role',
    'public.get_leaderboard_years(uuid[])'::regprocedure,
    'EXECUTE'
  ) then
    raise exception 'service_role lost EXECUTE on get_leaderboard_years';
  end if;

  if has_function_privilege(
      'anon',
      'public.get_year_leaderboard(integer, uuid[])'::regprocedure,
      'EXECUTE'
    )
    or has_function_privilege(
      'authenticated',
      'public.get_year_leaderboard(integer, uuid[])'::regprocedure,
      'EXECUTE'
    )
    or has_function_privilege(
      'anon',
      'public.get_leaderboard_years(uuid[])'::regprocedure,
      'EXECUTE'
    )
    or has_function_privilege(
      'authenticated',
      'public.get_leaderboard_years(uuid[])'::regprocedure,
      'EXECUTE'
    ) then
    raise exception 'a browser role can execute the annual leaderboard functions';
  end if;
end $$;
