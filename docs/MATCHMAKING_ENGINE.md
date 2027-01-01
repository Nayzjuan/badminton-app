# How the matchmaking engine works

Present-tense description of implemented behaviour. **Source of truth for numbers:** `src/lib/constants.ts`. **Source of truth for the algorithm:** `src/lib/matchmaking-core.ts`. **Orchestration:** `src/app/actions/matchmaking.ts` (`runEngineInternal`, `callNextMatch`, `refillFreedCourtAfterPromotion`). **Pool and commits:** `src/lib/matchmaking-db.ts`. **Kill switches and deferral helpers:** `src/lib/matchmaking-slots.ts`. **Trial log:** `src/lib/engine-events.ts`.

Older long-form narrative: `MATCHMAKING.md` (does not describe the least-repeated fallback, rematch deferral, escape holds, or `engine_events`). Rotation investigation and the archived implementation plan: `docs/archive/ROTATION_FRESHNESS_IMPLEMENTATION.md` / `docs/archive/ROTATION_FRESHNESS.md`. Integration with the rest of the app: `APP_MANIFEST.md` §3.1 (via `DOC_INDEX.md`).

This file does not propose changes. Flag-gated paths below describe **both** the code default and the flag-on behaviour; which path production takes is whatever env the deployed build reads.

---

## 1. What it is

The engine is a **queue → on-deck filler**. It never assigns a player onto a court.

1. Players sit in `queue_entries` as `waiting`.
2. The engine composes a four and writes a `matches` row, `status = pending` (on-deck / draft).
3. The organizer (or auto-publish) **publishes**.
4. Promotion (`promoteOnDeckMatchInternal`) puts the front-most *ready* published pending match on a free court as `in_progress`. Order is `sort_order` ascending (nulls last), then `created_at` ascending. Unready holds are skipped. A ready match whose roster contains a `left` player is cleared and the next ready match is tried.
5. The match ends; players re-enter the queue; the engine may run again.

Doubles only (`PLAYERS_PER_MATCH = 4`).

```mermaid
flowchart TB
  T[Join / leave / unpause / match end / publish / clear / toggle ON / Call Next] --> E[runEngineForSession]
  E --> G{Pre-slot gates}
  G -->|fail| X[No draft]
  G -->|pass| S[Per slot: pool + snapshot]
  S --> P[composeEngineProposal]
  P --> R{Rematch fallback + MATCHMAKING_REMATCH_DEFER on?}
  R -->|yes, deferral state| EH{Escape hold committed?}
  EH -->|yes| OD
  EH -->|no| D{Defer?}
  D -->|yes| WAIT[Stop; rematch_deferred]
  D -->|no| H
  R -->|no| H{Ordinary hold gates?}
  H -->|yes| HD[Held draft: 3 waiting + 1 still playing]
  H -->|no| C[executeMatch → pending]
  HD --> OD[On-deck]
  C --> OD
  OD --> CN[Call Next]
  CN --> CT[Court in_progress]
  CT --> END[Match ends → queue]
  END --> E
```

---

## 2. When it runs

`runEngineForSession` runs when `sessions.is_auto_matchmaking_on` is ON. Callers:

| Trigger | Where |
|---|---|
| Player joins or reactivates the queue | `joinQueueAction` |
| Player unpauses (`is_paused` → false) | `togglePlayerPause` |
| Player checks out | `checkoutPlayer` |
| Organizer removes a player from the queue | `removePlayerFromQueue` |
| Match ends or is cancelled | `endMatchAction` / `cancelMatchAction` (then maybe `refillFreedCourtAfterPromotion`) |
| Organizer turns auto-matchmaking ON | `toggleAutoMatchmaking` |
| Organizer publishes a draft, publishes all, or clears on-deck / unpublished drafts | `match-drafts.ts` |
| Organizer changes the draft-cap override, or turns auto-publish ON | `applyDraftCapOverride` / `toggleAutoPublish` |
| Call Next succeeds in promoting | `callNextMatch` schedules a refill |
| Call Next finds nothing on-deck | `runEngineInternal(..., bypassGate=true)` inline, then retries promotion |

Pausing does **not** trigger a run. Join retries that report `unchanged` do not trigger a run.

A process-level `engineRunningFor` set serialises one session per Node process. Concurrent Vercel workers are serialised by row locks inside `create_match_with_players` / `create_held_cross_court_match`.

When `MATCHMAKING_REMATCH_DEFER` is on, auto-publish end/cancel that finds nothing to promote calls `refillFreedCourtAfterPromotion`: run the engine **inline**, claim the freed court, retry promotion once. Flag off, or draft mode, schedules the engine the old way and does not auto-seat.

---

## 3. Gates before any four is chosen

`runEngineInternal` + `src/lib/matchmaking-slots.ts`. `waitingCount` here is every `v_queue_with_wait_time` row with `status = waiting`, **including paused players**. Pause is applied later, in the composition pool (§4).

