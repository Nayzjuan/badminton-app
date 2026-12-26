# How the queue works

Present-tense description of implemented behaviour. **Source of truth for schema:** `src/types/database.ts` (`QueueEntry`, `QueueStatus`, `QueueWithWaitTime`, `QueueFullWithWaitTime`, `QueueStatusEvent`). **Mutations:** `src/app/actions/queue.ts`. **Registration join:** `completeRegistrationJoinAction` (`src/app/actions/registration.ts`). **Gates:** `isSessionActive`, `isSessionOrganizer` (`src/app/actions/_shared.ts`). **Engine hook:** `runEngineForSession` in `after()` — algorithm is `docs/MATCHMAKING_ENGINE.md`. Session close bulk-`left`: `docs/slices/SESSION_LIFECYCLE.md`. Identity join: `docs/slices/CLUB_IDENTITY.md`. Index: `docs/FEATURE_MAP.md`.

This file does not propose changes. It describes the code on this tree.

---

## 1. What this slice is

One `queue_entries` row per `(session_id, player_id)`. Engine **priority** is `(games_played ASC, joined_at ASC)` — not the nullable `position` column (no app writes `position` in `src/`).

```mermaid
flowchart TB
  Join[joinQueueAction] --> RPC[join_queue RPC]
  RPC --> Waiting[status waiting]
  Checkout[checkoutPlayer] --> Left[status left]
  Kick[removePlayerFromQueue] --> Left
  Pause[togglePlayerPause] --> Flag[is_paused]
  Close[closeSession] --> Left
  Waiting --> Engine[slice 4 writes drafted / on_deck / playing]
```

**Checkout vs sign-out.** `checkoutPlayer` (`useQueue.leaveQueue`) sets `left` and stays signed in. `playerLogOut` / `signOut` clear the Auth cookie and do **not** write the queue.

There is **no** organizer action that enqueues an arbitrary `playerId`. Organizers join **themselves** via `joinQueueAction`. Everyone else enters via QR / registration → the same action.

---

## 2. Row model

`QueueStatus`: `"waiting" | "drafted" | "on_deck" | "playing" | "left"`.

| Column | Role |
|---|---|
| `joined_at` | Wait-timer and priority anchor. Refreshed on rejoin from `left`. |
| `games_played` | Join/rejoin floors to `MAX(existing, MIN(active pool))`. Incremented on match end (slice 6). |
| `status` | Lifecycle. Audited on change (`queue_status_events`). |
| `is_paused` | Soft pause: still listed, **excluded** from the engine pool (`fetchActivePoolDetailed`). |
| `paused_at` | Set on pause; cleared on unpause, join/rejoin, checkout, organizer kick. |
| `position` | Unused by queue actions. |

Unique `(session_id, player_id)`.

**RLS / grants.** Browser clients SELECT and self-INSERT. `UPDATE` on `queue_entries` is revoked from `anon` / `authenticated` — checkout, fallback join, pause, and kick use `createServiceClient`.

---

## 3. Views

| View | Rows | Used by |
|---|---|---|
| `v_queue_with_wait_time` | `status = waiting` only | Engine pool (`fetchActivePoolDetailed`). Adds `wait_minutes`, `is_bottleneck` (>20 min), profile fields, `is_paused`. |
| `v_queue_full_with_wait_time` | `waiting`, `drafted`, `on_deck` (not `playing` / `left`) | Organizer queue panel. `status_priority`: on_deck=0, drafted=1, waiting=2. Trailing `paused_at`. |

Player hook `useQueue` reads **`queue_entries` directly** (`waiting|drafted|on_deck|playing`), not the views.

---

## 4. Actions (`src/app/actions/queue.ts`)

Engine after a real transition: `after(() => runEngineForSession(sessionId))`.

### `joinQueueAction(sessionId)`

Self only (`player_id = auth uid`). Gates: UUID, auth, rename/confirm flags → `{ requiresRename: true }`, `isSessionActive` → `"This session has ended."`

Write: RPC `join_queue`. On RPC miss, `joinQueueFallback` (insert or revive `left`). Inherited games: `GREATEST(existing, MIN(games_played of waiting|drafted|on_deck|playing))`. Rejoin clears pause. RPC actions: `inserted` | `reactivated` | `unchanged`. Already in an active status → `unchanged` (no `joined_at` refresh, no engine). Missing `action` is treated as a transition (engine runs).

Callers: `completeRegistrationJoinAction`, player `useQueue`, organizer dashboard self-join.

### `checkoutPlayer(sessionId)`

