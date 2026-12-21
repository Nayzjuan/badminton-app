-- ============================================================
-- Club PIN lookup — align the PIN RPCs with the app-layer actor gate
-- ============================================================
-- 20261221000000 gated the ACTOR on club_members.deactivation_kind IS NULL
-- inside club_pin_lookup_read / club_pin_lookup_reset, but the app-layer
-- authorize gate (`getClubRole`, active-only) and the admin UI do not filter
-- the actor on that column. A restored self-leaver who is still an active
-- owner/admin therefore passed the app gate, consumed a limiter slot and wrote
-- a reveal audit row before the RPC answered allowed=false ("Not allowed.").
--
-- getClubRole is the app-layer authority for "is an active owner/admin" and
-- other admin actions (remove/restore/role change) already trust it. Drop the
-- extra actor-side deactivation_kind filter from the two PIN RPCs so the app
-- gate and the RPC gate agree. The TARGET is still required to be active AND
-- deactivation_kind IS NULL, and the actor must still be an active owner/admin.
--
-- CREATE OR REPLACE preserves the existing function owner / ACL / grants.
-- ============================================================

create or replace function public.club_pin_lookup_read(
  p_club_id       uuid,
  p_actor_user_id uuid,
  p_player_id     uuid
)
returns table (allowed boolean, pin text)
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
begin
  return query
  with eligible as (
    select p.id
    from public.profiles p
    join public.club_members t
      on t.player_id = p.id
     and t.club_id = p_club_id
     and t.is_active
     and t.deactivation_kind is null
    where p.id = p_player_id
      and exists (
        select 1
        from public.club_members a
        where a.club_id = p_club_id
          and a.player_id = p_actor_user_id
          and a.is_active
          and a.role in ('owner', 'admin')
          and (
            p_actor_user_id = p.id
            or a.role = 'owner'
            or (a.role = 'admin' and t.role = 'member')
          )
      )
  )
  select exists (select 1 from eligible) as allowed,
         (select p.pin from public.profiles p where p.id in (select id from eligible)) as pin;
end;
$$;

create or replace function public.club_pin_lookup_reset(
  p_club_id       uuid,
  p_actor_user_id uuid,
  p_player_id     uuid,
  p_new_pin       text
)
returns table (allowed boolean, pin text)
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
begin
  return query
  with eligible as (
    select p.id
    from public.profiles p
    join public.club_members t
      on t.player_id = p.id
     and t.club_id = p_club_id
     and t.is_active
     and t.deactivation_kind is null
    where p.id = p_player_id
      and exists (
        select 1
        from public.club_members a
        where a.club_id = p_club_id
          and a.player_id = p_actor_user_id
          and a.is_active
          and a.role in ('owner', 'admin')
          and (
            p_actor_user_id = p.id
            or a.role = 'owner'
            or (a.role = 'admin' and t.role = 'member')
          )
      )
  ),
  updated as (
    update public.profiles p
       set pin = p_new_pin
     where p.id in (select id from eligible)
       and p.pin is distinct from p_new_pin
    returning p.pin
  )
  select exists (select 1 from eligible) as allowed,
         (select u.pin from updated u limit 1) as pin;
end;
$$;

do $$
begin
  if not has_function_privilege('service_role', 'public.club_pin_lookup_read(uuid, uuid, uuid)', 'EXECUTE') then
    raise exception 'club_pin_lookup_read: service_role must execute';
  end if;
  if has_function_privilege('anon', 'public.club_pin_lookup_read(uuid, uuid, uuid)', 'EXECUTE')
     or has_function_privilege('authenticated', 'public.club_pin_lookup_read(uuid, uuid, uuid)', 'EXECUTE') then
    raise exception 'club_pin_lookup_read: anon/authenticated must not execute';
  end if;
  if not has_function_privilege('service_role', 'public.club_pin_lookup_reset(uuid, uuid, uuid, text)', 'EXECUTE') then
    raise exception 'club_pin_lookup_reset: service_role must execute';
  end if;
  if has_function_privilege('anon', 'public.club_pin_lookup_reset(uuid, uuid, uuid, text)', 'EXECUTE')
     or has_function_privilege('authenticated', 'public.club_pin_lookup_reset(uuid, uuid, uuid, text)', 'EXECUTE') then
    raise exception 'club_pin_lookup_reset: anon/authenticated must not execute';
  end if;
end $$;
