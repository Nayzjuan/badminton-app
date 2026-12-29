# How club identity works

Present-tense description of implemented behaviour. **Source of truth for schema:** `src/types/database.ts` (`Club`, `ClubMember`, `ClubInvite`, `Profile`, `Session`, `SessionOrganizer`, `PUBLIC_PROFILE_COLUMNS`, `PUBLIC_SESSION_COLUMNS`). **Tenant reads/guards:** `src/lib/clubs.ts`. **Membership mutations:** `src/app/actions/clubs.ts`. **Player identity:** `src/app/actions/auth.ts` (`signInAnonymously`, `reconnectPlayer`). **Organizer gate:** `src/app/actions/_shared.ts` (`isSessionOrganizer`, `isPlayerInSessionScope`). **PIN mint:** `src/lib/pin.ts` (`generatePin`). **OAuth provision:** `src/lib/oauth-provision.ts`. **Rename:** `src/app/actions/rename.ts`, `src/lib/rename-gate.ts`. **Paths:** `src/lib/club-paths.ts`.

Integration with the rest of the app: `APP_MANIFEST.md` §3.8 / §3.8a–c / §3.17 / §11 (via `DOC_INDEX.md`). Index of all slices: `docs/FEATURE_MAP.md`.

This file does not propose changes. It describes the code on this tree. If a cited symbol is missing from `src/`, this file is wrong — not the tree.

**Not in this tree (do not invent them):** `src/app/actions/club-pin-lookup.ts`, `src/lib/club-permissions.ts`, `ClubPinLookupSheet`, table `club_pin_lookups`, RPCs `club_pin_lookup_record_and_check` / `club_pin_lookup_read` / `club_pin_lookup_reset`. `APP_MANIFEST.md` describes club-scoped PIN lookup as live; those action/lib paths are absent — organizer PIN recovery on this tree is **session-scoped** (`getPlayerPin` / `resetPlayerPin` in `src/app/actions/profile.ts`). `club_members.deactivation_kind` is typed in `database.ts` (prod column); leave/remove flows here use `club_member_deactivate` without app code setting the column directly on this tree.

---

## 1. What this slice is

A player is a Supabase Auth user plus a `profiles` row (same UUID). A club is the tenant. A session always belongs to one club (`sessions.club_id` NOT NULL). Organizer rights are a **three-path** predicate, not a single column.

```mermaid
flowchart TB
  QR["/j/[sessionId] or /c/[slug]/join"] --> Auth{Has cookie?}
  Auth -->|no| Login["Anonymous register or reconnect or Google"]
  Auth -->|yes| Join[completeRegistrationJoinAction]
  Login --> Join
  Join --> Enroll[ensureClubMembership]
  Enroll --> Queue[joinQueueAction]
  Queue --> Play["/c/[slug]/play/[sessionId]"]

  Pass[Typed passcode] --> CoJoin[joinAsCoOrganizer]
  Token["/o/[token]"] --> Redeem[redeemCoOrganizerInvite]
  CoJoin --> EnrollCo[ensureClubMembershipById]
  Redeem --> EnrollCo
  EnrollCo --> Admit[admit_session_organizer]
  Admit --> Org["/c/[slug]/organizer/[sessionId]"]
```

---

## 2. Tenant model

Shared-schema multi-tenancy. Default club is CHILLAX (display name; seeded as `Legacy` and renamed while the slug stayed `legacy`). `clubs.slug` is the URL id under `/c/[slug]`. Slug shape matches the SQL CHECK: `src/lib/club-slug.ts` (`CLUB_SLUG_RE`, `slugifyClubName`, `isValidClubSlug`) — 3–50 chars, lowercase alphanumeric words joined by single hyphens.

| Table | RLS | Who reads it |
|---|---|---|
| `clubs` | Enabled, no policies (deny-all) | Service role only (`createServiceClient`) |
| `club_invites` | Deny-all | Service role only |
| `club_members` | SELECT policy `club_members_select` (`player_id = auth.uid()` OR `is_club_member(club_id)`); no INSERT/UPDATE/DELETE policies | App **writes** still go through the service role. `src/lib/clubs.ts` also reads via service role. Policy: `supabase/migrations/20260702000002_club_members_select_policy.sql` |

`ClubRole` is `"owner" | "admin" | "member"`. Soft-offboard is `club_members.is_active = false`. Prod also has nullable `deactivation_kind` (`'self' | 'admin'`) on `club_members`; the row type includes it. App actions on this tree do not read it for PIN eligibility.

