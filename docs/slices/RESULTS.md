# How scoring, history, Wrapped, and leaderboards work

Present-tense description of implemented behaviour. **Schema:** `src/types/database.ts` (`Match`, `MatchGame`, `MatchHistory`, `MatchEvent`, `SessionWrappedStats`, `H2HRecord`). **End / cancel / edit:** `src/app/actions/match-lifecycle.ts`. **Score schema:** `src/lib/schemas/match.ts`. **History:** `src/app/actions/history.ts`. **Wrapped:** `src/app/actions/wrapped.ts`. **Leaderboards:** `src/app/actions/leaderboard.ts`. **H2H:** `src/app/actions/h2h.ts`. **Events:** `src/app/actions/match-events.ts`, `src/lib/match-event-log.ts`. **Corrections / requests:** `src/app/actions/notifications.ts`, `src/app/actions/fix-player-record.ts`. Close-time Wrapped **invoke** is slice 2 (`closeSession`). Court refill after score is slice 5. Index: `docs/FEATURE_MAP.md`.

This file does not propose changes. It describes the code on this tree.

---

## 1. Completing a match

```mermaid
flowchart TB
  Player[submitMatchScore] --> End[endMatchInternal]
  Org[endMatchAction] --> End
  End --> RPC[complete_match_with_score CAS]
  RPC --> Requeue[requeue_finished_players]
  Requeue --> Court[slice 5: promote / refill]
  Requeue --> LB[debounced refresh_alltime_leaderboard]
```

`scoreSchema`: integers 0…`MAX_BADMINTON_SCORE`, scores unequal.

| Action | Who |
|---|---|
| `submitMatchScore` | Roster participant (`match_players`); then `endMatchInternal(..., participantVerified: true)` |
| `endMatchAction` | Organizer **or** player on the roster; `participantVerified: false` (internal re-checks) |
| `cancelMatchAction` | Organizer. CAS cancel → `logMatchEvent(cancelled)`; restore queue via `partitionCancelRestore`; then the slice-5 promote/refill pipeline + engine scheduling; broadcast `match_cancelled`. |

`endMatchInternal`: fetch match → authorize → status pre-check → `getActorContext` → RPC → fetch roster/requeue → court pipeline (slice 5) → `shouldRefreshLeaderboard()` (per-instance 30s pre-gate) → `refresh_alltime_leaderboard` (global 30s + advisory-lock gate in SQL).

RPC `complete_match_with_score` CAS `in_progress` → `completed`, writes scores, emits `scored` via `record_match_event`; `endMatchInternal` maps `already_settled` to `match_cancelled` when cancelled and `already_scored` otherwise. The JS status pre-check handles only `completed`/`cancelled`, so a `pending` match still reaches the RPC and its zero-row CAS is reported as `already_scored` (no score is written). `not_completed` is **not** on that path — it is a score-edit (`updateMatchDetails`) against a match that is no longer completed (`MatchActionCode`, `src/app/actions/_shared.ts`).

---

## 2. Corrections after the fact

| Action | Write | Ledgers |
|---|---|---|
| `updateMatchDetails` | Organizer: score edit on `matches` (CAS `status = completed`) + `score_edit` event, **or** revert via `revert_match_to_active` (JS fallback if RPC missing) + `revert`; both call `closePendingScoreCorrections` (`resolved` on edit, `superseded` on revert) | `refreshLedgersAfterMatchCorrection`: `refresh_cross_session_stats` + JS-gated all-time RPC; if `sessions.is_active` is false, `after(() => compute_session_wrapped)` (non-fatal) |
| `fixPlayerRecord` | Organizer completed-roster swap/flip via `fix_record_swap_player`; RPC calls `refresh_cross_session_stats` + `refresh_alltime_leaderboard()` | Closed session → `after(compute_session_wrapped)` (non-fatal) |
| `resolveScoreCorrection` | Organizer via `resolve_score_correction` (updates match + notification) + best-effort `logMatchEvent(score_edit, via: score_correction)` | **Does not** refresh ledgers, leaderboard, or Wrapped (unlike `updateMatchDetails`) |

