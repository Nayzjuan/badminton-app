# Rotation freshness — findings and proposal

> **Superseded for implementation** by [ROTATION_FRESHNESS_IMPLEMENTATION.md](./ROTATION_FRESHNESS_IMPLEMENTATION.md). Background only.

**Status:** investigation + proposal. No production code was changed. §2 is under revision: a hard ban would block most 2-court engine drafts, and a hold cannot rescue four waiters from the same game (any three of them are still a rematch).

**Question:** why does hold (cross-court) barely show, why do people rotate into the same cluster, and can we stop back-to-back games with the same person?

**Authority for how the engine works today:** `docs/MATCHMAKING_ENGINE.md`, `MATCHMAKING.md`, `src/lib/constants.ts`, `src/lib/matchmaking-core.ts` (`isImmediateRematchPair`, `anchorBlocksReach`, `wantsFresherFour`), `src/app/actions/matchmaking.ts` (`runEngineInternal`, `callNextMatch`).

**Evidence window:** hidden=false sessions created 2026-10-22 through 2026-12-22 (Asia/Manila), production `usxftpexoimletqmrggb`. 13 sessions, 469 matches (453 completed). Metrics match `scripts/replay/metrics.ts`: a consecutive pair is one player’s game N then game N+1 in the same session.

---

## 1. Findings

### 1.1 You are right, with one correction

It is not usually the **same four** playing each other again. It is **two or three of the same people**, next game.

| What a player feels | Last 2 months | 2-court Thursday | 4-court Saturday |
|---|---|---|---|
| Face someone from last game | 25% | **37%** | 18% |
| 2 of the other 3 people the same | 9.5% | **13.2%** | 7.2% |
| Exact same foursome (3 of 3) | 0.5% (8 player transitions = 2 matches) | **0%** | 0.9% |
| Same partner last game | 3.1% | 4.2% | 2.4% |
| At least one co-player from last game | 50% | **62%** | 42% |

Last Thursday (12/17, 17 people, 2 courts, 14 auto / 9 manual): **24%** near-identical, **0 holds**.

Exact foursome rematch is rare. “More or less the same people, back to back” is real, and it is worse on 2-court Thursdays.

### 1.2 Partnership cap is working. Consecutive overlap is not a cap.

`MAX_PARTNERSHIP_REPEATS = 2` is **hard**. Session-wide partner histogram: 792 pairs once, 44 twice, **7** over the cap. Thursday players with ≥3 games averaged **4.6 unique partners in 5.1 games**.

What does **not** hard-block “the same person next game”:

| Rule | Symbol | Strength | Consecutive? |
|---|---|---|---|
| Last-game **partner** (same side) | `isLastPartnership` | Hard seating ban | Yes, partners only. They may still face each other. |
| Last-game **anyone** (partner or opponent) | `isImmediateRematchPair` / `hasImmediateRematch` | Preference. First pass refuses; if no other four, `composeEngineProposal` **yields** (`rematchFallback`) and seats the rematch. | This is the miss. |
| 3 of 4 from a recent roster | `isDiversityViolation` | Swap ladder; Tier 3 may accept | Needs **3 of 4**. 2-of-3 is invisible. |
| 3 of 4 from *your* last game | `isBackToBackRepeat` / freshness refresh | May replace the four; cannot stall | Needs **3 of 4**. 2-of-3 is invisible. |
| Opponent meetings per session | `MAX_OPPONENT_REPEATS = 2` | Soft seating preference | Session-wide, not consecutive. |
| Shared games either side | `MAX_SHARED_GAMES = 2` | Soft replacement (`findLessRepeatedFour`); no alternative → original four + a log line | Session-wide. 153 pairs shared 3+ games in the window. |
| Consecutive opponent score | `CONSECUTIVE_OPPONENT_PENALTY = 3` | Tie-break only (sub-quantum vs `GAMES_AHEAD_PENALTY` 10_000) | Cannot bench a higher-priority player to dodge a rematch. |

Kill switches (unset/empty = on): `MATCHMAKING_NO_IMMEDIATE_REMATCH`, `MATCHMAKING_FRESHNESS_REFRESH`, `MATCHMAKING_SHARED_GAMES_PREFERENCE`. Production reads `readPairRuleFlags`.

