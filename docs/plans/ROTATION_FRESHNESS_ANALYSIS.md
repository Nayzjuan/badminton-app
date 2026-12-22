# Rotation freshness — analysis and working notes

> **Superseded for implementation** by [ROTATION_FRESHNESS_IMPLEMENTATION.md](./ROTATION_FRESHNESS_IMPLEMENTATION.md). Background only.

**Status:** analysis only. No production code was changed for this note, and no production queries were run for it. The evidence and numbers below are taken from [ROTATION_FRESHNESS.md](./ROTATION_FRESHNESS.md) (the spec). Current-behaviour descriptions are based on [MATCHMAKING_ENGINE.md](../MATCHMAKING_ENGINE.md), [constants.ts](../../src/lib/constants.ts), [matchmaking-core.ts](../../src/lib/matchmaking-core.ts), and [matchmaking.ts](../../src/app/actions/matchmaking.ts).

This is a companion to the plan: a plain-language explanation of the proposal, its drawbacks, and source-level cautions for when it is implemented. It does not add a different design.

---

## 1. Current engine in context

The engine is a **queue → on-deck filler**. It never puts players directly on a court. It writes a pending match (a draft or an on-deck match); an organizer or auto-publish publishes it; Call Next promotes a published, ready match to an in-progress court. On match end the players re-enter the queue and the engine can run again.

It runs when auto-matchmaking is ON after a join, a match end, a toggle-on, or Call Next with nothing on-deck. Runs are serialised per session in-process; the database RPCs handle cross-worker races.

### Gates before a four is chosen

- Toggle must be ON.
- At least one court must not be closed.
- Draft cap (`getDynamicDraftCap`; an override is a ceiling only).
- **Soft gate** (`softGateDecision`): when the waiting count is at most 4, a match is in progress, nobody has waited 8 minutes yet, and no one is Red Zone, the engine defers generation so a returning court can mix the pool. At 8 minutes it releases.
- From the second slot onwards, enough waiting players must remain (`MIN_FREE_POOL_FOR_ON_DECK`), except on a Call Next (`bypassGate`) run.
- At least four eligible waiters, and a match snapshot that succeeds (fail-closed).

### Who is eligible

`fetchActivePoolDetailed` reads waiting, non-paused queue rows. Returning players (`games_played > 0`) must have rested at least `MIN_REST_MINUTES` (18). First-game players are exempt. If applying that filter would leave fewer than 4 players, it is **waived**.

Players parked on a held draft are `drafted` and are not in this pool.

### Who anchors the four

`scoreAndSortPool` sorts by `priorityScore` descending, then `joined_at`. The anchor is `pool[0]`; it is the highest-priority player, **not necessarily the longest waiter**. The three tiers are:

| Tier | Condition | Score shape |
|---|---|---|
| Hard Cap | wait ≥ 25 and games < 5 | 2000 + (wait − 25) × 10 |
| Red Zone | wait ≥ 20 | 1000 + wait − (games × 8) |
| Normal | otherwise | wait − (games × 8) |

`isRedZonePlayer` checks wait, not score: game debt can push the Red Zone score below 1000.

### Picking the four (`runAlgorithm`)

- Partnership cap is hard: two same-team meetings per pair per session. The candidate pre-filter against the anchor goes before everything else.
- Skill window is ±1 then ±2 (wider for a Red Zone anchor).
- Candidates are scored by priority, anchor overlap, and games-ahead. Red Zone uses a much smaller overlap / games-ahead penalty so urgency wins.
- `buildCombinationGroup` searches triples (previewing the split that `snakeDraft` would make) and adds a small `CONSECUTIVE_OPPONENT_PENALTY` tie-break for last-game cross-net repeats. It cannot reorder fairness tiers.
- **Immediate rematch** is `hasImmediateRematch`: any pair who shared either player's last committed game, partner or opponent. It is checked in the anchor candidate filter, triple search, swap paths, last-resort pass, freshness wrappers, and the final guard before commit.
- **Diversity** is 3-of-4 against recent rosters (`isDiversityViolation`), plus exact organizer-cleared fours. On failure: swap one companion, then a rotation of the same four, then accept a forced repeat.
- Last resort after 15 minutes drops skill checks. Freshness refresh and the shared-games preference can replace a stale four only when the alternative is at least as fair (and cannot stall).

The important current fact: **the immediate-rematch rule is a preference with an explicit yield.** If the first `composeEngineProposal` pass returns no four and `rematchBlocked`, `runEngineInternal` calls it again with `rematchFallback: true`; the compose wrapper then reruns with `noImmediateRematch` off and serves that four. The replay harness has the same retry. That is how the last waiting four gets seated.

### Seating