| Gate | Rule | Skipped by Call Next (`bypassGate`) |
|---|---|---|
| Toggle | `sessions.is_auto_matchmaking_on` | Call Next still requires the toggle ON; it only skips the *soft* gate |
| Open courts | ≥1 court not `closed` | No |
| Held heartbeat | If any pending hold has `held_ready_at` null, `recomputeHeldReadiness` runs and pending rows are re-read | No |
| Draft cap | Cap count < 3 / 5 / 6 by `waitingCount` (`getDynamicDraftCap` at 25 / 30). Draft mode counts unpublished pending minus unready holds. Auto-publish counts published-or-held pending. `max_auto_drafts_override` is a **ceiling** only. An opt-in total budget (`MATCHMAKING_DRAFT_TOTAL_CAP=on`) additionally bounds **all** pending matches (published on-deck + unpublished drafts + held) by `dynamicCap`, independently of the override. Default OFF | No |
| Soft gate | `waitingCount` ≤ 4 **and** a match `in_progress` **and** max wait on those waiting rows < 8 min → **defer**. If the in-progress count read fails, the gate does **not** defer | **Yes** |
| Pool diversity (slot 2+) | Need ≥ 8 estimated waiters (`4 + MIN_FREE_POOL_FOR_ON_DECK`) | **Yes** |

Soft gate constants: `GATE_POOL_THRESHOLD = 4`, `GATE_HOLD_MINUTES = 8`. Release is `maxWait >= GATE_HOLD_MINUTES` (or `maxWait >= CRITICAL_WAIT_MINUTES`, which is redundant at 20 ≥ 8). A Red Zone waiter (wait ≥ 20) therefore already releases the gate. After 8 minutes it **releases** and will schedule from those 4.

Draft-mode cap counts unpublished pending matches **minus** unready holds (`countDraftsAgainstCap`). Auto-publish cap counts published-or-held pending. Unready holds do not consume draft-mode cap slots.

Per slot, after those gates: re-fetch pool + snapshot; stop the burst if the snapshot fails or fewer than 4 eligible waiters remain.

---

## 4. Who is eligible (the pool)

Each slot calls `fetchActivePoolDetailed`: `v_queue_with_wait_time`, `status = waiting`, then drop `is_paused`.

**Rest.** Returning players (`games_played > 0`) need `wait_minutes ≥ MIN_REST_MINUTES` (18). First-game players are exempt. If that filter would leave fewer than 4 people, it is **waived**. Typical games in recent production are shorter than 18 minutes, so the waiver fires often.

**Held.** Players already parked on an unready held draft are `drafted` and out of this view.

Each engine **slot** re-fetches pool and snapshot so a draft committed earlier in the same burst counts toward caps and diversity.

---

## 5. History the engine can see

One snapshot per slot (`fetchSessionMatchSnapshot`): committed matches (`completed`, `in_progress`, **pending**) newest first (`created_at` DESC, `id` DESC). Fail-closed if the read fails or the session exceeds `SESSION_MATCH_SNAPSHOT_CEILING` (200). Empty history would make every pairing look fresh.

Pure derivations from that snapshot:

| Derivation | Used for |
|---|---|
| `derivePairCounts` | Session-wide partner counts (hard cap) and opponent counts (soft cap). Pending drafts count immediately |
| `deriveOverlapMap` | Anchor familiarity (teammate weight = opponent weight = 2) over the anchor’s last `ANTI_REPEAT_LOOKBACK` (5) matches |
| `deriveRecentRosters` | Last `ROSTER_LOOKBACK_COUNT` (10) rosters for `isDiversityViolation`; the lookback actually applied is `getEffectiveLookback` (§7) |
| `deriveLastSides` → `lastOpponents` / `lastPartners` | **Last match only**, each player, no lookback window |
| `fetchRecentClearedRosters` | Organizer-cleared exact fours, TTL `REJECTED_ROSTER_TTL_MINUTES` (30), at most `REJECTED_ROSTER_FETCH_LIMIT` (12) events. Fail-open |

---

## 6. Who is the anchor

`scoreAndSortPool` sorts by `priorityScore` descending, then `joined_at` ascending. Score differences of `0.001` or less are treated as a tie. **`pool[0]` is the anchor.** That is not always the longest waiter: score subtracts games.

`computePriorityScore`:

| Tier | When | Score |
|---|---|---|
| Hard Cap | wait ≥ 25 **and** games < 5 | 2000 + `Math.round((wait − 25) × 10)` |
| Red Zone | wait ≥ 20 | 1000 + wait − (games × 8) — can land **below** 1000 with game debt |
| Normal | wait < 20 | wait − (games × 8), can be negative |

Red Zone test is `isRedZonePlayer`: wait ≥ 20 **or** `priorityScore >= 1000`. Pulled (still-playing) bodies are never Red Zone. Downstream consumers must use `isRedZonePlayer`, never a score test alone — a Red Zone wait with heavy game debt can score below 1000.

