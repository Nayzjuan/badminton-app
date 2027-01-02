# First flag-on production session review — 2027-01-02

Read-only review of the first non-hidden production session after
`MATCHMAKING_REMATCH_DEFER` was set to `on` in Vercel Production (2026-12-23).
No production data was written and no code was changed.

| | |
|---|---|
| Supabase project | `usxftpexoimletqmrggb` |
| Session | `1/12 Saturday Session` — CHILLAX |
| Session id | `1f7d7065-6f28-4a23-915b-0b342d5ff984` |
| Created → closed (Asia/Manila) | 2027-01-02 10:27 → 19:07 |
| Play window (Asia/Manila) | 12:04:22 → 16:02:11 (237.8 min); then idle until close |
| Snapshot taken | 2027-01-02 ~21:45 Asia/Manila (=13:45 UTC) |
| Review written | 2027-01-03 |
| Related reading | [docs/MATCHMAKING_ENGINE.md](../MATCHMAKING_ENGINE.md); [docs/qa/2027-01-02-auth-and-engine-simulations.md](2027-01-02-auth-and-engine-simulations.md) |

This is **one session, one night**. The review plan in the simulation report asks for
engine-vs-manual comparison over at least 4 Thursdays — this report is input, not
that verdict.

---

## 1. Bottom line

- **`MATCHMAKING_REMATCH_DEFER` is ON in production**, and every flag-on branch ran
  in this live session: **28 `rematch_deferred`**, **11 `escape_hold`**,
  **7 `late_seat`** (`draft_mode`), **1 `least_rematch_refresh`**,
  **2 `rematch_fallback_committed`**, inside **94 `engine_run`** rows.
- **`MATCHMAKING_DRAFT_TOTAL_CAP` is OFF.** It would have bound in 49/94 engine
  runs — off is a real choice, not a no-op — but no live causal evidence exists
  because it was off.
- The night was run in **draft mode** (`auto_publish=false`,
  `max_auto_drafts_override=2`): the organizer created **30 manual matches**
  (48% of completed games), **cleared 29 of 59 engine drafts**, and did
  **19 roster swaps**. `created_method='auto'` is therefore *not* a clean readout
  of the engine's proposal — 11 of 30 completed engine-created matches had an
  organizer roster edit.
- **The engine's unedited output was completely rematch-free on this night**:
  **0/70** per-player back-to-back opponent repeats (and 0 immediate-rematch pairs)
  in the 19 unedited engine matches. Every observed repeat inside an engine-created
  match had an organizer `roster_swap`.
- Overall consecutive-opponent repeat rate: **27/196 = 13.8%** (manual 21.3%,
  auto 7.9%, held 6.5%). Pre-flag 4-court production baseline is 18.5%
  (manual 19.8%, auto 19.0%, held 10.7%). The method mix of back-to-back pairs was
  close to the baseline, so the auto/held improvement drives the drop while manual
  is essentially unchanged.
- **No stuck court.** Same-court gap (prev match end → next start): p50 0.0,
  p90 0.0, max **1.6 min**. Total court idle in the play window: **27.0 court-min**
  (2.8% of 4×237.8 court-min) — 6.08 min ramp-up first-serve offsets, 3.51 min
  between-match gaps, 17.42 min end-of-night tail.

---

## 2. Toggles actually ON in production

### 2.1 Runtime flags recorded by the deployed build

Every one of the 94 `engine_run` payloads (12:08:06–15:36:19 Asia/Manila) records
the flag set the build read — **all 94 identical**:

| Setting | Recorded value | Evidence |
|---|---|---|
| `MATCHMAKING_REMATCH_DEFER` | **ON** | `rematchDefer=true` 94/94; `rematch_deferred`, `escape_hold`, `late_seat` rows exist |
| `MATCHMAKING_NO_IMMEDIATE_REMATCH` | **ON** | `noImmediateRematch=true` 94/94 |
| `MATCHMAKING_LEAST_REMATCH_FALLBACK` | **ON** | `leastRematchFallback=true` 94/94; 1 `least_rematch_refresh` |
| `MATCHMAKING_DRAFT_TOTAL_CAP` | **OFF** | `draftTotalCap=false` 94/94 |
| `auto_publish` (session mode) | **draft/review** | `autoPublish=false` 94/94 |
| `bypassGate` (engine run source) | **false** 94/94 | no inline Call-Next engine run happened |
| `courtCount` / `dynamicCap` | **4** / **3** | 94/94; `dynamicCap` 3 because `waitingCount` never reached 25 |