`snakeDraft` / `rotatedDraft` handle the team split. Hard seating bans: last-game partners on the same side and lopsided splits. The partnership cap stays hard. The opponent cap is soft; the shared-games preference is soft.

The only “3 of 4” checks are `isDiversityViolation` and `isBackToBackRepeat`. A 2-of-3 carryover does not trigger either; the consecutive-opponent term is only a tie-break. That is why the complaint is invisible to the current rules while an exact foursome rematch is rare.

### Hold (cross-court)

A held draft is three waiting players plus one still-playing body: `is_held`, `pulled_player_ids`, `pulled_from_match_id`. It is created only when the waiting-only four is stale (`wantsFresherFour`: forced repeat, consecutive-opponent staleness, or shared-games over-cap). Then all of these must pass:

1. not a `bypassGate` run (Call Next never holds);
2. `!anchorBlocksReach` — anchor wait < 17 and not Red/Hard score;
3. `hasFeedableCapacity` — feedable pending must outnumber held pending, and fewer than 2 unready holds may exist.

`buildCrossCourtProposal` forces one eligible playing body into candidate fours and accepts only a fresh result. Pull eligibility excludes a body on a 2-game streak or already in a held draft. When a held pick still contains an immediate rematch, the final guard discards it and the waiting four is kept.

A hold is not promotable until readiness is stamped. Readiness = the source match completed **and** (at least one other promotion since the body freed, or 3 minutes rest fallback). The table shows HOLDING / RESTING / READY. A hold whose body is still playing after 15 minutes is cancelled on an event, not by a timer. Promotion skips unready holds.

**Readiness stamping is not the same as promotion.** `recomputeHeldReadiness` (called at lifecycle events and on an engine heartbeat) stamps `held_ready_at`, and in auto-publish mode also publishes. Promotion is still `promoteOnDeckMatchInternal`, reached from Call Next or a match-ending lifecycle. The organizer board's 15-second refresh while RESTING only re-runs readiness; it does not promote. There is no promotion timer.

### Call Next

If a published, ready pending match exists, promote it. Otherwise, with auto-matchmaking ON, `runEngineInternal(..., true)` runs with `bypassGate`:

- soft gate skipped;
- slot-2 pool-diversity cap skipped;
- **hold skipped**;
- slot 0 is born published so the immediate retry can promote it.

### Draft vs auto-publish

Draft mode writes unpublished pending matches for review. Auto-publish writes published pending (on-deck). Draft-mode cap counting excludes unready holds; auto-publish counts published-or-held pending. Manual organizer rosters bypass engine caps.

---

## 2. Findings (from the plan — not re-derived here)

Evidence window: hidden=false sessions 2026-10-22 through 2026-12-22 (Asia/Manila), production. 13 sessions, 469 matches (453 completed). Metrics follow `scripts/replay/metrics.ts`.

| What a player feels | Last 2 months | 2-court Thursday | 4-court Saturday |
|---|---|---|---|
| Face someone from last game | 25% | 37% | 18% |
| 2 of the other 3 people the same | 9.5% | 13.2% | 7.2% |
| Exact same foursome | 0.5% | 0% | 0.9% |
| Same partner last game | 3.1% | 4.2% | 2.4% |
| At least one co-player from last game | 50% | 62% | 42% |

Held matches: 21 of the window (4.5%); 20 of 21 on 4-court Saturdays, one on a Thursday. The held game itself had 0 near-identical and 0 consecutive-partner transitions (0 of 77); the game after a hold was near-identical 14.9% of the time (10 of 67).

Typical game: p50 15 min, p90 19 min. Required rest: 18 min. 67% of next games start before 18 min rest. When fewer than four people clear rest, the filter waives. Auto vs manual near-identical: 10.3% vs 9.7%; Thursday near-identicals were 54 manual / 22 auto. Late-session third is not the peak (early 10.1%, mid 11.0%, late 7.7%).

The mechanism-level reading of these numbers is in §1:

- the exact four is rare; 2-of-3 is the real pattern and sits below the 3-of-4 checks;
- the immediate-rematch rule yields;
- hold is the proven lever but is refused by the wait, capacity, and Call Next gates on Thursday.

---

## 3. Proposal in plain language

### 3.1 Make “not the same person next game” a real rule

No four may contain two people who shared either player's last committed game — partner **or** opponent. Stop the automatic `rematchFallback` on normal slots. The waiver is Red Zone / Hard Cap, or no live court left to mix with. Do not raise `MAX_PARTNERSHIP_REPEATS`; do not make the session-wide opponent cap hard.

### 3.2 Do not let the 8-minute gate release a bad four

When the only waiting four is a rematch and a court is still playing, the gate stays down instead of releasing at `GATE_HOLD_MINUTES`. It releases when a real mix exists (a clean four is possible) or a Red Zone player forces the issue. Call Next must not bypass this: it becomes “best legal four”, not “fill this court now”.

