# How the matchmaking engine works

Present-tense description of production behaviour. **Source of truth for numbers:** `src/lib/constants.ts`. **Source of truth for the algorithm:** `src/lib/matchmaking-core.ts`. **Orchestration:** `src/app/actions/matchmaking.ts` (`runEngineInternal`, `callNextMatch`). **Pool and commits:** `src/lib/matchmaking-db.ts`.

Long-form reference with history: `MATCHMAKING.md`. Rotation investigation and a proposed change: `docs/plans/ROTATION_FRESHNESS.md`. Integration with the rest of the app: `APP_MANIFEST.md` §3.1 (via `DOC_INDEX.md`).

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

**The rematch yield (current production):** if the rematch-free pass returns `rematchBlocked` (a four exists only with rematch on), `runEngineInternal` calls `composeEngineProposal` again with `rematchFallback: true`, which re-runs with rematch **off** and **serves that four**. Rest is not waived. That is why a last waiting group who just played together can be seated. A rematch that appears *without* this yield is skipped before `executeMatch`. A rematch **held** pick is dropped; the waiting four is kept.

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

Then, in order, all must be true:

1. `!bypassGate` (Call Next never holds)
2. `!anchorBlocksReach` — anchor wait < 17 and not Red/Hard score. After rest ≥ 18, a returning anchor fails this **by construction**; escape is a zero-games anchor
3. `hasFeedableCapacity` — pending non-held > pending held, and unready holds < 2. Empty on-deck → no hold (a hold seats nobody; an idle court is worse than a staler four)

`buildCrossCourtProposal` **forces** the body into candidate fours (anchor + 2 of the next 7 waiters + body). Accepts only if `pullImprovesFreshness`. Pull eligibility: streak < `MAX_CONSECUTIVE_GAMES_FOR_PULL` (2), not already on another hold.

**Readiness.** The hold is not promotable until `held_ready_at` is set: source match completed **and** (≥1 other promotion since the body freed, or 3-minute rest fallback). Organizer card: HOLDING / RESTING / READY. Hold-age cancel at 15 minutes if the body is still playing (`heldDraftExpired`) — event-driven, not a timer. Promotion skips unready holds so a ready match behind them still goes out.

Unready holds do not consume draft-cap slots the way ordinary unpublished drafts do (`countDraftsAgainstCap`).

---

## 11. Call Next

If a published ready pending match exists, promote it.

If not, and auto-matchmaking is ON: `runEngineInternal(sessionId, true)`.

`bypassGate = true` means:

- do not defer the 4-person soft gate
- do not apply the slot-2+ pool diversity cap
- **do not hold**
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

---

## 13. Output flags

| Flag | Meaning |
|---|---|
| `is_mixed_level` | Window > ±2 or last-resort |
| `forcedRepeat` | Diversity failed / Tier 3 / Red Zone fall-through / last-resort |
| `capSaturation` | No legal match |
| `capSaturationReason` | `immediate_rematch` > `session_cap` > `consecutive` |
| `rematchFallback` | This four is the yielded rematch |
| `sharedOverCapPairs` | Over-cap pairs in the four actually served |

Cap saturation broadcasts to the organizer on-deck notice.

---

## 14. Conflict priority (strongest → weakest)

1. Hard Cap / Red Zone **ordering** (who is anchor)
2. Immediate rematch (inside `runAlgorithm`) + partnership cap + last-partner ban
3. Skill window (until widened or dropped)
4. Diversity + rejection → swap → rotate → accept
5. Freshness refresh (may replace; cannot stall)
6. Shared-games preference (may replace; cannot stall)
7. Fresh-first (`gamesAhead`)
8. Anchor overlap map
9. Opponent cap + consecutive-opponent penalty (soft)
10. Team balance
11. Wait inside a fairness tier

Then, **outside** that list, production **yields** rematch (§7) and **refuses hold** when Call Next, empty on-deck, or the anchor has waited ≥ 17 minutes (§10). Those two overrides are why a 2-court night can cycle the same cluster even though rematch and hold exist.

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
| `src/lib/matchmaking-slots.ts` | Draft cap, soft gate, env kill switches |
| `src/lib/constants.ts` | Thresholds |
| `src/lib/cross-court/derive-held-state.ts` | HOLDING / RESTING / READY |
| `scripts/replay-sessions.ts` | Replay real sessions; compare to what the organizer actually ran |
