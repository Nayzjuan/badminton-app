# Club identity optimization plan

Slice: club identity (`docs/slices/CLUB_IDENTITY.md`). This plan covers only the
optimization opportunities reported after the slice review. It is not a plan to
change tenancy rules, PIN scope, rate limits, or any other slice.

Baseline: working tree on the current branch, with the slice-brief corrections
already present in `docs/slices/CLUB_IDENTITY.md`. Unrelated dirty files
(`.cursor/mcp.json`, `digital-twin/*`, other plans) are not part of this task
and must not be edited.

Evidence gathered before selecting work:

- Re-read the current implementations of each cited symbol and the unit tests
  that mock them (`ensure-club-membership.test.ts`,
  `complete-registration-join.test.ts`, `reconnect-throttle.test.ts`,
  `co-organizer-actions.test.ts`, `tenancy-guards.test.ts`,
  `tenancy-session-binding.test.ts`, `oauth-provision.test.ts`).
- Confirmed the invariants remain the boundary: `isSessionOrganizer` stays the
  three-path gate, `ensureClubMembership` stays additive and never downgrades,
  match failures by `reason` name, public column constants stay the only
  browser selects, and no club-PIN lookup API is introduced.
- No database migration is proposed by the adopted items. All adopted changes
  are app-layer query/flow changes plus tests.
- Expected round-trip effects below are derived from the source statements and
  are to be proven by unit tests that count query starts in the changed
  functions. They are not wall-clock benchmark claims.

## Opportunity validation

