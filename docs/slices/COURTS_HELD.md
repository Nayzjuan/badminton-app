# How courts, drafts, and Call Next work

Present-tense description of implemented behaviour. **Schema:** `src/types/database.ts` (`Court`, `CourtStatus`, `Match` held columns). **Courts:** `src/app/actions/courts.ts`. **Drafts / publish:** `src/app/actions/match-drafts.ts`. **Promotion / Call Next / held readiness:** `src/app/actions/matchmaking.ts` (`callNextMatch`, `promoteOnDeckMatchInternal`, `recomputeHeldReadiness`, `refillFreedCourtAfterPromotion`). **Held UI state:** `src/lib/cross-court/derive-held-state.ts`. **Slot / occupancy math:** `src/lib/matchmaking-slots.ts`. **Compose algorithm:** `docs/MATCHMAKING_ENGINE.md` (do not duplicate). Session toggles that *trigger* clear+engine: `docs/slices/SESSION_LIFECYCLE.md`. Queue statuses: `docs/slices/QUEUE.md`. Index: `docs/FEATURE_MAP.md`.

This file does not propose changes. It describes the code on this tree.

---

## 1. What this slice is

Courts are physical slots (`available` / `in_use` / `closed`). The engine writes **pending** matches. Unpublished pending rows are drafts; published pending rows are on-deck. Seating is `callNextMatch` / `promoteOnDeckMatchInternal` (after score/cancel) / `refillFreedCourtAfterPromotion` (rematch-defer **and** auto-publish). Auto-publish publishes the match: it sets `is_published=true` and moves that roster's `drafted`/`waiting` queue rows to `on_deck`; it does not put a match on a court.

A **held draft** is a pending match carrying exactly one pulled id in `pulled_player_ids` (the write contract); DB `is_held` is generated from any non-empty array (`cardinality(pulled_player_ids) > 0`). HOLDING means that body is still on a live source court; RESTING is the same columns after the source match has ended (`deriveHeldState`: stamp still null, `sourceStillPlaying` false). It is not promotable until `held_ready_at` is stamped **and due**. Stamp does not publish; seating still goes through promote / Call Next.

```mermaid
flowchart TB
  Engine[Engine executeMatch] --> Pending[matches pending]
  Pending -->|is_published false| Draft[Draft]
  Pending -->|is_published true| OnDeck[On deck]
  Draft -->|publishMatchAction| OnDeck
  OnDeck --> CN[callNextMatch / promoteOnDeckMatchInternal]
  CN --> Court[in_progress + court in_use]
  Hold[Held: pulled_player_ids] --> Gate{held_ready_at stamped and due?}
  Gate -->|not stamped: publish| Block[publish_match HELD_NOT_READY]
  Gate -->|not stamped or not due: promote| Skip[promoteOnDeckMatchInternal skips]
  Gate -->|stamped + due + published| OnDeck
```

---

## 2. Court row and occupancy

`CourtStatus`: `"available" | "in_use" | "closed"`.

| Action (`courts.ts`) | Gate | Write | Engine |
|---|---|---|---|
| `addCourtAction` | Organizer | INSERT court | None |
| `updateCourtStatusAction` | Organizer + `.eq(session_id)` | `status` | None — engine simply skips `closed` when counting open courts |
| `removeCourtAction` | Organizer + session scope | DELETE | None |

`createSession` does not insert courts (slice 2).

**Occupancy (pure, `matchmaking-slots.ts`):** `countDraftsAgainstCap` counts, in auto-publish mode, pending rows that are published **or** held; in draft mode, unpublished pending rows that are not unready holds. `planSlots` applies the cap. `isReadyPublishedPending` requires published pending and, for held, `held_ready_at` stamped **and due**; `aCourtNeedsMatch` = available courts **>** ready published pending (do not defer rematch). Rematch-defer flag and escape-hold gates live here but are described in `MATCHMAKING_ENGINE.md`.

Court claim is enabled only when `MATCHMAKING_REMATCH_DEFER` is on: `claimAvailableCourt` / `releaseCourtClaim` (private in `matchmaking.ts`) CAS `available → in_use` and back. Seating a match: RPC `start_match_on_court`; it checks the court belongs to the session but does not check that it is available (callers must claim it first).

---

## 3. Held drafts

| Column | Rule |
|---|---|
| `pulled_player_ids` | `[]` = ordinary draft; one id = hold. Write `[]` to downgrade. |
| `pulled_from_match_id` | Source match at hold creation (must be `in_progress`); remains set after it completes/cancels so readiness can be derived; cleared by ON DELETE SET NULL |
| `held_ready_at` | Null while unready; stamped by readiness recompute/unlock = ready. Current writers stamp now; promotion also requires the stamp to be due (`<= now`) |
| `is_held` | GENERATED from `cardinality(pulled_player_ids) > 0`. **Never write.** |

