# Onboarding Recovery — Local Runtime Test Plan & Results

Date: 2026-12-29 (Asia/Manila). Scope: every flow touched by the onboarding-recovery branch plus the database migration, session-list filters and the rename-screen fix found during this run.

## Environment

- Local Next dev server: `http://localhost:3000` (`.env.local` → Supabase project `usxftpexoimletqmrggb`).
- Database: same Supabase project used by the app. All writes were confined to transient fixtures:
  - two temporary clubs `zz-onb-a-*` / `zz-onb-b-*` and their sessions/invites,
  - test users named `ZZTest …`, `ZZTest S …`, plus cookie-injected admin-created users,
  - cleanup script removed every fixture, session, invite, membership, queue entry, wrapped row, rename audit and auth user. Final cleanup check: remaining test profiles/sessions/clubs = 0/0/0.
- Local Supabase (127.0.0.1:54321) was reachable; the integration suite applied the new migration and ran `tests/integration/lookup-active-session.test.ts` (7/7).
- No phone was used: QR checks visited the URL encoded by the share link (`/j/<sessionId>`, `/c/<slug>/join/<sessionId>`, `/play/join?session=`, and the `%3Fsession%3D` encoded form was left to the existing middleware unit/E2E coverage).

## Decisions validated against the live project

- `lookup_active_session` now requires `is_active = true AND ended_at IS NULL` (migration `20261229000000_lookup_active_session_reject_ended`, prod stamp `20261229062220`). SQL spot checks: live session → 1 row; `ended_at`-set close-in-flight row → 0 rows; hidden E2E sandbox → 1 row.
- `is_hidden` remains a **listing-only** flag: `tests/e2e/scenario-q-hidden-sessions.spec.ts` states "Hiding is a LISTING concern, not access control — the whole e2e suite drives this session directly"; `scenario-s` relies on the hidden sandbox join link. The migration therefore does not filter hidden sessions.
- Player-facing active lists (`/play`, club lobby, `getMyClubs` count, leaderboard session options) filter `ended_at` the same way; a close-in-flight session reads as Past.

## Test matrix & results

Legend: **Run A** = 19-scenario browser suite (real registrations/reconnects via LoginForm); **Run B** = 9-scenario cookie-authenticated browser suite; **Run C** = 2 profileless stale-cookie checks; **LAS** = local Supabase integration suite; **SQL** = live RPC spot checks.