Unique membership: `(club_id, player_id)`. `ensureClubMembership` uses that uniqueness as the concurrency net.

Platform-owner (create clubs, see `/clubs` hub): `src/lib/platform.ts` (`isPlatformOwner`). IDs from server-only `PLATFORM_OWNER_IDS` (comma-separated), with a baked-in fallback so the gate cannot fail open.

---

## 3. Routing and gates

Path builders (the only interpolators): `src/lib/club-paths.ts` — `clubBase`, `clubPlay`, `clubOrganizer`, `clubAdmin`, `clubTv`, `clubWrapped`, `clubLeaderboard`, `clubJoin`, `sessionShare` (`/j/[id]`), `sessionCoOrgShare` (`/o/[token]`).

| Route | Gate |
|---|---|
| `/c/[slug]` layout | Resolve slug (`getClubBySlug`); unknown → `notFound()`. No auth. |
| `/c/[slug]/(app)/*` (lobby, admin, in-app leaderboard) | `requireClubMembership` + `enforceRenameGateForUser` + chrome |
| `/c/[slug]/(full)/*` (play / organizer dashboards) | Same membership + rename gate, no chrome |
| `/c/[slug]/tv/*`, `/c/[slug]/join/*` | Public (root layout 404 only) |
| `/c/[slug]/wrapped/*` | Public (root layout 404 only); cross-checks `session.club_id` (404 on mismatch) |
| `/clubs`, `/clubs/new` | Platform owner |
| `/clubs/join?invite=` | Authenticated invite redeem |
| `/play/[sessionId]`, `/organizer/[sessionId]` | Legacy shims: Next `redirect()` (307) to `/c/<slug>/…`. Middleware join-URL repair is the 308. |

`requireClubMembership` (`src/lib/clubs.ts`): unauthenticated → `redirect("/")`; unknown slug → `notFound()`; not an **active** member of **this** club → `redirect("/play")` (not `/clubs`). `(app)/layout.tsx` comments that still say `/clubs` are stale; the function is the authority.

Session pages cross-check `session.club_id === club.id` (404 on mismatch). Closed sessions bounce off the live command center / player dashboard.

**RSC publication rule.** Importing a `"use server"` module from a `page.tsx` registers **every export** of that module as a server action on that route. The legacy organizer shim therefore uses a **local** `isSessionOrganizerLocal` instead of importing `isSessionOrganizer` from `src/app/actions/_shared.ts`. Tenancy predicates used from RSC live in `src/lib/clubs.ts` (`import "server-only"`), not in action modules.