---

## 7. Picking the four (`runAlgorithm`)

Pure function. Anchor is fixed. Companions are searched.

1. **Pre-filter:** drop anyone already at `MAX_PARTNERSHIP_REPEATS` (2) **with the anchor**. No waivers (not Red Zone, not last-resort). With the rematch flag on, also drop anyone who is an immediate-rematch pair **with the anchor**.
2. **Skill windows.** Normal: ±1 then ±2. Red Zone anchor: ±1, ±2, ±3, ±4. Every pair in the four must fit the window (`isGroupValid`).
3. **Score candidates** (lower = better):
   - Normal: `−priorityScore + overlap×10_000 + gamesAhead×10_000`
   - Red Zone: overlap and games-ahead at 100 so urgency wins
   - `gamesAhead` = games above the waiting-pool minimum (fresh-first). Pulled bodies exempt.
4. **`buildCombinationGroup`:** N-choose-3. First valid triple if there is no last-opponent map; otherwise argmin of fairness + `CONSECUTIVE_OPPONENT_PENALTY` (3) × last-game cross-net repeats. At most **one** pulled (still-playing) body. Rematch flag on: reject a triple whose three companions rematch **each other** (anchor rematches already left in step 1).
5. **Immediate rematch** (`hasImmediateRematch` / `isImmediateRematchPair`): any pair that shared **either** player’s last game, either side, is rejected on this pass.
6. **Diversity:** ≥3 of the 4 appeared together in a recent roster. Lookback is `getEffectiveLookback(eligible + 1)`: ≤5 → 2, 6–9 → 3, 10–15 → 4, 16+ → 7. Exact organizer-cleared four is treated the same (`isRejectedRoster`).
7. **Swap ladder** if diversity/rejection hits: replace one companion (Tier 1–2); else `rotatedDraft` same four, different split (Tier 3). A Red Zone swap *target* is never benched — may flag `forcedRepeat` and seat anyway. Swap and balance-swap paths re-check rematch on the **full four**.
8. **Last-resort:** if the anchor has waited > 15 min and every window failed, drop skill checks. Rematch flag on: first companion triple in score order whose three companions are not rematch pairs of each other (not greedy top-3). Rematch flag off: top 3 by score. Always `isMixedLevel` and `forcedRepeat`. Partnership / last-partner still apply in `snakeDraft`.

Then wrappers in `composeEngineProposal`:

- **Freshness refresh** (`runAlgorithmWithFreshness`): if the four is `forcedRepeat` or `isBackToBackRepeat` (≥3 of 4 from *someone’s* last game), may replace with a ±2 four. Replacement must not be a diversity/rejection/back-to-back/rematch four, must keep served Red Zone players, must not raise games-ahead or anchor overlap, must not raise consecutive-opponent staleness, `snakeDraft` must not `usedCapOverride`, and may spend at most `FRESHNESS_WAIT_SLACK_MINUTES` (10) of summed companion wait. Cannot stall. Off with `MATCHMAKING_FRESHNESS_REFRESH=false`.
- **Shared-games preference** (`findLessRepeatedFour`): if any pair already has `partners + opponents ≥ MAX_SHARED_GAMES` (2), search a four with **strictly fewer** over-cap pairs. Keeps the anchor and served Red Zone players; ±2 skill; may spend at most 1 extra games-ahead; rematch flag on rejects rematch fours, rematch flag off rejects back-to-back fours; `snakeDraft` must not `usedCapOverride`. When the rematch flag is off, the replacement also must not raise consecutive-opponent staleness. No alternative → original four + a warning log. Soft.
- **Least-repeated fallback** (`findLeastRematchFour`, `MATCHMAKING_LEAST_REMATCH_FALLBACK`, unset = on): runs on the *yielded* rematch four only, after the shared-games preference. Keeps the anchor and every served Red Zone player; ±2 skill window; anchor partnership-cap pre-filter; `snakeDraft` without `usedCapOverride`; diversity + rejected-roster checks; total games-ahead no higher than the served four’s. Rank = `countImmediateRematchPairs` → over-cap pairs → `fairness + CONSECUTIVE_OPPONENT_PENALTY × staleness`. Served only when it has **strictly fewer** immediate-rematch pairs; otherwise the yielded four stands, so the fallback can never stall or tie. `rematchFallback` stays true; `sharedOverCapPairs` / `backToBackRepeat` are recomputed; `leastRematchRefresh: true`; `leastRematchFromPairs` / `leastRematchToPairs` record the pair-count drop. Flag off = pre-Task-1 output. Replay diagnostic: `leastRematchRefreshes` (`--least-rematch on|off`). On a refresh, `runEngineInternal` writes `engine_events.kind = least_rematch_refresh`.

