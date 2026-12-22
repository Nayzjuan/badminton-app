# How the matchmaking engine works

Present-tense description of production behaviour. **Source of truth for numbers:** `src/lib/constants.ts`. **Source of truth for the algorithm:** `src/lib/matchmaking-core.ts`. **Orchestration:** `src/app/actions/matchmaking.ts` (`runEngineInternal`, `callNextMatch`). **Pool and commits:** `src/lib/matchmaking-db.ts`.

Long-form reference with history: `MATCHMAKING.md`. Rotation investigation and the archived implementation plan: `docs/archive/ROTATION_FRESHNESS_IMPLEMENTATION.md` / `docs/archive/ROTATION_FRESHNESS.md`. Integration with the rest of the app: `APP_MANIFEST.md` §3.1 (via `DOC_INDEX.md`).

This file does not propose changes.

---

## 1. What it is

The engine is a **queue → on-deck filler**. It never assigns a player onto a court.

1. Players sit in `queue_entries` as `waiting`.
2. The engine composes a four and writes a `matches` row, `status = pending` (on-deck / draft).
3. The organizer (or auto-publish) **publishes**.
4. **Call Next Match** (`callNextMatch` → `promoteOnDeckMatchInternal`) puts the oldest *ready* published pending match on a free court as `in_progress`.
5. The match ends; players re-enter the queue; the engine may run again.

Doubles only (`PLAYERS_PER_MATCH = 4`).

```mermaid
flowchart TB
  T[Join / match end / toggle ON / Call Next] --> E[runEngineForSession]
  E --> G{Pre-algorithm gates}
  G -->|fail| X[No draft]
  G -->|pass| S[Per slot: pool + snapshot]
  S --> P[composeEngineProposal]
  P --> H{Stale four + hold gates?}
  H -->|yes| HD[Held draft: 3 waiting + 1 still playing]
  H -->|no| C[executeMatch → pending]
  C --> OD[On-deck]
  HD --> OD
  OD --> CN[Call Next]
  CN --> CT[Court in_progress]
  CT --> END[Match ends → queue]
  END --> E
```

---

## 2. When it runs

`runEngineForSession` runs when auto-matchmaking is ON and:

- a player joins the queue
- a match ends
- the organizer turns the toggle on
- the organizer hits **Call Next** and there is nothing on-deck (then `runEngineInternal(..., bypassGate=true)`)

A process-level `engineRunningFor` set serialises one session per Node process. Concurrent Vercel workers are serialised by row locks inside `create_match_with_players` / `create_held_cross_court_match`.

---

## 3. Gates before any four is chosen

All of this is `runEngineInternal` + `src/lib/matchmaking-slots.ts`.

| Gate | Rule | Skipped by Call Next (`bypassGate`) |
|---|---|---|
| Toggle | `sessions.is_auto_matchmaking_on` | Call Next still requires the toggle ON; it only skips the *soft* gate |
| Open courts | ≥1 court not `closed` | No |
| Draft cap | Unpublished drafts ≤ 3 / 5 / 6 by waiting count (`getDynamicDraftCap`). `max_auto_drafts_override` is a **ceiling** only | No |
| Soft gate | Waiting ≤ 4 **and** a match `in_progress` **and** max wait < 8 min **and** no Red Zone → **defer** so a returning court can mix the pool | **Yes** |
| Pool diversity (slot 2+) | Need ≥ 8 estimated waiters (`4 + MIN_FREE_POOL_FOR_ON_DECK`) | **Yes** |
| Min pool | ≥ 4 eligible waiters | No |
| Snapshot | `fetchSessionMatchSnapshot` must succeed (fail-closed) | No |

Soft gate constants: `GATE_POOL_THRESHOLD = 4`, `GATE_HOLD_MINUTES = 8`. Intent: a pool of exactly 4 is often the same people who just sat; wait for the live court. After 8 minutes it **releases** and will schedule from those 4.

---

## 4. Who is eligible (the pool)

`fetchActivePool` reads `v_queue_with_wait_time`, `status = waiting`, not paused.