| ID | Flow | Expected | Result |
|---|---|---|---|
| T1 / A | Root `/`: login form, Home hidden, `?error=oauth`, `?error=already_linked`, unsafe `next`, `next=/` self-guard | form + messages; next preserved only when safe | PASS (A) |
| T2 / A | `/auth/callback` error/provider-error/already-linked → `/?error=…&next=…` | context preserved; unsafe next dropped | PASS (A) |
| T3 / A | Direct `/` registration → `/welcome` (recovery form, Home hidden) → bad paste error → paste `/j/<A>` → joins club/session | welcome recovery; play page; membership+queue | PASS (A; also B-S1) |
| T4 / A | Signed-out `/clubs/join?invite=` → `/?next=` → register → invite panel → Accept → club A lobby | invite context survives; token consumed by player | PASS (A, after rate-limit retries) |
| T5 / A | Clubless direct registrant → root PIN reconnect → `/welcome` recovery | lands welcome with recovery | PASS (A run 2; reconnect code unchanged later) |
| T6 / A | Root PIN reconnect (member, no queue) → `/play` picker: active session shown, ended-at row absent | picker correct | PASS (A) |
| T7 / A | Anonymous `/j/<A>` → new player Join Session → JoinFinalizer → play page | membership + waiting queue | PASS (A run 2; B-S2 covers authed path) |
| T8 / A | Returning PIN reconnect on same `/j/<A>` (same-URL replace) | JoinFinalizer completes; play page | PASS (A run 2) |
| T9 / A | Returning PIN reconnect on another club's `/j/<B>` | global fallback; joins club B + queue | PASS (A run 2) |
| T10 / A | Club-path `/c/<slug>/join/<A>` new player | joins session | PASS (A) |
| T11 / A | Club-only `/c/<slug>/join` new player | club lobby; no queue entry | PASS (A) |
| T12 / A | Dead/unknown/ended-at/foreign/malformed links; `/play/join?session=`; hidden sandbox link; invalid `/o/<token>` | explicit invalid state (no login form) / sandbox still joining / co-org invalid has Go home | PASS (A) |
| T13 / A | Session deactivated while signup form open → submit → `/j` invalid state | no membership/queue created | PASS (A run 2) |
| T14 / A | Inactive club → JoinFinalizer terminal error on returning reconnect | message, no Retry, Go home, Sign out, stays on join URL | PASS (A run 2; B-S8 covers authed path) |
| T15 / A | Returning player at signed-out invite link | reconnect → invite panel → accept | PASS (A run 2) |
| T16 / A | Rename gate: Home hidden, Sign out, Continue → original `next=/j/<A>` → joins session | **found stuck on "Saving…"** → `router.refresh()` after `push` removed; verified | PASS (B-S4 after fix; also B-S4 DB flags/queue) |
| T17 / A | `/o/<token>` new player → redeem → organizer dashboard + organizer row | enrolled + session_organizers | PASS (A run 2; B-S5 authed) |
| T18 / A | Wrapped dismiss network-abort → alert, guard reset, second Done navigates | no stuck "Saving"/alert path | PASS (A run 2; B-S6) |
| T19 / A | Root active-session filter (leftover queue entry in inactive session) + lobby Active/Past split | `/` → `/play` (not `/play/<closed>`); ended-at under Past | PASS (B-S7; Run A assertion was case-sensitive CSS text) |
| T3-B / B | `/play` for clubless injected user → `/welcome` → paste QR link → join | welcome recovery + join | PASS (B-S1) |
| S2 / B | Authed user at `/j/<A>` → JoinFinalizer | membership + queue | PASS (B-S2) |
| S3 / B | Authed club-A member at `/j/<B>` | club B membership + queue; A kept | PASS (B-S3) |
| S5 / B | Authed `/o/<token>` → CoOrganizerJoinFinalizer | organizer destination + row | PASS (B-S5) |
| S6 / B | Wrapped done with aborted server action then retry | alert → retry navigates | PASS (B-S6) |
| S7 / B | Leftover ended queue entry; root filter; lobby `1 active session`; ended-at under Past | no dead-session redirect; Active only session A | PASS (B-S7) |
| S8 / B | Club deactivated while authed on `/c/<slug>/join` | terminal club_inactive: no Retry, Go home, Sign out | PASS (B-S8) |
| S9 / B | Signed-in fresh invite accept | membership + lobby | PASS (B-S9) |
| C1 | `/welcome` with authenticated-but-profileless cookie | "Finish setting up your profile" link to `/`; Home hidden | PASS (C) |
| C2 | `/clubs/join?invite=` with profileless stale cookie → root recovery form → recreate profile → invite panel → accept | invite preserved, profile recreated, membership created | PASS (C) |
| LAS-1…7 | Local Supabase integration: active lookup, closeSession empties, unknown empty, 4 keys only, anon EXECUTE, ended_at empty, hidden still resolvable | all pass | PASS (7/7) |
| SQL | Live RPC: live session → row; ended-at → empty; hidden → row | matches migration | PASS |

### Rate-limit note (external)

Supabase Auth rate-limited anonymous sign-ins (`POST /signup` → 429 "Request rate limit reached") after the repeated browser runs/probes. This is an environment/account limit, not an app defect. Mitigations: rate-limit-aware retries in the harness, and cookie-injected sessions for admin-created test users to finish the remaining scenarios (Run B/C). Run A cases that require real `signInAnonymously` (T3/T4/T7/T10/T11/T13/T15/T16/T17) were verified before/despite throttling; Run A passed T1–T4 on the final code with retries.

## Skipped / cannot be covered locally (and why)

- **Live phone camera / installed PWA / iOS-Android in-app browsers** — no device. QR links were exercised by opening the exact URLs the QR encodes.
- **Real Google OAuth consent/account round-trip** — no Google test account/consent; the callback success path is covered by `tests/unit/auth-callback.test.ts` (AC-6/7), and live runs verified the callback error redirects preserve`next` (T2). The button's external redirect is not live-tested.
- **Live retryable JoinFinalizer failure** (DB fault during membership/queue write) — not induced against production data; unit tests cover retryable vs terminal classification (`join-finalizer.test.tsx`, JF-3/JF-5..7).
- **In-app-browser URL rewriting (encoded `?`)** — covered by existing middleware unit tests and `scenario-s`; not recreated in a device WebView.
- **Real production RLS edge cases / concurrent organizer actions** — only the public/anonymous paths and temporary-club fixtures were exercised; admin-created users were used only to obtain sessions, with service-role only for setup/cleanup/assertions.

## Commands / artefacts (local, not committed)

- Browser harness: `/tmp/onboarding-runtime/runtime.cjs` (runs 1–5 logs), `supplemental.cjs`, `profileless.cjs`; results JSON under `/tmp/onboarding-runtime/`.
- Migration: `supabase/migrations/20261229000000_lookup_active_session_reject_ended.sql`; applied via Supabase MCP; verified function body/ACL/stamp.
- Integration: `npx vitest run --config vitest.integration.config.ts tests/integration/lookup-active-session.test.ts` → 7/7.
- Unit/build validation on the final tree: `npx tsc --noEmit`, `npm run lint`, `npm run test:unit` (192 files / 2760 passed | 1 skipped), `npm run build` + server-exports check.
