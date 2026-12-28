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
| `subscribeToProfiles` | `profiles` | **none** (RLS / `can_read_profile`) |

Channel name: `{channelPrefix}:{table}:{sessionId}` when `channelPrefix` is set, else `{table}:{sessionId}`. `subscribeToSessionRow` follows the same convention with `session-row` as the table segment — `{channelPrefix}:session-row:{sessionId}` when prefixed, else `session-row:{sessionId}` (not `sessions:{sessionId}`); every current caller passes `undefined`, so the live topic is `session-row:{sessionId}`. The prefix lets two hooks on one page subscribe to the same table on distinct topics without colliding on a Phoenix channel. `subscribeToOrganizerBroadcast` has no `channelPrefix` parameter; its topic is fixed at `session-events:{sessionId}` (§3).

Every helper defers channel construction and `.subscribe()` until `whenRealtimeAuthReady()` settles (the helper returns its unsubscribe synchronously; the join happens from `.then()`). RLS binds at **join**; a later `setAuth` does not fix an already-joined channel.

`createBrowserSupabaseClient`: eager `getSession` → `realtime.setAuth` (only when a session token exists); `onAuthStateChange` → `setAuth`; **socket recycle** (await `disconnect()`, then `connect()`) when going no-session → session while channels exist. `whenRealtimeAuthReady` resolves immediately once eager hydration has settled; before that it times out at 3s (`REALTIME_AUTH_READY_TIMEOUT_MS`) so the deferred join proceeds as anon rather than hanging forever.

---

## 3. Broadcast

Topic is exactly `session-events:{sessionId}` — **no** `realtime:` prefix. Client join: `{ config: { private: true } }`. REST body also `private: true`. Service-role POST to `/realtime/v1/api/broadcast`. Timeout 3s per attempt; only `broadcastSessionClosed` retries (once, after 300ms).

Wire events: `organizer_intervention`, `session_closed`, `auto_matchmaking_toggled`, `auto_publish_toggled`, `cap_saturation`, `rematch_deferred`, `draft_cap_phase`, `queue_notice`, `drafts_published`.

`broadcast.ts` must not enter the browser bundle (`tests/unit/client-bundle-boundaries.test.ts`). It is not a `"use server"` module.

Extra session channel (not in `realtime.ts`): `useOrganizerSession` opens `session-settings:{sessionId}` for `sessions` UPDATE, then **strips** `is_auto_matchmaking_on` and `auto_publish` from the applied patch (those travel on broadcast).

Session closure has three independent detection paths in `useSessionClosedWatcher` (mounted directly on the organizer board and via `useOrganizerBroadcast` on player screens): the `session_closed` broadcast, `subscribeToSessionRow` (`is_active=false`), and a 20s status poll with a 5s minimum gap that also reacts to visibility and channel-status transitions. A missed broadcast is still discovered by the row event or the poll.

---

## 4. Hook contract (do not break)

1. `fetchXxxRef.current = fetchXxx` — subscription callbacks must not close over a changing fetch.
2. Racey overlapping fetches use a monotonic `fetchSeq` (drop stale). Not every hook has one; some only debounce, and `useOrganizerCourts` currently has neither.
3. `matches` + `match_players` share one `trailingDebounce` where they drive the same refetch (`useSessionData`, `useOrganizerMatches`, `usePlayerMatch`, `useTvBoard`); `usePlayerMatch` also routes its `queue_entries` stream through that same debouncer. `useMatchAlerts` is **intentionally** separate: its match handler is eager and only the `match_players` bootstrap re-seed is debounced.
4. Standard refetch debounce: `REALTIME_REFETCH_DEBOUNCE_MS` (200) via `src/lib/trailing-debounce.ts`. `useLeaderboard` uses its own 500 ms `setTimeout` debounce instead; `useQueue`, `useOrganizerQueue`, and `useOrganizerCourts` call their fetcher directly with no debounce.
5. Organizer “live” pill: `connectedChannelIds.size === REALTIME_CHANNEL_COUNT` (**5**: courts, queue, matches, match_players, profiles). **Do not** count the broadcast channel, `subscribeToSessionRow`, or `session-settings`.

`channelPrefix` examples: `"session-data"` (`useSessionData`), `"player-match"` (`usePlayerMatch`'s `queue_entries` stream only; its `matches`/`match_players` streams are unprefixed), `"org-history"` (`useMatchHistory`), `"leaderboard"` (`useLeaderboard`), `"tv"` (`useTvBoard`), `"player-history"` (`match-history.tsx`), and `"alerts-*"` (`useMatchAlerts`). `useQueue` and the organizer dashboard sub-hooks pass `undefined`; on the organizer page each of those unprefixed topics has exactly one subscriber.

---

## 5. Push

Types: `ON_DECK_WARNING` | `COURT_CALL`. `pushToPlayers(userIds, type, sessionId?)` de-dupes ids, reads `push_subscriptions` (service role), configures VAPID via `web-push` (lazy, normalizing base64 keys), sends with concurrency 20, and prunes 410/404 endpoints. Every in-app caller except the `sendPlayerNotification` wrapper wires `pushToPlayers` inside server `after()` — never from hooks. The `sendPlayerNotification` server-action wrapper (`src/app/actions/notifications.ts`) calls `pushToPlayers` directly and has no callers in `src/`. Enrollment: `subscribeAndPersist` (which calls `registerServiceWorker`) via `NotificationEnrollment`; SW at `/sw.js`.

---

## 6. File map

```
rg -l 'subscribeToOrganizerBroadcast|whenRealtimeAuthReady|channelPrefix' src tests
rg -l 'postBroadcast|broadcastSessionClosed|pushToPlayers' src tests
```

**Tests:** `tests/unit/realtime-private-broadcast.test.ts`, `realtime-auth-recycle.test.ts`, `trailing-debounce.test.ts`, `realtime-refetch-debounce.test.tsx`, `push-server.test.ts`, `use-organizer-broadcast-closure.test.ts`, `use-match-alerts.test.ts`, `client-bundle-boundaries.test.ts`; `tests/integration/realtime-broadcast-rls.test.ts`; e2e `scenario-r-resilience.spec.ts`.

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