**The rematch yield:** if the rematch-free pass returns `rematchBlocked` (a four exists only with rematch on), `runEngineInternal` calls `composeEngineProposal` again with `rematchFallback: true`, which re-runs with rematch **off** and **serves that four**. Rest is not waived. That is why a last waiting group who just played together can be seated. A rematch that appears *without* this yield is skipped before `executeMatch`, and that skip **stops the burst**. A rematch **held** pick is dropped; the waiting four is kept. A held commit that fails (`executeHeldMatch` TOCTOU skip or other failure) also keeps the waiting four and continues to deferral / ordinary commit. An ordinary `executeMatch` failure, including a `create_match_with_players` NULL slot-skip, **stops the burst**.

**Escape holds first (Task 4, same `MATCHMAKING_REMATCH_DEFER` flag).** When the composed four is a rematch fallback and the flag is on, `runEngineInternal` first reads the fresh deferral state. **Only in the state where the run would otherwise defer** (no court needs a match AND ≥1 `in_progress` match; the same fresh pending/in-progress read the deferral uses) does it try one **escape hold** — a cross-court hold triggered by `result.rematchFallback` (not by `wantsFresherFour`) and judged against the fallback four. If a court needs a match, the escape hold is skipped (a hold would leave that free court idle); the ordinary pre-Task-4 path runs (ordinary hold if `wantsFresherFour`, else the fallback is committed). Only if no escape hold is committed does the deferral decision below run. The flag gates both; with it off, neither path is taken. Details in §10.

**Rematch deferral (Task 3b, `MATCHMAKING_REMATCH_DEFER`, explicit `on` only).** `isRematchDeferEnabled` is the one flag that ships OFF when unset — it does not use `isEnvFlagEnabled`. After compose and after the escape-hold attempt, `runEngineInternal` stops WITHOUT committing when ALL of these hold (`shouldDeferRematchFallback`): the flag is on; not Call Next (`bypassGate`); `result.rematchFallback`; no court needs a match (`available` courts ≤ published, ready pending matches — a held draft counts only when `held_ready_at` is stamped and due); at least one `in_progress` match; anchor is not Red Zone or Hard Cap (`anchorBlocksRematchDefer`). The pending set is re-read fresh for this decision (earlier slots may have committed), and any read error fails safe toward serving. A deferral writes `engine_events.kind = rematch_deferred` with `payload.holdSkipReason` and broadcasts `rematch_deferred` — **not** `cap_saturation` (no cap notice). Organizers see “Waiting for a better mix. Next court to finish will be included.” Call Next never defers. The next court end/cancel (or a queue join) runs the engine again. Flag off = the pre-Task-3 path.

The deferral context is built only when the escape-hold anchor is allowed (`anchorAllowsEscapeHold`). If that guard fails, neither the escape hold nor the deferral runs.

---

## 8. How they sit (`snakeDraft` / `rotatedDraft`)

Sort four by skill descending. Three splits: `[0,3] vs [1,2]` (snake), `[0,2] vs [1,3]`, `[0,1] vs [2,3]` (top vs bottom, only if balanced).

**Hard seating bans (never waived):**

- Last-game partners (`isLastPartnership`) — same *side* only; they may face each other
- Lopsided high+high vs low+low when a balanced mixed split exists

**Soft seating ladder** (`selectSplit`): prefer never-partners and opponent pairs under `MAX_OPPONENT_REPEATS` (2); then relax opponent cap; then allow partner count 1. If every balanced split is partnership-capped, `snakeDraft` may `usedCapOverride` and the main path tries a balance-preserving body swap; if none, it can seat over-cap rather than stall. `rotatedDraft` does not cap-override.

---

## 9. Caps — hard vs soft

| Cap | Value | Hard? | Meaning |
|---|---|---|---|
| Partnership | 2 same-team meetings / session | **Hard** | Pre-filter + seating. Manual assignment is the only bypass |
| Last-game partner | last match, same side | **Hard** | Seating. Stall reason `consecutive` |
| Immediate rematch | last match, either side | **Preference, then yield** | See §7 |
| Opponent | 2 cross-net / session | Soft | Seating preference |
| Shared games | 2 either side / session | Soft | Replacement search after the four is chosen |
| Diversity 3-of-4 | recent rosters | Swap, then accept | 2-of-3 does not trigger |
| Consecutive opponent penalty | 3 | Tie-break | Cannot reorder games-ahead or Red Zone |

Session-wide “you already played them twice tonight” is mostly **soft**. Consecutive “you just played them” is a preference that **yields**. Partnership is the only hard *session* pair cap.

---

## 10. Hold (cross-court)

When the waiting-only four is **stale** (`wantsFresherFour`: forced repeat, or someone would face a last-game opponent, or shared-games over-cap), the engine may pull **one** still-playing body and commit a **held** draft: 3 waiters (`drafted`) + 1 body left `playing`.

**Ordering (Task 4).** With `MATCHMAKING_REMATCH_DEFER=on`, an engine run that lands on a rematch fallback tries an **escape hold first**, then Task 3b's deferral, then the commit. Only if the escape hold attempt fails does the deferral decision run; if the run is not deferred, the fallback four is committed. With the flag off this is exactly the pre-Task-3 hold path (the ordinary `wantsFresherFour` trigger, `anchorBlocksReach` margin, no escape-hold attempt, no deferral).