The yield is explicit in `runEngineInternal`: rematch-free compose first; on `rematchBlocked`, compose again with `rematchFallback: true`. Rest is not waived to hunt a clean four. A rematch that slipped through without the yield is still skipped before `executeMatch`. A rematch **held** pick is dropped; the waiting four is kept.

### 1.3 Hold is quiet because Thursday operation fails its gates

Hold (cross-court) = 3 waiters + 1 body still playing, so the sitting group is not a closed four. `created_method = 'held'`.

Last 2 months: **21 held matches (4.5%)**. **20 of 21 on 4-court Saturdays. One on a Thursday.** 12/17 and 12/19: zero. The **held game itself** had 0 near-identical and 0 consecutive-partner transitions (0 of 77). The game **after** a hold did not improve: 10 of 67 (14.9%) were near-identical. It almost never arms on 2-court nights.

Trigger already includes staleness (`wantsFresherFour`: `forcedRepeat` **or** consecutive-opponent count > 0 **or** shared-games over-cap). Then all of these must pass:

1. **`!bypassGate`.** `callNextMatch` is the only `bypassGate=true` caller. It skips the soft gate **and** skips hold. Steady “Call Next as courts free” is this path.
2. **`!anchorBlocksReach`.** Refuses if anchor wait ≥ 17 (`CRITICAL_WAIT_MINUTES - CROSS_COURT_REST_FALLBACK_MINUTES`) or Hard/Red Zone score. After `MIN_REST_MINUTES = 18`, every returning anchor is ≥ 18 ≥ 17. Reach is refused **by construction** except a zero-games anchor. Written on `anchorBlocksReach`.
3. **`hasFeedableCapacity`.** A hold seats nobody, so pending **feedable** (non-held) must outnumber pending held, and unready holds `< CROSS_COURT_MAX_UNREADY_HOLDS` (2). Empty on-deck → `0 > 0` → false.

The original sole trigger was `forcedRepeat` (~4% of replayed games). Harder pairing made that rarer, which is why hold shipped dead (0/945). Widening the trigger did not help Thursday, because (1)–(3) still fail.

### 1.4 Why “the last 4” play each other again

Soft gate (`softGateDecision` / `GATE_POOL_THRESHOLD = 4`, `GATE_HOLD_MINUTES = 8`): if ≤4 waiting, a match is live, and max wait < 8 and not Red Zone, **defer**. At 8 minutes it releases and seats those 4. Immediate rematch then **yields**. Hold cannot pull (empty on-deck, Call Next, or wait ≥ 17).

Typical game in the window: **p50 15 min**, p90 19. Required rest: **18 min**. **67%** of next games start before 18 min rest. If fewer than 4 people clear rest, `fetchActivePool` **waives** the filter. The four who just played become legal again and mix with sitters → 2-of-3.

2-court Thursday physics (17–18 people): 8 on court, ~9–10 waiting, then skill ±1/±2 shrinks the band. Five games × 3 co-players = 15 slots from ~9 people in band. Session-wide repeats are required. The complaint is **consecutive**, which the engine mostly treats as a preference.

Auto vs manual consecutive near-identical: 10.3% vs 9.7% overall. Thursday near-identicals were **54 manual / 22 auto** — organizers recycle too, and the engine does not save the night (12/17 was majority auto and the worst Thursday in the window).

Late-session third is not the peak (early 10.1% near, mid 11.0%, late 7.7%). This is a whole-night 2-court pattern, not only last-hour collapse.

### 1.5 What hold already proves

Only that the held game itself is fresher; the benefit does not carry into the next game. Saturday near-identical rates do not track hold count: 10/31 (8 holds) was 3.2%, 12/19 (0 holds) was 3.6%, 10/24 (8 holds) was 8.3%.

---

## 2. Proposal

Do not raise `MAX_PARTNERSHIP_REPEATS`. Do not make `MAX_OPPONENT_REPEATS` hard. Thursday cannot avoid facing people twice in a night. Stop **immediate** reuse.

### 2.1 Hard “not the same person next game”

Treat `hasImmediateRematch` as a **hard group filter** for mid-session drafts: no four where any pair shared either player’s last committed game, either side.

