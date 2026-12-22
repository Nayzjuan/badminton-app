# Rotation freshness — implementation plan

> ## ✅ SHIPPED 2026-12-23 — this document is HISTORICAL
>
> Tasks 0–4 (rotation freshness) merged to `main` via PRs #108–#112. The living description is
> `docs/MATCHMAKING_ENGINE.md` and `APP_MANIFEST.md`; read those, not this archived plan. Kept for
> design rationale and the Task 0 evidence only. `MATCHMAKING_REMATCH_DEFER` (Tasks 3+4) is
> **off** by default — turning it on for a session night and reviewing it are still owner steps.

**Status (historical — archived after shipping):** implemented 2026-12-22 (Tasks 0–3) and 2026-12-23 (Task 4). All five stacked branches `freshness/rotation-task0` → `-task1` → `-task2` → `-task3` → `-task4` merged to `main` on 2026-12-23 via PRs #108, #109, #110, #111, #112. Owner decisions D1–D4 were approved on 2026-12-22; on 2026-12-23 the owner cleared Task 4 and set the idle limit (below). `MATCHMAKING_REMATCH_DEFER` ships **off** (explicit `on` only) and gates Tasks 3+4; Task 1's `MATCHMAKING_LEAST_REMATCH_FALLBACK` is on by default as specified. The living description is `APP_MANIFEST.md` / `docs/MATCHMAKING_ENGINE.md` — read those, not this file.
**Written:** 2026-12-22 against `origin/main` at `472c0bc`.
**Authority:** this file wins over `ROTATION_FRESHNESS.md`, `ROTATION_FRESHNESS_ANALYSIS.md` and the two review documents in Downloads. Use those for background only.
**How the engine works today:** `docs/MATCHMAKING_ENGINE.md`. Delete this plan when the work ships.

---

## 1. Goal

Players should not get a back-to-back game with the same person, partner or opponent, **when it can be avoided**. If it cannot, repeat as few people as possible and do not leave a court empty waiting for a perfect mix.

This is "fewer rematches", not "zero rematches". On 2-court nights since #103, no rematch-free four existed in 28 of 44 engine drafts, so a hard ban would mostly stall.

## 2. Owner decisions (approved 2026-12-22)

| # | Decision | Applies to |
|---|---|---|
| D1 | Some immediate rematches remain by design, in exchange for not idling courts | All tasks |
| D2 | In draft mode, the engine may wait for the next court to finish before drafting, with one-tap "Publish & start". The organizer accepts less time to review | Task 3 |
| D3 | A player may anchor an escape hold only while their wait is under 20 min (today: under 17) | Task 4 |
| D4 | At most 1 unready escape hold on sessions with 2 or fewer courts | Task 4 |

D2 matters most: **12 of 13 sessions in the window used draft mode.**

**Owner decisions of 2026-12-23:** Task 4 cleared (escape holds, D1/D3/D4) and the **idle limit** agreed — auto-publish: **0 added court-idle minutes** (the design invariant: deferral only when no court is free, and the freed court is seated in the same end/cancel action); the escape hold is therefore only tried in the deferral state (no court needs a match, ≥1 in_progress), never while a free court needs a match; draft mode: no freed court waits longer than one organiser tap, compared with the existing draft publish-delay baseline (p50 0.6 / 1.1 min, p90 1.9 / 3.2 min), and longest wait must not rise more than 3 min. **Still needs the owner:** turning `MATCHMAKING_REMATCH_DEFER` on for one session night and then reviewing it (it ships off).

## 3. Facts to build on

### From source

1. **Nothing seats a match drafted after a court frees.** `endMatchAction` and `cancelMatchAction` promote first, then schedule the engine. `runEngineForSession` does not promote, and `publishMatchAction` does not seat. Deferring without fixing this leaves the court empty until someone presses Call Next.
2. **`start_match_on_court` does not check that the court is free.** It verifies ownership, then sets `in_use`. A late promotion must claim the court first, or it can put two matches on one court.
3. **The replay hides fact 1.** `tickDraftQueue` promotes again after filling; production does not.
4. **The fallback is not blind.** With the rematch rule off, `buildCombinationGroup` still minimises last-game *opponents* facing each other. It does not count all last-game pairs.
5. **The hold branch is reachable during a rematch fallback.** The second `composeEngineProposal` pass returns a four, so the loop continues into the hold branch. The "no proposal, so no hold" problem exists only if the fallback is removed. This plan keeps it.
6. **`isEnvFlagEnabled` treats an unset variable as ON.** A flag that must ship off needs different parsing.