| # | Opportunity | Verdict | What the source actually does now | Effect to expect after the change |
|---|---|---|---|---|
| 1 | `ensureClubMembership` already-active path | Adopt, with revised expectation | For an already-active member: conditional inactive→active update returns nothing, insert hits unique `23505`, final select returns active. **3 membership statements.** Fresh join: update miss + insert = 2. Reactivation: one update = 1. | Read-first flow: active member **1 select**; fresh join stays **2** (select miss + insert); reactivation becomes **2** (select + conditional update). Net win only on the common already-active path; reactivation pays one extra select. Do not claim a win for every join. **Reason change:** an error on the new initial SELECT returns `read_failed` (the old first statement was the UPDATE, so an error there was `write_failed`). `read_failed` is the correct classification and the shims already forward on it instead of diverting. **Accepted residual race:** deactivation committed after the active SELECT but before the return leaves `ok:true` on that snapshot; the next membership gate re-reads and remains the enforcement point. The `clubs.ts` comment will say the union describes the observed snapshot. |
| 2 | Duplicate-name pre-check in `signInAnonymously` | Adopt | After the raw `ilike` lookup, `isNameTaken` always runs even when the first query succeeded and found no holder. `isNameTaken` adds `needs_rename = false` plus a normalized compare, so when the first query succeeds its result cannot add a hit. | Call `isNameTaken` only when the first lookup errors. **One fewer DB round trip on the normal fresh anonymous-registration path.** Keep both checks when the first read fails (fail-open cover). |
| 3 | Serial QR-join reads in `completeRegistrationJoinAction` | Adopt | After auth and input validation, club lookup, active-session lookup, and profile read are awaited one after another. | Start the three independent reads together after input validation and evaluate results in the existing check order. Use `Promise.allSettled` and rethrow a rejected result only when evaluation reaches that check, so a rejection from a newly-started secondary read cannot override `club_not_found` / `club_inactive` / `session_invalid` / `session_club_mismatch`. With a session: **3 sequential read stages → 1**. Club-only join: **2 → 1**. Invalid links still return the same codes; they may now perform reads that were previously skipped (cheap indexed reads, no writes). |
| 4 | `/o/[token]` lookup is not request-cached | Adopt | `generateMetadata` and the page each call `lookupCoOrganizerInvite(token)`; unlike `lookupActiveJoinSession`, it is not wrapped in React `cache`. | Wrap the lookup in `cache`. **2 service-role session reads → 1 per request** when both metadata and page run in one RSC request. Same result object, same invalidation rules as the existing cached join lookup. |
| 5 | Co-organizer join resolves its club twice | Adopt | `joinAsCoOrganizer` / `redeemCoOrganizerInvite` first select the session, then `resolveSessionClubSlug` reads `sessions`+`clubs`, then `ensureClubMembership` calls `getClubBySlug` again. | Include `clubs(slug)` (and `club_id`) in the existing session select and add `ensureClubMembershipById` so membership no longer re-resolves the slug. **Two fewer session/club reads** per successful join/redeem. Keep `ensureClubMembership(slug, …)` behaviour for existing callers. Tests assert `resolveSessionClubSlug` and `getClubBySlug` are not called on that path and `ensureClubMembershipById` receives the embedded `club_id`; add a successful `joinAsCoOrganizer` unit test (only redeem has one today). Add `ensureClubMembershipById` to the `@/lib/clubs` mock in both `co-organizer-actions.test.ts` and `tenancy-guards.test.ts`. |
| 6 | PIN/skill authorization gates are serial | Adopt | `profile.ts` awaits `isSessionOrganizer` and then `isPlayerInSessionScope`; both depend only on the incoming args and auth user. | Start both checks together, but use `Promise.allSettled` and process them in the old order: a rejected organizer check still rejects; organizer-false still returns the organizer denial without being overridden by a rejected scope read; a rejected scope check is rethrown only after the organizer check passes. **1 fewer sequential authorization wait** on the allowed path. Unauthorized callers may now run the scope lookup too; still denied before any profile read/write. Tests cover organizer-false + scope-true/false, and organizer-false while the scope promise rejects. |
| 7 | Club roster read is two round trips | Adopt | `getClubMembers` selects `club_members`, then selects the matching `profiles` rows by id. | Embed `profiles!club_members_player_id_fkey(display_name)` in the `club_members` select (two FKs require the constraint-name hint) and keep the `"Unknown player"` fallback. **2 sequential reads → 1** for the admin roster. |
| 8 | `getClubSessions` overfetches secrets | Adopt | Service-role `.select("*")` returns `organizer_passcode` and `co_organizer_invite_token` to callers that only read `id`, `name`, `is_active`, `created_at`. | Select `PUBLIC_SESSION_COLUMNS` (the existing explicit safe list) and null the two secret fields when forming `Session` objects, as the player-dashboard page already does. **No PIN/passcode/token columns leave the DB**; payload is reduced to the non-secret set. Keep return shape `Session[]` so lobby/leaderboard callers are unchanged. |
| 9 | Reconnect profile search is O(matched profiles) round trips | Adopt, effect revised after review | Phases 1–3 loop over matched profiles and issue one query per profile per phase, awaited sequentially; only phase 1 is usually needed. Profile select is `*`. | Extract the destination pick into a server-only helper that runs each phase's per-candidate `.limit(1)` reads **concurrently** (same phase/profile order/carry-over rules pinned below). **Sequential waits per phase drop from up to m to 1** (worst case 3 sequential waves instead of 3m); total statements stay O(m) per phase, and `m = 1` is unchanged. Select profile `id` only. A one-query `.in(player_id, ids)` batch was rejected: PostgREST `max_rows = 1000` truncates the response, so one candidate's newest history row can be lost and the selected profile/session can change. Per-candidate `.limit(1)` reads are cap-independent. Preserve current semantics, including the lack of a session-activity filter. |
| 10 | `isSessionOrganizer` single RPC | **Defer — not validated for this pass** | The gate currently issues `sessions` + `session_organizers` reads in parallel and a third `club_members` read on the owner/admin path. All callers pass the authenticated user id, but the helper's contract accepts any user id. | A true single-round-trip version needs a new SQL function with an explicit user-id parameter (or an auth-uid-bound RPC that changes the contract), a hand-applied migration, `src/types/database.ts` updates, and equivalent three-path tests. No measurement of call mix exists, and the shared gate must not be forked. Expected saving is at most one wait per gated mutation and is unproven. Do not change this gate in this pass; future work starts with call-mix measurement and a migration-reviewed RPC. |
| 11 | `resetPlayerPin` duplicates PIN generation / small modulo bias | Adopt | `profile.ts` reimplements the `1000 + random % 9000` formula; `src/lib/pin.ts` has the same formula. Modulo has a tiny bias because `2^32` is not divisible by 9000. | Use `generatePin()` from `pin.ts`; add rejection sampling there so the range 1000–9999 is uniform. **One generator, no duplicated formula; no measurable performance win claimed** (only an extremely rare retry). Cover with a deterministic boundary test. |

### Reconnect target algorithm (exact behaviour to port)

The helper `pickReconnectTarget(service, profiles)` must reproduce what
`reconnectPlayer` does today, including its odd cases, because #9 is a query
shape change only:

1. Phase 1 issues one `.limit(1)` `queue_entries` read **per candidate**, all
   started concurrently (`Promise.allSettled`), with status in
   `waiting|drafted|on_deck|playing` and the `sessions!inner(is_active)` embed.
   After all settle, iterate results in the original `profiles` order; the
   first candidate with a returned entry wins, and its entry's `session_id`
   becomes the target session. No session-activity filter is added. If a
   candidate has several matching entries, pick one returned row (the old
   query was `.limit(1)` without an order, so no tie order is guaranteed).
2. Only when phase 1 found nothing: phase 2 issues one `.limit(1)`
   `match_players` read **per candidate**, all concurrently, with the
   `matches!inner(session_id, status)` embed filtered to match status
   `pending|in_progress`. Again iterate candidates in original order; the
   first with a row wins and gets that row's session id. No session-activity
   filter is added.
3. Only when no target session exists: phase 3 issues one `.limit(1)`
   `queue_entries` read **per candidate**, all concurrently, with
   `sessions!inner(is_active)` ordered by `joined_at desc`. That single row is
   that candidate's latest entry (exactly what the old per-profile query
   returned); do not fall back to an older active entry. Walk candidates in
   original order and keep the globally newest `joined_at` (`>` comparison, so
   an equal timestamp keeps the earlier candidate). Set the target profile to
   every new best. Set `targetSessionId` only when that new best entry's
   session is active — and deliberately let a prior `targetSessionId` survive
   when a later candidate has a newer entry whose session is inactive. That
   cross-profile carry-over is current behaviour and needs a fixture.
4. If no phase matched, target profile is `profiles[0]`, `sessionId` null.
5. The caller must use the returned profile id for `migrate_player_identity`'s
   `p_old_user_id` and return the returned session id as `sessionId`; add an
   auth-level wiring test (helper result or service fixture) proving a
   non-first profile is selected and migrated.

   **Rejection order:** each phase walks its settled results in profiles
   order. A rejected candidate result throws only when the old sequential
   loop would have reached it — so in phases 1–2 a later candidate's rejected
   query does not fail an earlier match, while a rejection before any match
   still throws. Phase 3 never returned early, so any candidate rejection
   propagates. Tests cover all three cases.

Why not a single batched `.in("player_id", ids)` query (the original idea):
PostgREST caps a response at `max_rows = 1000` (`supabase/config.toml`), so a
global batch can silently drop a candidate's newest row and change the
selection or carry-over. Per-candidate `.limit(1)` reads cannot be truncated
across candidates. The remaining benefit is lower latency for duplicate-name
matches (sequential per-profile waits become concurrent waves), not fewer DB
statements.

## Implementation order and exact scope

1. **`src/lib/clubs.ts`**
   - Split the membership body into `ensureClubMembershipById(clubId, userId)`;
     `ensureClubMembership(slug, userId)` resolves the slug then delegates.
   - Make the membership flow read-first: select existing row; active →
     unchanged; inactive → conditional update by id with `is_active=false`;
     missing → insert `role: "member"`; on `23505` or a lost conditional
     update, re-read and report unchanged when active, read_failed/write_failed
     otherwise. Never touch `role` on reactivation; keep the discriminated
     union and current reason names exactly.
   - `getClubMembers`: single embedded select with the FK hint, map the same
     `ClubMemberRow` shape and sort.
   - `getClubSessions`: select `PUBLIC_SESSION_COLUMNS`, construct full
     `Session` rows with the two secret fields null.
   - Update `ensure-club-membership.test.ts` to model state and count selects,
     updates and inserts; cover active (1 select, no writes), fresh join
     (select+insert), inactive (select+update, role untouched), conflict
     re-read, read failure, update failure, and write failure. Add focused
     tests for the roster embed and session column list.

2. **`src/app/actions/registration.ts`**
   - After validation, start the club lookup, optional active-session lookup
     and profile read together with `Promise.allSettled`, then evaluate the
     settled results in the existing order: a rejected result is rethrown only
     when its check is reached; closed/inactive and mismatch decisions happen
     before profile checks. Keep the result codes and messages.
   - Extend `complete-registration-join.test.ts` with a concurrency assertion
     using deferred promises, simultaneous-failure precedence cases (inactive
     club + missing profile still `club_inactive`; mismatch + missing profile
     still `session_club_mismatch`), and a secondary-read rejection case that
     does not override a primary club error.

