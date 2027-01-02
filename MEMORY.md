# MEMORY.md — current state

<!-- CURRENT STATE ONLY. Hard-capped at 40 KB by .husky/pre-commit. -->
<!-- Closed history:      docs/archive/MEMORY_HISTORY.md  (search it, never read it whole) -->
<!-- Durable reference:   docs/reference/ARCHITECTURE_QUICKREF.md -->
<!-- How the app works:   APP_MANIFEST.md  (via DOC_INDEX.md — do not read end-to-end) -->

**Rules for this file** (full version in `CLAUDE.md`):

- Append at most ~15 lines per task, at the top, under a new `##` heading.
- When an item closes, **move it to `docs/archive/MEMORY_HISTORY.md`** — do not leave it here
  with a ✅ stamp. A file of closed items is not a memory, it is a graveyard, and it cost this
  project a context window.
- Never write a head SHA or a "nothing is in flight" claim here. Both are falsified by the
  commit that lands them.
- A dated incident write-up belongs in `docs/incidents/YYYY-MM-DD-slug.md`, not here.

---

## 2027-01-03 — Interactive features: PR-07 Queue ETA (gate failed; fallback) in review

- F-07b: `src/lib/queue-eta.ts` pure deterministic estimator (median completed-match minutes dropping <3/>45, 15-min fallback under 5 samples; court free times from started_at with 2-min overdue grace; seats on-deck matches then groups of four in displayed order; 5-min-rounded range covering current and next group; explicit suppression reasons). `scripts/backtest-queue-eta.ts` read-only production replay since 2026-08-20: 4,125 waiting spells / 2,702 estimates, 1,408 suppressed (1,189 fewer-than-four-waiting, 219 no-open-courts), 15 dropped >60m, 27 left-interrupted, 1 superseded, 0 duplicate keys. Gate FAILED: 47.2% in range (need >=70), median width 10.0 (pass), 11.1% called >5m early (need <=10); first half 44.1%/15.0%, second half 49.6%/7.9%. Per plan no ETA UI, no getSessionPace, no pace hook/recompute; only `QueueStatus` static fallback "Games usually run about 15 min here" ships. `src/lib/session-access.ts` adds server-only `canReadSession` (creator, session organizer, any queue row, active club member; read errors false) for PR-08, with unit + real-DB integration tests. No migration. PR-08+ remain.

## 2027-01-03 — Interactive features: PR-06 "I'm ready" shipped

- F-07a: migration `20270103000000_queue_ready_at.sql` adds `queue_entries.ready_at` + `BEFORE UPDATE OF status, is_paused` trigger `clear_queue_ready_at` (clears unless the new row is on_deck and unpaused; covers start/requeue/kick/pause/close) and recreates `v_queue_full_with_wait_time` with `ready_at` trailing, `security_invoker` and SELECT grants. `setMyReady` (queue.ts) authenticates with auth.getUser then updates via service client bound to caller/session/on_deck/not paused; zero rows re-reads to say paused vs no longer on deck. `useQueue.setMyReady` owns optimistic `my_entry.ready_at` with double-tap guard and rollback; pending `MatchAlert` renders the full-width toggle "I'm ready" ↔ "Ready. Organizer can see it." (aria-pressed/disabled/busy, inline refusal alert) and state survives exit via the queue hook. Organizer derives ready ids from the existing queue prop: `SortableCard` shows N/4 ready and `TeamsGrid` a check per ready player, no new query/channel. Tests: queue-ready unit, use-queue Q-READY, match-alert-ready, on-deck-ready; real-DB integration queue-ready (create_match_with_players → start_match_on_court → complete_match_with_score → requeue_finished_players → next on_deck, pause/kick/close, sibling row untouched, view RLS). Migration applied to production 2027-01-03 (stamp 20270102182031); verified column, trigger and view security_invoker. PR-07+ remain.

## 2027-01-03 — Interactive features: PR-05 Night Recap shipped

- F-13: public printed results sheet at `/c/<slug>/recap/<sessionId>` (outside `(app)`/`(full)`, `noindex`, hidden sessions still open by link). Pure `night-recap.ts` (players, completed matches, total points, widest win, night best, up to 3 distinct non-milestone rare awards, milestones from stored award_data: first_to_100/century_club/the_veteran); server-only `loadNightRecap` (service client, closed session + club match, profiles `id, display_name` only, never reads club_milestones; null on refusal/error). `NightRecapView` + 1080×1350 card via `share-canvas.ts`; `SessionRecap` header gains Share night recap / Preview (cc-* buttons); player/award/milestone names link to `clubWrapped`; footer to public `/leaderboard/<sessionId>`. `clubRecap` added; PwaNavBar hides and Year Wrapped refresh gate excludes `/recap/`. No migration. PR-06+ remain.

## 2027-01-03 — Interactive features: PR-04 Night's best + Compare shipped