### From production data (engine drafts since #103)

| | 2-court | 4-court |
|---|---|---|
| Drafts | 44 | 76 |
| Contained a rematch pair | 34 | 43 |
| Had more rematch pairs than necessary | 8 | 27 |
| No clean four existed ("blocked") | 28 | 28 |
| Blocked, all courts busy, front player not Red Zone | 25 | 18 |
| …clean four after the next court ends | 9 | 10 |
| …escape hold composable | 12 | 11 |
| …either one | 12 | 11 |
| Auto-publish drafts | 9 | 0 |
| Draft-mode publish delay for blocked drafts, p50 / p90 | 0.6 / 1.9 min | 1.1 / 3.2 min |

- Organizers publish almost at once. Refreshing stale *unpublished* drafts would have fixed only 2 of 22 blocked draft-mode drafts on 2 courts, so it is **not** in this plan.
- Manual matches are 407 of 574 player transitions on 2-court nights. In 18 of 59 manual 2-court matches with a rematch since #103, a clean four was available.
- **Limits:** a reconstruction, not a replay. It checks skill (±2) and last-game overlap, but not partnership caps, streaks, already-held players or rejections. "Contained" and "more than necessary" compare against rosters actually played, including organizer edits. Treat gains as upper bounds.

### Best case

On 2 courts, Task 3 removes at most 9 of the 34 rematch drafts (77% to about 57%). Task 4 raises that to at most 12 (about 50%). Task 1 lowers the *number* of repeated people, mostly on 4 courts. **An earlier "77% to about a third" estimate is withdrawn.**

---

## 4. Tasks

One branch and PR per task, in this order.

### Task 0 — Make the evidence reproducible

- Move `.replay-cache/analyze-rotation-4.mjs` (gitignored, exists only on this machine) to `scripts/analyze-rotation-feasibility.ts`. Keep it read-only, keep the check for host `usxftpexoimletqmrggb`, and print no names.
- Add partnership caps, pull streaks and already-held players to its feasibility checks.
- In `scripts/replay/`, report **rematch pairs served**, **court idle minutes** and **max wait**. Add an option that matches production: no promotion after the fill.

**Done when** the script reproduces the table above before the new checks are added, and the revised numbers are recorded here.
**Stop and report if** Task 3's 9 of 25 falls below about 5. The feature may not be worth its cost.

**Task 0 results (2026-12-22).** `npx tsx scripts/analyze-rotation-feasibility.ts --legacy` reproduces the table above exactly against the production window (`--legacy` = skill ±2 and last-game overlap only). The default, tightened model adds the three omitted constraints:

- **partnership caps** — an anchor four must pass the universal anchor pre-filter (no companion at `MAX_PARTNERSHIP_REPEATS` with the anchor) and `snakeDraft` must be able to seat it without `usedCapOverride` (a balanced split, both teammate pairs under the cap, no last-game teammate pair);
- **pull streaks** — a held draft's body must satisfy `isPullEligible` (current streak `< MAX_CONSECUTIVE_GAMES_FOR_PULL`, with `MATCH_REST_GAP_MINUTES` as the gap that continues a streak);
- **already-held players** — a player reserved in a pending held draft at the draft moment is neither in the waiting pool nor pullable again.

**Revised numbers: every count in the table is unchanged.** 2-court: 44 drafts, 34 with a rematch pair, 8 above the minimum, 28 blocked, 25 busy-and-not-Red, 9 clean after the next court ends, 12 hold-composable, 12 hold-or-wait. 4-court: 76 / 43 / 27 / 28 / 18 / 10 / 11 / 11. Auto-publish 9 / 0 and the publish-delay figures are unchanged. **The stop condition is not triggered: Task 3's 9 of 25 holds.**

`scripts/replay/` now reports **rematch pairs served**, **court idle minutes** and **max wait**. `--no-promote-after-fill` models production promotion: a court-free tick promotes what is already on deck BEFORE the fill and does not promote the draft the fill creates; arrival/leave ticks run the engine only (production queue actions never promote); a one-time bootstrap Call Next seats the first fill that produces a draft on a free court (not tied to t=0). Seven default fixtures, one run each (baseline = `--least-rematch off`, so no Task 1 fallback):

