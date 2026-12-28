# How realtime, broadcast, and push work

Present-tense description of implemented behaviour. **Subscriptions:** `src/lib/realtime.ts`. **Server emit:** `src/lib/broadcast.ts` (`import "server-only"`). **Auth-before-join:** `whenRealtimeAuthReady` / `setAuth` in `src/utils/supabase/client.ts`. **Web Push:** `src/lib/notifications/push-server.ts` (`pushToPlayers`), `src/lib/notifications/push-client.ts`, `public/sw.js`. Feature meaning of each event lives in the slice that **emits** it. Index: `docs/FEATURE_MAP.md`.

This file does not propose changes. It describes the code on this tree.

---

## 1. Three transports

| Transport | Direction | Module |
|---|---|---|
| `postgres_changes` | DB → browser | `subscribeTo*` in `realtime.ts` |
| Realtime **broadcast** | Server REST → browser | `postBroadcast` in `broadcast.ts` |
| Web Push | Server → device OS | `pushToPlayers` |

Push and Supabase Realtime do not share a channel. Foreground audio (`useMatchAlerts` / `src/lib/notifications/audio.ts`) is a fourth path and **does not** call `sendPlayerNotification`.

```mermaid
flowchart LR
  DB[(Postgres)] --> PC[postgres_changes]
  PC --> Hooks[useOrganizer* / useSessionData / TV]
  Actions[Server actions] --> BC[postBroadcast session-events]
  BC --> Org[subscribeToOrganizerBroadcast]
  Actions --> Push[pushToPlayers]
  Push --> SW[public/sw.js]
```

---

## 2. postgres_changes

`subscribeToTable`: `event: "*"`, `schema: public`, `filter: session_id=eq.{sessionId}` unless noted.

| Export | Table | Filter |
|---|---|---|
| `subscribeToCourts` | `courts` | `session_id` |
| `subscribeToQueue` | `queue_entries` | `session_id` |
| `subscribeToMatches` | `matches` | `session_id` |
| `subscribeToMatchPlayers` | `match_players` | **none** (RLS per row) |
| `subscribeToSessionRow` | `sessions` | `UPDATE`, `id=eq.{sessionId}` |
| `subscribeToSessionSettings` | `sessions` | `UPDATE`, `id=eq.{sessionId}` |
| `subscribeToProfiles` | `profiles` | **none** (RLS / `can_read_profile`) |

Channel name: `{channelPrefix}:{table}:{sessionId}` when `channelPrefix` is set, else `{table}:{sessionId}`. `subscribeToSessionRow` follows the same convention with `session-row` as the table segment — `{channelPrefix}:session-row:{sessionId}` when prefixed, else `session-row:{sessionId}` (not `sessions:{sessionId}`); `useSessionClosedWatcher` (the only production caller) passes `undefined`, so the live topic is `session-row:{sessionId}` (the deferred-subscriptions test also exercises the prefixed form). The prefix lets two hooks on one page subscribe to the same table on distinct topics without colliding on a Phoenix channel. `subscribeToOrganizerBroadcast` has no `channelPrefix` parameter; its topic is fixed at `session-events:{sessionId}` (§3). `subscribeToSessionSettings` has no `channelPrefix` parameter; its topic is fixed at `session-settings:{sessionId}` (§3).

Every helper defers channel construction and `.subscribe()` until `whenRealtimeAuthReady()` settles (the helper returns its unsubscribe synchronously; the join happens from `.then()`). Cleanup marks the instance inactive before removing the channel, so a late `CLOSED` from a torn-down subscription cannot clear a newer same-topic subscription. RLS binds at **join**; a later `setAuth` does not fix an already-joined channel. A bare `CLOSED` while active reports disconnected; `CHANNEL_ERROR`/`TIMED_OUT` still log errors.

`createBrowserSupabaseClient`: eager `getSession` → `realtime.setAuth` (only when a session token exists); `onAuthStateChange` → `setAuth`; **socket recycle** (await `disconnect()`, then `connect()`) when going no-session → session while channels exist, and once when a token arrives after the 3s auth timeout with channels present. `whenRealtimeAuthReady` resolves immediately once eager hydration has settled; before that it shares one bounded wait whose timer is cleared when hydration wins, timing out at 3s (`REALTIME_AUTH_READY_TIMEOUT_MS`) so the deferred join proceeds as anon rather than hanging forever.

---

## 3. Broadcast

Topic is exactly `session-events:{sessionId}` — **no** `realtime:` prefix. Client join: `{ config: { private: true } }`. REST body also `private: true`. Service-role POST to `/realtime/v1/api/broadcast`. Default timeout 3s per attempt; only `broadcastSessionClosed` retries (once, after 300ms). The two pre-engine `draft_cap_phase` phases (`clearing`/`generating`) use a 1.5s per-attempt ceiling; `done` keeps 3s.

Wire events: `organizer_intervention`, `session_closed`, `auto_matchmaking_toggled`, `auto_publish_toggled`, `cap_saturation`, `rematch_deferred`, `draft_cap_phase`, `queue_notice`, `drafts_published`.

`broadcast.ts` must not enter the browser bundle (`tests/unit/client-bundle-boundaries.test.ts`). It is not a `"use server"` module.

Delivery contract: non-ordering broadcasts (`organizer_intervention`, `drafts_published`, the auto toggles, `cap_saturation`, `rematch_deferred`, `queue_notice`) are scheduled with `after()` so they do not block the action response and are not cut off when the response finishes. `broadcastSessionClosed` stays awaited because `closeSession` returns its `delivered` result; `closeSession` now runs the broadcast concurrently with teardown, and the committed `sessions.is_active=false` row UPDATE remains the guaranteed close signal. `applyDraftCapOverride` keeps `clearing` → `generating` → `done` awaited in order (the lease/release contract); only the per-phase timeouts above change.

