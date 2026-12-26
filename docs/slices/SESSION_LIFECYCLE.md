# How a session lives

Present-tense description of implemented behaviour. **Source of truth for schema:** `src/types/database.ts` (`Session`, `ScoringFormat`, `PUBLIC_SESSION_COLUMNS`). **Actions:** `src/app/actions/sessions.ts`. **Organizer / active gates:** `src/app/actions/_shared.ts` (`isSessionOrganizer`, `isSessionActive`). **Engine triggers (do not describe the algorithm here):** `runEngineForSession` / `scheduleEngineForSession` in `src/app/actions/matchmaking.ts`. **Draft clear:** `clearAllUnpublishedDrafts` in `src/app/actions/match-drafts.ts`. **Broadcasts:** `src/lib/broadcast.ts`.

Identity, co-organizer *join*, and club membership: `docs/slices/CLUB_IDENTITY.md`. Engine internals: `docs/MATCHMAKING_ENGINE.md`. Index: `docs/FEATURE_MAP.md`.

This file does not propose changes. It describes the code on this tree.

---

## 1. What a session is

A session is one club night. It always belongs to one club (`sessions.club_id` NOT NULL). Players queue and play inside it; organizers toggle the engine and close it.

`createSession` does **not** insert courts. Courts are added later (`addCourtAction`, slice 5).

```mermaid
flowchart TB
  Create[createSession] --> Open[is_active true]
  Open --> Toggles[auto-MM / auto-publish / draft cap / court time]
  Open --> Close[closeSession]
  Close --> Claim[claimSessionClose: stamp ended_at]
  Claim --> Wrapped[refresh_cross_session_stats + compute_session_wrapped]
  Wrapped --> Flip["CAS is_active false"]
  Flip --> BC[broadcast session_closed]
  BC --> Teardown["cancel matches / queue left / courts closed"]
```

---

## 2. Row model

`ScoringFormat`: `"single" | "best_of_3" | "best_of_5"`.

| Column | Role |
|---|---|
| `club_id` | Tenant. Required at create (`isClubAdmin`). |
| `created_by` | Primary organizer. Trigger `handle_new_session` also inserts `session_organizers`. |
| `organizer_passcode` | Typed co-org secret. Unique among **active** sessions. Browser GRANT omitted (`PUBLIC_SESSION_COLUMNS`). |
| `co_organizer_invite_token` | QR co-org secret. Lazy-minted if null. Same GRANT lockdown. |
| `is_auto_matchmaking_on` | Engine master switch. DB default `true`. Atomic flip via RPC `toggle_auto_matchmaking`. |
| `auto_publish` | When true **and** auto-MM is on, engine writes already-published on-deck matches. Explicit target, not a flip. |
| `max_auto_drafts_override` | `null` = dynamic cap; integer **1–5** = ceiling. |
| `court_time_limit_minutes` | `null` = off; else integer **5–180**. |
| `is_active` | Night is open. Clients redirect when this flips false. |
| `ended_at` | Close **claim** stamps this while `is_active` is still true; final close writes it again with the flip. |
| `is_hidden` | Infra / E2E sandbox. Excluded from duplicate-create. Invite mint/redeem refused. Still readable by id. |

`PUBLIC_SESSION_COLUMNS` is every session column except the two secrets. Browser `select("*")` on `sessions` errors.

---

## 3. Create — `createSession`

Gates: authenticated; `clubId` required + valid UUID; `isClubAdmin`; `scoringFormatSchema`; name non-empty ≤60; optional passcode ≤20. **Not** `isSessionOrganizer` (the row does not exist yet).

Omitting `clubId` used to hit the CHILLAX DB default and skip the admin check — any authenticated user could self-provision an organizer session. Both real callers (`club-admin-panel`, `organizer-entry`) pass `clubId`.

**Duplicate-create guard.** Another **visible** (`is_hidden = false`) active session in the same club with `created_at` in the last **10 minutes** (`DUPLICATE_SESSION_WINDOW_MS`) → refuse, return `existingSessionId`. Best-effort SELECT-then-INSERT. A partial UNIQUE on `(club_id) WHERE is_active AND NOT is_hidden` is parked.

**Passcode.** Caller-supplied (trimmed, uppercased) or auto `BIRDIE_WORDS` + 4 crypto digits, up to 5 collision retries. Uniqueness among `is_active = true` only (`.eq`, never `ILIKE`). `23505` → friendly error.

**Insert:** `name`, `created_by`, `scoring`, `organizer_passcode`, `co_organizer_invite_token` (`generateCoOrganizerInviteToken`), `club_id`. Other columns take DB defaults. No broadcast, no engine, no courts.

---

## 4. Organizer-owned secrets