**Escape holds (Task 4; gated by the same explicit-`on` flag).** An escape hold is a hold tried when the composed four is a rematch fallback **and the run is in the state where it would otherwise defer** — the fresh pending/in-progress read says no court needs a match and at least one match is `in_progress`. If a court needs a match, or nothing is in progress, the escape hold is not attempted: a free court must not idle while a body finishes, so the ordinary pre-Task-4 hold path runs unchanged (`wantsFresherFour` + `anchorBlocksReach` + no D4) and otherwise the fallback is committed. It differs from the ordinary hold in:

- **Trigger:** `result.rematchFallback`, not `wantsFresherFour`. That predicate misses a rematch made only of former partners now facing each other (`forcedRepeat` false, opponent staleness 0, over-cap 0), which is still a rematch fallback.
- **Deferral-state only:** computed from the same FRESH pending/in-progress reads as Task 3b; a read error fails toward serving the fallback (treated as "a court needs a match").
- **Acceptance:** `buildCrossCourtProposal` receives `baseRematchPairs` = immediate-rematch pairs of the fallback four. `pullImprovesFreshness` accepts an augmented four when `augRematchPairs < baseRematchPairs` — a clean four beats a rematch fallback even when opponent staleness is already 0. Non-escape holds pass `baseRematchPairs = 0`, so their old predicate is unchanged.
- **Anchor margin (D3):** `anchorAllowsEscapeHold` allows the anchor while their wait is **under 20 min** and they are not Red Zone / Hard Cap, rather than the ordinary `anchorBlocksReach` margin of 17 (`CRITICAL_WAIT_MINUTES − CROSS_COURT_REST_FALLBACK_MINUTES`). Red Zone and Hard Cap players are never held. The ordinary and escape anchor guards cover **the anchor only**. A seat that is not yet Red Zone can still be held; the hold-age cancel is what later releases those seats.
- **D4 (small sessions):** on a session with **2 or fewer open courts**, an escape hold is refused when any unready hold already exists. The unready count comes from the same pending-match read that supplies the capacity check (`readPendingHoldCapacity`'s `unreadyHeld`, surfaced through `hasFeedableCapacity`'s gate), so capacity and D4 always decide from one snapshot. An unreadable read fails closed as `no_capacity` before D4 is consulted. At most 1 unready escape hold exists. On larger sessions D4 adds nothing; the global cap of 2 and `feedable > held` stay unchanged.
- **No-spare / unclean waiters:** `hasFeedableCapacity` is unchanged — a hold still needs a spare feedable pending match, or it is refused. `buildCrossCourtProposal` with the R1 flag on accepts only a four with zero immediate-rematch pairs, so three waiters who are not clean with each other can never form a hold; that case goes to Task 3b (defer) or the Task 1 fallback.

Then, in order, all must be true for a hold (ordinary or escape; the anchor clause is the only one that differs):

1. `!bypassGate` (Call Next never holds)
2. Ordinary: `!anchorBlocksReach` — refuses when `priorityScore >= RED_ZONE_SCORE_FLOOR` (1000) **or** wait ≥ 17. After rest ≥ 18, a returning anchor fails the wait arm **by construction**; the ordinary-hold escape is a zero-games anchor. Escape: `anchorAllowsEscapeHold` — wait < 20, not Red Zone / Hard Cap (D3)
3. `hasFeedableCapacity` — pending non-held > pending held, and unready holds < 2. Empty on-deck → no hold (a hold seats nobody; an idle court is worse than a staler four). Fail-closed on a read error
4. Escape only, sessions with ≤2 open courts: `escapeHoldBlockedByD4` — no unready hold already exists (D4)

`buildCrossCourtProposal` **forces** the body into candidate fours (anchor + 2 of the next `CROSS_COURT_SEAT_CANDIDATES` (7) waiters + body). Inner `runAlgorithm` results flagged `forcedRepeat` are discarded. Diversity is re-checked against `getEffectiveLookback(pool.length)`, which is never looser than the waiting-pool draft. Over-cap pairs may not rise above the waiting four. `pullImprovesFreshness` then accepts when **any** of these hold: the waiting four was `forcedRepeat`; augmented rematch pairs < `baseRematchPairs`; augmented consecutive-opponent staleness < the waiting four’s; or augmented over-cap pairs < the waiting four’s. Seat pairs are ranked lexicographically: lower combined games-ahead first, then lower over-cap, then lower staleness. `fetchPullablePlayers` drops paused bodies. Pull eligibility (`isPullEligible`): consecutive-games streak < `MAX_CONSECUTIVE_GAMES_FOR_PULL` (2), and not already on another hold. The streak counts back-to-back games whose start is within `MATCH_REST_GAP_MINUTES` (5) of the previous game’s completion. Eligible bodies are sorted earliest-finishing first.