Session settings channel: `useOrganizerSession` calls `subscribeToSessionSettings(supabase, sessionId, onChange)`, which owns `session-settings:{sessionId}` for `sessions` UPDATE. The hook **strips** `is_auto_matchmaking_on` and `auto_publish` from the applied patch (those travel on broadcast) and does not count this channel in the live pill.

Session closure has three independent detection paths in `useSessionClosedWatcher` (mounted directly on the organizer board and via `useOrganizerBroadcast` on player screens): the `session_closed` broadcast, `subscribeToSessionRow` (`is_active=false`), and a 20s status poll with a 5s minimum gap that also reacts to visibility and channel-status transitions. A missed broadcast is still discovered by the row event or the poll.

---

## 4. Hook contract (do not break)

1. `fetchXxxRef.current = fetchXxx` — subscription callbacks must not close over a changing fetch.
2. Racey overlapping fetches use a monotonic `fetchSeq` (drop stale); `useOrganizerCourts`, `useQueue`, `useOrganizerQueue` profiles, `useTvBoard`, and `useLeaderboard`'s `myStats` all carry one. `useMatchAlerts` only debounces its bootstrap re-seed.
3. `matches` + `match_players` share one `trailingDebounce` where they drive the same refetch (`useSessionData`, `useOrganizerMatches`, `usePlayerMatch`, `useTvBoard`); `usePlayerMatch` gives `queue_entries` its own debouncer for the held-reservation badge only. `useMatchAlerts` is **intentionally** separate: its match handler is eager and only the `match_players` bootstrap re-seed is debounced.
4. Subscription refetches use `REALTIME_REFETCH_DEBOUNCE_MS` (200) via `src/lib/trailing-debounce.ts` (`useOrganizerCourts`, `useQueue`, `useOrganizerQueue`, and the player `match-history.tsx` use it); `useLeaderboard` keeps its own 500 ms `setTimeout` debounce. Action/refresh/auth-recovery fetches are not debounced.
5. Organizer “live” pill: `connectedChannelIds.size === REALTIME_CHANNEL_COUNT` (**5**: courts, queue, matches, match_players, profiles). **Do not** count the broadcast channel, `subscribeToSessionRow`, or `session-settings`.

`channelPrefix` examples: `"session-data"` (`useSessionData`), `"player-match"` (`usePlayerMatch`'s `queue_entries` stream only; its `matches`/`match_players` streams are unprefixed), `"org-history"` (`useMatchHistory`), `"leaderboard"` (`useLeaderboard`), `"tv"` (`useTvBoard`), `"player-history"` (`match-history.tsx`), and `"alerts-*"` (`useMatchAlerts`). `useQueue` and the organizer dashboard sub-hooks pass `undefined`; on the organizer page each of those unprefixed topics has exactly one subscriber.

---

## 5. Push

Types: `ON_DECK_WARNING` | `COURT_CALL`. `pushToPlayers(userIds, type, sessionId?)` de-dupes ids, reads `push_subscriptions` (service role), configures VAPID via `web-push` (lazy, normalizing base64 keys), sends with concurrency 20 and an 8s per-send socket timeout, and prunes 410/404 endpoints (logging prune failures without throwing). Every in-app caller except the `sendPlayerNotification` wrapper wires `pushToPlayers` inside server `after()` — never from hooks. The `sendPlayerNotification` server-action wrapper (`src/app/actions/notifications.ts`) calls `pushToPlayers` directly and has no callers in `src/`. `unsubscribeAndRemove` logs a DB delete failure and returns `false`. Enrollment: `subscribeAndPersist` (which calls `registerServiceWorker`) via `NotificationEnrollment`; SW at `/sw.js`.

---

## 6. File map

```
rg -l 'subscribeToOrganizerBroadcast|whenRealtimeAuthReady|channelPrefix' src tests
rg -l 'postBroadcast|broadcastSessionClosed|pushToPlayers' src tests
```

**Tests:** `tests/unit/realtime-private-broadcast.test.ts`, `realtime-deferred-subscriptions.test.ts`, `realtime-auth-recycle.test.ts`, `broadcast-delivery.test.ts`, `trailing-debounce.test.ts`, `realtime-refetch-debounce.test.tsx`, `push-server.test.ts`, `push-client.test.ts`, `use-organizer-broadcast-closure.test.ts`, `use-match-alerts.test.ts`, `player-match-history.test.tsx`, `client-bundle-boundaries.test.ts`; `tests/integration/realtime-broadcast-rls.test.ts`; e2e `scenario-r-resilience.spec.ts`.

---

## 7. Invariants

1. `setAuth` before subscribe. Private broadcast join as `anon` fails.
2. Topic string is identical on POST and on client join.
3. `broadcast.ts` is server-only.
4. Do not add the broadcast channel to `REALTIME_CHANNEL_COUNT`.
5. Push is OS-level; realtime is the open tab. Both can fire for the same transition.

---

## 8. Shared seams

Emitters live in slices 2–6. Action emitters: `rg -l 'from "@/lib/broadcast"' src/app/actions` (currently `notifications.ts`, `sessions.ts`, `match-drafts.ts`, `live-match-swap.ts`, `match-lifecycle.ts`, `swap-player.ts`, `queue.ts`, `matchmaking.ts`); `src/lib/session-notice-write.ts` is the library emitter (`broadcastQueueNotice`). `src/lib/realtime.ts` imports only payload types. This slice owns **how** the message moves, not **why**.