**Not recorded in `engine_run` payloads:** `MATCHMAKING_FRESHNESS_REFRESH` and
`MATCHMAKING_SHARED_GAMES_PREFERENCE`. Their code default is ON when unset
(`kill switch` semantics), and nothing in the repo records them being turned off,
but this database cannot prove their deployed value.

Source for the ON setting: `MEMORY_HISTORY.md` and the simulation report record
`MATCHMAKING_REMATCH_DEFER=on` set in Vercel Production and redeployed on
2026-12-23 (code default still off).

### 2.2 Session-level settings

| Field | Now | Note |
|---|---|---|
| `is_auto_matchmaking_on` | **false** | **No toggle audit exists.** `engine_run` rows exist only 12:08:06–15:36:19; no `engine_run` after that although matches continued to 16:02 and `late_seat` still logged. Organizer-created matches exist at 15:41:00 and 15:41:39. **Inference:** auto-matchmaking was ON 12:08–15:36 and OFF by ~15:40. |
| `auto_publish` | **false** | Draft/review mode all night. |
| `max_auto_drafts_override` | **2** | Every run had `dynamicCap=3`; the override 2 was the effective unpublished-draft ceiling. |
| `court_time_limit_minutes` | null | — |
| `is_hidden` / `is_active` | false / false | Ends 19:07:12; queue rows marked `left`. |
| `scoring` | single | — |

Only one session has any `engine_events` rows: all **143** rows in the table belong
to this session.

---

## 3. Session facts

| Fact | Value |
|---|---|
| Players | 37 queue entries; **36 played**; 1 never played (joined 12:23, left 12:26) |
| Matches | **60 total: 58 completed, 2 cancelled** (both manual, started then cancelled ~15:09) |
| Published | 60/60 `is_published=true`; 30 `published` events, all by organizers (Miggy 26, Bea T 2, Stelle 2) |
| By origin — created | engine **59 drafts** (43 auto + 16 held); organizer **30 manual** |
| By origin — completed | **manual 28 · auto 22 · held 8** |
| Cleared engine drafts | **29 of 59** (`on_deck_cleared` 20 + `batch_clear_unpublished` 9) |
| Courts | 4 (Court 12, 11, 9, 10); match counts 15 / 14 / 17 / 14 |
| Match length (completed) | min 11.5 · mean 15.9 · p50 15.8 · p90 18.5 · max 23.7 min |
| Skill mixing | 45 of 58 completed were `is_mixed_level` |
| Identity migration | 1 reconnect on the day at 16:16 Manila (`identity_migrations`), 73 `match_players` rows repointed. Old id remains in `queue_status_events` and event payloads; the reconnected human still counts once. No effect on match composition. |
| `match_players` / `match_events` rows | 240 / 317 |
| `queue_status_events` rows | 1,114 |
| `queue_entries` rows | 37 |

**`match_events` event × actor:** `created` engine 59, `created` organizer 30,
`scored` organizer 53, `scored` player 5, `started` system 53, `started` organizer 7,
`cancelled` organizer 31 (29 cleared + 2 real cancels), `published` organizer 30,
`roster_swap` organizer 19, `team_flip` organizer 19, `score_edit` organizer 7,
`ondeck_pull` organizer 4.

Reconciling the draft flow: 59 engine drafts created = 30 that survived (22 auto + 8 held,
all completed) + 29 cleared. Manual: 30 created = 28 completed + 2 cancelled.

---

## 4. What each flag-on path did

### 4.1 Rematch deferral (`rematch_deferred`, 28)

- **28 events collapse to 21 distinct fours** (7 groups fired twice).
- All 28 had `inProgressCount=4` (all courts busy).
- `holdSkipReason`: **14 `no_capacity` · 14 `no_clean_four`**. No
  `d4`, `no_body`, `held_still_rematch`, `missing_source` or `execute_failed`.
- `rematchPairs` on the deferred four: 1 pair ×12, 2 pairs ×5, 3 pairs ×11 (events).
- **Outcome: 0 of the 21 deferred fours was ever seated together later.** Every one
  was broken up. The next match involving any member started **+5.8 to +22.8 min**
  later (median **11.7 min**) and contained 1–3 of the four:
  3-of-4 ×6, 2-of-4 ×8, 1-of-4 ×7.