| run | matches | rematch pairs served | court idle min | max wait |
|---|---|---|---|---|
| `--draft-queue` | 278 | 173 | 279.1 | 43.3 min |
| `--draft-queue --no-promote-after-fill` | 245 | 162 | 788.2 | 35.7 min |

### Task 1 — Least-repeated fallback

No lifecycle change and no added waiting. **No decision needed:** the engine already serves a rematch here, and this only picks a better one.

**`src/lib/matchmaking-core.ts`**
- Add `countImmediateRematchPairs(ids, lastOpponents, lastPartners)`. Have `hasImmediateRematch` keep its early exit.
- Add `findLeastRematchFour(pool, served, args)`, modelled on `findLessRepeatedFour`:
  - keep the anchor and every Red Zone player in the served four;
  - keep the ±2 skill, partnership cap, diversity and rejected-roster checks;
  - reject `usedCapOverride`, and do not exceed the served four's total games-ahead;
  - rank by rematch pairs, then over-cap pairs, then the existing cost;
  - return a four only if it has **strictly fewer** rematch pairs. Otherwise keep the served four, so it cannot stall.
- Call it inside the `allowFallback` branch of `composeEngineProposal`, on `yielded`, **after** the shared-games preference has run. Recompute `sharedOverCapPairs` and `backToBackRepeat`, and keep `rematchFallback: true`.

**Flag:** `MATCHMAKING_LEAST_REMATCH_FALLBACK`, on by default, through `PairRuleFlags` and `PAIR_RULE_FLAGS_OFF`. Off must equal today's behaviour.

**Replay:** it shares `composeEngineProposal`, so it inherits the logic. It only needs the flag and a diagnostic.

**Tests**
- 3 rematch pairs offered, a 1-pair four exists: the 1-pair four is served.
- All four waiters from one game: still served, never null.
- Red Zone player kept; games-ahead not exceeded; partnership cap respected.
- Flag off matches current output.

### Task 2 — "Suggest a fresher four" for manual matches

No engine change. Independent of the other tasks.

- Build on `src/lib/repeat-pairing.ts`, `use-repeat-pairing.ts` and `manual-match-bar.tsx`, which already warn about repeats.
- When the selected four contains a last-game pair, offer a swap that removes it, chosen from players currently waiting. Never auto-apply, and never block the organizer.
- If nothing better exists, say so: *"No fresher group is waiting."*
- Keep the search pure and out of the component. Respect the skill window and partnership cap.

**Tests:** suggestion found, none available, applying it updates the selection, ignoring it still creates the match.

### Task 3 — Wait for a better mix while every court is busy

**Approved (D1, D2).** Build in two parts; **3a must land before 3b is enabled.**

**3a. Seat late drafts**
- *Auto-publish:* when match end or cancel finds nothing to promote, run the engine, then try **that same court** once more.
  - Claim it first with an update of `courts` from `available` to `in_use`, matched on court id and session id. If no row changes, stop.
  - If promotion then fails, set it back to `available`.
  - Reuse the `after_score` / `after_cancel` trigger and its match id. The RPC accepts no other automatic triggers.
  - Do **not** auto-start on other empty courts. An organizer may have left them empty on purpose.
- *Draft mode:* when a court is free and nothing is on deck, show **"Publish & start on Court N"** on the draft. It publishes, then runs the existing Call Next. If the second step fails, the match stays published and the error is shown.

**3b. Defer**
- In `runEngineInternal`, select court `status` as well as `id`. A court needs a match when `available` courts outnumber published, ready pending matches.
- After composing, stop without committing when **all** are true: `result.rematchFallback`, no court needs a match, at least one match is `in_progress`, the anchor is not Red Zone or Hard Cap, `!bypassGate`, and the flag is on.
- That guarantees a wake-up: the live match must end or be cancelled, and both run the engine.
- Call Next never defers. It means "fill this court now".
- A deferral is not cap saturation: do not broadcast that alert.
- Show *"Waiting for a better mix. Next court to finish will be included."*