UI: `deriveHeldState` → `none | holding | resting | ready` (needs `sourceStillPlaying` to tell HOLDING from RESTING). It is stamp-based: any non-null `held_ready_at` is `ready`; it has no clock input and does not re-check due time.

Single JS publish guard: `isHeldAwaitingReadiness({ is_held, held_ready_at })` ≡ held and `held_ready_at` null. `publish_match` returns `HELD_NOT_READY` for exactly that case — null stamp, HOLDING or RESTING, not a due-time check. `publish_all_drafts` excludes unready holds from candidates and returns counts/error rather than a code. `auto_publish_match` has no held guard itself; its sole caller (`recomputeHeldReadiness`) invokes it only after stamping. Promotion does **not** use that code: `promoteOnDeckMatchInternal` **skips** unready holds in JS. Ready at promotion means `held_ready_at` is stamped **and due** (`held_ready_at.getTime() <= now`), same as `isReadyPublishedPending`.

`recomputeHeldReadiness(supabase, sessionId)` (caller must already be authorized): for each unready hold, downgrade if the pull is gone, or cancel via `clear_on_deck_match_atomic` when the source is missing or `heldDraftExpired` — not because the roster is “tainted”. Then stamp `held_ready_at` when ready. Auto-publish mode may then `auto_publish_match` (sets `is_published=true` and moves roster `drafted`/`waiting` queue rows to `on_deck`; it does not seat a court). Left/conflict clears after that stamp only if auto-publish returns `HAS_LEFT_PLAYERS` / `CONFLICT`. Callers: match end/cancel, engine heartbeat, swaps, `refreshHeldReadiness`.

`unlockHeldDraftReadiness(matchId, sessionId)`: organizer; unpublished held; source completed/cancelled; CAS stamp `held_ready_at` where still null.

`clearAllUnpublishedDrafts` / RPC `clear_all_unpublished_drafts` **exclude held** (`not is_held`).

---

## 4. Drafts and publish (`match-drafts.ts`)

All organizer-gated on the match’s `session_id`.

| Action | Write | Engine |
|---|---|---|
| `clearOnDeckMatch` | `clear_on_deck_match_atomic` (restores non-left, non-playing bodies → `waiting`, deletes match; a pulled body still in an `in_progress` match stays `playing`). Fallback restores non-left bodies → `waiting` and deletes the match; it does not exclude still-playing bodies | `scheduleEngineForSession` |
| `clearAllUnpublishedDrafts` | Bulk RPC, held excluded | **None** — caller runs engine |
| `clearUnpublishedDraftsAction` | Wrap of the above | Schedule if auto-MM on |
| `reorderOnDeckMatches` | RPC `reorder_on_deck_matches` | None |
| `publishMatchAction` | RPC `publish_match` (or fallback: `is_published=true`, queue `drafted\|waiting` → `on_deck`; zero-row flip is its `ALREADY_PUBLISHED`) | RPC: schedule on SUCCESS (not `ALREADY_PUBLISHED`). Fallback: only a real flip (guarded UPDATE returned a row) audits/broadcasts/pushes, moves the roster to `on_deck`, and schedules; a zero-row flip is a no-op success |
| `publishAllDraftMatchesAction` | Bulk; excludes unready (null-stamp) held from candidates (stamped holds are ordinary candidates) | Schedule if any published |
| `refreshHeldReadiness` | Delegates `recomputeHeldReadiness` | None |

`publish_match` codes: `SUCCESS`, `NOT_ORGANIZER`, `NOT_FOUND`, `NOT_PENDING`, `ALREADY_PUBLISHED`, `HELD_NOT_READY`, `HAS_LEFT_PLAYERS`, `CONFLICT`. `auto_publish_match` returns `SUCCESS`, `NOT_FOUND`, `NOT_PENDING`, `ALREADY_PUBLISHED`, `HAS_LEFT_PLAYERS`, `CONFLICT` (no organizer or held code). `publish_all_drafts` returns `{ success, published_count?, skipped_count? }` or `{ success: false, error: 'NOT_ORGANIZER' }`.

Single/bulk publish success also `broadcastDraftsPublished` and `after` pushes `ON_DECK_WARNING` (RPC and JS fallback); auto-publish success pushes `ON_DECK_WARNING` without `broadcastDraftsPublished`. `clearOnDeckMatch` broadcasts `on_deck_cleared` with the returned roster when non-empty — the RPC returns the full roster, including a pulled body left `playing` and any `left` player, not only players restored; `clearAllUnpublishedDrafts` broadcasts `on_deck_cleared` with the non-left ids it returned when non-empty.

UI “Publish & start on Court N” (`on-deck-panel.tsx`): `publishMatchAction` then `callNextMatch` — not a third server export.

---

## 5. Call Next and promotion