3. **`src/app/actions/auth.ts` + new `src/lib/reconnect-target.ts`**
   - Replace the per-profile phase loops with the parallel-read helper implementing
     the pinned algorithm above; keep the target profile/origin semantics and
     the returned `sessionId` shape.
   - Narrow the credential query to `id` (plus the existing `club_members`
     embed when `clubSlug` is supplied).
   - Add `tests/unit/reconnect-target.test.ts` for phase ordering, profile
     order, latest-history selection (including the earlier-active-session +
     newer-inactive-session carry-over), fallback, exact per-phase statement
     counts, and concurrency: `m=1` phase-1 hit = 1 query; `m=3` phase-1 = 3
     queries, phase-2 = 6 total, phase-3/fallback = 9 total; all phase-1 reads
     start before any resolves; every phase-3 query carries `order` +
     `limit(1)` (no unbounded cap-dependent batch).
     Add the auth-level wiring test that a non-first profile is migrated and
     its session returned. Run existing reconnect tests unchanged except where
     mocks must support the new helper selects.
   - In `signInAnonymously`, capture the first name-holder query's `error` and
     only run `isNameTaken` when that error is present. Add caller-level tests
     (none exist today): clean no-holder success does NOT call `isNameTaken`
     and reaches the auth stub (one fewer profile read); a first-lookup error
     with `isNameTaken` true still blocks with the shared message.

4. **`src/app/actions/sessions.ts`**
   - Extend the two session selects with `club_id, clubs(slug)`.
   - Replace `enrollInSessionClub(sessionId, …)` with a helper taking the
     already-resolved club id (or the session row) and calling
     `ensureClubMembershipById`. Keep `resolveSessionClubSlug` for other
     callers. Add `ensureClubMembershipById` to the `@/lib/clubs` mocks in
     `co-organizer-actions.test.ts` and `tenancy-guards.test.ts` (both import
     `sessions.ts`; the reviewer reproduced the Vitest missing-export failure).
     Update assertions and add tests that spy on `resolveSessionClubSlug`,
     `getClubBySlug` and `ensureClubMembership` (not called) and assert
     `ensureClubMembershipById` gets the embedded `club_id`; add a successful
     `joinAsCoOrganizer` unit test as well as the existing redeem success.

5. **`src/app/actions/profile.ts` + `src/lib/pin.ts`**
   - Run the two guards concurrently in all four actions via `Promise.allSettled`
     with result/error precedence as described for opportunity 6; add the
     organizer-false and rejection precedence tests.
   - Import `generatePin` in `resetPlayerPin` and remove the inline formula.
   - Add deterministic rejection-sampling tests for `generatePin` and a test
     that `resetPlayerPin` uses the shared generator.
   - Add a parallel-authorization test (organizer promise pending while scope
     is called) plus the existing tenancy guard suite.

6. **`src/lib/resolve-co-organizer-invite.ts`**
   - Wrap the existing lookup function in `cache` (request-scoped).
   - Add a new focused test that two calls in the same scope share one query
     by mocking `react.cache` to a per-test-scope memoiser (reset in
     `beforeEach`). This is new test infrastructure: the existing
     `resolve-session-join.test.ts` mocks `react.cache` as identity and does
     NOT prove caching, so the plan does not claim to reuse that pattern.

7. **`src/lib/clubs.ts` roster/session extras**
   - Tests as in step 1. No schema or generated type changes.

8. **Slice brief**
   - Update `docs/slices/CLUB_IDENTITY.md` wherever these changes contradict
     it: §4's `ensureClubMembership` sequence becomes read-first and mentions
     `ensureClubMembershipById`; §8.3's co-organizer enroll path uses the
     by-id helper; §8.4 says `resetPlayerPin` uses `generatePin`. Read the
     current lines before editing and keep prose symbol-based, not line
     numbers. Do not change other slices or `APP_MANIFEST.md`.

## Out of scope / not part of this pass

- The five correctness findings from the prior review (rename-gate carve-out
  accuracy, stale-session reconnect selection, OAuth error classification,
  `restoreMember` role race, swallowed club-action read errors) are not
  optimization opportunities. They are not changed here; changing them needs
  their own slice decision, especially where a fix would have to touch the
  shared organizer gate or add a migration.
- `isSessionOrganizer` RPC (opportunity 10) is deferred, not adopted.
- No changes to `APP_MANIFEST.md`, `MEMORY.md`, other slices, or unrelated dirty
  files.

## Validation and acceptance evidence