A committed **escape** hold writes `engine_events.kind = escape_hold`. An ordinary hold writes no such row. If a rematch deferral follows a skipped hold, `payload.holdSkipReason` is one of `no_capacity` | `d4` | `no_body` | `no_clean_four` | `held_still_rematch` | `missing_source` | `execute_failed`.

**Readiness.** The hold is not promotable until `held_ready_at` is set: source match completed **and** (≥1 other promotion since the body freed, or 3-minute rest fallback). Organizer card: HOLDING / RESTING / READY. Hold-age cancel at 15 minutes if the body is still playing (`heldDraftExpired`) — evaluated on an event, not a timer. Callers of `recomputeHeldReadiness`: match end/cancel (twice when the match has a court), the engine heartbeat in `runEngineInternal` when an unready hold is already in the pending set, roster swaps, and organizer `refreshHeldReadiness` (RESTING 0:00 and `HELD_READINESS_REFRESH_MS` while auto-matchmaking is off). On a quiet session a hold can outlive the 15-minute cap until the next such event. Promotion skips unready holds so a ready match behind them still goes out. In auto-publish, readiness also publishes the hold.

Unready holds do not consume draft-cap slots the way ordinary unpublished drafts do (`countDraftsAgainstCap`).

---

## 11. Call Next

If a published ready pending match exists, promote the front-most one (`sort_order`, then `created_at`; skip unready holds; clear a ready match that contains a `left` player). On success, `scheduleEngineForSession` refills the on-deck slot.

If not, and auto-matchmaking is ON: `runEngineInternal(sessionId, true)`, then retry promotion once.

With `MATCHMAKING_REMATCH_DEFER=on`, Call Next first **claims** the court (atomic `courts.status` update `available` → `in_use`, matched on court id + session id). If no row changes the court is no longer available and the call stops; every later failure returns the claim to `available`. If the court is `in_use` and has no `in_progress` match, the message is “marked in use but has no match yet”: wait and retry, and close and reopen only if that keeps happening. A failed live-match read does not use that message. Call Next does not clear that status, because a concurrent start can hold the same claim before its match row exists.

When a match ends or is cancelled and nothing is promoted, `releaseCourtAfterMatch` in `match-lifecycle.ts` calls `release_court_if_idle` and retries a failed call. That function locks the court and frees it only when `status_version` is unchanged and no `in_progress` match is on it. `start_match_on_court` takes the same lock and refuses a court that already has a different live match. Call Next returns that refusal instead of treating it as an empty on-deck slot. `status_version` increments on every status change. A Call Next claim that lands after a lost release response bumps that version, so the retry leaves the claim in place even if the follow-up court read fails. A successful write is not repeated. If a match is live, or the seated-match read fails, the court is set back to `in_use`. The same check runs when the free write committed and the response was lost. A court left `in_use` with no live match is what makes the next Call Next fail while the card looks free. The same claim is used by Task 3a’s late-draft retry, so two competing starts on one court can seat at most one match.

`bypassGate = true` means:

- do not defer the 4-person soft gate
- do not apply the slot-2+ pool diversity cap
- **do not hold**
- **never take the Task 3b rematch-deferral stop**
- slot 0 is born **published** even in draft mode, so the immediate promote retry can seat it

That is the “fill this court now” path.

---

## 12. Draft vs auto-publish

| | Draft (`auto_publish = false`) | Auto-publish |
|---|---|---|
| Engine writes | Unpublished pending (review) | Published pending (on-deck) |
| Players / TV | Hidden until publish | Visible |
| Cap counts | Unpublished, excluding unready holds | Published or held |

**Optional total pending cap — `MATCHMAKING_DRAFT_TOTAL_CAP` (explicit `on` only, default off).** Draft mode only. In addition to the unpublished-draft cap above (which keeps `max_auto_drafts_override` as a ceiling), total pending matches — published on-deck + unpublished drafts + held, including unready holds — may not exceed the dynamic 3/5/6 cap. `slotsAvailable = min(max(0, effectiveCap − draftCount), max(0, dynamicCap − totalPending))`. This stops a promptly-published review queue from drafting another full batch while published matches already wait on deck; a 4-court night capped at `max_auto_drafts_override = 1` or `2` can still publish on-deck and keep drafting up to the dynamic total. Ignored in auto-publish mode (already counts published-or-held). Flag off = previous behaviour exactly. Code: `planSlots(..., draftTotalCap)` in `matchmaking-slots.ts`; `runEngineInternal` reads `isDraftTotalCapEnabled()`.

Organizer manual rosters bypass every engine cap. The manual builder warns (last-game, shared ≥2, teammate, opponent); it does not block. **“Suggest a fresher four”** (`findFresherFourSuggestion`) offers one one-for-one swap when a last-game pair is selected; it never auto-applies.