- Those next matches were **manual 11 · auto 8 · held 2** — the resolution relied
  heavily on the organizer's manual matches, not only the engine.

### 4.2 Escape holds (`escape_hold`, 11)

- **11 escape holds committed**, all with a real match row. 4 of those match rows were
  later **deleted by organizer Clear** (`match_events` retains the snapshot, so they
  look missing from `matches`).
- **7/11 played to completion; 4/11 were cleared before starting**
  (`on_deck_cleared`, all still unpublished held drafts).
- Final `held` count = **8** = 7 escape holds + **1 ordinary (non-escape) hold**.
  No held drafts remain pending.
- Held drafts were published p50 4.7 min after creation (p90 10.9), started p50
  13.4 min after creation (p90 15.7).

### 4.3 Late seating (`late_seat`, 7)

- **All 7: `reason=draft_mode`, `promoted=false`** — exactly the designated
  Task-3a draft-mode branch ("draft-mode sessions never auto-seat").
- 3 occurred mid-play; on those freed courts the next match started **+0.3 / +1.6 /
  +1.1 min** after the event. The other 4 were the final match completions — no later
  match existed.
- No court was stranded mid-session; 4 late-night `late_seat` rows are just the
  wind-down.

### 4.4 Least-rematch fallback & fallback commits

- **1 `least_rematch_refresh`** at 12:57:32: four reduced **fromPairs 6 → toPairs 3**
  (immediate-rematch pairs). That four was then deferred again
  (`no_clean_four`, 3 pairs) and never served intact.
- **2 `rematch_fallback_committed`**:
  - 15:23:51 match `e2e2550c…` — later cleared (no longer in `matches`).
  - 15:28:44 match `7709effc…` — survived and completed as **auto**.
  - Both `leastRematchRefresh=false`.
- So **one rematch fallback actually reached the court** that night.

### 4.5 Total pending cap — confirmed OFF, not inert

- `draftTotalCap=false` in all 94 runs.
- If ON, the formula would have bound in **49 of 94 runs**
  (`totalPending >= dynamicCap=3` while `slotsAvailable > 0`); 52/94 runs had
  `totalPending >= 3`.
- No live effect can be measured since it was off; the simulation report's paired
  result found no reliable benefit and recommends keeping it OFF.

---

## 5. Quality metrics

### 5.1 Definition (same as `scripts/replay/metrics.ts`)

Completed matches with `started_at`, ordered by start. For each player, every pair of
their consecutive games is one back-to-back pair. A **consecutive-opponent repeat** is
a back-to-back pair where the current game has at least one opponent from the previous
game. The headline rate is repeats / all back-to-back pairs. Method attribution uses
the **current match's `created_method`**. Immediate-rematch pairs use the harness
definition: each of the six pairs in a four is a rematch when either member shared the
other's previous match (partner or opponent, either side).

### 5.2 Overall (58 completed matches, 196 pairs)

| Metric | Value |
|---|---|
| **Consecutive-opponent repeats** | **27 / 196 = 13.8%** |
| Consecutive-partner repeats | 0 / 196 = 0% |
| Near-identical (≥2 same co-players back-to-back) | 3 / 196 |
| Identical foursome back-to-back | 0 / 196 |
| Immediate-rematch pairs served | 29 pairs in 23 / 58 matches |
| Partnerships over cap (>2) | 0 (max = 2) |
| Opponent pairs over soft cap (>2) | 6 (max opponent repeats = 3) |
| Pairs over shared cap (>2) | 20 (max shared = 4) |
| Games per player | mean 6.27, max 8, min 0; distribution 0×1, 3×1, 4×1, 5×2, 6×12, 7×17, 8×3 |

### 5.3 By current-match method — and by organizer roster edit

| Group | Back-to-back pairs | Consecutive-opponent repeats | Rate |
|---|---|---|---|
| auto (all completed) | 76 | 6 | 7.9% |
| held (all completed) | 31 | 2 | 6.5% |
| manual (all completed) | 89 | 19 | 21.3% |
| **engine-created, unedited** (auto + held) | **70** | **0** | **0.0%** |
| engine-created with a `roster_swap` | 37 | 8 | 21.6% |
| auto, unedited | 47 | 0 | 0.0% |
| held, unedited | 23 | 0 | 0.0% |
| auto, edited | 29 | 6 | 20.7% |
| held, edited | 8 | 2 | 25.0% |