After implementation:

- `npx tsc --noEmit`
- `npm run lint`
- `npm run test:unit`
- Query-count / concurrency tests added for items 1–9 and 11 must fail against
  the old code path's observable mock behaviour where practical (e.g. active
  membership performs one membership select; QR join starts the three reads
  before any resolves; co-organizer join performs no extra `sessions` read for
  slug resolution; `/o/[token]` has one lookup per request; roster does one
  `from` call; reconnect asserts both the `m=1` 1/2/3 totals and the `m=3`
  parallel wave counts, plus the auth-level selected-profile migration and
  phase-3 `order` + `limit(1)` query shape).
- The slice brief is updated in step 8 wherever these changes contradict its
  current wording (membership sequence/helper, co-organizer enroll helper,
  `resetPlayerPin` generator). It stays source-of-truth prose for the new code.
- `git status --porcelain -- src tests docs/slices/CLUB_IDENTITY.md docs/plans/CLUB_IDENTITY_OPTIMIZATION_PLAN.md`
  reviewed for only this task's files plus unrelated pre-existing dirty files.

## Plan review resolution

The independent plan reviewer found no invariant violation, type/RLS/client
blocker, or missing migration for items 1–9 and 11. Its findings were resolved
in this revision:

- added `ensureClubMembershipById` to both `@/lib/clubs` test mocks that load
  `sessions.ts` (`co-organizer-actions.test.ts`, `tenancy-guards.test.ts`);
- pinned the exact reconnect algorithm, including profile-order ties, latest
  entry before active check, the earlier-active/newer-inactive carry-over, and
  per-phase query counts plus an auth-level wiring test (the query strategy
  was later revised by code review — see below);
- specified caller-level tests that do not exist today (first-name-lookup
  error path; simultaneous registration failures; organizer-false and
  rejection-precedence for profile actions);
- specified co-organizer tests that can fail against the old path by spying on
  `resolveSessionClubSlug`/`getClubBySlug`/`ensureClubMembership`, and added a
  successful `joinAsCoOrganizer` unit case;
- corrected the caching-test description: the existing join-lookup test uses
  an identity `react.cache` mock and proves nothing about dedupe; the new test
  uses its own per-scope memoiser;
- chose `Promise.allSettled` with ordered result handling so a newly-started
  secondary read rejection cannot override an existing denial/error precedence;
- documented the read-first initial-SELECT `read_failed` mapping, the accepted
  wider deactivation snapshot race, and the resulting shim-facing behaviour;
- added the slice-brief updates to scope.

## Implementation code review record

Round 1 code review found one MINOR: the original batched
`.in("player_id", ids)` reconnect reads were unbounded and could be truncated
by PostgREST's `max_rows = 1000`, dropping a candidate's newest row and
changing the selected profile/session. Fixed by replacing the batches with
concurrent per-candidate `.limit(1)` reads per phase. The honest effect is
now "sequential waits per phase go from up to m to 1; total statements stay
O(m) per phase" (not a constant query count), and `m = 1` is unchanged. The
plan's opportunity-9 row, algorithm section, validation section, and the
helper's tests (including a concurrency assertion and phase-3 `order` +
`limit(1)` shape) were updated. No other code defects were reported; the
reviewer independently re-ran tsc, lint, and the unit suite and verified the
other adopted changes against the live read-only PostgREST shape.

Round 2 code review found one MINOR introduced by that rewrite: `Promise.all`
made a later candidate's rejected query fail a reconnect that the old
early-exit loop would have completed after an earlier match. Fixed by using
`Promise.allSettled` per phase and walking results in profiles order (throw
only when the old loop would have reached the rejected candidate; phase 3's
any-rejection semantics unchanged). Added five rejection-semantics tests.
Per `CLAUDE.md` there is no round 3; all round-1 and round-2 findings are
fixed and the validation workflow was re-run after the fix.

## Review gates

1. Independent plan review (separate agent, read-only) checks this document
   against `src/` and the brief, and looks for missing edge cases, overclaimed
   effects, invariant violations, and test gaps. Findings were resolved before
   implementation starts; this file is the review-approved revision.
2. Implement items 1–9 and 11 in the order above.
3. Run the validation workflow.
4. Independent code review round 1 over the task diff. Fix every finding.
5. Independent code review round 2 to verify fixes. Fix every finding; no
   third review round. Any item left unfixed must be handed over with an
   admissible reason as required by `CLAUDE.md`.