`updateMatchDetails`'s revert arm does not pre-check `match.status === 'completed'`; `revert_match_to_active` locks by id/session and updates any existing row to `in_progress` without a prior-status guard.

Player requests: `requestScoreCorrection` (`notifications.ts`) — participant, completed match, active session, `scoreSchema`; emits one pending notice per match (duplicate rejected).

---

## 3. History (two reads)

| Surface | Mechanism |
|---|---|
| Organizer tab | `useMatchHistory` — browser client, four sequential reads: `matches` (`completed` / `cancelled`) → `match_players` → `profiles` → `courts`, plus `subscribeToMatches` realtime refetch. **Not** `v_match_history`. |
| Player | `getMatchHistory` / `getAllSessionsHistory` — authenticated + `playerId === user.id`; service-role `v_match_history`; `getAllSessionsHistory` also reads `sessions` on the caller client and `session_wrapped_stats`/`clubs` on the service client (three stages). |
| Wrapped recap list | `getAllSessionsHistory.wrappedSessionIds` from `session_wrapped_stats` presence |

`getMatchEvents`: authenticated + `isSessionOrganizer`; bound on `match_id_snapshot` **and** `session_id_snapshot`. `getSessionProvenance`: same gates; reads **`matches`** for the session (`status = completed`) — it does not query `match_events`.

---

## 4. Wrapped

Primary compute: `closeSession` (slice 2) — `refresh_cross_session_stats` then `compute_session_wrapped`. Secondary: closed-session score/roster corrections above.

`getWrappedData`: UUID-validates, then uses the service client to fetch session, `session_wrapped_stats`, profile, and `v_match_history` in parallel. **No auth gate** (shareable, like TV). A missing stats row yields `EMPTY_STATS` with `introDismissed: false`; the root page 404s only when the profile is missing, and the club page also 404s on a session↔club mismatch. `dismissWrappedIntro(sessionId, playerId)` updates only rows matching `session_id`, `player_id`, and `intro_dismissed_at IS NULL`; the action does not compare to `user.id` — the caller-scoped client + RLS own-row update policy (`player_id = auth.uid()`) is the gate. Table-level grants let authenticated users update any column of their own row; the action itself writes only `intro_dismissed_at`. No matching row returns `{ success: true, dismissed: false }`. `WrappedShell` invokes it from Done / Back to Lobby; the intro CTA only hides the overlay locally. Both routes skip the intro when `?recap=1`.

UI: `src/components/wrapped/*`. Routes: `/wrapped/[sessionId]/[playerId]` (public), `/wrapped/preview` (static mockup), and `/c/[clubSlug]/wrapped/[sessionId]/[playerId]` (club-namespaced). Award copy: `src/lib/wrapped-awards.ts`.

---

## 5. Leaderboards

`src/app/actions/leaderboard.ts`. Ranking helpers `computeConfidenceScore` / `sortLeaderboard` / `assignRanks` (k differs per board).

| Board | Access | Source | Min GP |
|---|---|---|---|
| Session | Public per `sessionId` | RPC `get_session_leaderboard_public` | 1 |
| Annual | Login + `getMyActiveClubIds`; service-only RPC | `get_year_leaderboard(p_year, p_club_ids)`; `get_leaderboard_years(p_club_ids)` | none |
| Monthly | Authenticated via invoker-rights RLS (no action-level auth gate) | `get_monthly_leaderboard` / `get_leaderboard_months`; optional `clubSlug` → `p_club_id` | 8 |

The annual board ranks with the pure `src/lib/annual-leaderboard.ts` module: under 100 games the score is wins; at 100+ it is exact `wins / games × 100`; ties use raw win percentage, point differential, points for, then name. It has no minimum-games filter, no confidence smoothing, and no lifetime streak or Δ. It reads a live Manila-year aggregate, so score corrections are reflected on the next fetch. Session and Monthly retain their existing confidence scoring and thresholds; Session merges streaks from `get_player_streaks`, Monthly sets `win_streak: 0`. The lifetime `v_alltime_leaderboard_mat` and its refresh gate remain for Wrapped awards, not for this board.