- **Immediate-rematch pairs:** auto 7 pairs in 7 matches, held 1 in 1, manual 21 in 15.
  **Every one of the 8 engine-match rematch pairs was in a match with at least one
  organizer `roster_swap`.** The 19 unedited engine matches (13 auto + 6 held) had
  zero rematch pairs.
- Organizer roster edits: **19 `roster_swap` events across 14 distinct matches**
  (auto 13 events / 9 matches; held 2 / 2; cleared drafts 4 / 3). Of the 11 edited
  completed engine matches, 3 had a roster swap **after** the match started
  (2 auto, 1 held); the remaining 12 swaps were pre-start.
  `team_flip` (19 events) does not change roster membership and was not counted as an
  edit for this split.

### 5.4 Against pre-flag production and the simulation

| Metric | Pre-flag 4-court production (Sep–Dec 2026) | 2027-01-02 flag-on (4c, 37p) | Flag-on draft simulation (4c/38p, 5 seeds) |
|---|---|---|---|
| Overall consecutive-opponent | 18.5% (304/1646) | **13.8%** (27/196) | ~2.6% (0.0–5.9%) |
| Manual | 19.8% (144/728) | 21.3% (19/89) | n/a (no manual in sim) |
| Auto | 19.0% (142/749) | 7.9% (6/76) | ~2.6% |
| Held | 10.7% (18/169) | 6.5% (2/31) | n/a |
| Pair mix manual / auto / held | 44.2% / 45.5% / 10.3% | 45.4% / 38.8% / 15.8% | — |

Reading:

- The **mix of back-to-back pairs by method is close** to the pre-flag 4-court
  baseline, so the overall drop is not explained by a lighter manual share.
- The drop concentrates in the **engine-created** games (auto 19.0%→7.9%,
  held 10.7%→6.5%) and, after separating organizer edits, the engine's own unedited
  output was **0.0%**.
- Manual is essentially unchanged (19.8%→21.3%) and drags the overall rate up.
- The real night's overall 13.8% is well above the simulation's ~2.6%; the simulation
  had no manual matches and no organizer roster swaps, and this was one night.
- **Single-night sample:** 58 completed matches / 196 pairs. Do not treat a 3–4 pp
  move as a proven effect; the agreed eval is ≥4 Thursdays.

---

## 6. Timing, idle and waits

| Measure | Value |
|---|---|
| Same-court gap, previous match end → next match start (56 gaps) | min 0.0 · p50 **0.0** · avg 0.1 · p90 **0.0** · max **1.6 min** |
| Play window | 12:04:22 → 16:02:11 = 237.8 min |
| Total court idle in window | **27.0 court-min** = 6.08 ramp-up first-serve offsets + 3.51 between-match gaps + 17.42 end-of-night tail, of 4×237.8 = 951.3 court-min (**2.8%**) |
| First-game wait, `queue_entries.created_at` → first match start (n=36) | min 4.2 · p50 **14.9** · p90 **22.3** · max **25.8 min** |
| Per-player gap, own previous end → next start (n=196) | min 0.6 · p50 **16.5** · p90 **30.0** · max **63.6 min** |
| Start-to-start cycle (per player) | avg 33.9 · p90 46.8 · max 81.95 min |
| Created → published, surviving auto drafts (n=22) | p50 0.6 · p90 2.1 · max 15.8 min |
| Created → published, held drafts (n=8) | p50 4.7 · p90 10.9 · max 10.9 min |
| Created → started, auto | p50 8.9 · p90 16.5 · max 17.8 min |
| Created → started, held | p50 13.4 · p90 15.7 · max 15.7 min |
| `late_seat` freed-court → next start (mid-play, 3 cases) | +0.3, +1.6, +1.1 min |
| `late_seat` end-of-night (4 cases) | no later match |

Notes:

- `queue_entries.joined_at` is **reset on requeue** (36 of 37 rows have
  `joined_at > created_at`), so first-game wait is measured from `created_at`.
- The agreed draft-mode envelope was freed-court seat delay no worse than the
  publish-delay baseline p50 0.6–1.1 / p90 1.9–3.2 min; observed mid-play cases sit
  inside it.