**Task 3a — seating a late draft (`MATCHMAKING_REMATCH_DEFER=on`).** When a match end or cancel finds nothing to promote, the freed court is set `available`; auto-publish sessions then run the engine inline, **claim** that same court (`available` → `in_use`, court id + session id) and retry promotion once on it with the existing `after_score` / `after_cancel` trigger and match id. Claim failure (another start won) → stop; failed promotion → release the claim back to `available`. Unreadable session row → schedule the engine, do not claim. Other empty courts are never auto-started. Draft-mode sessions never auto-seat: the engine still fills the review queue, and when a court is free and nothing is published on deck the first publishable draft offers **“Publish & start on Court N”** (publish, then the existing Call Next; if Call Next fails the match stays published and the error is shown). On the flag-on path, every late-seat attempt writes `engine_events.kind = late_seat` (`reason`: `session_unreadable` | `draft_mode` | `claim_failed` | `promoted` | `not_promoted`). Flag off skips that write and only schedules the engine.

---

## 13. Output flags and trial log

| Flag | Meaning |
|---|---|
| `is_mixed_level` | Window > ±2 or last-resort |
| `forcedRepeat` | Diversity failed / Tier 3 / Red Zone fall-through / last-resort |
| `capSaturation` | No legal match |
| `capSaturationReason` | `immediate_rematch` > `session_cap` > `consecutive` |
| `rematchFallback` | This four is the yielded rematch (`leastRematchRefresh` may also be set) |
| `sharedOverCapPairs` | Over-cap pairs in the four actually served |
| `leastRematchRefresh` | The yielded rematch four was replaced by `findLeastRematchFour` |

Cap saturation broadcasts to the organizer on-deck notice.

**Environment flags** (all read per call):

| Flag | Code default | Effect |
|---|---|---|
| `MATCHMAKING_FRESHNESS_REFRESH` | on (unset) | freshness refresh wrapper |
| `MATCHMAKING_NO_IMMEDIATE_REMATCH` | on (unset) | rematch-free first pass + yield |
| `MATCHMAKING_SHARED_GAMES_PREFERENCE` | on (unset) | `findLessRepeatedFour` |
| `MATCHMAKING_LEAST_REMATCH_FALLBACK` | on (unset) | `findLeastRematchFour` on the yield |
| `MATCHMAKING_REMATCH_DEFER` | **off** (explicit `on` only) | Tasks 3+4: deferral, late-draft seating, court claim, “Publish & start”, escape holds (D3/D4) |
| `MATCHMAKING_DRAFT_TOTAL_CAP` | **off** (explicit `on` only) | Draft mode: also bound **total pending** matches (published + unpublished + held) by the dynamic 3/5/6 cap; `max_auto_drafts_override` still bounds unpublished drafts only |

**`engine_events`** (migration `20261223000000`, fail-open if the table is missing). `logEngineEvent` schedules `recordEngineEvent` via Next `after()` and **returns** the insert promise so the isolate stays alive. Kinds:

| Kind | When |
|---|---|
| `engine_run` | After the court read and slot plan (including the no-open-courts skip, before the slot loop) |
| `least_rematch_refresh` | Yielded rematch four was replaced |
| `escape_hold` | Escape hold committed |
| `rematch_deferred` | Task 3b stop; `payload.holdSkipReason` why the hold did not commit |
| `rematch_fallback_committed` | A rematch-fallback four was written as an ordinary pending match |
| `late_seat` | `refillFreedCourtAfterPromotion` outcome |

A committed rematch fallback also writes `rematch_fallback_committed`. Query: `select kind, match_id, payload, created_at from engine_events where session_id = $1 order by created_at`.

---

## 14. Conflict priority (strongest → weakest)

1. Hard Cap / Red Zone **ordering** (who is anchor)
2. Immediate rematch (inside `runAlgorithm`) + partnership cap + last-partner ban
3. Skill window (until widened or dropped)
4. Diversity + rejection → swap → rotate → accept
5. Freshness refresh (may replace; cannot stall)
6. Shared-games preference (may replace; cannot stall)
6b. Least-repeated fallback (on the rematch yield only; strictly fewer rematch pairs, else the yielded four stands)
7. Fresh-first (`gamesAhead`)
8. Anchor overlap map
9. Opponent cap + consecutive-opponent penalty (soft)
10. Team balance
11. Wait inside a fairness tier

Then, **outside** that list, production **yields** rematch (§7), and when `MATCHMAKING_REMATCH_DEFER=on` it first tries an **escape hold** on that yield (Task 4, §10: anchor may be under 20 min, D3; ≤2-court sessions allow at most 1 unready hold, D4; still needs a spare feedable match), then may **defer** the yield while every court is busy (§7); if neither fires, it **refuses hold** when Call Next, empty on-deck, or the anchor has waited ≥ 17 minutes (§10). Those overrides are why a 2-court night can cycle the same cluster even though rematch and hold exist.

---

## 15. Constants (verify in `src/lib/constants.ts`)