Monthly club scope: `getMonthlyLeaderboard`, `getLeaderboardMonths`, and `getPlayerMonthlyStats` resolve `clubSlug` with `getClubBySlug`; a missing/unknown slug becomes `p_club_id = null`, which the RPC treats as all caller-visible clubs (RLS still applies). Unlike `getYearLeaderboard`, the monthly path has no fail-closed check for an unknown slug.

---

## 6. H2H

`getH2HRecord` → RPC `get_h2h_record` with `p_club_id` from the session. Gate: authenticated and session member (organizer or a `queue_entries` row). The RPC runs invoker-rights on the caller's client, so `matches`/`match_players`/`sessions` RLS (`session_access_level`: organizer or active club member) is a second, narrower gate; a queue-entry-only non-club-member passes the action gate but receives an all-zero record (one row of zeros), which `H2HStrip` hides. UI: `H2HStrip` on organizer `SortableCard`s (Drafts and On Deck) via `useH2H`.

---

## 7. File map

```
rg -l 'endMatchInternal|submitMatchScore|complete_match_with_score' src tests
rg -l 'getWrappedData|compute_session_wrapped|session_wrapped_stats' src tests
rg -l 'getSessionLeaderboard|getYearLeaderboard|get_h2h_record' src tests
```

**Tests:** `tests/integration/score-submission.test.ts`, `match-update.test.ts`, `fix-record-ledgers.test.ts`; `tests/unit/history-actions.test.ts`, `wrapped-actions.test.ts`, `leaderboard-refresh.test.ts`, `h2h-actions.test.ts`, `end-match-cas-code.test.ts`; e2e `scenario-d-session-wrapped-dismiss.spec.ts`, `scenario-n-leaderboard.spec.ts`, `scenario-g-h2h-records.spec.ts`.

---

## 8. Invariants

1. Live scores go through `complete_match_with_score` (CAS). Do not `UPDATE matches` to `completed` from the client.
2. For a completed row, a racing second submitter gets `success: false` with `code: already_scored`; clients treat that code as settled because the desired end state is reached. (A `pending` row reaching the RPC is also returned as `already_scored`; see §1.)
3. All-time matview refresh is globally debounced (30s + advisory-lock gate inside `refresh_alltime_leaderboard`) with a per-instance pre-gate in `leaderboard-refresh.ts`; reconnect shares the JS pre-gate.
4. `closeSession` (slice 2) computes Wrapped before flipping `is_active`/broadcasting and sets `wrappedReady` only when both `refresh_cross_session_stats` and `compute_session_wrapped` succeed; compute upserts rows only for players with `games_played > 0` and does not delete rows when a recompute drops a player to zero, so readiness is session-wide and a stale row can survive a correction. `renotifySessionClosed` (slice 2) re-emits `wrappedReady = (row count > 0)` without rechecking ledger freshness. A direct visit with no stats row renders the empty recap with the intro, and `dismissWrappedIntro` returns `dismissed: false`; the close watcher's `getPlayerSessionStatus` probe sends a no-row viewer to the lobby when the probe succeeds.
5. Session leaderboard is shareable; all-time is club-scoped to clubs the caller belongs to.
6. Organizer history and player history are different queries. Do not “fix” one by pointing it at the other.

---

## 9. Shared seams

| Symbol | This slice | Other slices |
|---|---|---|
| `endMatchInternal` / `cancelMatchAction` court pipeline | Calls slice 5 promote/refill + engine scheduling | Do not inline promote here |
| `compute_session_wrapped` | Semantics + closed-session recompute | Close invoke is slice 2 |
| `refresh_alltime_leaderboard` | Global 30s advisory-lock gate; JS callers also use `shouldRefreshLeaderboard` | Reconnect (slice 1) also calls it |
| Queue `games_played` / `waiting` | `requeue_finished_players` | Slice 3 owns join/leave |