- **The visible engine window.** Last `engine_run` 15:36:19, last engine-created draft
  15:35:47, last engine `late_seat` 16:02:12. Matches continued to 16:02, including
  two manual matches created 15:41:00 and 15:41:39. Consistent with
  auto-matchmaking being switched off ~15:36–15:40; the final `late_seat` rows show
  the end-of-night branch was still logged after that.

### 6.1 Event counts (all 143 rows are this session)

| Kind | n |
|---|---|
| `engine_run` | 94 |
| `rematch_deferred` | 28 |
| `escape_hold` | 11 |
| `late_seat` | 7 |
| `rematch_fallback_committed` | 2 |
| `least_rematch_refresh` | 1 |

`engine_run` field distributions across 94 runs: `waitingCount` 3–20 (never ≥25);
`totalPending` 0×4, 1×22, 2×16, 3×38, 4×14; `slotsAvailable` 0×3, 1×14, 2×39, 3×38;
91/94 runs had slots > 0.

---

## 7. Organizer behaviour and draft-mode churn

- **30 manual matches created** (28 completed, 2 cancelled) — 48% of completed games.
- **29 of 59 engine drafts cleared** before play (20 `on_deck_cleared`, 9
  `batch_clear_unpublished`) — 49% of drafts.
- **19 `roster_swap` + 19 `team_flip` + 4 `ondeck_pull`** by organizers. Rosters were
  changed in 11 of the 30 completed engine matches (9 auto + 2 held), including 3
  swaps after the match started.
- 2 `ondeck_pull` pairs (4 events) exchanged players between an active and on-deck
  held match.
- Consequence: `created_method='auto'` in production aggregates the engine's proposal
  **plus** organizer rewrites. Any future engine-vs-manual comparison must either
  exclude matches with a `roster_swap` after creation or report the edited subset
  separately. The cleanest signal from tonight is the 19 unedited engine matches.

---

## 8. What this supports, and what it does not

### Supported by rows

- `MATCHMAKING_REMATCH_DEFER=on` in production; all Task 3/4 branches executed in a
  real session (deferral, escape hold, draft-mode late-seat, court claim path in use
  for Call Next) with only designed reason values.
- The engine's unedited output was rematch-free on every available pair measure that
  night (0/70 consecutive-opponent pairs, 0 immediate-rematch pairs in 19 matches).
- The deferral stopped deferred rematch fours from being served intact; the deferred
  players' next game came 5.8–22.8 min later, often in an organizer-chosen match.
- Escape holds worked mechanically (11 committed, 7 played) but the organizer cleared
  4 of 11 before they started; 36% of escape holds were discarded.
- Draft-mode `late_seat` did not leave mid-session courts idle on its own (0.3–1.6 min
  to next start in the 3 live cases) and never auto-seated.
- Total-cap OFF was not innocuous: it would have constrained 49/94 runs. Its benefit
  remains unmeasured live (simulation says keep OFF).

### Not supported / cannot say from this night

- Do not declare the flag "proven". One session, 58 matches, 196 pairs; the review
  plan is ≥4 Thursdays.
- Do not attribute the entire overall drop (18.5%→13.8%) to the flag: manual share is
  similar and manual repeat rate is unchanged, while engine drafts were heavily
  cleared/edited. The *engine-output* effect is clean in this data, the *night-level*
  effect is confounded by the organizer's heavy manual usage.
- `MATCHMAKING_FRESHNESS_REFRESH` and `MATCHMAKING_SHARED_GAMES_PREFERENCE` values are
  not observable in the DB (assumed ON by code default).
- `is_auto_matchmaking_on` has no toggle history; its ON/OFF window is inferred from
  the timing of engine runs, not recorded.
- Escape-hold value proposition: 4/11 cleared means the organizer rejected a third of
  them; whether that is healthy review or waste is a policy call, not settled here.
- This session was 4 courts / 37 players with `max_auto_drafts_override=2`; the 2-court
  draft-mode gap and other override values remain untested live.

---

## 9. Suggested next decision inputs (nothing changed)

1. Keep `MATCHMAKING_REMATCH_DEFER=on` for the planned multi-session trial; one night
   of data is not enough to stop or declare success.
2. Keep `MATCHMAKING_DRAFT_TOTAL_CAP` off; the paired simulation found no reliable
   benefit and this night cannot measure it.
