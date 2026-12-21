-- ============================================================
-- Club PIN lookup — club owner/admin recovery for players not in tonight's queue
-- ============================================================
-- Adds:
--   1. club_members.deactivation_kind ('self' | 'admin') so an admin Restore of
--      a voluntary leaver does not re-enable PIN recovery. leaveClub stamps
--      'self'; removeMember stamps 'admin'; a player re-enrolling clears it.
--   2. club_member_deactivate's new p_deactivation_kind argument. The RPC is
--      shared by leaveClub and removeMember, so the caller must say which kind.
--   3. club_pin_lookups: append-only audit + rate-limit log (never a PIN).
--   4. club_pin_lookup_record_and_check: one locked RPC that counts both the
--      club arm (survives an admin reconnect) and the global actor arm, then
--      inserts only when admitted.
--   5. club_pin_lookup_read / club_pin_lookup_reset: the PIN access itself,
--      re-asserting actor role, target eligibility and hierarchy in the same
--      statement (supabase-js cannot express an EXISTS on another table in a
--      .select / .update chain).
--
-- Hand-applied; merging ships TypeScript only.
-- ============================================================

-- ── 1. club_members.deactivation_kind ─────────────────────────

alter table public.club_members
  add column if not exists deactivation_kind text;

-- Pre-existing inactive rows have no recorded reason. Default them to 'admin'
-- (the Restore-recoverable kind) so an accidental removal is not stranded;
-- existing active rows stay NULL.
update public.club_members
   set deactivation_kind = 'admin'
 where is_active = false
   and deactivation_kind is null;

do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conname = 'club_members_deactivation_kind_check'
       and conrelid = 'public.club_members'::regclass
  ) then
    alter table public.club_members
      add constraint club_members_deactivation_kind_check
      check (deactivation_kind is null or deactivation_kind in ('self', 'admin'));
  end if;
end $$;

-- ── 2. club_member_deactivate: explicit deactivation kind ─────
--
-- The old 3-arg signature is DROPPED (CREATE OR REPLACE cannot add an
-- argument). The defaults keep an old caller working during the deploy window;
-- the app passes the kind explicitly.

drop function if exists public.club_member_deactivate(uuid, uuid, text);