| Constant | Value |
|---|---|
| `PLAYERS_PER_MATCH` | 4 |
| `SKILL_VARIANCE_TARGET` / `MAX` | 1 / 2 |
| `RED_ZONE_SKILL_VARIANCE_MAX` | 4 |
| `FALLBACK_WAIT_MINUTES` | 15 |
| `CRITICAL_WAIT_MINUTES` | 20 |
| `HARD_WAIT_CAP_MINUTES` | 25 |
| `HARD_CAP_GAMES_CEILING` | 5 |
| `GAME_PENALTY_MINUTES` | 8 |
| `MAX_PARTNERSHIP_REPEATS` | 2 (hard) |
| `MAX_OPPONENT_REPEATS` | 2 (soft) |
| `MAX_SHARED_GAMES` | 2 (soft) |
| `MIN_REST_MINUTES` | 18 (waived if <4 would remain) |
| `GATE_POOL_THRESHOLD` / `GATE_HOLD_MINUTES` | 4 / 8 |
| `MIN_FREE_POOL_FOR_ON_DECK` | 4 |
| `MAX_AUTO_DRAFTS` / `_LARGE` / `_XLARGE` | 3 / 5 / 6 |
| `DRAFT_CAP_LARGE_THRESHOLD` / `_XLARGE_THRESHOLD` | 25 / 30 waiting |
| `ANTI_REPEAT_LOOKBACK` | 5 |
| `ROSTER_LOOKBACK_COUNT` | 10 |
| `REJECTED_ROSTER_TTL_MINUTES` | 30 |
| `GAMES_AHEAD_PENALTY` | 10_000 (100 in Red Zone) |
| `FRESHNESS_WAIT_SLACK_MINUTES` | 10 |
| `CONSECUTIVE_OPPONENT_PENALTY` | 3 |
| `OVERLAP_WEIGHT_TEAMMATE` / `OPPONENT` | 2 / 2 |
| `SESSION_MATCH_SNAPSHOT_CEILING` | 200 |
| `CROSS_COURT_REST_FALLBACK_MINUTES` | 3 |
| `CROSS_COURT_MAX_HOLD_MINUTES` | 15 |
| `CROSS_COURT_MAX_UNREADY_HOLDS` | 2 |
| `MAX_CONSECUTIVE_GAMES_FOR_PULL` | 2 |
| `MATCH_REST_GAP_MINUTES` | 5 |
| `HELD_READINESS_REFRESH_MS` | 15_000 |
| `CROSS_COURT_SEAT_CANDIDATES` | 7 (module const in `matchmaking-core.ts`) |
| `REJECTED_ROSTER_FETCH_LIMIT` | 12 |

To recount Red Zone call sites: `rg -c 'isRedZonePlayer\(' src/`

---

## 16. Files

| File | Role |
|---|---|
| `src/app/actions/matchmaking.ts` | Engine loop, hold decision, Call Next, late seat, readiness heartbeat, `logEngineEvent` |
| `src/lib/matchmaking-core.ts` | Pure algorithm, scoring, hold predicates, compose wrapper |
| `src/lib/matchmaking-db.ts` | Pool, snapshot, pair counts, `executeMatch` / `executeHeldMatch`, `readPendingHoldCapacity` / `hasFeedableCapacity` |
| `src/lib/matchmaking-slots.ts` | Draft cap, soft gate, env kill switches; Task 3 flag + deferral / court-need helpers |
| `src/lib/engine-events.ts` | Fail-open trial log |
| `src/lib/constants.ts` | Thresholds |
| `src/lib/cross-court/derive-held-state.ts` | HOLDING / RESTING / READY |
| `scripts/replay-sessions.ts` | Replay real sessions; compare to what the organizer actually ran |
| `scripts/analyze-rotation-feasibility.ts` | Read-only draft-moment feasibility analysis |
| `tests/unit/least-rematch-fallback.test.ts` | Task 1: `countImmediateRematchPairs` / `findLeastRematchFour` / flag |
| `tests/unit/four-search-equivalence.test.ts` (+ `tests/fixtures/four-search-golden.json`, `scripts/generate-four-search-golden.ts`) | O2: pre-refactor golden master for the three replacement-four searches |
| `tests/unit/rematch-defer.test.ts` | Task 3: flag, deferral decision, `runEngineForSession` deferral paths |
| `tests/integration/rematch-defer-realdb.test.ts` | Task 3 real DB: late seat, competing start, draft lifecycle, cancel |
| `tests/unit/escape-holds.test.ts` | Task 4: escape-hold rules, D3/D4 |
| `tests/integration/escape-holds-realdb.test.ts` | Task 4 real DB lifecycle |
| `tests/unit/engine-events.test.ts` / `tests/integration/engine-events.test.ts` | Trial-log writes and grants |
| `tests/unit/fresher-four.test.ts` (+ `use-fresher-four`, `queue-control-fresher-four`) | Task 2: “Suggest a fresher four” |