### 3.3 Let hold do that waiting

When the sitting four is stale, park three of them and pull one person still on court. For a **rematch-escape** hold only, relax the three gates:

- allow it with empty on-deck when another court is in progress (or keep a one-match on-deck buffer);
- Call Next still tries hold;
- do not refuse just because the anchor has waited 17+ minutes.

Keep `CROSS_COURT_MAX_UNREADY_HOLDS = 2` and the 15-minute hold expiry. Keep the final immediate-rematch guard.

### 3.4 Only after that: proactive holds

Then, optionally, let the engine pull a still-playing body before the sitting group has already become the next match (for example, both courts busy and 4–7 waiting). Do not start this until 3.1–3.3 work.

The suggested order is also the suggested dependency order: 3.1 alone turns a yield into a wait or a waiver; 3.2–3.3 are what make the wait produce a fresh game.

---

## 4. Drawbacks and tradeoffs

- **An idle court is the main cost.** A court can sit empty while the only fair option waits for someone on another court to finish and rest. On a 2-court night that can be several minutes. The plan calls this the deciding tradeoff: if the empty court is worse than a rematch, keep the yield — and Thursday will look the same.
- **3.1 alone can stall.** Removing the fallback means a stale four simply produces no match until the gate/hold path is available. Items 3.2–3.3 need to ship with it (or behind a flag until all are present).
- **The waiver still allows some rematches.** Red Zone, Hard Cap and “no live court left” will still seat a bad four rather than wait forever. This reduces immediate rematches; it does not eliminate them.
- **Held players are parked.** A hold locks three waiting players. With the two-unready-hold cap that is up to six people waiting while a body plays. The 15-minute cancellation is best-effort on an event, not a timer, so a held player can pass the Red Zone line.
- **“Stall forever” needs a precise guard.** “Red Zone” and “last court” must be defined clearly. A court that frees while another is playing may wait until someone becomes urgent.
- **Call Next stops being instant.** Organizers will press it and sometimes get waiting or a hold instead of a filled court. The UI should say so, or it will look broken.
- **A ready hold does not promote itself.** Readiness is stamped and (in auto mode) published, but putting the match on court still needs Call Next or a match-ending event. A rematch-escape hold created on an empty on-deck can therefore leave a court idle even after the pulled body is ready unless that is handled.
- **Small pools feel it most.** With 4–7 compatible players the hard ban leaves no clean four sooner. That is intended; those players wait until the waiver.
- **It only fixes the next game.** After one sit the same people can play together again. The same skill band and session-wide opponent repeats remain.
- **Manual assignment can still create a rematch.** The manual builder warns, it does not block.
- **More moving parts, harder to verify.** The replay harness has no held-draft model, so it can measure the hard-ban effect but not prove hold works. Hold needs a real-database lifecycle test carried through to published and on court.

---

## 5. Source-level cautions for implementation

These are the places where the plan is less mechanical than it reads. None is a reason to change the design; each is a thing to pin down while implementing it.

1. **The waiver needs one predicate.** “Red Zone / Hard Cap or no live court left” is not yet a function. Decide whether it is anchor-only or any of the four, and whether “live court” means any `in_progress` match or an eligible pullable body. The natural literal reuse is `isRedZonePlayer(anchor)` (which covers Hard Cap too) or no in-progress match. Whatever it is, use the same predicate in the gate, the old fallback path, hold and Call Next. A single predicate avoids the paths disagreeing.
2. **“Release on mix” is not the same as “a court completed”.** The soft gate reads the raw waiting count from `v_queue_with_wait_time` before `fetchActivePoolDetailed` applies the rest filter. With four rested sitters waiting and four finishers returning at wait ~0, the count change releases the gate, but the eligible pool is still just the four sitters; the finishers are filtered out because the four sitters already clear rest. Key the gate to the actual eligible pool / whether a clean four exists.
3. **`hasFeedableCapacity` bundles two rules.** It enforces both `feedable > held` and `CROSS_COURT_MAX_UNREADY_HOLDS`. Bypassing the whole function for a rematch-escape hold would also bypass the unready-hold cap the plan says stays. Split the ratio from the cap.
4. **A rematch-blocked state has no base four for `buildCrossCourtProposal` to beat.** The function takes `baseStaleness` / `forcedRepeat` from the waiting-only four and accepts through `pullImprovesFreshness`. When the hard ban blocks the four there is no base four. It needs a rematch-escape acceptance branch (“any clean, legal held four is success”), not a borrowed staleness score. The final immediate-rematch guard stays as a backstop.
5. **`bypassGate` combines four unrelated decisions** — skip soft gate, skip the slot-2 pool-diversity cap, skip hold, and make slot 0 born published. Call Next must keep the publication behaviour while not skipping the hold/gate path on a stale four. Split the flag rather than flipping it.
6. **The hold attempt must be reachable from “no proposal”.** Today the hold branch is inside the `proposal` path, triggered by `wantsFresherFour(result...)`. A rematch-blocked pass returns no proposal, so the flow never reaches it. `rematchBlocked` needs to become a first-class rematch-escape path.
7. **After hold: two caller problems.** `runEngineInternal` returns `slot0Committed` as success and `rematchBlocked: false`, so Call Next reports “Not enough players” after a successful hold. And as noted, readiness does not promote. Decide whether the organizer must press Call Next again later or whether a promotion trigger is needed; add an appropriate response state.
8. **Replay coverage is partial and must be kept in step.** `scripts/replay/simulate.ts` has no held drafts (simplification 3) and re-implements the rematch fallback and soft-gate calls. A Thursday replay can verify the hard-ban effect, but not that hold fires. Changes that live only in `matchmaking.ts` need mirroring in the replay helpers/orchestrator.
9. **The lifecycle test stops one step short today.** XC-4 in `tests/integration/cross-court-realdb.test.ts` drives Holding → source ends → ready on its own → publish, without hand-stamping `held_ready_at`. The new rematch-escape case must continue through to promotion (`in_progress` on a court). Do not add a test that sets lifecycle columns by hand.

