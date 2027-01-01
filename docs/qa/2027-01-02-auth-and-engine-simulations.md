# Auth journeys & matchmaking simulations — 2027-01-02 (corrected)

Local QA run (Asia/Manila). **Corrections after independent review** are applied below; this supersedes the first version of this report. No production data was written in this pass.

## Corrections to the first report

1. **`MATCHMAKING_REMATCH_DEFER` is already ON in production.** [MEMORY_HISTORY.md](../archive/MEMORY_HISTORY.md) records it set in Vercel Production and redeployed on 2026-12-23 (`MATCHMAKING_REMATCH_DEFER=on`, code default still off). The first report's "try enabling the flag" recommendation was wrong. In the original 13-scenario run every scenario except R1 ran with the flag **off**, so those runs did not match production.
2. **The first report's "the flag helps" claim was not supported.** R1 was a single, unpaired seed (flag on) at 7.1% consecutive-opponent repeats. A1 (flag off) was 1.2% and X1 (flag off) was 12.9%, so R1 sat between the two controls and proved nothing either way. A production-shaped rerun (below) is the evidence used now. The flag-off controls in that rerun used 3 seeds, and the 4-court auto-publish control used 2 seeds that were not the draft family's seeds.
3. **The "longest-wait manual picks are the worst" simulation did not model the real manual UI.** The harness called `createManualMatchAction` directly and never showed the organizer the repeat warnings or the "Suggest a fresher four" action. Production 4-court sessions (completed matches, read-only SQL) show **manual 19.8% vs auto 19.0%** consecutive-opponent (held 10.7%) — manual is not materially worse on real 4-court nights.
4. **The first report only tested 38 players / 4 courts.** That was the requested scope, not production shape: 15 of 25 real sessions are **2 courts / 15–19 players**, and 2-court nights repeat far more (34.9% vs 18.5% for 4-court).
5. **No session has run since the flag was enabled.** The last non-hidden production session was created 2026-12-19; the flag was enabled 2026-12-23. Therefore #3 (review the first flag-on night) cannot be done yet.

## Production context (read-only, checked 2027-01-01)

Non-hidden sessions since 2026-09-01: **25** (created 2026-09-03 → 2026-12-19).

| Fact | Value |
|---|---|
| Sessions with `auto_publish = false` (draft mode) | **24 of 25** |
| Completed matches: manual / auto / held | 493 / 316 / 60 → **56.7% manual** |
| Sessions by courts | **15 × 2 courts** (15–19 players, avg 17.7); 1 × 3 courts (30); 9 × 4 courts (28–37, avg 35) |
| Consecutive-opponent repeat rate, 2-court vs 4-court | **34.9%** (378/1084) vs **18.5%** (304/1646); 3-court 20.3% |
| 4-court manual vs auto (held separate) | **19.8%** (144/728) vs **19.0%** (142/749); held 10.7% |
| `max_auto_drafts_override` on 4-court nights | 2 sessions @ 1, 2 sessions @ 2, 5 default — **4 of 9 override nights** |
| Sessions created after the flag was enabled (Dec 23) | **0** |

The repeat metric is per player: share of their back-to-back games in a session that shared at least one opponent (`scripts/replay/metrics.ts` definition), computed from completed matches with `started_at`.

---

## Part 1 — Auth journeys (14/14 checks passed; unchanged)

Local app + local Supabase; real routes/actions. Google's external consent was simulated with a local pass-through proxy that intercepts only the provider authorize/link/token endpoints (production OAuth start was verified read-only separately — real Google consent UI reachable and `redirect_to` is the production callback).