Today that filter exists inside `runAlgorithm` and then `composeEngineProposal` turns it off when the first pass returns `rematchBlocked`. Stop that yield for normal engine slots.

With ~9 waiters this is cheap: **at most one** person from a finished game can sit in the next four; the other three seats are sitters. Fresh-first (`GAMES_AHEAD_PENALTY`) already wants that.

Waiver: Red Zone / Hard Cap, or no live court left to mix with (true end of night). Not the 8-minute soft gate.

### 2.2 When the only waiting four is a rematch

Do not wait 8 minutes and seat them.

1. **Keep the soft gate down** while a court is in progress and the only waiting four fails `hasImmediateRematch`. Release on mix (that court completed) or Red Zone, not at `GATE_HOLD_MINUTES`.
2. **Hold is the escape**, not the yield. If 3 waiters + 1 still-playing body is last-game-clean, `executeHeldMatch` instead of publishing the stale 4. Drop the current “rematch held pick is discarded, keep the waiting four.”
3. **`callNextMatch` must not skip this.** If the composed four is last-game-stale, still wait or hold. Call Next becomes “best *legal* four,” not “fill this court now.”

### 2.3 Make hold able to fire on 2-court nights

Same machinery. Change the three gates:

| Gate today | Thursday failure | Change |
|---|---|---|
| `hasFeedableCapacity` needs spare pending | JIT empty on-deck | For a rematch-escape hold, allow reach while ≥1 other court is `in_progress`, **or** keep one published on-deck as a buffer |
| `bypassGate` skips hold | Call Next | Stale four: still try hold / extended gate |
| `anchorBlocksReach` at wait ≥ 17 | Sitters are past 17 after one 15-min game | If the alternative is a rematch, allow the hold |

Optional later: **proactive hold** while both courts are busy and waiting is 4–7 — pull from `pickEarliestFinishing` *before* the sitting group becomes “the next match.” Same `buildCrossCourtProposal`, earlier trigger.

`CROSS_COURT_MAX_UNREADY_HOLDS = 2` stays. Do not park the whole pool.

### 2.4 What you would see

- Sitting group gets the next court without dragging 2 people from the game that just ended.
- A HOLDING card (3 waiting + 1 still on court) becomes the visible mix, including Thursdays.
- Partners keep rotating (already true). Consecutive opponent rate should move toward Saturday (~18%), not stay at Thursday 37%.

You will still see the same skill band all night, and the same person **two games later** after one sit. That is 2-court, 18-person physics. The fix is “not immediately,” not “never again.”

### 2.5 Tradeoff

Sometimes the other court must finish before this one fills (often ~5–10 min at 15-min games, not 20). A rematch-escape hold with empty on-deck can idle the freeing court until the body is ready. If that idle is worse than a rematch, keep the yield — and Thursday will keep looking like §1.

### 2.6 Suggested order

1. Hard last-game co-player ban; stop `rematchFallback` on normal slots.
2. Call Next no longer skips hold/gate on a stale four; extend the soft gate while the only four is a rematch.
3. Rematch-escape hold even with empty on-deck (or a 1-match on-deck buffer).
4. Only then proactive holds.

Item 1 is the rotation. 2–3 are what make hold visible. 4 is extra.

### 2.7 Tests the change must include

A new lifecycle (hard rematch, extended gate, rematch-escape hold) needs a test that drives the object **out** to a terminal state, without setting `held_ready_at` by hand.

- Last-4 waiters who just played together: engine does **not** commit that four while another court is live; either defers or holds.
- 9 waiters + 4 just finished: next four contains **at most one** of those four finishers.
- Call Next on a stale four still holds or waits; it does not `bypassGate` past rematch.
- Red Zone / last court: waiver still seats someone.
- Hold created this way publishes and promotes (not generation-only).
- Thursday-shaped replay (`scripts/replay-sessions.ts`) consecutive-opponent and near-identical vs the frozen real column; 2-of-3 must move. Partnership variety must not collapse.

---

## 3. Out of scope

- Raising or lowering `MAX_PARTNERSHIP_REPEATS`.
- Hard session-wide opponent cap.
- Skill-window widening as a freshness tool (that is mixed-level, not rotation).
- Manual builder: already warns; leave advisory unless we later mirror the hard consecutive rule in the warning set (`src/lib/repeat-pairing.ts`).