`getOrCreateCoOrganizerInvite`: auth + `isSessionOrganizer`; session must be active, `ended_at` null, not hidden. Returns existing token or CAS-mints one (`UPDATE … WHERE token IS NULL`). Path: `sessionCoOrgShare`. Redemption is slice 1 (`redeemCoOrganizerInvite`). Failures use a generic invalid message.

`getSessionForOrganizer`: auth + `isSessionOrganizer`; service-role `select("*")`. RLS `sessions_select` is `is_session_organizer(id) OR is_club_member(club_id)` — co-organizers and club members can already read **public** columns. Service role is required because GRANT omits `organizer_passcode` and `co_organizer_invite_token`. A player who only knows the UUID cannot read those secrets through this action (organizer gate).

Typed passcode join (`joinAsCoOrganizer`) is slice 1.

---

## 5. Toggles

All require auth + `isSessionOrganizer`. Denial messages do not distinguish “not yours” from “does not exist” (session-UUID oracle).

| Action | `isSessionActive`? | Write | Engine | Broadcast |
|---|---|---|---|---|
| `toggleAutoMatchmaking` | Yes — closed night must not draft | RPC `toggle_auto_matchmaking` (atomic flip) | ON → `scheduleEngineForSession` | `broadcastAutoMatchmakingToggled` (fire-and-forget) |
| `toggleAutoPublish(sessionId, enabled)` | No | `auto_publish: enabled` + read `is_auto_matchmaking_on` in one UPDATE…RETURNING | ON + auto-MM ON → `clearAllUnpublishedDrafts` then `scheduleEngineForSession`. ON + auto-MM OFF → persist only. OFF → persist only (live on-deck left alone) | `broadcastAutoPublishToggled` (fire-and-forget) |
| `applyDraftCapOverride(sessionId, cap, opId)` | No | `max_auto_drafts_override` | Auto ON → clear unpublished then **await** `runEngineForSession`. Auto OFF → persist only | `broadcastDraftCapPhase` **awaited** |
| `updateSessionSettings` | No | `court_time_limit_minutes` only (allowlisted) | None | None |

`isSessionActive` **fails open** (unreadable row → treat as active). Only `toggleAutoMatchmaking` uses it among these exports; the RPC itself does not check `is_active`.

**Auto-publish** is an explicit boolean, last write wins under concurrent clicks. UI disables it when auto-MM is OFF; the action still persists ON and skips clear/engine.

**Draft cap.** Gate order is load-bearing: uuid → cap bounds (`null` or 1–5) → `opId` UUID → auth → organizer. **Nothing emits until those pass**, so a failed call cannot leave co-organizers locked. `opId` is minted by the calling tab to ignore its own Realtime echo; the action only echoes it.

- Auto OFF: emit a lone `done` (no lock) so other boards refetch the chip.
- Auto ON: `clearing` → clear → `generating` → engine → `done` in `finally` (the single unlock, including clear-failure returns). Engine throw after a successful clear is logged; the action still returns success (next queue mutation re-runs the engine). `CAP_PHASE_LOCK_TTL_MS = 45_000` (not exported — `"use server"` modules may only export async functions). There is **no** `phase` parameter and must never be one (that would recreate a forgeable lock).

**Court time.** `updateSessionSettings`: `undefined` only → `{}` (not `{ success: false }`). `null` disables. Integers must be 5–180. Service-role write.

---

## 6. Player status poll — `getPlayerSessionStatus`

Auth only (not organizer). Service-role read of `is_active` plus, when closed, whether **this caller** has a `session_wrapped_stats` row (`hasWrapped`). Returns booleans, never the session row.

Exists because `session_closed` broadcast can miss a phone, and player dashboards poll courts/queue, not the session row. Soft-removed members lose RLS on both the row and the private channel at once; only a service-role read answers them.

No session row → error (not “closed”). Wrapped lookup error → `hasWrapped: false`. Active session → `hasWrapped: false`.

---

## 7. Close — `closeSession`

Destructive. Auth + `isSessionOrganizer` **before** any session-id lookup (collapses not-found / already-closed / not-yours into one unauthorized). Service-client construct errors return `{ success: false, message }` (never throw).