**Flag:** `MATCHMAKING_REMATCH_DEFER`, **off unless explicitly `on`**. Do not use `isEnvFlagEnabled`. Vercel variables need a redeploy and affect every club. A per-session switch would need a hand-applied migration and is out of scope.

**Tests**
- Unit: defers when all courts are busy; does not when a court is free, the anchor is Red Zone, nothing is in progress, or it is Call Next.
- Real database, auto-publish: end a match with nothing on deck; the new draft reaches `in_progress` on that court with no extra press.
- Real database: a competing start on the same court leaves exactly one `in_progress` match.
- Real database, draft mode: deferral, match end, draft, publish, start, completed.
- Cancel follows the same path as end.

### Task 4 — Escape holds

**Rules approved (D1, D3, D4), but not cleared to start.** Build only if Task 3's results show that avoidable rematches remain, and the owner agrees. In the data, holds added just 3 cases beyond waiting on 2 courts and 1 on 4 courts.

- Try the hold **before** deferring, using the fallback four as the one to beat.
- Trigger on `result.rematchFallback`. `wantsFresherFour` misses a rematch made only of former partners now facing each other.
- `pullImprovesFreshness` needs a matching rule: a clean four beats a rematch fallback even when opponent staleness is already 0.
- Keep `hasFeedableCapacity` as is. A hold still needs a spare match pending, so it cannot strand a court. This means it will fire less than 12 of 25.
- For escape holds only, allow an anchor under D3's limit. **Red Zone and Hard Cap players are never held.** This replaces the earlier "one hold attempt for Red Zone".
- Apply D4 at creation; the global limit of 2 stays.
- Three waiters who are not clean with each other can never form a hold. That case goes to Task 3 or Task 1.

**Tests:** extend XC-4 from engine-created hold to `in_progress`, in both modes, without setting `held_ready_at` by hand. Add refusal tests for unclean waiters, no spare match, Red Zone anchor, and the D4 limit.

---

## 5. Do not change

- `MAX_PARTNERSHIP_REPEATS` (2, hard), the soft opponent cap, `CROSS_COURT_MAX_UNREADY_HOLDS` (2), and the 15-minute hold expiry.
- Skill windows, rest minutes and Red Zone / Hard Cap thresholds.
- `MATCHMAKING_NO_IMMEDIATE_REMATCH`: turning it off removes the rematch preference entirely, so it is **not** a rollback for this work. Use each task's own flag.

Out of scope: proactive holds, background timers, repeats two games later, and blocking manual rematches.

### Task 1–3 results (2026-12-22, pre-merge)