---

## 6. Decisions to settle before writing code

1. The exact waiver predicate: anchor or any of the four, and what counts as “no live court to mix with” (no in-progress match, versus no eligible pullable body).
2. Whether “release on mix” is keyed to the eligible clean four rather than to a court completing. With the rest filter, the two are not the same.
3. After a rematch-escape hold is created on an empty on-deck: is it acceptable that someone must call Next again once it is ready, or is a promotion trigger part of the work?
4. Whether the hard ban remains behind the existing `MATCHMAKING_NO_IMMEDIATE_REMATCH` kill switch or is unconditional. (It is ON by default today.)
5. Retention of the existing protections: `MAX_PARTNERSHIP_REPEATS` stays 2; `MAX_OPPONENT_REPEATS` stays soft; `CROSS_COURT_MAX_UNREADY_HOLDS` stays 2; the 15-minute hold expiry stays; the final immediate-rematch guard stays.

---

## 7. What “done” should be checked against

- Unit tests for the pure rules: hard last-game co-player ban; the gate staying down for a rematch-only four and releasing only on mix/waiver; the split capacity check; rematch-escape hold acceptance only for a clean legal four.
- A Thursday-shaped replay for the hard-ban effect: consecutive-opponent and near-identical must move, 2-of-3 must move, partnership variety must not collapse. Remember the replay cannot show hold firing.
- A real-database lifecycle test for a **rematch-escape** hold: created by the real engine path, source match completes, readiness stamped by the app (never by the test), publish, promote to in_progress. Extending the XC-4 pattern, not a generation-only assertion.
- Existing validation workflow after code changes: `npx tsc --noEmit`, `npm run lint`, `npm run test:unit`, build only when routes/config/deps change, and `git status --porcelain -- src tests` empty on a pushed branch.

---

## 8. Out of scope

- Raising or lowering `MAX_PARTNERSHIP_REPEATS`.
- Making the session-wide opponent cap hard.
- Skill-window widening as a freshness tool.
- Changing the manual builder into a blocker (it stays advisory).
- Proactive holds until items 3.1–3.3 work.
- Any claim that this stops the same people meeting two games later; that is 2-court, small-pool physics.

---

## 9. Files consulted

- [MATCHMAKING_ENGINE.md](../MATCHMAKING_ENGINE.md) — present-tense engine description.
- [ROTATION_FRESHNESS.md](./ROTATION_FRESHNESS.md) — findings + proposal (the spec).
- [constants.ts](../../src/lib/constants.ts) — thresholds.
- [matchmaking-core.ts](../../src/lib/matchmaking-core.ts) — scoring, group search, seating, hold predicates, compose wrapper.
- [matchmaking.ts](../../src/app/actions/matchmaking.ts) — engine loop, hold decision, Call Next, readiness heartbeat.
- [matchmaking-slots.ts](../../src/lib/matchmaking-slots.ts) — soft gate, draft cap, slots.
- [matchmaking-db.ts](../../src/lib/matchmaking-db.ts) — pool, rest filter, snapshot derivations, capacity, hold execution.
- [simulate.ts](../../scripts/replay/simulate.ts) — replay harness (no hold model).
- [cross-court-realdb.test.ts](../../tests/integration/cross-court-realdb.test.ts) — existing real-DB held-draft lifecycle coverage.