1. **`claimSessionClose`** — stamp `ended_at` while `is_active` stays true so clients (which watch the flip) do not redirect until Wrapped has been attempted. Loser: `alreadyClosed` if the night is done, `closeInFlight` if another closer is still in Wrapped. Stale claim steal after `CLOSE_CLAIM_STALE_MS` (30s).
2. **Wrapped phase** (`CLOSE_WRAPPED_PHASE_MS = 5_000`): `refresh_cross_session_stats` then `compute_session_wrapped`. Timeout / failure is **non-fatal** — close continues with `wrappedReady: false` (lobby, not a broken recap). One retry on a **fast** compute failure; never retry timeout / `57014` / `55P03`. If compute succeeded but the ledger step did not, force `wrappedReady` false (awards would omit this session; no recompute path except `fixPlayerRecord`).
3. **CAS flip** `is_active: false` + `ended_at` where still `is_active`. 0 rows → already closed; do not broadcast or teardown.
4. **`broadcastSessionClosed(sessionId, wrappedReady, closer)`** — retried inside the helper; `delivered` reported so the UI does not claim a clean close no phone heard.
5. **Teardown in parallel** (after announce, so boards do not watch the night evaporate while still “active”): `matches` pending/in_progress → `cancelled`; `queue_entries` waiting/drafted/on_deck/playing → `left`; all `courts` → `closed`. Direct filtered UPDATEs (no SELECT-then-UPDATE gap).

`joinQueueAction` refuses a closed session; a closed board is unreachable. Half-failure mode is “closed with possibly stale child rows”, not “torn down but still active”.

**`renotifySessionClosed`.** Separate action. Session must already be `is_active === false`. Re-emits `session_closed` only — does **not** re-run `compute_session_wrapped` (that RPC is not idempotent against a moved club ledger). `wrappedReady` from whether **any** wrapped row exists for the session. Realtime down → `{ success: false }`.

---

## 8. File map

```
rg -l 'createSession|closeSession|toggleAutoMatchmaking|toggleAutoPublish|applyDraftCapOverride' src tests
rg -l 'claimSessionClose|renotifySessionClosed|getPlayerSessionStatus|getSessionForOrganizer' src tests
rg -l 'broadcastSessionClosed|broadcastAutoMatchmakingToggled|broadcastDraftCapPhase' src
```

| Area | Files |
|---|---|
| Actions | `src/app/actions/sessions.ts` |
| Gates | `src/app/actions/_shared.ts` |
| Engine schedule (seam) | `src/app/actions/matchmaking.ts` |
| Draft clear (seam) | `src/app/actions/match-drafts.ts` |
| Broadcast | `src/lib/broadcast.ts` |
| Invite token shape | `src/lib/co-organizer-invite.ts` |
| RPCs | `toggle_auto_matchmaking`, `refresh_cross_session_stats`, `compute_session_wrapped` |
| UI callers | `src/components/organizer/organizer-entry.tsx`, `src/components/clubs/club-admin-panel.tsx` |

**Tests:** `tests/integration/session-lifecycle.test.ts`, `close-session.test.ts`; `tests/unit/close-session-timeout.test.ts`, `auto-publish-session-action.test.ts`, `draft-cap-action.test.ts`, `draft-cap-override.test.ts`, `session-active-guard.test.ts`, `tenancy-guards.test.ts` (`TG-DUP`); `tests/e2e/scenario-l-session-management.spec.ts`, `scenario-q-hidden-sessions.spec.ts`.

---

## 9. Invariants

1. A session has a club. `createSession` requires `clubId` + club owner/admin.
2. `isSessionOrganizer` is the mutation gate (slice 1). Create is the exception (`isClubAdmin` instead).
3. Organizer-gated denials are not a session-existence oracle.
4. Auto-MM OFF means the engine does not run from these toggles. Auto-publish ON is inert until auto-MM is on.
5. Draft-cap lockout: the process that takes the lock emits `done`. No client-supplied phase.
6. Close claims first, computes Wrapped under a budget, flips `is_active`, announces, then tears down. Wrapped failure does not keep the night open.
7. `renotifySessionClosed` is the only retry for a missed `session_closed` broadcast; it must not recompute Wrapped.
8. `is_hidden` sessions are real rows (E2E) but never duplicate-create targets and never mint/redeem co-org invites.
9. Browser clients never `select("*")` on `sessions`. Organizer passcode reads go through `getSessionForOrganizer`.

---

## 10. Shared seams

| Symbol | This slice | Other slices |
|---|---|---|
| `createSession` / `club_id` | Definition | Slice 1 (admin roster) |
| `isSessionOrganizer` / `isSessionActive` | Consumer | Defined in slice 1 |
| `joinAsCoOrganizer` / `redeemCoOrganizerInvite` / `getOrCreateCoOrganizerInvite` | Invite mint lives here | Join is slice 1 |
| `scheduleEngineForSession` / `runEngineForSession` | Triggered by toggles | Algorithm is slice 4 |
| `clearAllUnpublishedDrafts` | Called on cap / auto-publish ON | Owned by slice 5 |
| Queue `left` + courts `closed` on close | Written here | Ordinary transitions are slices 3 and 5 |
| `compute_session_wrapped` | Close path | Pages are slice 6 |
| `session_closed` broadcast | Emitted here | Watchers are slice 8 |