create function public.club_member_deactivate(
  p_club_id           uuid,
  p_member_id         uuid,
  p_expected_role     text default null,
  p_deactivation_kind text default 'admin'
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_role        text;
  v_owner_count int;
  v_kind        text := coalesce(p_deactivation_kind, 'admin');
begin
  perform pg_advisory_xact_lock(hashtextextended(p_club_id::text, 0));

  select role into v_role
  from club_members
  where id = p_member_id and club_id = p_club_id and is_active = true
  for update;

  if not found then
    return jsonb_build_object('success', false, 'reason', 'not_found');
  end if;

  -- Re-check the app-layer hierarchy decision under the lock: if the target's
  -- role changed since the caller validated canManageTarget, abort.
  if p_expected_role is not null and v_role <> p_expected_role then
    return jsonb_build_object('success', false, 'reason', 'role_changed');
  end if;

  if v_role = 'owner' then
    select count(*) into v_owner_count
    from club_members
    where club_id = p_club_id and role = 'owner' and is_active = true;

    if v_owner_count <= 1 then
      return jsonb_build_object('success', false, 'reason', 'only_owner');
    end if;
  end if;

  update club_members
  set is_active = false,
      deactivation_kind = v_kind
  where id = p_member_id and club_id = p_club_id;

  return jsonb_build_object('success', true, 'reason', 'ok');
end;
$$;

-- Function EXECUTE: grant service_role FIRST, then revoke. On a from-scratch
-- replay proacl is NULL and revoking PUBLIC first would strip service_role too.
grant execute on function public.club_member_deactivate(uuid, uuid, text, text)
  to service_role;
revoke all on function public.club_member_deactivate(uuid, uuid, text, text)
  from public, anon, authenticated;

-- ── 3. club_pin_lookups — append-only audit + limiter log ────

create table if not exists public.club_pin_lookups (
  id               uuid primary key default gen_random_uuid(),
  club_id          uuid not null references public.clubs(id) on delete cascade,
  actor_user_id    uuid not null,
  target_player_id uuid not null,
  kind             text not null check (kind in ('reveal', 'reset', 'google')),
  created_at       timestamptz not null default now()
);

create index if not exists idx_club_pin_lookups_club_created
  on public.club_pin_lookups (club_id, created_at desc);
create index if not exists idx_club_pin_lookups_actor_created
  on public.club_pin_lookups (actor_user_id, created_at desc);

alter table public.club_pin_lookups enable row level security;
-- No policies: the ACL + SECURITY DEFINER RPCs are the only gate.

-- Relations have no PUBLIC default-exposure trap, but revoke-all-then-grant
-- states the intent instead of inheriting ALTER DEFAULT PRIVILEGES (prod and
-- local differ). Name every role.
revoke all on table public.club_pin_lookups
  from public, anon, authenticated, service_role;
grant insert, select, delete on table public.club_pin_lookups to service_role;

-- ── 4. Atomic limiter — club arm + global actor arm ───────────
--
-- Locks are taken in a stable global order: actor first (its arm is
-- cross-club), then club. Always the same order so two clubs cannot deadlock.
-- Over-limit attempts are rejected WITHOUT inserting, so the window drains.

create function public.club_pin_lookup_record_and_check(
  p_club_id          uuid,
  p_actor_user_id    uuid,
  p_target_player_id uuid,
  p_kind             text
)
returns table (admitted boolean, lookup_id uuid)
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_window      constant interval := interval '15 minutes';
  v_club_count  bigint;
  v_actor_count bigint;
  v_id          uuid;
begin
  if p_kind is null or p_kind not in ('reveal', 'reset', 'google') then
    return query select false, null::uuid;
    return;
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_actor_user_id::text, 0));
  perform pg_advisory_xact_lock(hashtextextended(p_club_id::text, 0));

  select count(*) into v_club_count
  from public.club_pin_lookups
  where club_id = p_club_id
    and created_at >= now() - v_window;

  select count(*) into v_actor_count
  from public.club_pin_lookups
  where actor_user_id = p_actor_user_id
    and created_at >= now() - v_window;

  if v_club_count >= 60 or v_actor_count >= 30 then
    return query select false, null::uuid;
    return;
  end if;

  insert into public.club_pin_lookups
    (club_id, actor_user_id, target_player_id, kind)
  values
    (p_club_id, p_actor_user_id, p_target_player_id, p_kind)
  returning id into v_id;

  return query select true, v_id;
end;
$$;

grant execute on function public.club_pin_lookup_record_and_check(uuid, uuid, uuid, text)
  to service_role;
revoke all on function public.club_pin_lookup_record_and_check(uuid, uuid, uuid, text)
  from public, anon, authenticated;

-- ── 5. PIN access — one statement re-asserts the whole gate ───
--
-- Actor role, target eligibility (active + deactivation_kind IS NULL) and the
-- hierarchy all live in the SAME statement as the pin read / write, so a
-- reconnect or role change between the earlier authorize and this access
-- cannot hit a tombstone or exceed the caller's authority.
--
-- Returns (allowed, pin):
--   read:  allowed=false -> deny; allowed=true + pin null -> no PIN
--   reset: allowed=false -> deny; allowed=true + pin null -> the generated
--          value equalled the current PIN (pin IS DISTINCT FROM arm) -> retry