- C13 stale-wrap fix (own commit): `refreshLedgersAfterMatchCorrection` moved to server-only `src/lib/match-correction-refresh.ts`; `updateMatchDetails` unchanged; `resolveScoreCorrection` calls it only when the session is closed, logs failures, never undoes the saved score. Tests: `tests/integration/score-correction-wrapped.test.ts` (open correction = no ledger write; closed = ledgers + Wrapped recomputed).
- F-09: pure `night-best.ts` + `wrapped-compare.ts`; public `wrapped-social.ts` actions `getNightBoard(sessionId, clubSlug?)` and `getWrappedComparison(sessionId, a, b)` (stored rows required, profiles only `id, display_name`); `WrappedCompare` inside the story before the share/Done footer: Night's best, in-place searchable Compare picker, name A | metric | name B table with weight+▲ better markers (not green/red), rank "3rd of 24", rarest-award last. No migration. PR-05+ remain.

## 2027-01-02 — Interactive features: PR-03 Session Wrapped story shipped

- F-10b: `buildSessionStory` + `WrappedStory` (chapters: night, numbers, awards, people, every match; empty awards/people/matches omitted). Fixed Prev/Next chapter bar with `aria-live` label; top 3 awards then "See all N awards" in place; all content in DOM at mount. `WrappedShell` now renders the story + existing share/Done footer; old `WrappedStatsCard` / `WrappedAwardsFeed` are no longer rendered (files remain). Chapter scroll is deferred one rAF so the last hop is not dropped. Manifest §3.7 updated; shipped PR-00–03 sections/rows deleted from the implementation plan. No migration. PR-04+ remain.

## 2027-01-02 — Interactive features: PR-02 Session share card shipped

- F-10a: `buildSessionShareCardModel` + `drawSessionShareCard` (1080×1350) + `shareOrDownloadFile`; `WrappedShell` footer = Share (native file share → download fallback) / Save image / Copy link; no image option at 0 games. Canonical link via `sessionWrappedSharePath` (club route in a club, root otherwise). `getWrappedData` returns `sessionName`, `sessionDate` (Asia/Manila from `created_at`), `clubName`. No migration. PR-03+ remain.

## 2027-01-02 — Interactive features: PR-01 Matchup Card shipped