| Flow | Result |
|---|---|
| F1 first-time QR join | Registered → profile + club membership + waiting queue → 2026 Year Wrapped gate (zero-game member) → Enter session → play page. PASS |
| F2 returning PIN reconnect via QR join | New id, profile migrated, membership kept, queued → Wrapped gate → Enter session → session. PASS |
| F3 fresh Google sign-in from QR join | Stub → `/rename` confirm (prefilled) → membership + queue → Wrapped → session; PIN set. PASS |
| F4 returning Google sign-in from `/` | callback → `/start` → 2026 Wrapped (real stats) → Back to play → `/play`. PASS |
| F5 anonymous links Google | same user id, Google identity linked, link CTA gone, queue unchanged; PIN reconnect then refused (no migration). PASS |
| F6 link collides with existing Google account | `identity_already_exists` → `/auth/continue-google` → keeper signs in → guest queue entry + completed match moved to keeper; guest profile/auth deleted. PASS |
| F7 error/handoff routes | provider error preserves `next`; unsafe `next` dropped; continue-google without merge cookie → `/play?error=already_linked`; unauth `/start` → `/?next=%2Fplay`. PASS |
| F8 direct registration | `/welcome`, profile created, no club. PASS |

Remaining auth gap: a manual test with a **real** Google account (consent round-trip). The simulated provider runs all app callback/link/merge code unchanged.

---

## Part 2 — Production-shaped matchmaking rerun (the #2 ask)

Harness saved in the repo: [simulations/matchmaking/draft-cap-fairness.test.ts](../../simulations/matchmaking/draft-cap-fairness.test.ts), run with `npm run test:simulation` (opt-in; **not** in unit/integration CI). It drives the real server actions against local Supabase for a timestamp-warped 240-minute session, 38 max profiles, 4/2 courts, real `runEngineForSession` / `callNextMatch` / `publishAllDraftMatchesAction` / `endMatchAction` / auto toggles.