Self only. Refuses `on_deck` / `playing` (read + TOCTOU on the update). Fail-closed if the status read errors. Write: `left`, pause cleared, only where status is `waiting|drafted|left`. Then RPC `checkout_player_cleanup_drafts` (unpublished pending drafts; JS fallback if `PGRST202`). Notices + match-event log for cancelled drafts. Engine always scheduled on the way out.

### `togglePlayerPause(sessionId, playerId, isPaused)`

Organizer only. **No** status guard — a `playing` row can be flagged paused (engine still excludes them from the *next* pool; they stay on court). Does not change `status`, `joined_at`, or `games_played`. Engine runs only on **unpause**. Pause does not.

### `removePlayerFromQueue(sessionId, playerId)`

Organizer kick. RPC `remove_player_from_queue_organizer`: lock row, pull from pending matches, cancel if fewer than 4, restore other drafted/on_deck bodies to `waiting`, set target `left`. Fallback: `left` only. Then explicit pause clear. Broadcasts organizer intervention; engine on success.

Distinct from club `removeMember` (slice 1).

---

## 5. Status writers

**This slice:** `left` ↔ `waiting` via join/checkout/kick.

**Seams (do not reimplement here):**

| Transition | Typical owner |
|---|---|
| `waiting` → `drafted` / `on_deck` / `playing` | Engine + drafts (slices 4–5) |
| `playing` → `waiting` | Match end `requeue_finished_players` (slice 6) |
| Roster-derived status | `queue_status_after_roster_change` — never overwrites `left` |
| All active → `left` | `closeSession` (status only; that UPDATE does not clear pause) |
| Identity merge | `migrate_player_identity` (slice 1) |

RPC `rejoin_queue(p_session_id)` exists (typed in `database.ts`; comment in `src/utils/supabase/client.ts`). **No caller in `src/`** — production rejoin is `joinQueueAction`.

---

## 6. Audit — `queue_status_events`

Append-only. Trigger `trg_log_queue_status_change` `AFTER UPDATE OF status` when old ≠ new. `actor_uid` is JWT `sub` or **NULL** for service-role writers (every server action and the engine). RLS on, no policies; service-role SELECT/DELETE only. Pause toggles do **not** log (status unchanged).

---

## 7. File map

```
rg -l 'joinQueueAction|checkoutPlayer|togglePlayerPause|removePlayerFromQueue' src tests
rg -l 'v_queue_with_wait_time|v_queue_full_with_wait_time|queue_status_events' src tests supabase
```

| Area | Files |
|---|---|
| Actions | `src/app/actions/queue.ts` |
| Player hook | `src/hooks/use-queue.ts` |
| Organizer hook | `src/hooks/use-organizer-queue.ts` |
| UI | `src/components/organizer/queue-control.tsx` |
| Pool read | `src/lib/matchmaking-db.ts` (`fetchActivePoolDetailed`) |
| Organizer self-join CTA | `src/lib/organizer-join-queue.ts` |
| RPCs | `join_queue`, `checkout_player_cleanup_drafts`, `remove_player_from_queue_organizer` |

**Tests:** `tests/unit/queue-actions.test.ts`, `use-queue.test.ts`, `use-organizer-queue.test.ts`, `organizer-join-queue.test.ts`; `tests/integration/queue-join.test.ts`, `player-checkout.test.ts`, `player-pause.test.ts`, `queue-status-audit.test.ts`; `tests/e2e/scenario-m-player-queue.spec.ts`.

---

## 8. Invariants

1. Unique `(session_id, player_id)`. Rejoin updates the same row; it does not insert a second.
2. Join is self-scoped. Organizers cannot plant another player in the queue.
3. `left` is checkout/kick/close — not sign-out.
4. Pause is not a status. The engine skips paused waiting bodies; pause does not trigger a run.
5. `on_deck` / `playing` cannot self-checkout. Organizer kick still can.
6. Inherited games floor is the live pool min — returning players do not jump a room that has already rotated.
7. Queue UPDATEs go through the service role (or SECURITY DEFINER RPCs). Do not add a browser `.update` on `queue_entries`.
8. `isPlayerInSessionScope` (slice 1 PIN/skill) is “any queue row for this session”, including `left`.

---

## 9. Shared seams

| Symbol | This slice | Other slices |
|---|---|---|
| `joinQueueAction` | Definition | Registration (slice 1), engine trigger (slice 4) |
| `status` / `is_paused` | Ordinary transitions | Engine pool, occupancy, reconnect unstick |
| `closeSession` → `left` | Consumer | Defined in slice 2 |
| `runEngineForSession` | Scheduled from join/unpause/checkout/kick | Algorithm is slice 4 |
| Draft cleanup on checkout | Calls `checkout_player_cleanup_drafts` | Draft rows are slice 5 |