**Shim enroll (tenancy audit #5).** Legacy `/play/[id]` and `/organizer/[id]` call `ensureClubMembership` only on a participation signal:

- Organizer shim: local three-path organizer check (people who can already act as organizers, including a `session_organizers` row from `joinAsCoOrganizer` / `redeemCoOrganizerInvite`). Those two writers also enroll via `ensureClubMembershipById` from the `club_id` embedded in their session read; the shim still covers a historical organizer row with no membership.
- Play shim: a `queue_entries` row for `(sessionId, user.id)` on the **service** client (RLS is membership-derived, so the caller’s own client cannot see the walk-in row).

A failed enroll **write** (`write_failed` / `club_not_found`) diverts to `/play`. A failed enroll **read** (`read_failed`) still forwards — diverting would bounce a real member on a blip. Shims match `reason` by name (allowlist), so a new reason forwards until it opts in. Tests: `tests/unit/tenancy-session-binding.test.ts`, `tests/unit/ensure-club-membership.test.ts`.

QR / share: `/j/[sessionId]` (`sessionShare`). In-app browsers that encode `?` are repaired in `src/middleware.ts` via `resolveJoinRedirect`. Anon session resolve without leaking `organizer_passcode`: RPC `lookup_active_session` (`src/lib/resolve-session-join.ts`, `lookupActiveJoinSession`). It returns only `is_active = true AND ended_at IS NULL` rows (close-in-flight excluded, matching `join_queue`); `is_hidden` is intentionally not filtered (listing-only flag).

Authenticated join writer: `completeRegistrationJoinAction` (`src/app/actions/registration.ts`). The check order is load-bearing: authenticate → validate → start the independent club, active-session and profile reads together, then check them in order (resolve club; bind session ownership — `session_club_mismatch` fails; profile) → rename gate → `ensureClubMembership` → `joinQueueAction`. Destinations come from resolved records, not raw client strings after lookup.

---

## 4. Membership lifecycle

Reads (service role, React `cache` where noted): `getRequestUser`, `getClubBySlug`, `getClubRole`, `isClubMember`, `isClubAdmin` (owner **or** admin), `getMyClubs`, `getMyActiveClubIds`, `getPrimaryClubSlug` (RPC `get_primary_club_slug`: last attended session → last joined club → null), `getClubMembers` (optional `includeInactive` for admin restore), `getClubSessions` (excludes `is_hidden`).

`ensureClubMembership(clubSlug, userId)` — slug wrapper for QR-join / OAuth callback / legacy shims. `ensureClubMembershipById(clubId, userId)` is the same additive flow when the caller already has the club id (co-organizer join/redeem embeds `club_id` in its session read). Read-first: select the row; already active → unchanged; inactive → conditional `is_active: false` update (role untouched); missing → insert `role: "member"`; on unique violation or a lost conditional update, re-read. Never downgrades owner/admin. An initial row SELECT error returns `read_failed` (shims forward on it); an update/insert error returns `write_failed`. Returns a discriminated union:

| Result | Meaning |
|---|---|
| `{ ok: true, joined: true, action: "created" \| "reactivated" }` | Membership changed |
| `{ ok: true, joined: false, action: "unchanged" }` | Already active |
| `{ ok: false, reason: "club_not_found" \| "write_failed" \| "read_failed" }` | See shim rules above |

`joined` drives the one-time “Welcome to X” toast (`ClubJoinToast`).

Mutations (`src/app/actions/clubs.ts`), all `{ success, message }`, service-role writes:

| Action | Who | Effect |
|---|---|---|
| `createClub` | Platform owner | Insert club then owner membership; membership failure best-effort deletes the club (no ownerless slug squat if the delete works) |
| `createClubInvite` | Club owner/admin | Opaque 32-hex token; grantable role capped at `admin` |
| `acceptClubInvite` | Authenticated | Consume token **first** (`UPDATE … WHERE consumed_at IS NULL`); then insert or reactivate. Reactivation clamps role to the **lesser** of prior role and invite role. Already-active member is a no-op (no downgrade). Fail-closed: grant error spends the token. |
| `leaveClub` | Self | RPC `club_member_deactivate`. Blocked when the caller is the only active owner (`reason: "only_owner"`) |
| `removeMember` | Owner/admin | Same RPC with `p_expected_role` (hierarchy TOCTOU → `role_changed`). Admins may only target `member`. Cannot target self |
| `restoreMember` | Owner/admin | `is_active: true`, prior role preserved. Same pre-read hierarchy check; plain UPDATE has no `p_expected_role`/`role_changed` re-check. Cannot restore self |
| `changeMemberRole` | Owner only | RPC `club_member_set_role` with `p_expected_role`. Last-owner demotion blocked |

App-layer hierarchy helper (not exported from a shared lib on this tree): `canManageTarget` in `clubs.ts` — owner manages everyone; admin manages only `member`; nobody manages self through these actions.

Admin UI: `src/components/clubs/club-admin-panel.tsx` on `/c/[slug]/admin`. Roster + roles + restore. No club-scoped PIN reveal on this tree.

---

## 5. Player identity

### 5.1 Anonymous registration — `signInAnonymously`

`src/app/actions/auth.ts`. Zod: `displayNameSchema`, `pinSchema`, `skillLevelSchema` (`src/lib/schemas/auth.ts`). PIN is player-chosen (4 digits), not minted here.

Name checks are **PIN-blind** and share one `NAME_TAKEN_MESSAGE`. Registration is unauthenticated and unthrottled; distinct “returning player” vs “someone else” wording is a PIN oracle. Two pre-checks: any profile holding the name (`.limit(1)` is load-bearing — `maybeSingle()` errors on a duplicate cluster and would fail open) plus `isNameTaken`. Authority at write time is the partial UNIQUE index on normalized name `WHERE needs_rename = false`.

Already-authed (stale cookie / profileless): service-role upsert on `id` (PIN column is locked down for the anon client). Fresh signup: `signInAnonymously` with metadata → `handle_new_user` trigger → safety-net upsert with PIN. `23505` maps to the same name-taken message (fresh signup may instead fail the auth call itself; still PIN-independent).

Post-success `redirect` to `safeNext(next)` or session share / club join / `/welcome`. The root page consumes a validated `?next=` (`safeNext`) and passes it to `LoginForm`, so a signed-out club-invite visitor returns to `/clubs/join?invite=…` after registration, PIN reconnect, or Google; known `?error=` codes (`oauth`, `already_linked`) render on the root page.

### 5.2 Reconnect — `reconnectPlayer`

Credential is **display name + PIN**. PIN space is 9000 (`generatePin`: 1000–9999). Names are public (TV, leaderboard). Limiter runs **before** the PIN is checked.

Keyed on **normalized name being attacked** (caller is anonymous and can mint users) plus IP. RPC `reconnect_record_and_check` is atomic and fail-closed. Constants in `auth.ts`: 10 failures / name / 15 min; 60 / IP / 15 min; spray alert at 300 scope-wide failures (logged, **never denies** — a global counter was a platform-wide login kill switch). Over-limit attempts are **not** recorded, so the window can drain. Success flips the pessimistic row via `auth_attempt_mark_succeeded`.

Lookup: `.ilike(display_name)` + `.eq("pin", …)`. When `clubSlug` is passed, inner-join `club_members!club_members_player_id_fkey` (bare `club_members` is PGRST201 — two FKs to profiles) first. If that finds nothing, fall back to the unscoped name+PIN lookup only when there is exactly one match and it is non-flagged (`needs_rename=false`) — a returning player can scan another club's QR; flagged duplicates keep the scoped-only behaviour. PIN is **global**; the club join only disambiguates coincidental same-name/same-PIN across clubs.

Best-profile pick among matches: (1) a `queue_entries` row in `waiting|drafted|on_deck|playing`, (2) a `match_players` row on a `pending|in_progress` match, (3) most recent queue history. The embeds select `sessions(is_active)` but no `.eq("sessions.is_active", true)` filter is applied, and phase 2 embeds only the match, so the chosen `sessionId` can belong to an ended session. Else `profiles[0]`.

Google-linked target: refuse with `useGoogleSignIn: true` — PIN reconnect would mint a new anonymous user and drop the Google identity.

Then: `signOut` (required — `signInAnonymously` returns the existing user if a cookie remains) → anonymous sign-in **without** `display_name` metadata (otherwise `handle_new_user` hits the unique name index) → RPC `migrate_player_identity`. Same-UUID after sign-in is a hard fail. RPC failure deletes the new auth user and leaves the old account intact. Return value `isActiveOrganizer === true` means the old user is primary organizer of an active session: **do not** `auth.admin.deleteUser(oldUserId)` (`sessions.created_by` and the old auth row stay so the other device’s dashboard remains valid).

Post-migration (non-fatal): optional `refresh_alltime_leaderboard`; if `targetSessionId` was set, unstick `left` → `waiting` (fresh `joined_at`, clear pause) or `playing|drafted|on_deck` with no live match → `waiting`. Because phases 1–2 do not verify session activity, `targetSessionId` is not guaranteed to be a live session. If `targetSessionId` is null, maybe redirect to Wrapped for a session closed within 48 hours. Flagged / confirm-pending profiles return `requiresRename`.

### 5.3 Sign-out

`signOut` / `playerLogOut` clear the Auth cookie and `redirect("/")`. Distinct from queue checkout (slice 3), which keeps the cookie.

---

## 6. Duplicate names and the rename gate

`src/lib/dup-name.ts` (`isNameTaken`) mirrors the partial unique index (excludes `needs_rename = true`). Fails **open** on a read error; the index is the write-time authority.

Flags on `profiles`: `needs_rename`, `collided_name`, `flagged_at`, `needs_name_confirm`.

`enforceRenameGate` / `enforceRenameGateForUser` (`src/lib/rename-gate.ts`): redirect to `/rename?next=`. `needs_name_confirm` always redirects. `needs_rename` carve-outs: a `queue_entries` row in `waiting|drafted|on_deck|playing` (session activity is not checked; grandfather), or `sessions.created_by` for an `is_active` session. The organizer carve-out is creator-only — not the three-path `isSessionOrganizer` gate (co-organizers and club owner/admins are still redirected). Gate does not mutate cookies (safe in RSC).

Commit: `renamePlayer` → RPC `rename_player_identity` (atomic name + flag clear + `player_renames` audit). R1: cannot reuse this profile’s `collided_name`. R2: uniqueness vs non-flagged profiles. Player id comes from the session, never a client argument. Clearing a duplicate flag is **self-serve only** — there is no organizer/admin rename path. A name held only by a flagged profile that never returns stays blocked until a DB touch.

---

## 7. Google OAuth

Dark unless `NEXT_PUBLIC_GOOGLE_OAUTH_ENABLED === "true"` (`src/app/actions/oauth.ts`, `google-sign-in-button.tsx`, `google-link-button.tsx`).

- `signInWithGoogle` — new / returning Google session; optional `clubSlug` so the callback can enroll.
- `linkWithGoogle` — upgrade an anonymous account (`intent=link`).
- Callback: `src/app/auth/callback/route.ts`. Fresh (non-link) sign-in runs `ensureOAuthProfile`.

`ensureOAuthProfile` (`src/lib/oauth-provision.ts`): `handle_new_user` has already inserted an unresolved stub (`needs_rename=true`, `collided_name=null`). Derive name (`src/lib/oauth-name.ts`), mint PIN if missing (`generatePin` — never overwrite). Unique → assign, `needs_rename=false`, `needs_name_confirm=true` (player must keep or change on `/rename`). `isNameTaken` collision or any error from the assign UPDATE (the code treats every error as a collision, not only 23505 TOCTOU) → record `collided_name`, leave `needs_rename`. Idempotent for already-resolved / linked profiles. Confirm-pending is **not** a stub (zero writes, still `requiresRename`). Destination: `oauthPostLoginPath`. Callback may `ensureClubMembership` when `clubSlug` is present (result discarded).

PIN reconnect of a Google-linked account is refused (§5.2).

---

## 8. Organizer identity

### 8.1 `isSessionOrganizer(userId, sessionId)`

Service-role, three paths (mirrors SQL `is_session_organizer`):

1. `sessions.created_by === userId`
2. A `session_organizers` row `(session_id, user_id)`
3. Active `club_members` of `session.club_id` with role `owner` or `admin`

Missing session → `false`. Club owner/admin is an implicit organizer of every session in **that** club.

### 8.2 Creating a session (seam with slice 2)

`createSession` requires `clubId` and `isClubAdmin`. Omitting `clubId` used to hit the CHILLAX DB default and skip the admin check — any authenticated user could self-provision an organizer session. Passcode: caller-supplied (uppercased, unique among **active** sessions) or `WORD` + 4 crypto digits (`BIRDIE_WORDS`, 100k combinations). Also mints `co_organizer_invite_token`. Duplicate-create guard: another **visible** active session in the same club in the last 10 minutes → refuse and return `existingSessionId` (best-effort SELECT-then-INSERT; a partial UNIQUE is parked).

### 8.3 Co-organizer join

Typed passcode: `joinAsCoOrganizer` (`src/components/organizer/organizer-entry.tsx`). Exact match on active `organizer_passcode` (already uppercased; never `ILIKE`). Generic `"Invalid passcode. No active session found."` on miss. Rate limit: RPC `cojoin_record_and_check` (10 / user / 15 min, 60 / IP / 15 min, fail-closed). Success flips `co_organizer_join_attempts.succeeded`. Primary organizer typing their own code is not a limiter hit. Then `ensureClubMembershipById` (using the `club_id` embedded in the session read) + RPC `admit_session_organizer`.

QR token: `redeemCoOrganizerInvite` from `/o/[token]` (`sessionCoOrgShare`, `src/components/join/co-organizer-join-finalizer.tsx`). Token is **not** the session UUID (that URL is the player join). Lookup is exact on `co_organizer_invite_token`; refuse inactive / ended / hidden. Then the same enroll + `admit_session_organizer` path (no passcode limiter — the secret is high-entropy). Rename-pending callers get `requiresRename` instead of admit. Column is revoked from anon/authenticated (`PUBLIC_SESSION_COLUMNS` omits it). Lazy-minted if null when an organizer opens the QR. Resolve: `src/lib/resolve-co-organizer-invite.ts`.

### 8.4 Session-scoped PIN recovery

`getPlayerPin` / `resetPlayerPin` / `updatePlayerPin` (`src/app/actions/profile.ts`): caller must be `isSessionOrganizer` **and** `isPlayerInSessionScope(target, sessionId)`. Scope is a `queue_entries` row for **this** session (any status, pause included). Deliberately **not** “active club member” — CHILLAX holds essentially every profile, so a club arm would make the guard a no-op. Queue insert RLS is `player_id = auth.uid()`, so an attacker cannot plant a victim. UI: Reveal PIN on `queue-control.tsx`.

`resetPlayerPin` uses `generatePin` (`src/lib/pin.ts`, rejection-sampled uniform 1000–9999). `updatePlayerPin` rejects `0000`.

The header comment on `profile.ts` that says scope is “queue **or club**” is stale; the function is queue-only.

---

## 9. Column lockdown

`profiles.pin`, `sessions.organizer_passcode`, `sessions.co_organizer_invite_token` are not in the browser/anon-key GRANT. A `select("*")` from that client errors.

- Profiles for anyone other than “I need this PIN”: `PUBLIC_PROFILE_COLUMNS` (omits `pin`). Construct `Profile` with `pin: null` when a full shape is required.
- Sessions in the browser: `PUBLIC_SESSION_COLUMNS`.
- PIN / passcode / invite token / attempts log: service role.

`profiles` RLS SELECT (`profiles_select`) is `TO authenticated` using `id = auth.uid() OR can_read_profile(id)` (migration `20260723200000`). There is **no** anon SELECT policy. `can_read_profile`: shared active club, or the target is queued in / has played in / organizes / created a session the caller can reach. Logged-out leaderboard / Wrapped reads go through the **service** client, not this policy. The comment on `PUBLIC_PROFILE_COLUMNS` in `src/types/database.ts` still says the row policy is broadly permissive — that comment is stale; `can_read_profile` is the live predicate. PIN still depends on the column GRANT (anon/authenticated cannot select `pin` even for a visible row).

---

## 10. Middleware and clients

`src/middleware.ts`: join-URL repair (308), stamp `REQUEST_PATH_HEADER` so club layouts can send a flagged player back to the path they asked for, then `updateSession` (JWT refresh — without it, Realtime subscriptions die). Matcher includes `/sw.js` / `/offline` / manifest on purpose (`updateSession` never redirects).

| Client | When |
|---|---|
| `createServerSupabaseClient` | `auth.getUser()`, user-scoped RLS reads |
| `createServiceClient` | Clubs/invites, PIN, passcode, identity migrate, rate-limit RPCs, shim queue proof |

`getRequestUser` is React `cache`’d (`auth.getUser()` is a GoTrue round trip). Server actions call `getUser()` directly (one POST = one request).

---

## 11. File map

Recompute rather than trusting a tally:

```
rg -l 'ensureClubMembership|requireClubMembership|isClubAdmin' src tests
rg -l 'reconnectPlayer|signInAnonymously|migrate_player_identity' src tests
rg -l 'isSessionOrganizer|isPlayerInSessionScope' src
rg -l 'joinAsCoOrganizer|redeemCoOrganizerInvite|admit_session_organizer|co_organizer_invite_token' src tests
rg -l 'NEXT_PUBLIC_GOOGLE_OAUTH_ENABLED|ensureOAuthProfile' src tests
rg -l 'enforceRenameGate|renamePlayer|isNameTaken' src tests
rg --files src/app/c src/app/j src/app/o src/app/clubs src/app/auth src/lib/clubs.ts src/lib/club-paths.ts src/lib/pin.ts
```

| Area | Files |
|---|---|
| Schema | `src/types/database.ts` |
| Tenant reads | `src/lib/clubs.ts`, `src/lib/club-slug.ts`, `src/lib/club-paths.ts`, `src/lib/platform.ts` |
| Membership writes | `src/app/actions/clubs.ts` |
| Auth | `src/app/actions/auth.ts`, `src/lib/pin.ts`, `src/lib/schemas/auth.ts`, `src/lib/dup-name.ts`, `src/lib/normalize-name.ts` |
| Organizer gate | `src/app/actions/_shared.ts` |
| Session-scoped PIN | `src/app/actions/profile.ts` |
| Co-org / create session | `src/app/actions/sessions.ts` (`joinAsCoOrganizer`, `redeemCoOrganizerInvite`, `createSession`), `src/lib/co-organizer-invite.ts`, `src/lib/resolve-co-organizer-invite.ts` |
| Join | `src/app/actions/registration.ts`, `src/lib/resolve-session-join.ts`, `src/components/join/club-join-screen.tsx` |
| OAuth | `src/app/actions/oauth.ts`, `src/lib/oauth-provision.ts`, `src/lib/oauth-name.ts`, `src/app/auth/callback/route.ts`, `src/app/auth/continue-google/route.ts` |
| Rename | `src/app/actions/rename.ts`, `src/lib/rename-gate.ts`, `src/app/rename/page.tsx` |
| Middleware | `src/middleware.ts`, `src/lib/repair-encoded-query-path.ts`, `src/lib/request-path.ts` |
| Club UI | `src/components/clubs/*`, `src/app/c/[clubSlug]/**` |
| RPCs | `reconnect_record_and_check`, `auth_attempt_mark_succeeded`, `cojoin_record_and_check`, `admit_session_organizer`, `migrate_player_identity`, `lookup_active_session`, `get_primary_club_slug`, `club_member_deactivate`, `club_member_set_role`, `rename_player_identity`, `can_read_profile` (RLS predicate; app code does not call it) |

**Tests (entry points):** `tests/unit/ensure-club-membership.test.ts`, `club-member-management.test.ts`, `club-paths.test.ts`, `club-slug.test.ts`, `club-join-screen.test.tsx`, `registration-pin-oracle.test.ts`, `reconnect-throttle.test.ts`, `reconnect-migrate-error.test.ts`, `migrate-identity-reconnect-sql.test.ts`, `rename-gate.test.ts`, `rename-actions.test.ts`, `oauth-provision.test.ts`, `oauth-actions.test.ts`, `queue-control-edit-pin.test.tsx`, `tenancy-session-binding.test.ts`; `tests/integration/auth.real.test.ts`, `preauth-oracles.test.ts`; `tests/e2e/scenario-k-auth-login.spec.ts`.

---

## 12. Invariants

1. Isolation is app-layer plus RLS. `clubs` / `club_invites` are service-role only. Operational tables (`queue_entries`, `matches`, …) carry club-scoped RLS (`is_session_organizer` OR club membership). Do not add a browser `select` on `clubs`.
2. `sessions.club_id` is NOT NULL. `createSession` requires an explicit `clubId` and an owner/admin caller.
3. Membership uniqueness `(club_id, player_id)`; `is_active=false` is soft-offboard; last active owner cannot leave / be removed / be demoted (`club_member_deactivate` / `club_member_set_role`).
4. `ensureClubMembership` is additive and never downgrades role. Callers that divert on failure allowlist `reason` by name.
5. Registration name errors are PIN-blind. Reconnect is the throttled oracle (name + IP, fail-closed, over-limit not recorded). Co-org passcode join is a separate limiter (user + IP).
6. PIN is a global 4-digit profile secret. Browser clients never select it. Organizer reveal is session-queue scoped (`isPlayerInSessionScope`), not club-wide.
7. Reconnect migrates identity onto a **new** anonymous UUID (`migrate_player_identity`). Google-linked accounts cannot take that path. Active primary organizers keep the old auth user.
8. Do not import `"use server"` modules into RSC pages.
9. Duplicate-name uniqueness is the partial index; `isNameTaken` is UX pre-validation and fails open.
10. OAuth is flag-gated. First Google name is confirm-pending (`needs_name_confirm`) even when unique.

---

## 13. Shared seams

| Symbol | This slice | Other slices |
|---|---|---|
| `isSessionOrganizer` | Definition | Almost every mutation in queue / courts / scoring / drafts |
| `isPlayerInSessionScope` | PIN/skill IDOR guard | Only profile actions today |
| `ensureClubMembership` / `ensureClubMembershipById` | Definition (slug wrapper / already-read club id) | join action, OAuth callback, legacy shims; co-organizer join/redeem use the by-id helper |
| `isClubAdmin` | Tenant | `createSession` (slice 2) |
| `PUBLIC_PROFILE_COLUMNS` | PIN lockdown | Every hook that embeds `profiles` (queue, matches, history) |
| Queue `status` after reconnect | May reset `left` / stuck match statuses | Slice 3 owns ordinary transitions; engine (slice 4) reads the result |
| `joinQueueAction` | Called after enroll | Slice 3 |
| Wrapped / leaderboard URLs | Reconnect may redirect | Slice 6 owns the pages |

When prompting a change in this slice, also keep `docs/FEATURE_MAP.md` “Shared seams” in context so a local edit does not fork `isSessionOrganizer`.