- Plan: `docs/plans/INTERACTIVE_FEATURES_IMPLEMENTATION.md` (PR-00 to PR-15). It overrides the brief beside it. PR-00 merged (#139).
- F-01 Matchup Card: `get_player_matchup` (service_role only) + `getMyMatchup` + `useMatchup` + a line under the roster in both `MatchAlert` layouts. Migration `20270102020000_get_player_matchup.sql`; prod stamp `20270102142710`. `MatchAlertPresence` keeps latest same-status props.
- Career page (PR-12b): club players only. It cannot open to other players until the leaked `service_role` key below is revoked.
- 🔴 OPEN, live today: `ensureClubMembershipById` reactivates a removed member with their OLD role, so a removed admin who opens a join link is an admin again. Fix is PR-12a; it can ship any time after PR-00.

## 2027-01-02 — Court release retry; sim report corrections

- End/cancel free a court through `release_court_if_idle`. `start_match_on_court` locks the court and refuses an occupied one. Prod stamp `20270101185119` (`court_release_occupancy`). Tests: `court-release-retry.test.ts`.
- Sim harness fails a stuck court and a court idle ≥30 min while another court starts. Seed-1205 idle cause not proven.
- Total cap stays OFF. Cap on vs off is within run-to-run noise. First session since the rematch flag was enabled ran 2027-01-02 (58 completed matches); its rematch behaviour has not been analysed.

## 2027-01-01 — QA: auth/login review

- E2E Regression red nightly since Dec 23: stale Group 1 skill selector + N-5 fixture in hidden sandbox. Fixed; Groups 1–2 + N-5 pass on prod.
- Auth login/OAuth files pinned to the unit coverage ratchet (auth.ts 94% lines); continue-google/reconnect tests added.
- `reconnectPlayer` fails closed on `getUserById` error (never strips Google link; RP-7).
- Open: R-2a probe-timeout fallback (OBC-10d); scenario-c toast flake.

## 2026-12-31 — Year Wrapped

- Annual Wrapped live: 2026 release switched on 2026-12-31 (partial year; run compute_year_wrapped after final matches). Prod migrations 0000–0004; stamps in APP_MANIFEST §3.7.4.
- Launch writes service-role only. Refresh gate skips TV, `/`, `/sandbox`, `/vip-preview`, `/clubs/new`; ignores a late launch URL after navigation.
- Public share needs no auth. Copy/share include `/c/<slug>/wrapped/year/<year>/<playerId>`. Exit is club lobby only for active members; guests/non-members have no Continue.

## 🔴 OPEN — committed credentials removed from the tree, NOT yet revoked

An audit found live credentials in tracked files. **The code is fixed; the credentials are still
valid.** Removing a secret from HEAD does not revoke it — the blob stays in every commit that
carried it.

⚠️ **The premise that audit was written under was wrong, and it inverts the severity.** It said
the repo was private and publishing it was the open question. The repo is **public, and has been
since it was created** — `gh repo view Nayzjuan/badminton-app --json isPrivate,visibility,createdAt`,
cross-checked against the `PublicEvent` in the repo's event history, whose timestamp equals
`createdAt`. So the `service_role` key was not *about to be* exposed; it was **world-readable for
the entire time it was committed** (`git log -1 --format=%cI 43d35a9` gives the start of that
window). GitHub secret scanning is **disabled** on the repo, so the usual partner notification that
would have auto-revoked the key with Supabase never fired. Treat the key as compromised, not as
at-risk.

- **`service_role` JWT** was hardcoded in `scripts/seed-sandbox-players.mjs` — full RLS bypass,
  `exp` 2036, byte-identical to the live key in `.env.local`, reachable from every ref that
  contains its introducing commit (`git branch -a --contains 43d35a9 | wc -l`). Now read from
  `process.env`, matching `scripts/prod-snapshot.ts` and `scripts/replay/fetch.ts`.
  ⚠️ **Rotation is outstanding and is the only thing that revokes it.** Rotating the JWT secret
  also invalidates the `anon` key and signs out every user — `.env.local`, `.env.test`, the Vercel
  env and the `SUPABASE_SERVICE_ROLE_KEY` Actions secret must change in the same window.
- **E2E organizer bot** email/password/PIN were literal defaults in `tests/fixtures/auth.ts`,
  `tests/helpers/init-sandbox.ts` and `.env.test.example`, against a `.env.test` pointing at
  **prod**; teardown never deletes that account. All three now require env and reject the
  `<placeholder>` shape. ✅ **E2E runs again locally** — the values live in `.env.test` (gitignored,
  unchanged, so the existing bot account still works); no real member's PIN was touched. The
  placeholder test is now one shared predicate (`tests/helpers/env-placeholder.ts`,
  `isPlaceholderValue` / `isFilledValue`) because the two copies had already diverged, and
  `loadEnv` in `init-sandbox.ts` reads `.env.test` as well as `.env.local` — parsing only the
  latter left `npm run test:setup` failing on credentials that were present the whole time.
  ⚠️ **CI still has no values**: the 03:00 `e2e-regression.yml` cron fails until
  `TEST_ORGANIZER_{EMAIL,PASSWORD,PIN}` exist as Actions secrets. Recreate the bot off-prod.
- **Members' PINs are stored and compared in cleartext** (`pin text`; `.eq("pin", …)`). Real
  PINs were written into tracked files; those are redacted now — the remaining hits from
  `git grep -nIE 'PIN [0-9]{4}'` are all under `tests/`, synthetic throwaway players, not members.
  ⚠️ **Reset the PINs and organizer passcodes** — redaction does not un-publish them. Hashing the
  column is a separate migration and is not done.
- Member names pseudonymised in `scripts/simulate-31p-3court.ts`, `leaderboard-preview.html` and
  the `SELECTIVE_CLEANUP_PLAN.md` allowlist. **Narrative prose in `docs/archive/` still names real
  members** — deliberately left, because scrubbing it destroys the incident record. That tradeoff
  was struck for a repo believed to be private; it is public, so re-decide it rather than inherit it.

**Next actions, in order, all requiring dashboard access:** rotate the `service_role` key; update
`.env.local`, the Vercel env and the Actions secret in the same window; enable secret scanning and
push protection; then reset the member PINs and organizer passcodes. Merging PR #84 stops `main`
from serving the key but does not remove it from history, and does not revoke it.

## 2026-09-10 — duplicate active session still parked

`closeSession` serialization shipped (archive: `close serialized`). **PARKED:** `createSession` still has only the 10-minute SELECT-then-INSERT window. A partial UNIQUE on `(club_id) WHERE is_active AND NOT is_hidden` needs a product call before adding.

---

## 🔒 STANDING CONSTRAINTS — carried forward, not history

Narrative for each is in `docs/archive/MEMORY_HISTORY.md` (grep the phrase). These are here because
they bind the *next* change, not because they record a past one.

- **Nothing on GitHub gates a merge here.** The repo is public, and on 2027-01-02 `main` had no branch
  protection and no rulesets configured. `.husky/pre-push` (tsc + lint + unit, in CI's order) is the only gate — and 🪤 **a local hook is
  not a merge gate**: `--no-verify` skips it and it binds one machine.
- **`ALTER DEFAULT PRIVILEGES` differs between prod and local.** `FOR ROLE postgres IN SCHEMA public`
  is `arwdDxtm` on prod, `Dxtm` locally, so a `CREATE TABLE` carrying no explicit grants ships **two
  different ACLs**. Name every role whenever the intent is narrower than the default.
- 🪤 **An assertion that a privilege is ABSENT proves nothing unless the environment would otherwise
  grant it** — otherwise the test agrees with the environment rather than with the migration.
- 🪤 **A fix for a class is the likeliest place the next instance of it hides.** After fixing the
  flagged sites, grep for the shape.
- 🪤 **A green sibling run is not a passing test.** One SHA can produce a failing push-event run and a
  passing pull_request run. Per-run `headSha` + per-run conclusion, never the badge.
- 🪤 **A `"use server"` module must never re-export a type**, and no check in this repo can tell you
  when one does. `export type { X };` erases under `tsc`, `eslint`, `vitest` **and** `next build`,
  but Next's server-action transform emits every export specifier as a runtime identifier inside
  `ensureServerEntryExports([...])`; a type has no binding, so the chunk dies at module evaluation
  and takes **every action in the entry** with it. One such line ran four days in prod. The whole
  visible symptom was an optimistic toggle snapping back, because a failed action and an unchanged
  value render identically. `tests/unit/use-server-exports.test.ts` now pins the class; verify a fix
  of this shape by grepping `ensureServerEntryExports)(\[` in `.next/server/chunks/ssr/`, never by a
  green build. See `docs/incidents/2026-08-20-a-type-re-export-took-down-every-organizer-action.md`.
- ⚖️ **Held-draft readiness is best-effort ON PURPOSE — do not "close the gap" with a retry.**
  `recomputeHeldReadiness` logs a failed stamp and leaves it for the next lifecycle event; the engine
  heartbeat makes that dense. A transient 502 there is expected. See APP_MANIFEST, *Cross-Court
  Diversity Drafting (held drafts)* → "A failed read is never an answer".

---

## 🗂️ MIGRATION LEDGER — applied migrations and their prod stamps

**Migrations in this project are applied BY HAND. There is no deploy automation for the database.
Merging a PR ships TypeScript only.** **Every new migration must be
added to this table with its prod stamp** — the stamps drift from the filenames, and this table is
the only place that records the mapping.

To ask what is unapplied, query the catalog — `list_migrations`, or
`select name from supabase_migrations.schema_migrations` — and compare **by name suffix**.
🪤 **A bare set-difference against `ls supabase/migrations/` overstates the gap in both directions**
and must not be read as drift. **Every differing name was reconciled file-by-file against a prod
catalog snapshot on 2026-08-20 — see `docs/reference/MIGRATION_RECONCILIATION.md`, which
dispositions all of them.** The result: **zero unapplied migrations, zero drift.** They split into
bootstrap declarations of objects prod already had (`initial_schema`, `declare_*`,
`create_dashboard_authored_view`) that must never be applied; files renamed *after* they were
applied, so prod holds the older name (`scope_match_players_insert` in the repo is
`scope_match_players_insert_to_session_organizer` on prod); early hand-applied fixes since
superseded by a whole-body `CREATE OR REPLACE`; and two stopgaps applied then reversed.
Resolve a suspected gap file by file, never by count — and check that doc before re-deriving it.

| Applied | Stamp |
|---|---|
| `20270102010000_court_release_occupancy` | `20270101185119` (`court_release_occupancy`) |
| `20270102000000_court_status_version` | `20270101171632` (`court_status_version`) |
| `20261231000005_annual_leaderboard` | `20261231100921` (`annual_leaderboard`) |
| `20261229000000_lookup_active_session_reject_ended` | `20261229062220` |
| `20261223000000_engine_events` | `20261223000000` |
| `20261105000000_migrate_identity_reconnect_fkeys` | `20261105153258` |
| `20261018000000_fix_record_rebuild_ledgers` | `20261017165116` |
| `20261004000000_score_and_start_actor_logging` | `20261003185541` |
| `20260920000000_queue_status_follows_roster` | `20260920121809` |
| `20260821000000_prior_sessions_exclude_hidden` | `20260821000000` |
| `20260820000000_wrapped_reads_the_ledger_as_of_this_session` | `20260820000000` |
| `20260818120000_lock_queue_status_events_grants` | `20260819011750` |
| `20260818000000_session_notifications` | `20260816065517` |
| `20260817000000_queue_leave_notices` | `20260816052740` |
| `20260810000000_declare_compute_session_wrapped` | `20260810151122` |
| `20260810000001_extend_draft_firewall_to_match_players` | `20260810151355` |
| `20260811000000_one_time_milestone_awards` | `20260810173410` |
| `20260811000001_repair_duplicate_milestone_awards` | `20260810173605` |
| `20260812000000_clear_on_deck_never_unseats_a_playing_body` | `20260812092029` |
| `20260812100000_refresh_cross_session_stats_absolute_rebuild` | `20260812144342` |
| `20260815000000_queue_status_audit` | `20260815133945` |
| `20260816000000_publish_never_touches_an_unready_held_draft` | `20260816024129` |

⚠️ **`20260818000000` — applied to prod 2026-08-16, verified.** Stamp `20260816065517` (MCP name `session_notifications`).
Table `session_notifications` exists, RLS on, 0 rows. Indexes: pkey, `session_created`, pending-correction unique, pause-bucket unique. Policy: `session_notifications_player_select_own` (SELECT, `kind = score_correction AND subject_player_id = auth.uid()`). Table grants: `authenticated=SELECT` only; `service_role=ALL`; no `anon`.
`resolve_score_correction` `SECURITY DEFINER`, ACL exactly `{postgres=X/postgres,service_role=X/postgres}`, `anon_exec=false`, `auth_exec=false`, `service_exec=true`. `prosrc` 2022 B, md5 `69db9f321ebad474c17ea2ba57512f55` (em dash in the revert error string survived). Do not DROP.

⚠️ **`20260817000000` — applied to prod 2026-08-16, verified.** Stamp `20260816052740`.
`paused_at` column on `queue_entries`; `v_queue_full_with_wait_time` trailing column +
`security_invoker=true` still set; `checkout_player_cleanup_drafts` CREATE OR REPLACE, ACL still
exactly `postgres=X/postgres | service_role=X/postgres`, `SECURITY DEFINER`. Backfill: 3 live
paused rows stamped, 0 missing.

⚠️ **`20260816000000` — applied to prod 2026-08-16, verified.** `CREATE OR REPLACE` on
**`publish_match`** (new `HELD_NOT_READY` return, checked **before** the left-player and conflict
predicates) and **`publish_all_drafts`** (unready held drafts dropped from `v_all_draft_ids` rather
than skipped in the loop, so they never land in `skipped_count`). Post-apply on prod, measured:
`publish_match` md5 `329540501beb…` → `a58ff60e1fd8…` (1852 → 2329 B), `publish_all_drafts` md5
`aba72b630dc0…` → `73d08a902e7c…` (2771 → 3133 B); both still `SECURITY DEFINER`; both ACLs still
exactly `postgres=X/postgres | service_role=X/postgres` — **no PUBLIC, anon or authenticated grant**.
Return ordering re-verified positionally after apply: `HELD_NOT_READY` < `HAS_LEFT_PLAYERS` <
`CONFLICT`. Pre-apply the two prod bodies were confirmed **clean pre-fix baselines** (no `v_is_held`,
no ready clause), so the new version is a strict superset, and both open sessions had **0 live
matches and 0 held drafts** at the time — nothing in flight was disturbed.
🪤 **Those md5s and byte counts are of `pg_get_functiondef(oid)`, NOT `prosrc`.** The same two bodies
measure **2126** and **2941** via `prosrc`, so anyone re-verifying with the other function gets a
mismatch and reads it as drift. State which one you measured, every time.
**To roll back**, restore the pre-fix bodies from `20260717165546_fix_drafted_branch_and_publish_predicates`
— that is the migration this one supersedes, it is in the repo, and it is the only durable source. (A
reconstruction was also written to this session's scratchpad, but scratchpads are reaped; do not cite
that path as if it were an artefact.) ⚠️ **Both are `CREATE OR REPLACE` with unchanged signatures on purpose** — DROP+CREATE
resets the ACL to `EXECUTE TO PUBLIC` and undoes `20260721180000` / `20260722000004`. 🪤 The
TypeScript half degrades safely without the SQL (the UI stops offering Publish on an unready hold and
both actions' snapshot filters exclude it), which is exactly what makes "did the migration land?" easy
to stop asking — the organizer cannot reach the old `CONFLICT` path by the ordinary route, but the
RPCs themselves would stay unguarded against a stale client or a direct call. That is why
`tests/unit/publish-held-guard.test.ts` pins the JS fallbacks to the same rule as the SQL.

⚠️ **`apply_migration` strips non-ASCII from stored function bodies.** The `── section ──` rules this
repo decorates SQL with are safe in a migration *header* (never stored) but not inside a function
body: the two in-body rules in `20260812100000` came back as plain `-- player_rivalries`, leaving
prod's `prosrc` **253 bytes shorter than the repo file** while every SQL line stayed byte-identical.
Cosmetic, but it silently defeats the md5-equality check `20260810000000` uses to *prove* a body
matches. Both lines are now written the way prod stores them; the body is byte-identical again —
**6412 bytes, md5 `2cdfc65fd399c295f26425b388aa0bb8`**, verified against `btrim(prosrc, E'\n')`.
Keep in-body comments ASCII.

Apply notes for the 2026-08-10 to 08-12 migrations are in `docs/archive/MEMORY_HISTORY.md`
(grep `20260811000001`). Read them before re-running either `20260811*` file.

**The `use-player-match.ts` `queue_entries` subscription is now load-bearing — do not remove it.**
Once the firewall hides a draft's `match_players` rows from the very player it reserves, the
`queue_entries` flip to `'drafted'` is the *only* event that still reaches them.

> 🔒 ~~**ORDER LOCK: deploy the code BEFORE applying `20260810000001`.**~~ **Satisfied 2026-08-10** —
> the code deploy (merge `23ced21`) reached Vercel READY before the migration ran. Kept here because
> the same lock applies to any future revert: you must revert the *migration* first, never the code
> first, or a drafted player loses every signal.

> ⚠️ Prod migration stamps drift from repo filenames. **Never compare by version number — compare
> by name suffix, and ultimately by querying the catalog.**

---


---

## 📋 OPEN ITEMS

Triaged out of the retired 45 KB "STANDING TO-DO" on 2026-08-19, worked down on
2026-08-20. The reasoning behind each — including every superseded framing — is in
`docs/archive/MEMORY_HISTORY.md`, Part 2. **Do not re-import that reasoning here.** If an item
closes, delete it from this list; if it closes by DECISION rather than by a fix, archive the
decision with its reason first, or the next session re-opens it as a gap.

**1. Drop the two pre-rebuild backup tables — on or after 2026-09-12.**
```sql
drop table if exists public.player_rivalries_prerebuild_20260812;
drop table if exists public.player_partnerships_prerebuild_20260812;
```
They are the only evidence trail for the three disclosed badge revocations of 2026-08-12, which is
why they were kept. ⚠️ Both are **untracked DB objects** — no migration file exists for them or for
the RLS-enable applied to them — so they will not appear in any `supabase db diff`. The expiry date
above is the only thing that closes that drift. ⚖️ An early drop was **raised and DECLINED on
2026-08-20** — the user chose to keep the full retention window. Reason: the drop is irreversible,
the tables cost nothing to keep (idle, no `anon`/`authenticated` grants, RLS enabled as fail-closed
insurance), and three more weeks of an evidence trail is cheaper than not having one if a revoked
badge is ever disputed. **Do not re-raise this before 2026-09-12.**

_(Item 2 — the two orphaned Supabase preview branches — was **deleted 2026-08-20** and is closed.
The recurrence risk is recorded under "Gotchas" rather than kept open here.)_

**3. The post-deploy smoke needs three GitHub secrets — and now FAILS LOUDLY without them.**
`.github/workflows/post-deploy-smoke.yml` runs Scenario B against the production alias
`badminton-app-dusky-six.vercel.app` after each Production deploy of this project. It needs
`TEST_SESSION_ID`, `NEXT_PUBLIC_SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` at
Settings → Secrets and variables → Actions. **Only the user can add them.**
✅ **The trigger itself is confirmed against a real Production deploy**, not reasoned about:
merging PR #81 produced three `Production – …` deployments, and the job ran for `badminton-app`
while skipping `badminton-marketing` and `digital-twin` — which is what the `contains()` clause is for.

⚠️ **Behaviour CHANGED 2026-08-21 and the two paths differ deliberately.** On a real
`deployment_status` event an unconfigured run now **fails the job** — a production deploy that
was never smoked is a red X, not a green tick. On manual `workflow_dispatch` it still skips
quietly, so you can dispatch the workflow to inspect it without manufacturing a red run. The
previous always-green no-op is what made this item survivable for weeks: it reported success for
"not configured", and nobody reads a green job's log. `.github/workflows/e2e-regression.yml`
(nightly, added the same day) shares the same secrets and the same guard. **Until the user adds
them, every Production deploy shows one red check, and that is the intended state.** By design it drives the live production Supabase
sandbox session, so a run mutates real rows and depends on `tests/helpers/global-teardown.ts` to
sweep. The guard does announce itself where a reader will actually look —
`gh api repos/:owner/:repo/actions/runs/<id>/jobs --jq '.jobs[0].id'` then `.../check-runs/<id>/annotations`
renders the guard's message — prefer it over the step log, which only echoes the script source.
🚨 The same call chain is the ONLY way to see a GitHub **Actions billing stop**, which presents as a
failed job with **zero steps and no log at all** — in the PR UI it is indistinguishable from a code
failure. Live on 2026-08-21: PR #83's four red checks were a billing halt, not a failing test, and a
rerun reproduced it. **Actions cannot run for this repo until Settings → Billing & plans is settled.**

🪤 **Two things about the `deployment_status` trigger are not guessable, and both were wrong on
the first pass.** The environment is `Production – badminton-app` — EN DASH, project-suffixed; there
is no bare `Production`, so an `== 'Production'` filter fires never, and a silent workflow is worth
exactly as much as no workflow. And the event's `environment_url` is the per-deployment host, which
Vercel SSO-gates (302 → `vercel.com/sso-api`) while the alias returns 200 — so smoking the event URL
tests the login wall. Ask the API, not the docs' example payload:
`gh api repos/:owner/:repo/deployments --jq '.[].environment'`.

_(The mis-based `test/use-server-export-whitelist` was **deleted from origin 2026-08-21** and is
closed. It had been branched while HEAD sat on `hotfix/add-court-silent-failure`, so a PR from it
would have proposed merging a peer's fix whose merge was never authorised. Verified before deleting
that it orphaned nothing — `git log origin/hotfix/add-court-silent-failure..origin/test/use-server-export-whitelist`
was empty; `backup/use-server-whitelist` still holds the old tip. Superseded by
`test/server-export-gate`.)_

🪤 **A guard that reports green while scanning nothing is the failure mode to design against**, and
it is not hypothetical here: the review of `use-server-exports.test.ts` found its own file selector
matched one whole line against one directive, so `"use server"; // note` or a preceding
`"use strict"` made a module invisible to the entire suite. Same shape in three other places this
task — an `if:` filter that matches no environment, a `postbuild` check that finds zero arrays, a CI
job skipped for missing secrets. Only the last one announces itself, which is why it emits a
`::notice::`. When you add a gate, assert on the SIZE of what it examined.

**4. Coverage thresholds are now REAL, per-file, and measured — do not lower one to go green.**
Both configs previously asserted floors that nothing ever evaluated, because CI ran `test:unit` /
`test:integration` with no `--coverage`. Unit's were 40/40/30/40 (unfailable); integration's were a
flat 85/85/70/85 that **not one file met** — sessions.ts is really at 38% statements. Both CI
workflows now run the `:coverage` variants, so the numbers finally bite. Integration floors are
per-file entries in `RATCHETS` (`vitest.integration.config.ts`); raise one when the real number
moves up, never lower it. `match-drafts.ts` is lowest (35/24/32/35) and is the cross-court publish
path shipped broken twice — it is the first to raise.

🪤 **Three traps banked here, each of which produced a wrong conclusion first.** (a) A Vitest
`coverage.thresholds` **global block applies to every file even when per-glob entries match it** —
it is not a fallback, it silently overrides every ratchet beneath it; there is now no global block
and `assertEveryTargetRatcheted` enforces that each target has its own. (b) The **v8 text reporter
omits files that are at 100% on every metric** — their absence from the table is NOT an `include[]`
miss; confirm with `--coverage.reporter=json-summary` before "fixing" one. (c) **A piped command
reports the pipe's exit code**, so `npm run … | tail` showed 0 while 16 threshold ERRORs scrolled
past. Verify coverage gates unpiped.

**5. `src/app/actions/`, `src/lib/` and `src/hooks/` are all closed — every module is named by a
suite.** Suites CT/HH/HI/OA/RN/UM/DV/WR closed the last eight action modules; then
CI/RU/LR/TD/VC/OP/NW/WA/VU/LU and CS/SI/PC/VR/EMH/LS/OAL/OC/OQ/SD/CP closed the 21 lib and hook
modules underneath. All mutation-proven the same way (apply the mutation, watch the named IDs go
red, restore the source and verify the hash). Recompute what is left with
`for f in src/lib/*.ts src/hooks/*.ts; do b=$(basename "$f" .ts); grep -rq "/$b\"" tests/unit || echo "$f"; done`
— it should print only `src/hooks/use-auth-recovery-refetch.ts` (reached only through
`use-session-data`, driven to 100% by SD-23, and ratcheted in `coverage.include` anyway).
`src/lib/fonts.ts` was on that list as "two string constants no test could cover"; that was wrong.
Suite FT resolves every Tailwind token those strings name back to a real declaration in
`globals.css` and `layout.tsx`, and a one-character typo (`font-display` → `font-dispay`) reddens
FT-2 and FT-3 while `npx tsc --noEmit` still exits 0 — which is the whole point, because an
undeclared custom property is invalid at computed-value time and `font-family` inherits, so the
component silently renders in the body font instead of failing. `coverage.include` now carries all
of them; the four thresholds did not move.

⚠️ **Two limits are recorded in the suites rather than fixed, and must not be mistaken for
coverage.** (a) `SD-22` asserts that `loading` still reaches `false` when all three reads fail, but
has **no valid mutation proof** — "loading eventually settles" is a precondition of every other test
in that file, so any mutation breaking it reddens the whole suite and names nothing. (b) Two
**equivalent mutants** are named rather than tested: dropping the `?? 0` coalesce on a score in
`use-session-completed-players.ts` (JS coerces `null` to `0` in a relational comparison, so no
output can differ, and `CP-10` is not a test of that operator), and the profiles-fetcher ref sync in
`use-organizer-queue.ts` (bound by player ids, not `sessionId`, so `OQ-17b` pins the queue fetcher's
ref only).

🪤 **A third "limit" was a false claim, not a limit.** `CP-15` was recorded as unkillable because the
`loading` flag is "over-determined by two sites". It is not: `useState(true)` (the seed on first
mount) and `setLoading(true)` (the re-arm at the head of every re-fetch) are independent properties,
now pinned by `CP-15` and `CP-16` separately, each killed alone. What actually hid it: **React
commits the first render before running effects**, so `result.current.loading` read after
`renderHook` observes the effect's write, never the `useState` seed — only a per-render recorder
(`seen[0]`) can see it. An "unkillable" verdict is a claim about the test, not the code, and it
carries the same burden of proof as any other.

✅ **Four source defects fixed on `test/regression-suite-hardening`, all found by mutating the
SOURCE rather than by reading the tests** — every file involved was green and three were at 100%
line coverage. Write-up: `docs/incidents/2026-08-21-four-defects-the-green-suites-never-named.md`.
The live one: `useOrganizerAlerts` marked a due pause bucket as seen **during the render phase**, so
React discarded the pass, the committed due list came out empty, and `recordPauseReminder` was
**unreachable** — an organizer was never told a player had been paused past the threshold. `seenPause`
is now a ref and the whole pipeline lives in one effect; restoring the old shape reddens OAL-25/27/28/30.
🪤 Moving the marking into an effect is NOT the fix — it trips `react-hooks/set-state-in-effect` and
`react-hooks/refs` (reading `.current` during render is flagged too). Move the DERIVATION, not the
write: deriving the due list during render is what forced the marking to happen there. The other three: a rejected server
action wedged `EditMatchDialog` with `isPending` stuck true (the repo's standard refusal is now
synthesized at all three call sites, mirroring `use-fix-record.ts`); `use-session-completed-players`
had no `fetchSeq` guard (latent — today's only caller keys the sheet by `match.id`); and both
`use-session-data` fetchers re-check their sequence after the `hasAuthSession` probe, not just after
the query.

⚠️ **Two dead-code items are deliberately NOT removed.** `clearPauseSeenForPlayer`
(`src/lib/organizer-alerts.ts`) now has no `src/` caller — `knownPauseKeys` is what makes the write
exactly-once — and `seenPause` is behaviourally redundant with that ref. Deleting either changes
emit behaviour and belongs in its own branch, not in a test-hardening one.

⚠️ **Two court-action findings are open in the integration lane, not the unit lane** (a unit test
with a mocked client structurally cannot see either): `removeCourtAction` will delete a court that
is `in_use` by a live match — the FK is `ON DELETE SET NULL` and only `court-card.tsx` gates it
client-side — and none of the three court actions consults `isSessionActive`, unlike six sibling
action sites. Both are behaviour questions, not typos; decide the intended contract before writing
the test that pins it.

🪤 **A raised timeout is headroom, not a fix.** Five component/hook tests were red 50–75% of runs
under CPU contention, always with a timeout or a query error rather than a failed assertion. The
causes were ordinary — a synchronous `getBy*` for a pending-driven label, typing into an input
still `disabled={isPending}`, waiting on a spy that fires before React commits, an exact equality
on a wall-clock-derived value. A residual remains in `queue-control-duplicate-confirm` /
`queue-control-repeat-pairing` at ~6× CPU oversubscription (Radix portal teardown); both are green
sequentially and at normal parallelism.

**Gotcha — Supabase preview branches orphan themselves on this repo.** The GitHub integration
auto-deletes a preview branch when its PR merges, but only if the branch finished provisioning.
Ours land in `MIGRATIONS_FAILED` because the integration replays `supabase/migrations/` into the
preview and the bootstrap declarations abort it (`00000000000000_initial_schema` issues a bare
`CREATE TYPE` → `42710`). A branch that never provisioned is never cleaned up, and each one holds a
concurrent-branch slot until the plan limit is hit — at which point **every** new PR's "Supabase
Preview" check is `CANCELLED` with "Maximum number of concurrent branches reached". Two had
accumulated from PRs #70/#71. Check `list_branches` when that check goes red; the only non-recurring
fix is turning branching off in the Supabase GitHub integration, since previews are never used here.

🪤 **Two Tailwind/flexbox traps, both found in the organizer header rebuild.** (a) Tailwind emits
every `display` utility in ONE group, so the generated stylesheet's order — not the order of the
class attribute — picks the winner: a shared constant that starts `inline-flex` silently defeats a
`hidden lg:inline-flex` appended at the call site, and the element stays visible on a phone. Keep
`display` out of shared class constants; let call sites supply it. (b) A `<button>` resolves
`width:auto` to fit-content **even inside a flex-shrunk parent**, so `truncate` on a descendant
`<h1>` never engages without `max-w-full` on the button — that is how the session name came to paint
straight through the live tallies at 1280. Both are only falsifiable against a live viewport:
`/sandbox/organizer-header` renders the header alone with knobs for a long name, sync-offline, a
closed session and unread counts.

## 📚 Where everything else lives

| Looking for | Read |
|---|---|
| How a feature works today | `DOC_INDEX.md` → the named `APP_MANIFEST.md` section |
| Schema, enums, row types | `src/types/database.ts` (source of truth) |
| Stack, patterns, engine, gotchas, file map | `docs/reference/ARCHITECTURE_QUICKREF.md` |
| Why a past decision was made | `docs/archive/MEMORY_HISTORY.md` (grep it) |
| A dated incident | `docs/incidents/` |
| Retired plans for shipped features | `docs/archive/` |
| Onboarding a new session | `HANDOFF.md`, then `CLAUDE.md` |
| Matchmaking engine (current) | `docs/MATCHMAKING_ENGINE.md` |