create function public.club_pin_lookup_read(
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
          and a.deactivation_kind is null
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

grant execute on function public.club_pin_lookup_read(uuid, uuid, uuid) to service_role;
revoke all on function public.club_pin_lookup_read(uuid, uuid, uuid)
  from public, anon, authenticated;

create function public.club_pin_lookup_reset(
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
          and a.deactivation_kind is null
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

grant execute on function public.club_pin_lookup_reset(uuid, uuid, uuid, text) to service_role;
revoke all on function public.club_pin_lookup_reset(uuid, uuid, uuid, text)
  from public, anon, authenticated;

-- ── 6. Closing assertions ─────────────────────────────────────
--
-- Assert EFFECTIVE privileges, not merely the absence of a policy: a local
-- default that withholds SELECT from authenticated would make a negative
-- check a tautology without this executable contract.

do $$
declare
  v_rel regclass := 'public.club_pin_lookups'::regclass;
begin
  if not (select c.relrowsecurity from pg_class c where c.oid = v_rel) then
    raise exception 'club_pin_lookups: RLS is not enabled';
  end if;

  if exists (select 1 from pg_policy where polrelid = v_rel) then
    raise exception 'club_pin_lookups: expected NO RLS policies';
  end if;

  if has_table_privilege('anon', v_rel, 'SELECT')
     or has_table_privilege('anon', v_rel, 'INSERT')
     or has_table_privilege('anon', v_rel, 'UPDATE')
     or has_table_privilege('anon', v_rel, 'DELETE')
     or has_table_privilege('anon', v_rel, 'TRUNCATE') then
    raise exception 'club_pin_lookups: anon must hold no table privilege';
  end if;

  if has_table_privilege('authenticated', v_rel, 'SELECT')
     or has_table_privilege('authenticated', v_rel, 'INSERT')
     or has_table_privilege('authenticated', v_rel, 'UPDATE')
     or has_table_privilege('authenticated', v_rel, 'DELETE')
     or has_table_privilege('authenticated', v_rel, 'TRUNCATE') then
    raise exception 'club_pin_lookups: authenticated must hold no table privilege';
  end if;

  if not has_table_privilege('service_role', v_rel, 'INSERT')
     or not has_table_privilege('service_role', v_rel, 'SELECT')
     or not has_table_privilege('service_role', v_rel, 'DELETE') then
    raise exception 'club_pin_lookups: service_role must hold INSERT, SELECT, DELETE';
  end if;

  if has_table_privilege('service_role', v_rel, 'UPDATE')
     or has_table_privilege('service_role', v_rel, 'TRUNCATE') then
    raise exception 'club_pin_lookups: service_role must NOT hold UPDATE or TRUNCATE';
  end if;

  if has_function_privilege('anon', 'public.club_pin_lookup_record_and_check(uuid, uuid, uuid, text)', 'EXECUTE')
     or has_function_privilege('authenticated', 'public.club_pin_lookup_record_and_check(uuid, uuid, uuid, text)', 'EXECUTE') then
    raise exception 'club_pin_lookup_record_and_check: anon/authenticated must not execute';
  end if;
  if not has_function_privilege('service_role', 'public.club_pin_lookup_record_and_check(uuid, uuid, uuid, text)', 'EXECUTE') then
    raise exception 'club_pin_lookup_record_and_check: service_role must execute';
  end if;

  if has_function_privilege('anon', 'public.club_pin_lookup_read(uuid, uuid, uuid)', 'EXECUTE')
     or has_function_privilege('authenticated', 'public.club_pin_lookup_read(uuid, uuid, uuid)', 'EXECUTE') then
    raise exception 'club_pin_lookup_read: anon/authenticated must not execute';
  end if;
  if not has_function_privilege('service_role', 'public.club_pin_lookup_read(uuid, uuid, uuid)', 'EXECUTE') then
    raise exception 'club_pin_lookup_read: service_role must execute';
  end if;

  if has_function_privilege('anon', 'public.club_pin_lookup_reset(uuid, uuid, uuid, text)', 'EXECUTE')
     or has_function_privilege('authenticated', 'public.club_pin_lookup_reset(uuid, uuid, uuid, text)', 'EXECUTE') then
    raise exception 'club_pin_lookup_reset: anon/authenticated must not execute';
  end if;
  if not has_function_privilege('service_role', 'public.club_pin_lookup_reset(uuid, uuid, uuid, text)', 'EXECUTE') then
    raise exception 'club_pin_lookup_reset: service_role must execute';
  end if;
end $$;