`callNextMatch(sessionId, courtId)`: auth, `isSessionOrganizer`, **`isSessionActive`**, court belongs to session. If rematch-defer flag on: `claimAvailableCourt` or fail “not available”.

1. `promoteOnDeckMatchInternal` — success → clear `holdsCourtClaim` immediately (so `finally` does not `releaseCourtClaim`; the court is now `in_use`), then `scheduleEngineForSession`.
2. Else if auto-MM off → fail.
3. Else `runEngineInternal(..., bypassGate=true)` (Call Next still requires the toggle ON). `bypassGate` skips the soft gate and pool-diversity cap, suppresses both held paths, forces slot 0 published regardless of draft mode, and skips the `estimatedWaiting` decrement.
4. `finally`: release claim if promotion never succeeded.

`promoteOnDeckMatchInternal`: pending + `is_published`; order `sort_order` asc (nulls last), `created_at` asc; skip unready holds; skip/clear rosters that contain `left`; RPC `start_match_on_court` (match `in_progress`, court `in_use`, queue → `playing`); `after` push `COURT_CALL`. The helper enforces court ownership but not auth/organizer/session-active; in-repo callers authenticate first — Call Next requires an organizer and a live session, while score completion also accepts a roster participant.

After score/cancel (`endMatchInternal` / `cancelMatchAction`, slice 6 owns the score RPC): requeue finished players → `recomputeHeldReadiness` → promote (`after_score` / `after_cancel`) → readiness again → if still no promote, court → `available` → `refillFreedCourtAfterPromotion` (defer + auto-publish: inline engine, claim, promote) or `scheduleEngineForSession`.

---

## 6. File map

```
rg -l 'addCourtAction|callNextMatch|promoteOnDeckMatchInternal|publishMatchAction' src tests
rg -l 'isHeldAwaitingReadiness|recomputeHeldReadiness|held_ready_at|pulled_player_ids' src tests
rg -l 'aCourtNeedsMatch|claimAvailableCourt|start_match_on_court' src tests
```

| Area | Files |
|---|---|
| Courts | `src/app/actions/courts.ts` |
| Drafts | `src/app/actions/match-drafts.ts` |
| Promote / Call Next | `src/app/actions/matchmaking.ts` |
| Held UI | `src/lib/cross-court/derive-held-state.ts` |
| Slots | `src/lib/matchmaking-slots.ts` |
| RPCs | `publish_match`, `publish_all_drafts`, `auto_publish_match`, `clear_on_deck_match_atomic`, `clear_all_unpublished_drafts`, `reorder_on_deck_matches`, `start_match_on_court` |

**Tests:** core files `tests/unit/courts-actions.test.ts`, `publish-held-guard.test.ts`, `derive-held-state.test.ts`, `unlock-held-readiness.test.ts`; `tests/integration/court-management.test.ts`, `publish-match.test.ts`, `cross-court-realdb.test.ts`, `clear-unpublished-held.test.ts`. Promotion / Call Next / claim / rematch-defer coverage also lives in `tests/unit/matchmaking-engine.test.ts`, `rematch-defer.test.ts`, `publish-engine-trigger.test.ts`, `clear-unpublished-action.test.ts`, `published-event.test.ts`, `late-seat-exception-isolation.test.ts`; `tests/integration/rematch-defer-realdb.test.ts`, `escape-holds-realdb.test.ts`, `concurrency.test.ts`.

---

## 7. Invariants

1. Never write `is_held`. Write `pulled_player_ids` / `held_ready_at`.
2. Unready holds cannot publish through the guarded paths: `publish_match` returns `HELD_NOT_READY` on a null stamp; `publish_all_drafts` excludes them; promotion skips them in JS until `held_ready_at` is due. `auto_publish_match` relies on its caller stamping first. Due is enforced at promotion, not by `publish_match`.
3. Bulk unpublished-clear skips held.
4. Promotion only considers **published** pending. `hasDraftsBlocking` counts unpublished pending that are **not** `isHeldAwaitingReadiness` — unready holds do not block Call Next.
5. Call Next requires a live session (`isSessionActive`).
6. The process that claims a court for Call Next releases it in `finally` if promote failed.
7. Engine compose is not this slice — changing pairing rules belongs in `MATCHMAKING_ENGINE.md` / `matchmaking-core.ts`.

---

## 8. Shared seams

| Symbol | This slice | Other slices |
|---|---|---|
| `addCourtAction` | Definition | Slice 2 create does not add courts |
| `clearAllUnpublishedDrafts` | Definition | Slice 2 cap / auto-publish ON |
| `callNextMatch` / `promoteOnDeckMatchInternal` | Definition | Slice 6 end/cancel refill |
| `is_held` / `held_ready_at` | Lifecycle | Engine may *create* holds (slice 4) |
| Queue `drafted` / `on_deck` / `playing` | Written on publish/promote/clear | Slice 3 owns join/leave/pause |