3. For the next flag-on nights, report repeats on **three separate buckets**:
   unedited engine matches, organizer-edited engine matches, manual matches. Mixing
   them is what makes `auto` look worse than the engine's own output.
4. Track the organizer edit rate (`roster_swap` per engine match) and the draft-clear
   rate (29/59 = 49% tonight) as operating metrics; both affect how much the engine's
   output matters at all.
5. Continue collecting comparable sessions; freeze this night's numbers as one point,
   not as a model.

---

## Appendix A — Reproduction

Data pulled read-only via the production Supabase REST API with the local service
key, then computed locally; key figures re-checked with SQL `count(*)` on production.
The metric code used is the definition in `scripts/replay/metrics.ts`
(`computeMetrics`), applied to completed matches with `started_at`.

Snapshot caveat: the snapshot was taken at ~21:45 Asia/Manila on 2027-01-02. An
identity migration at 16:16 Manila had already moved the reconnected player's
`match_players` rows to the new id; `queue_status_events` and event payloads still
carry the old id. That produces 38 distinct ids across sources for 37 people; match
composition is unaffected. The current `queue_entries` rows have `joined_at` reset on
requeue; `created_at` is the session's original join time.

### A.1 Flags recorded per engine_run

```sql
SELECT payload->>'rematchDefer'         AS rematch_defer,
       payload->>'draftTotalCap'        AS draft_total_cap,
       payload->>'noImmediateRematch'   AS no_immediate_rematch,
       payload->>'leastRematchFallback' AS least_rematch_fallback,
       payload->>'autoPublish'          AS auto_publish,
       payload->>'bypassGate'           AS bypass_gate,
       payload->>'courtCount'           AS courts,
       payload->>'dynamicCap'           AS dynamic_cap,
       count(*)                         AS runs
FROM engine_events
WHERE session_id = '1f7d7065-6f28-4a23-915b-0b342d5ff984'
  AND kind = 'engine_run'
GROUP BY 1,2,3,4,5,6,7,8;
-- one row: true, false, true, true, false, false, 4, 3, 94
```

### A.2 Event kinds for the session

```sql
SELECT kind, count(*)
FROM engine_events
WHERE session_id = '1f7d7065-6f28-4a23-915b-0b342d5ff984'
GROUP BY kind ORDER BY count(*) DESC;
```

### A.3 Match origins and clearing

```sql
SELECT created_method, status, count(*)
FROM matches
WHERE session_id = '1f7d7065-6f28-4a23-915b-0b342d5ff984'
GROUP BY 1,2 ORDER BY 1,2;

SELECT actor_type, payload->>'method' AS method, count(*)
FROM match_events
WHERE session_id = '1f7d7065-6f28-4a23-915b-0b342d5ff984'
  AND event_type = 'created'
GROUP BY 1,2;

SELECT payload->>'reason' AS reason, count(*)
FROM match_events
WHERE session_id = '1f7d7065-6f28-4a23-915b-0b342d5ff984'
  AND event_type = 'cancelled'
GROUP BY 1;
-- on_deck_cleared 20, batch_clear_unpublished 9, NULL 2
```

### A.4 Deferral reasons

```sql
SELECT payload->>'holdSkipReason' AS skip_reason,
       count(*) AS events,
       count(DISTINCT payload->>'playerIds') AS distinct_fours
FROM engine_events
WHERE session_id = '1f7d7065-6f28-4a23-915b-0b342d5ff984'
  AND kind = 'rematch_deferred'
GROUP BY 1;
-- no_capacity 14, no_clean_four 14 (28 events, 21 distinct fours)
```

### A.5 Late-seat reasons

```sql
SELECT payload->>'reason' AS reason,
       payload->>'promoted' AS promoted,
       count(*)
FROM engine_events
WHERE session_id = '1f7d7065-6f28-4a23-915b-0b342d5ff984'
  AND kind = 'late_seat'
GROUP BY 1,2;
-- draft_mode, false, 7
```

### A.6 Flags snapshot via Python (non-SQL)

The local analysis scripts fetched, by session id:
`sessions`, `courts`, `matches`, `match_players`, `match_events`, `engine_events`,
`queue_entries`, `queue_status_events` (paginated; 1,114 rows), and the profiles for
the queue players. The metrics, per-method splits, edited/unedited split, court-gap
and idle breakdowns, wait calculations, and deferred-four outcomes were computed
from that snapshot.
