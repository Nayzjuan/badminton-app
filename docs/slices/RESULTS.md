# How scoring, history, Wrapped, and leaderboards work

Present-tense description of implemented behaviour. **Schema:** `src/types/database.ts` (`Match`, `MatchGame`, `MatchHistory`, `MatchEvent`, `SessionWrappedStats`, `H2HRecord`). **End / cancel / edit:** `src/app/actions/match-lifecycle.ts`. **Score schema:** `src/lib/schemas/match.ts`. **History:** `src/app/actions/history.ts`. **Wrapped:** `src/app/actions/wrapped.ts`. **Leaderboards:** `src/app/actions/leaderboard.ts`. **H2H:** `src/app/actions/h2h.ts`. **Events:** `src/app/actions/match-events.ts`, `src/lib/match-event-log.ts`. Close-time Wrapped **invoke** is slice 2 (`closeSession`). Court refill after score is slice 5. Index: `docs/FEATURE_MAP.md`.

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
| `cancelMatchAction` | Organizer. CAS cancel; restore queue via `partitionCancelRestore`; `logMatchEvent(cancelled)` |

`endMatchInternal`: fetch match → authorize → status pre-check → RPC → requeue → court pipeline (slice 5) → `shouldRefreshLeaderboard` (30s module debounce) → `refresh_alltime_leaderboard`.

RPC `complete_match_with_score` CAS `in_progress` → `completed`, writes scores, emits `scored` via `record_match_event`. `endMatchInternal` maps `already_scored` / `match_cancelled`. `not_completed` is **not** on that path — it is a score-edit (`updateMatchDetails`) against a match that is no longer completed (`MatchActionCode`).

---

## 2. Corrections after the fact

| Action | Write | Ledgers |
|---|---|---|
| `updateMatchDetails` | Organizer: score edit on `matches` + `score_edit` event, **or** `revert_match_to_active` + `revert` | `refreshLedgersAfterMatchCorrection`: `refresh_cross_session_stats` + debounced all-time; if session already closed, `after(() => compute_session_wrapped)` |
| `fixPlayerRecord` | Organizer completed-roster swap/flip via `fix_record_swap_player` | RPC rebuilds partnerships/rivalries + leaderboard; closed session → Wrapped recompute |
| `resolveScoreCorrection` | Organizer via `resolve_score_correction` + `logMatchEvent(score_edit, via: score_correction)` | **Does not** refresh ledgers or Wrapped (unlike `updateMatchDetails`) |

Player requests: `requestScoreCorrection` (`notifications.ts`) — participant, active session, `scoreSchema`.

---

## 3. History (two reads)

| Surface | Mechanism |
|---|---|
| Organizer tab | `useMatchHistory` — client query on `matches` (`completed` / `cancelled`) + players/courts. **Not** `v_match_history`. |
| Player | `getMatchHistory` / `getAllSessionsHistory` — service-role `v_match_history`, `playerId === user.id`. |
| Wrapped recap list | `getAllSessionsHistory.wrappedSessionIds` from `session_wrapped_stats` presence |

`getMatchEvents`: authenticated + `isSessionOrganizer`; bound on `match_id_snapshot` **and** `session_id_snapshot`. `getSessionProvenance`: same gates; reads **`matches`** for the session (`status = completed`) — it does not query `match_events`.

---

## 4. Wrapped

Primary compute: `closeSession` (slice 2) — `refresh_cross_session_stats` then `compute_session_wrapped`. Secondary: closed-session score/roster corrections above.

`getWrappedData`: service client; session + `session_wrapped_stats` + profile + `v_match_history`. **No auth gate** (shareable, like TV). `dismissWrappedIntro(playerId)` stamps `intro_dismissed_at` on that `playerId` row — the action does not compare to `user.id`; the user-scoped client + RLS is the gate.

UI: `src/components/wrapped/*`. Routes: `/wrapped/...` and `/c/[slug]/wrapped/...`. Award copy: `src/lib/wrapped-awards.ts`.

---

## 5. Leaderboards

`src/app/actions/leaderboard.ts`. Ranking helpers `computeConfidenceScore` / `sortLeaderboard` / `assignRanks` (k differs per board).

| Board | Access | Source | Min GP |
|---|---|---|---|
| Session | Public per `sessionId` | RPC `get_session_leaderboard_public` | 1 |
| All-time | Login + `getMyActiveClubIds` | `v_alltime_leaderboard_mat`; movement `get_alltime_snapshot_before` | 10 |
| Monthly | Authenticated (RLS RPCs) | `get_monthly_leaderboard` / `get_leaderboard_months` | 8 |

Session and all-time boards merge streaks via `get_player_streaks`. Monthly does **not** — it sets `win_streak: 0` (the streak RPC is not month-scoped). All-time refresh is the debounce in `leaderboard-refresh.ts`, not a per-click rebuild.

---

## 6. H2H

`getH2HRecord` → RPC `get_h2h_record` with `p_club_id` from the session. Gate: authenticated and session member (organizer or a `queue_entries` row). UI: `H2HStrip` on organizer cards (`useH2H`).

---

## 7. File map

```
rg -l 'endMatchInternal|submitMatchScore|complete_match_with_score' src tests
rg -l 'getWrappedData|compute_session_wrapped|session_wrapped_stats' src tests
rg -l 'getSessionLeaderboard|getAllTimeLeaderboard|get_h2h_record' src tests
```

**Tests:** `tests/integration/score-submission.test.ts`, `match-update.test.ts`, `fix-record-ledgers.test.ts`; `tests/unit/history-actions.test.ts`, `wrapped-actions.test.ts`, `leaderboard-refresh.test.ts`, `h2h-actions.test.ts`, `end-match-cas-code.test.ts`; e2e `scenario-d-session-wrapped-dismiss.spec.ts`, `scenario-n-leaderboard.spec.ts`, `scenario-g-h2h-records.spec.ts`.

---

## 8. Invariants

1. Live scores go through `complete_match_with_score` (CAS). Do not `UPDATE matches` to `completed` from the client.
2. `already_scored` is success-shaped for the racing second submitter — the desired end state is reached.
3. All-time matview refresh is debounced (30s) and shared with reconnect.
4. Wrapped rows exist before `session_closed` claims `wrappedReady` (slice 2). A missing row replays the intro forever; a stale ledger must not claim ready.
5. Session leaderboard is shareable; all-time is club-scoped to clubs the caller belongs to.
6. Organizer history and player history are different queries. Do not “fix” one by pointing it at the other.

---

## 9. Shared seams

| Symbol | This slice | Other slices |
|---|---|---|
| `endMatchInternal` court refill | Calls slice 5 | Do not inline promote here |
| `compute_session_wrapped` | Semantics + closed-session recompute | Close invoke is slice 2 |
| `refresh_alltime_leaderboard` | Debounce + end-match | Reconnect (slice 1) also calls it |
| Queue `games_played` / `waiting` | `requeue_finished_players` | Slice 3 owns join/leave |