Production-shaped settings:
- `MATCHMAKING_REMATCH_DEFER=on` (production since Dec 23), paired control configs with it off.
- Draft mode (`auto_publish=false`) for the production families — production is 24/25 draft mode.
- **Organizer publish / Call-Next delay**: a free court waits a sampled 0.4–2.8 simulated minutes before the organizer publishes drafts / taps Call Next (first ~0.7–1 min p50; p90 ~2–2.8 min — close to the owner's draft-mode baseline of 0.6–1.1 / 1.9–3.2 min).
- Realistic pools: **2 courts / 18 players**, **4 courts / 35 players**, **4 courts / 38 players**; staggered arrivals (half at start, rest over 35–60 min); game durations 12–20 min; skills shuffled independent of arrival.
- **5 seeds** for each main draft family (3 for flag-off controls, 2 for auto-publish control); every run finished with 0 action errors. Some run-to-run variance remains because thresholds read the real DB clock.

### Aggregate results (matched seeds; mean over seeds)

| Config | Flag | Total cap | Matches | Games avg (min–max) | σ | Wait p50/p90 (min) | Idle court-min (mean / median) | Consec-opponent (mean, range) |
|---|---|---|---|---|---|---|---|---|
| draft · 2c · 18p | **on** | off | 29.2 | 6.49 (5–8) | 0.66 | 18.6 / 34.0 | 31 / 31 (of 480) | **9.9%** (6.1–14.3) |
| draft · 2c · 18p | **on** | **on** | 28.8 | 6.40 (5–8) | 0.66 | 18.3 / 34.1 | 30 / 30 | 10.2% (5.1–17.8) |
| draft · 2c · 18p | off | off | 29.3 | 6.52 (5–8) | 0.59 | 17.8 / 30.8 | 26 / 25 | **34.3%** (28.6–42.9) |
| draft · 2c · 18p | off | on | 28.3 | 6.30 (5–8) | 0.73 | 18.3 / 32.0 | 39 / 27 | 35.8% (28.6–40.0) |
| draft · 4c · 35p | **on** | off | 57.0* | 6.51 (4–8)* | 0.71 | 18.5 / 31.7 | 79 / 51* (ex-outlier mean 48.5) | **2.1%** (1.0–3.8) |
| draft · 4c · 35p | **on** | **on** | 58.4 | 6.67 (5–8) | 0.61 | 17.1 / 30.2 | 48 / 48 | 2.6% (1.0–5.9) |
| draft · 4c · 38p | **on** | off | 59.8 | 6.29 (4–8) | 0.72 | 19.1 / 31.6 | 43 / 47 | **2.6%** (0.0–5.9) |
| draft · 4c · 38p | **on** | **on** | 58.8 | 6.19 (4–7) | 0.72 | 18.8 / 33.1 | 48 / 48 | 3.4% (0.0–5.8) |
| draft · 4c · 38p | off | off | 59.3 | 6.25 (5–8) | 0.82 | 19.5 / 30.8 | 44 / 45 | **10.0%** (7.1–11.9); an earlier saved pass of the same 3 seeds was 6.4% |
| draft · 4c · 38p | off | on | 57.7 | 6.07 (4–7) | 0.68 | 18.8 / 34.2 | 47 / 47 | 5.5% (2.1–8.2) |
| auto-publish · 4c · 38p | on | — | 60.0 | 6.32 (4–8) | 0.72 | 17.7 / 31.8 | **7 / 4** | **1.5%** (0.0–3.0) |
| auto-publish · 2c · 18p (control, 3 seeds) | on | — | 30.7 | 6.82 (5–8) | 0.81 | 16.8 / 32.6 | **8 / 9** | **0.0%** (0.0–0.0) |

\* The 4c/35 flag-on/cap-off family includes one run (seed 1205) where one court started no match after minute 71 and only 47 matches ran (idle 202 m). The other three courts kept playing, and the four players from that court's last match played again later, so the match itself had ended. The harness recorded 0 action errors: Call Next's "court is not available" reply was treated as a normal empty result. Later reruns of the same seed were normal (about 57–59 matches, 44–54 idle minutes). The row keeps the all-seed values, including this run. The stall is consistent with a court left `in_use` after its match ended, which is the release bug fixed after this report; that cause was not proven from the saved log. The harness now fails a run on that Call Next reply and on a court idle for 30 minutes while another court starts.

### What the rerun shows

1. **The original 26–38% draft-mode repeat figure was mostly flag-off + instant publishing — but draft mode still costs fairness versus auto-publish on 2-court nights.** With the production flag **on** and realistic organizer delay:
   - 2-court/18p draft nights: **9.9%** repeats (5 seeds; flag off: **34.3%** — matching the production historical 34.9%). Same-seed (1101–1103) draft vs **auto-publish 2c/18p control: 10.9% vs 0.0%** (29.0 vs 30.7 matches; 29 vs 8 idle court-min). So draft mode still produces back-to-back opponent repeats on 2-court nights even though the flag cut the historical rate a long way.
   - 4-court/38p draft nights: **2.6%** repeats (flag off: **10.0%**).
   - 4-court/35p draft nights: **2.1%** repeats.
   - Auto-publish controls: 4-court 1.5% with 7 idle court-min; 2-court 0.0% with 8 idle court-min. The draft-mode cost is **idle courts** (publish/seat delay) plus a repeat gap, largest on 2-court nights.
2. **The flag-on effect is now shown in a paired design, not in isolation.** Same seeds/arrivals/durations, production-shaped draft mode: flag on vs off — 9.9% vs 34.3% (2c/18p, 5 vs 3 seeds), 2.6% vs 10.0% (4c/38p, 5 vs 3 seeds). Idle and match counts were similar (flag-on idle 31 vs 26 m on 2c; 43 vs 44 m on 4c; matches 29.2 vs 29.3 and 59.8 vs 59.3). This is evidence the production flag-on setting is working as intended; it is still a simulation, so the first real flag-on night remains the confirmation (#3).
3. **Draft mode costs court idle time, and on 2-court nights it still repeats more than auto-publish.** With organizer response modelled (0.4–2.8 min), draft-mode sessions averaged 30–48 court-idle minutes (fill p50 0–0.8, p90 ~2.4–2.5 min) vs about 7 idle minutes for auto-publish. The idle gap matches the owner's draft-mode trade-off (organizer tap latency). The 2-court repeat gap (about 10% draft vs about 0–6% auto-publish across reruns) is a separate result. Neither result calls for loosening the skill window.

## Part 3 — #4 total pending cap experiment: NOT ENABLED

Implemented behind `MATCHMAKING_DRAFT_TOTAL_CAP` (explicit `on` only, default **OFF**, code in `src/lib/matchmaking-slots.ts` `planSlots` + `runEngineInternal`):
- Draft mode only. Keeps `max_auto_drafts_override` as the ceiling on **unpublished** drafts (so the 4 of 9 four-court nights with override 1–2 are not blocked after one on-deck match).
- Adds a separate budget on **total pending** matches (published on-deck + unpublished drafts + held, including unready holds) using the engine's own dynamic cap (3/5/6 by waiting-count thresholds 25/30).
- `slotsAvailable = min(max(0, effectiveCap − draftCount), max(0, dynamicCap − totalPending))`.
- Auto-publish mode unaffected (it already counts published-or-held). Flag off = previous behaviour exactly.
- Organizer notice mirrors it: the server reads the flag and passes it through `OrganizerDashboard` to `OnDeckPanel`, which shows the total-pending message when `totalPending >= dynamicCap` and the unpublished-draft cap is not binding. Tests `tests/unit/held-draft-ui.test.tsx` UI-DTC-1…5 pin the total-limited message, Publish All availability, unready-hold counting, and override independence.
- Tests: `tests/unit/draft-total-cap.test.ts` (DTC-1…9), `tests/integration/draft-total-cap.test.ts` (DTC-INT-1…4; includes the override-1/2 + published-on-deck case). The simulation harness asserts `actionErrors` is empty for every run.

**Paired result (same 5 seeds; cap off vs on, production flag on):**

| Family | Repeats mean: off → on | Idle median: off → on | Matches mean: off → on | Verdict |
|---|---|---|---|---|
| draft · 2c · 18p | 9.9% → 10.2% | 31 → 30 m | 29.2 → 28.8 | no reliable change |
| draft · 4c · 35p | 2.1% → 2.6% | 51 → 48 m | 57.0 → 58.4 (all five seeds) | no reliable change |
| draft · 4c · 38p | 2.6% → 3.4% | 47 → 48 m | 59.8 → 58.8 | no reliable change |

Per-seed differences (cap on − off) are mixed around zero (e.g. 4c/38 repeats +4.8, +4.1, +2.1, −1.1, −5.9 pp). A later 2-court rerun moved the other way (cap off 13.1%, cap on 9.8%), so the first table's small upward move is inside run-to-run noise. The 4c/35 match counts above include seed 1205; dropping that stalled run from the cap-off side only would make the cap look worse than it was. **Conclusion: limiting total pending matches showed no reliable benefit, so `MATCHMAKING_DRAFT_TOTAL_CAP` stays OFF.** The remaining 2-court draft-mode gap is still unexplained. One untested hypothesis is the draft publish / Call Next path (`bypassGate=true`). That is a separate experiment; do not enable the total cap as a proxy.

## Part 4 — #3 first real flag-on night: BLOCKED, not possible yet

No session has been created since the flag was enabled (last session 2026-12-19; flag enabled 2026-12-23). There is no real flag-on night to review. After the next real session, the plan's review is: compare engine vs manual games over at least the next **4 Thursdays**; check the agreed idle limits (auto-publish: 0 added court-idle; draft mode: freed-court seat delay no worse than the publish-delay baseline p50 0.6–1.1 / p90 1.9–3.2 min, longest wait +3 min max). The read-only SQL used for this report's production stats (2-court vs 4-court repeats, manual vs auto on 4-court nights, mode/override counts) is the basis for that review; rerun it on the first flag-on night and beyond. Do not draw conclusions from a single night (small sample).

## Part 5 — Original exploratory scenarios (kept for history, superseded)

The first pass ran 13 scenarios at 38 players / 4 courts with immediate publishing and the flag **off** except R1. Its findings were:

- Draft mode 26–38% repeats vs full auto 1–13% — superseded: the gap was driven by flag-off + instant publish; production-shaped flag-on rerun shows 2.1–9.9% in draft mode (and 1.5% in the auto-publish control).
- Manual longest-wait 75–78% repeats — a harness artifact (no UI repeat warning / fresher-four suggestion); production manual 19.8% vs auto 19.0% on 4-court nights.
- `MATCHMAKING_REMATCH_DEFER=on` "helps" — not shown by the unpaired R1; the new paired rerun (Part 2) is the evidence now.

The original PICT pairwise model (AutoRegime, ManualSelection, ManualWindow, SkillMix, Arrivals, MatchDuration, Disruption, RematchDefer; 36 cases) remains in git history of this report; the production-shaped families above are the executed, matched-seed matrix. Pause/dropout and manual windows were not executed in the new matrix; the harness supports adding them.

## Limits

- All simulations run against **local Supabase**, not production; no production writes.
- Google consent is simulated; a real-Google-account manual test remains.
- Production stats are completed matches only; the 2-court/4-court breakdown reflects Sep 3–Dec 19 2026 (pre-flag-on).
- The 202 m idle run (4c/35, seed 1205) is kept in the averages. Its cause was not proven; the harness that produced it hid the Call Next refusal.
- Draft total cap: 5 seeds per family. Same-seed reruns move by several points, so a 1-point mean change is not a result.
- Flag-off controls used 3 seeds. The 4-court auto-publish control used seeds 1401–1402, not the draft seeds.


---

## Part 6 — PICT test-case design (retained)

Pairwise model for mixed-regime fairness tests. Fixed constants: 38 players, 4 courts, 240 minutes (the production-shaped harness above adds 2c/18p and 4c/35p families).

```
# Matchmaking fairness — 38 players, 4 courts, 240 min (fixed)
AutoRegime: FullAuto, DraftMode, AutoManualAuto, MultiSwitch, AutoWithOverrides
ManualSelection: None, LongestWait, SkillCluster, Random
ManualWindow: None, Early, Mid, Late, Multiple, SpotOverrides
SkillMix: Balanced, SkewedLow, Wide, TopHeavy
Arrivals: AllStart, Staggered, Wave, Late, Trickle
MatchDuration: Short, Typical, Long
Disruption: None, Pauses, Dropouts
RematchDefer: Off, On

IF [AutoRegime] = "FullAuto" THEN [ManualSelection] = "None";
IF [AutoRegime] = "DraftMode" THEN [ManualSelection] = "None";
IF [AutoRegime] = "AutoManualAuto" THEN [ManualSelection] <> "None";
IF [AutoRegime] = "MultiSwitch" THEN [ManualSelection] <> "None";
IF [AutoRegime] = "AutoWithOverrides" THEN [ManualSelection] <> "None";
IF [ManualSelection] = "None" THEN [ManualWindow] = "None";
IF [ManualSelection] <> "None" THEN [ManualWindow] <> "None";
IF [ManualWindow] = "None" THEN [AutoRegime] IN {"FullAuto","DraftMode"};
IF [AutoRegime] IN {"FullAuto","DraftMode"} THEN [ManualWindow] = "None";
IF [AutoRegime] = "AutoManualAuto" THEN [ManualWindow] IN {"Early","Mid","Late"};
IF [AutoRegime] = "MultiSwitch" THEN [ManualWindow] = "Multiple";
IF [AutoRegime] = "AutoWithOverrides" THEN [ManualWindow] = "SpotOverrides";
IF [ManualWindow] IN {"Early","Mid","Late"} THEN [AutoRegime] = "AutoManualAuto";
IF [ManualWindow] = "Multiple" THEN [AutoRegime] = "MultiSwitch";
IF [ManualWindow] = "SpotOverrides" THEN [AutoRegime] = "AutoWithOverrides";
```

### Generated 36-case pairwise matrix

| # | AutoRegime | ManualSelection | ManualWindow | SkillMix | Arrivals | MatchDuration | Disruption | RematchDefer |
|---|---|---|---|---|---|---|---|---|
| 1 | AutoWithOverrides | SkillCluster | SpotOverrides | SkewedLow | AllStart | Typical | Dropouts | On |
| 2 | MultiSwitch | Random | Multiple | TopHeavy | Wave | Short | None | Off |
| 3 | DraftMode | None | None | Balanced | Trickle | Long | Pauses | Off |
| 4 | MultiSwitch | LongestWait | Multiple | Wide | Staggered | Typical | Pauses | On |
| 5 | MultiSwitch | SkillCluster | Multiple | TopHeavy | Trickle | Long | Dropouts | On |
| 6 | AutoManualAuto | SkillCluster | Mid | Wide | Staggered | Short | Dropouts | Off |
| 7 | AutoManualAuto | Random | Late | SkewedLow | Staggered | Long | None | On |
| 8 | MultiSwitch | LongestWait | Multiple | Balanced | AllStart | Typical | None | Off |
| 9 | AutoManualAuto | LongestWait | Early | SkewedLow | Trickle | Short | None | On |
| 10 | AutoWithOverrides | LongestWait | SpotOverrides | TopHeavy | Staggered | Short | Pauses | Off |
| 11 | AutoManualAuto | Random | Late | Balanced | Trickle | Typical | Dropouts | Off |
| 12 | AutoWithOverrides | Random | SpotOverrides | Wide | Wave | Long | None | On |
| 13 | AutoManualAuto | Random | Late | TopHeavy | AllStart | Short | Pauses | On |
| 14 | AutoManualAuto | SkillCluster | Mid | Balanced | AllStart | Long | None | On |
| 15 | FullAuto | None | None | Balanced | Staggered | Short | Dropouts | On |
| 16 | AutoManualAuto | SkillCluster | Early | SkewedLow | Wave | Typical | Pauses | Off |
| 17 | AutoManualAuto | LongestWait | Late | TopHeavy | Wave | Typical | Dropouts | On |
| 18 | AutoManualAuto | LongestWait | Mid | SkewedLow | Late | Typical | Pauses | Off |
| 19 | MultiSwitch | SkillCluster | Multiple | SkewedLow | Late | Long | None | On |
| 20 | AutoManualAuto | Random | Late | Wide | Late | Short | Dropouts | On |
| 21 | FullAuto | None | None | TopHeavy | Late | Long | None | Off |
| 22 | AutoManualAuto | LongestWait | Early | Wide | AllStart | Long | Dropouts | On |
| 23 | FullAuto | None | None | SkewedLow | AllStart | Typical | Pauses | Off |
| 24 | DraftMode | None | None | Wide | Wave | Short | Dropouts | On |
| 25 | FullAuto | None | None | Wide | Trickle | Long | Pauses | Off |
| 26 | DraftMode | None | None | TopHeavy | Staggered | Typical | None | Off |
| 27 | AutoWithOverrides | LongestWait | SpotOverrides | Balanced | Trickle | Typical | None | On |
| 28 | AutoManualAuto | Random | Mid | TopHeavy | Trickle | Long | None | Off |
| 29 | DraftMode | None | None | Balanced | Late | Short | Pauses | Off |
| 30 | AutoManualAuto | Random | Early | Balanced | Late | Short | Pauses | On |
| 31 | AutoManualAuto | Random | Mid | Balanced | Wave | Short | Dropouts | On |
| 32 | DraftMode | None | None | SkewedLow | AllStart | Typical | Pauses | On |
| 33 | AutoWithOverrides | LongestWait | SpotOverrides | Balanced | Late | Long | Pauses | On |
| 34 | AutoManualAuto | LongestWait | Early | TopHeavy | Staggered | Short | Pauses | On |
| 35 | FullAuto | None | None | SkewedLow | Wave | Typical | None | On |
| 36 | AutoManualAuto | SkillCluster | Late | SkewedLow | AllStart | Typical | Dropouts | On |

**Expected outcome for each PICT case:** no action errors; every match has 4 distinct players on one court; no player double-booked; engine-created partnerships never exceed cap 2; record consecutive-opponent rate, games min/avg/max/σ, wait p50/p90/max, court idle/fill-delay p50/p90, first-game max wait, transition engine_events counts. Compare every regime against its matched full-auto baseline; flag >2× baseline consecutive-opponent, σ >1.5, or first-game wait >45 min. The executed production-shaped matrix is in Part 2 (draft mode, 2c/18p & 4c/35p & 4c/38p, flag on/off paired, 5 seeds); pause/dropout, manual windows and short-duration values remain future runs.