**Rest.** Returning players (`games_played > 0`) need `wait_minutes ≥ MIN_REST_MINUTES` (18). First-game players are exempt. If that filter would leave fewer than 4 people, it is **waived**. Typical games in recent production are shorter than 18 minutes, so the waiver fires often.

**Held.** Players already parked on an unready held draft are `drafted` and out of this view.

Each engine **slot** re-fetches pool and snapshot so a draft committed earlier in the same burst counts toward caps and diversity.

---

## 5. History the engine can see

One snapshot per slot (`fetchSessionMatchSnapshot`): committed matches (`completed`, `in_progress`, **pending**) newest first. Fail-closed if the read fails or the session exceeds `SESSION_MATCH_SNAPSHOT_CEILING` (200). Empty history would make every pairing look fresh.

Pure derivations from that snapshot:

| Derivation | Used for |
|---|---|
| `derivePairCounts` | Session-wide partner counts (hard cap) and opponent counts (soft cap). Pending drafts count immediately |
| `deriveOverlapMap` | Anchor familiarity (teammate weight = opponent weight = 2) over `ANTI_REPEAT_LOOKBACK` (5) |
| `deriveRecentRosters` | Last 10 rosters for `isDiversityViolation` |
| `deriveLastOpponents` / `deriveLastPartners` | **Last match only**, each player, no lookback window |
| `fetchRecentClearedRosters` | Organizer-cleared exact fours, TTL 30 min |

---

## 6. Who is the anchor

`scoreAndSortPool` sorts by `priorityScore` descending, then `joined_at` ascending. **`pool[0]` is the anchor.** That is not always the longest waiter: score subtracts games.

`computePriorityScore`:

| Tier | When | Score |
|---|---|---|
| Hard Cap | wait ≥ 25 **and** games < 5 | 2000 + (wait − 25) × 10 |
| Red Zone | wait ≥ 20 | 1000 + wait − (games × 8) — can land **below** 1000 with game debt |
| Normal | wait < 20 | wait − (games × 8), can be negative |

Red Zone test is `isRedZonePlayer` (wait ≥ 20), **never** `priorityScore >= 1000` alone.

---

## 7. Picking the four (`runAlgorithm`)

Pure function. Anchor is fixed. Companions are searched.

1. **Pre-filter:** drop anyone already at `MAX_PARTNERSHIP_REPEATS` (2) **with the anchor**. No waivers (not Red Zone, not last-resort).
2. **Skill windows.** Normal: ±1 then ±2. Red Zone anchor: ±1, ±2, ±3, ±4. Every pair in the four must fit the window (`isGroupValid`).
3. **Score candidates** (lower = better):
   - Normal: `−priorityScore + overlap×10_000 + gamesAhead×10_000`
   - Red Zone: overlap and games-ahead at 100 so urgency wins
   - `gamesAhead` = games above the waiting-pool minimum (fresh-first). Pulled bodies exempt.
4. **`buildCombinationGroup`:** N-choose-3. First valid triple if there is no last-opponent map; otherwise argmin of fairness + `CONSECUTIVE_OPPONENT_PENALTY` (3) × last-game cross-net repeats. At most **one** pulled (still-playing) body.
5. **Immediate rematch** (`hasImmediateRematch`): any pair that shared **either** player’s last game, either side, is rejected on this pass.
6. **Diversity:** ≥3 of the 4 appeared together in a recent roster (lookback shrinks on small pools: ≤5 eligible → 2 matches, 16+ → 7). Exact organizer-cleared four is treated the same.
7. **Swap ladder** if diversity/rejection hits: replace one companion (Tier 1–2); else `rotatedDraft` same four, different split (Tier 3). A Red Zone swap *target* is never benched — may flag `forcedRepeat` and seat anyway.
8. **Last-resort:** if the anchor has waited > 15 min and every window failed, drop skill checks, take top 3 by score. Still mixed-level, `forcedRepeat`, partnership / last-partner / rematch rules still apply to seating.

Then wrappers in `composeEngineProposal`:

- **Freshness refresh** (`runAlgorithmWithFreshness`): if the four is `forcedRepeat` or `isBackToBackRepeat` (≥3 of 4 from *someone’s* last game), may replace with a ±2 four that is not less fair. Cannot stall. Off with `MATCHMAKING_FRESHNESS_REFRESH=false`.
- **Shared-games preference** (`findLessRepeatedFour`): if any pair already shares 2 games (partners + opponents), search a four with fewer over-cap pairs. No alternative → original four + a warning log. Soft.
- **Least-repeated fallback** (`findLeastRematchFour`, `MATCHMAKING_LEAST_REMATCH_FALLBACK`, unset = on): runs on the *yielded* rematch four only, after the shared-games preference. Keeps the anchor and every served Red Zone player; ±2 skill window; anchor partnership-cap pre-filter; `snakeDraft` without `usedCapOverride`; diversity + rejected-roster checks; total games-ahead no higher than the served four’s. Rank = `countImmediateRematchPairs` → over-cap pairs → `fairness + CONSECUTIVE_OPPONENT_PENALTY × staleness`. Served only when it has **strictly fewer** immediate-rematch pairs; otherwise the yielded four stands, so the fallback can never stall or tie. `rematchFallback` stays true; `sharedOverCapPairs` / `backToBackRepeat` are recomputed; `leastRematchRefresh: true`. Flag off = pre-Task-1 output. Replay diagnostic: `leastRematchRefreshes` (`--least-rematch on|off`).

**The rematch yield (current production):** if the rematch-free pass returns `rematchBlocked` (a four exists only with rematch on), `runEngineInternal` calls `composeEngineProposal` again with `rematchFallback: true`, which re-runs with rematch **off** and **serves that four**. Rest is not waived. That is why a last waiting group who just played together can be seated. A rematch that appears *without* this yield is skipped before `executeMatch`. A rematch **held** pick is dropped; the waiting four is kept.

**Escape holds first (Task 4, same `MATCHMAKING_REMATCH_DEFER` flag).** When the composed four is a rematch fallback and the flag is on, `runEngineInternal` first reads the fresh deferral state. **Only in the state where the run would otherwise defer** (no court needs a match AND ≥1 `in_progress` match; the same fresh pending/in-progress read the deferral uses) does it try one **escape hold** — a cross-court hold triggered by `result.rematchFallback` (not by `wantsFresherFour`) and judged against the fallback four. If a court needs a match, the escape hold is skipped (a hold would leave that free court idle — D1); the ordinary pre-Task-4 path runs (ordinary hold if `wantsFresherFour`, else the fallback is committed). Only if no escape hold is committed does the deferral decision below run. The flag gates both; with it off, neither path is taken. Details in §10.

**Rematch deferral (Task 3b, `MATCHMAKING_REMATCH_DEFER`, explicit `on` only).** `isRematchDeferEnabled` is the one flag that ships OFF when unset — it does not use `isEnvFlagEnabled`. After compose and after the escape-hold attempt, `runEngineInternal` stops WITHOUT committing when ALL of these hold: the flag is on; not Call Next (`bypassGate`); `result.rematchFallback`; no court needs a match (`available` courts ≤ published, ready pending matches — a held draft counts only when `held_ready_at` is stamped and due); at least one `in_progress` match; anchor is not Red Zone or Hard Cap. The pending set is re-read fresh for this decision (earlier slots may have committed), and any read error fails safe toward serving. A deferral logs and broadcasts `rematch_deferred` — **not** `cap_saturation` (no cap notice). Organizers see “Waiting for a better mix. Next court to finish will be included.” Call Next never defers. The next court end/cancel (or a queue join) runs the engine again. Flag off = today’s path.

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

**Escape holds (Task 4; gated by the same explicit-`on` flag).** An escape hold is a hold tried when the composed four is a rematch fallback **and the run is in the state where it would otherwise defer** — the fresh pending/in-progress read says no court needs a match and at least one match is `in_progress`. If a court needs a match, or nothing is in progress, the escape hold is not attempted: a free court must not idle while a body finishes (D1 / the 0-added-court-idle limit), so the ordinary pre-Task-4 hold path runs unchanged (`wantsFresherFour` + `anchorBlocksReach` + no D4) and otherwise the fallback is committed. It differs from the ordinary hold in:

- **Trigger:** `result.rematchFallback`, not `wantsFresherFour`. That predicate misses a rematch made only of former partners now facing each other (`forcedRepeat` false, opponent staleness 0, over-cap 0), which is still a rematch fallback.
- **Deferral-state only:** computed from the same FRESH pending/in-progress reads as Task 3b; a read error fails toward serving the fallback (treated as "a court needs a match").
- **Acceptance:** `buildCrossCourtProposal` receives `baseRematchPairs` = immediate-rematch pairs of the fallback four. `pullImprovesFreshness` accepts an augmented four when `augRematchPairs < baseRematchPairs` — a clean four beats a rematch fallback even when opponent staleness is already 0. Non-escape holds pass `baseRematchPairs = 0`, so their old predicate is unchanged.
- **Anchor margin (D3):** `anchorAllowsEscapeHold` allows the anchor while their wait is **under 20 min** and they are not Red Zone / Hard Cap, rather than the ordinary `anchorBlocksReach` margin of 17. Red Zone and Hard Cap players are never held. (The anchor guard covers the seated waiters too: a Red Zone player outranks any non-Red anchor by priority score, so cannot be below `pool[0]`.)
- **D4 (small sessions):** on a session with **2 or fewer open courts**, an escape hold is refused when any unready hold already exists (`countUnreadyHeldDrafts`; an unreadable count fails closed via `escapeHoldBlockedByD4`), so at most 1 unready escape hold exists. On larger sessions D4 adds nothing; `hasFeedableCapacity`'s global cap of 2 stays, unchanged.
- **No-spare / unclean waiters:** `hasFeedableCapacity` is unchanged — a hold still needs a spare feedable pending match, or it is refused. `buildCrossCourtProposal` with the R1 flag on accepts only a four with zero immediate-rematch pairs, so three waiters who are not clean with each other can never form a hold; that case goes to Task 3b (defer) or the Task 1 fallback.

Then, in order, all must be true for a hold (ordinary or escape; the anchor clause is the only one that differs):

1. `!bypassGate` (Call Next never holds)
2. Ordinary: `!anchorBlocksReach` — anchor wait < 17 and not Red/Hard score. After rest ≥ 18, a returning anchor fails this **by construction**; escape is a zero-games anchor. Escape: `anchorAllowsEscapeHold` — wait < 20, not Red Zone / Hard Cap (D3)
3. `hasFeedableCapacity` — pending non-held > pending held, and unready holds < 2. Empty on-deck → no hold (a hold seats nobody; an idle court is worse than a staler four)
4. Escape only, sessions with ≤2 open courts: `escapeHoldBlockedByD4` — no unready hold already exists (D4)

`buildCrossCourtProposal` **forces** the body into candidate fours (anchor + 2 of the next 7 waiters + body). Accepts only if `pullImprovesFreshness` (with `baseRematchPairs` on the escape path). Pull eligibility: streak < `MAX_CONSECUTIVE_GAMES_FOR_PULL` (2), not already on another hold.

**Readiness.** The hold is not promotable until `held_ready_at` is set: source match completed **and** (≥1 other promotion since the body freed, or 3-minute rest fallback). Organizer card: HOLDING / RESTING / READY. Hold-age cancel at 15 minutes if the body is still playing (`heldDraftExpired`) — event-driven, not a timer. Promotion skips unready holds so a ready match behind them still goes out.

Unready holds do not consume draft-cap slots the way ordinary unpublished drafts do (`countDraftsAgainstCap`).

---

## 11. Call Next

If a published ready pending match exists, promote it.

If not, and auto-matchmaking is ON: `runEngineInternal(sessionId, true)`.

