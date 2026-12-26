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

Channel name: `{prefix}:{table}:{sessionId}` when `channelPrefix` is set, else `{table}:{sessionId}` — except `subscribeToSessionRow`, which joins `session-row:{sessionId}` (not `sessions:{sessionId}`). Prefix exists so two hooks on one page do not collide on a Phoenix topic.

Every helper `await`s `whenRealtimeAuthReady()` before `.subscribe()`. RLS binds at **join**; a later `setAuth` does not fix an already-joined channel.

`createBrowserSupabaseClient`: eager `getSession` → `realtime.setAuth`; `onAuthStateChange` → `setAuth`; **socket recycle** (`disconnect` then `connect`) when going no-session → session while channels exist. `whenRealtimeAuthReady` times out at 3s (`REALTIME_AUTH_READY_TIMEOUT_MS`) and joins as anon rather than hanging forever.

---

## 3. Broadcast

Topic is exactly `session-events:{sessionId}` — **no** `realtime:` prefix. Client join: `{ config: { private: true } }`. REST body also `private: true`. Service-role POST to `/realtime/v1/api/broadcast`. Timeout 3s. Only `broadcastSessionClosed` retries.

Wire events: `organizer_intervention`, `session_closed`, `auto_matchmaking_toggled`, `auto_publish_toggled`, `cap_saturation`, `rematch_deferred`, `draft_cap_phase`, `queue_notice`, `drafts_published`.

`broadcast.ts` must not enter the browser bundle (`tests/unit/client-bundle-boundaries.test.ts`). It is not a `"use server"` module.

Extra session channel (not in `realtime.ts`): `useOrganizerSession` opens `session-settings:{sessionId}` for `sessions` UPDATE, then **strips** `is_auto_matchmaking_on` and `auto_publish` from the applied patch (those travel on broadcast).

---

## 4. Hook contract (do not break)

1. `fetchXxxRef.current = fetchXxx` — subscription callbacks must not close over a changing fetch.
2. Racey overlapping fetches use a monotonic `fetchSeq` (drop stale). Not every hook has one; some only debounce.
3. `matches` + `match_players` share one `trailingDebounce` where they drive the same refetch. `useMatchAlerts` is **intentionally** separate.
4. Debounce: `REALTIME_REFETCH_DEBOUNCE_MS` (200) via `src/lib/trailing-debounce.ts`.
5. Organizer “live” pill: `connectedChannelIds.size === REALTIME_CHANNEL_COUNT` (**5**: courts, queue, matches, match_players, profiles). **Do not** count the broadcast channel, `subscribeToSessionRow`, or `session-settings`.

`channelPrefix` examples: `"session-data"`, `"player-match"`, `"org-history"`, `"leaderboard"`, `"tv"`, `alerts-*`. Organizer dashboard hooks use `undefined` (they are the only subscriber of those topics on that page).

---

## 5. Push

Types: `ON_DECK_WARNING` | `COURT_CALL`. `pushToPlayers(userIds, type, sessionId?)` reads `push_subscriptions` (service role), VAPID via `web-push`, concurrency 20, prunes 410/404. Fired from server `after()`, never from hooks. Enrollment: `subscribeAndPersist` + `registerServiceWorker` (`/sw.js`).

---

## 6. File map

```
rg -l 'subscribeToOrganizerBroadcast|whenRealtimeAuthReady|channelPrefix' src tests
rg -l 'postBroadcast|broadcastSessionClosed|pushToPlayers' src tests
```

**Tests:** `tests/unit/realtime-private-broadcast.test.ts`, `realtime-auth-recycle.test.ts`, `trailing-debounce.test.ts`, `push-server.test.ts`, `client-bundle-boundaries.test.ts`; `tests/integration/realtime-broadcast-rls.test.ts`; e2e `scenario-r-resilience.spec.ts`.

---

## 7. Invariants

1. `setAuth` before subscribe. Private broadcast join as `anon` fails.
2. Topic string is identical on POST and on client join.
3. `broadcast.ts` is server-only.
4. Do not add the broadcast channel to `REALTIME_CHANNEL_COUNT`.
5. Push is OS-level; realtime is the open tab. Both can fire for the same transition.

---

## 8. Shared seams

Emitters live in slices 2–6 (`sessions.ts`, `queue.ts`, `match-drafts.ts`, `matchmaking.ts`, `match-lifecycle.ts`, `session-notice-write.ts`). This slice owns **how** the message moves, not **why**.