- **Task 1.** `composeEngineProposal` now tries `findLeastRematchFour` on the rematch yield (`MATCHMAKING_LEAST_REMATCH_FALLBACK`, unset = on). Replay (`--draft-queue`, 7 cached fixtures): the replacement fired 8 times and each replacement strictly reduced its own four's rematch pairs, but the historical session chain is chaotic — one session (10/3) went 26 → 43 rematch pairs, so that aggregate moved 173 → 179 (rematchFallbacks 98 → 104, court idle unchanged 279.1). In the production-shaped replay (`--draft-queue --no-promote-after-fill`) the same change moved rematch pairs served 162 → 148 with matches (245), court idle (788.2) and max wait (35.7) unchanged; `leastRematchRefreshes` 7. The local fixtures are the old 7-session cache, not the 13-session evidence window, so this is not a verdict on the plan's expected 4-court gain; it is recorded so no one reads the change as proven by replay.
- **Task 2.** Manual builder: pure `findFresherFourSuggestion` + explicit “Use this swap” callout; no auto-apply; “No fresher group is waiting.” when applicable and no legal swap.
- **Task 3.** `MATCHMAKING_REMATCH_DEFER` (default off). Deferral, late-seat-own-court, court claim on Call Next, draft-mode “Publish & start on Court N”, and `rematch_deferred` toast implemented; unit + real-DB tests added. Task 4 not built at that point.
- **Task 4 (2026-12-23, owner-cleared).** Escape holds, gated by the same `MATCHMAKING_REMATCH_DEFER` flag (off by default; explicit `on` only), tried **before** the Task 3b deferral — only in the deferral state (fresh read: no court needs a match AND ≥1 `in_progress`; otherwise the escape hold is skipped and the pre-Task-4 path runs, so a free court never idles; regression tests EH-DB-8/9): trigger `result.rematchFallback` (not `wantsFresherFour`); the fallback four is the one to beat via `baseRematchPairs` — `pullImprovesFreshness` accepts an augmented four with fewer immediate-rematch pairs, so a clean four wins even at opponent staleness 0; **D3** lets an escape anchor wait < 20 min (not Red Zone / Hard Cap) instead of the ordinary 17-minute margin; **D4** allows at most 1 unready escape hold on sessions with ≤2 open courts (`escapeHoldBlockedByD4` + `countUnreadyHeldDrafts`, fail-closed; the global cap of 2 stays in `hasFeedableCapacity`, which is otherwise unchanged — a spare feedable pending match is still required); three waiters not clean with each other never form a hold. Order: escape hold → Task 3b deferral → commit; flag off = previous path exactly (non-escape holds pass `baseRematchPairs = 0`). Tests: `tests/unit/escape-holds.test.ts` (14) and `tests/integration/escape-holds-realdb.test.ts` (9: engine-created escape hold → `in_progress` → completed in auto-publish and draft modes without hand-stamping `held_ready_at`; D4 refusal; no spare; unclean waiters; Red Zone anchor; partner-only rematch where `wantsFresherFour` is false; free-court idle gate in auto and draft modes). Mutation-verified: disabling the escape trigger, the D3 guard, or the D4 check each turns the relevant test red. The replay harness has no held drafts (it also cannot model Task 3's deferral/late-seat), so no replay numbers are claimed for Task 4; the flag-on session night is the measurement. Task 0's estimate (holds add 3 cases beyond waiting on 2 courts and 1 on 4) remains the expectation.

## 6. Release and measurement

1. Ship Tasks 1 and 2.
2. Ship Task 3 with its flag off. Turn it on for one session night, then review.
3. Compare engine and manual games separately, over at least 4 Thursdays.

**Keep Task 3 on only if** rematch drafts fall and neither court idle time nor longest wait rises noticeably. **Idle limit (owner-agreed 2026-12-23):** auto-publish — 0 added court-idle minutes (a design invariant, not a tolerance); draft mode — no freed court waits longer than one organiser tap, measured from court free to seated against the existing publish-delay baseline (p50 0.6 / 1.1 min, p90 1.9 / 3.2 min); longest wait not up more than 3 min. **Rollback:** set `MATCHMAKING_REMATCH_DEFER` to `off` and redeploy — it gates Task 3 and Task 4 together.

## 7. Working rules

- The main checkout is on `feat/club-pin-lookup` with unrelated changes. **Use a new worktree from `origin/main`.** This plan and its companions are untracked, so copy them in.
- Read `CLAUDE.md` and `AGENTS.md` first. Commit with explicit paths, never `git add -A`.
- Before each PR: `npx tsc --noEmit`, `npm run lint`, `npm run test:unit`, the relevant integration tests, `npm run test:freshness-gate` for engine tasks, then the independent review gate.
- Update the matchmaking sections of `APP_MANIFEST.md` and `docs/MATCHMAKING_ENGINE.md`. `MEMORY.md` is within about 120 bytes of its 40,000-byte limit; archive something before adding to it.
- No migration is expected. If one seems necessary, stop and ask.
- Production access is read-only.

---

## 8. Handoff prompt

```
Implement docs/plans/ROTATION_FRESHNESS_IMPLEMENTATION.md in the badminton-app repo.

Goal: players should not get back-to-back games with the same person, partner or
opponent, when it can be avoided. When it can't, repeat as few people as possible
without leaving a court empty.

Read CLAUDE.md, AGENTS.md, the plan, then docs/MATCHMAKING_ENGINE.md. The plan
overrides the older rotation documents. Check its source facts against the code
before relying on them, and tell me if any no longer hold.

Work in a new worktree from origin/main. The plan files are untracked in the main
checkout, so copy them in.

Decisions D1-D4 are approved and recorded in section 2.

Do Tasks 0, 1, 2 and 3 in that order, with one PR each. Stop after each PR and report
what changed, the test results, and the before/after replay numbers. If Task 0 hits its
stop condition, do not build Task 3 without checking with me.

Ship Task 3 with its flag off. Do not turn it on, and do not start Task 4, without asking me.
Do not merge, deploy, write to production, or add a migration without asking me.
```