With `MATCHMAKING_REMATCH_DEFER=on`, Call Next first **claims** the court (atomic `courts.status` update `available` → `in_use`, matched on court id + session id). If no row changes the court is no longer available and the call stops; every later failure returns the claim to `available`. The same claim is used by Task 3a’s late-draft retry, so two competing starts on one court can seat at most one match.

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

Organizer manual rosters bypass every engine cap. The manual builder warns (last-game, shared ≥2, teammate, opponent); it does not block.

**Task 3a — seating a late draft (`MATCHMAKING_REMATCH_DEFER=on`).** When a match end or cancel finds nothing to promote, the freed court is set `available`; auto-publish sessions then run the engine inline, **claim** that same court (`available` → `in_use`, court id + session id) and retry promotion once on it with the existing `after_score` / `after_cancel` trigger and match id. Claim failure (another start won) → stop; failed promotion → release the claim back to `available`. Other empty courts are never auto-started. Draft-mode sessions never auto-seat: the engine still fills the review queue, and when a court is free and nothing is published on deck the first publishable draft offers **“Publish & start on Court N”** (publish, then the existing Call Next; if Call Next fails the match stays published and the error is shown).

---

## 13. Output flags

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

| Flag | Default | Effect |
|---|---|---|
| `MATCHMAKING_FRESHNESS_REFRESH` | on | freshness refresh wrapper |
| `MATCHMAKING_NO_IMMEDIATE_REMATCH` | on | rematch-free first pass + yield |
| `MATCHMAKING_SHARED_GAMES_PREFERENCE` | on | `findLessRepeatedFour` |
| `MATCHMAKING_LEAST_REMATCH_FALLBACK` | on | `findLeastRematchFour` on the yield |
| `MATCHMAKING_REMATCH_DEFER` | **off** (explicit `on` only) | Tasks 3+4: deferral, late-draft seating, court claim, “Publish & start”, escape holds (D3/D4) |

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
| `GAMES_AHEAD_PENALTY` | 10_000 (100 in Red Zone) |
| `CONSECUTIVE_OPPONENT_PENALTY` | 3 |
| `OVERLAP_WEIGHT_TEAMMATE` / `OPPONENT` | 2 / 2 |
| `CROSS_COURT_REST_FALLBACK_MINUTES` | 3 |
| `CROSS_COURT_MAX_HOLD_MINUTES` | 15 |
| `CROSS_COURT_MAX_UNREADY_HOLDS` | 2 |
| `MAX_CONSECUTIVE_GAMES_FOR_PULL` | 2 |

To recount Red Zone call sites: `rg -c 'isRedZonePlayer\(' src/`

---

## 16. Files

| File | Role |
|---|---|
| `src/app/actions/matchmaking.ts` | Engine loop, hold decision, Call Next, readiness heartbeat |
| `src/lib/matchmaking-core.ts` | Pure algorithm, scoring, hold predicates, compose wrapper |
| `src/lib/matchmaking-db.ts` | Pool, snapshot, pair counts, `executeMatch` / `executeHeldMatch`, `hasFeedableCapacity` |
| `src/lib/matchmaking-slots.ts` | Draft cap, soft gate, env kill switches; Task 3 flag + deferral / court-need helpers |
| `src/lib/constants.ts` | Thresholds |
| `src/lib/cross-court/derive-held-state.ts` | HOLDING / RESTING / READY |
| `scripts/replay-sessions.ts` | Replay real sessions; compare to what the organizer actually ran |
| `scripts/analyze-rotation-feasibility.ts` | Read-only draft-moment feasibility analysis (Task 0; `--legacy` reproduces the original table) |
| `tests/unit/least-rematch-fallback.test.ts` | Task 1: `countImmediateRematchPairs` / `findLeastRematchFour` / flag |
| `tests/unit/rematch-defer.test.ts` | Task 3: flag, deferral decision, `runEngineForSession` deferral paths |
| `tests/integration/rematch-defer-realdb.test.ts` | Task 3 real DB: late seat, competing start, draft lifecycle, cancel |
| `tests/unit/fresher-four.test.ts` (+ `use-fresher-four`, `queue-control-fresher-four`) | Task 2: “Suggest a fresher four” |
