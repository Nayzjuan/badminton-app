# Auth journeys & 38-player matchmaking simulations — 2027-01-02

Local QA run (Asia/Manila). No app code changed by this pass.

## Environment & method

- App: local Next dev (`localhost:3100`) + local Supabase (`127.0.0.1:54321`, all 159 migrations).
- Engine runs used a temporary Vitest integration harness that called the real server actions against the local database: `runEngineForSession`, `callNextMatch`, `publishAllDraftMatchesAction`, `clearAllUnpublishedDrafts`, `createManualMatchAction`, `endMatchAction`, `toggleAutoMatchmaking`, `toggleAutoPublish`. Scheduled matches were ended with `endMatchAction` (which auto-promotes the next on-deck match and requeues players), and a timestamp warp advanced the session clock 0→240 min. Every run: 38 players, 4 courts, 240 minutes. All 13 scenarios finished with **0 action errors**.
- Skill was assigned by a seeded shuffle independent of arrival order. Arrivals, game durations and manual picks are seeded per scenario; the DB clock still contributes small real-time jitter, so repeat runs vary a few points at threshold decisions (observed: A1 consecutive-opponent 1.2–3.5%, A3 17–30%).
- OAuth: a temporary local pass-through proxy in front of local Supabase intercepted only `/auth/v1/authorize`, `/auth/v1/user/identities/authorize` and `/auth/v1/token?grant_type=pkce`. The app's real `/auth/callback`, `/auth/continue-google`, `linkWithGoogle`, `signInWithGoogle`, `ensureOAuthProfile`, `mergeGuestPlayIntoKeeper` and UI ran unchanged. The external Google consent screen itself was simulated (no real Google account used). Production OAuth **start** (real Google authorize URL + production `redirect_to`) was verified separately read-only.

---

## Part 1 — Auth journeys (14/14 checks passed)

| Flow | Result |
|---|---|
| F1 first-time player via QR join (`/c/<slug>/join/<session>`) | Registered → profile + club membership + waiting queue entry → 2026 Year Wrapped gate (zero-game member) → **Enter session** → play page. PASS |
| F2 returning player PIN reconnect via QR join | New anonymous id, profile migrated, membership kept, queued → Wrapped gate → **Enter session** → play page. PASS |
| F3 fresh Google sign-in from QR join | Stub profile → `/rename` confirm (prefilled name) → membership added → JoinFinalizer queued → Wrapped gate → **Enter session** → play page; PIN set. PASS |
| F4 returning Google sign-in from `/` | `/auth/callback` → `/start` → 2026 Wrapped with real stats → **Back to play** → `/play`. PASS |
| F5 anonymous player links Google | `linkWithGoogle` → identity linked to the **same user id**, link CTA disappears, queue unchanged; PIN reconnect is then refused with “uses Google sign-in” and does not migrate. PASS |
| F6 link to an already-linked Google account | `identity_already_exists` → `/auth/continue-google` → keeper signs in → guest play merged: guest auth user/profile gone, keeper session active, guest queue entry + completed 2026 match moved to keeper. PASS |
| F7 OAuth error / handoff routes | Provider error preserves `next`; unsafe `next` dropped; `/auth/continue-google` without merge cookie → `/play?error=already_linked`; unauthenticated `/start` → `/?next=%2Fplay`. PASS |
| F8 direct first-time registration | `Create Player Profile` → `/welcome`, profile created, no club/queue. PASS |

Caveat: the consent step is simulated; the real Google UI/account round-trip needs a Google test account.

---

## Part 2 — 38-player / 4-court / 4-hour matchmaking runs

### Executed scenarios (final run; 4 courts, 240 min, 38 players, 0 action errors)

| Scenario | Regime | Matches (manual) | Games min/avg/max (σ) | Wait p50/p90/max (min) | Consec-opponent | Rematch matches/pairs | Idle min | 1st-game max wait |
|---|---|---|---|---|---|---|---|---|
| A1 | Full auto · balanced · all at start | 52 (0) | 4/5.47/6 (0.55) | 21.3/37.9/47.2 | 1.2% | 2/3 | 0 | 36.3 |
| A2 | Full auto · skewed low · staggered | 50 (0) | 4/5.26/6 (0.75) | 21.5/37.2/48.6 | 11.1% | 14/25 | 0 | 19.4 |
| A3 | Full auto · wide skills · wave · longer games | 45 (0) | 3/4.74/7 (1.12) | 20.1/40.7/47.4 | 29.6% | 16/58 | 0 | 31.2 |
| A4 | Full auto · mixed wide · late arrivals | 49 (0) | 2/5.16/8 (1.48) | 17.3/30.8/50.6 | 19.0% | 22/43 | 44 | 19.3 |
| D1 | Draft mode (auto ON, auto-publish OFF) · balanced · staggered | 52 (0) | 4/5.47/7 (0.91) | 19.8/36.2/40.9 | 37.6% | 37/82 | 0 | 32.4 |
| D2 | Draft → manual longest-wait → draft · wide · staggered | 53 (8) | 4/5.58/7 (0.82) | 21.8/31.9/45.9 | 25.3% | 35/73 | 0 | 29.4 |
| M1 | Auto → manual longest-wait (70–140) → auto · balanced · staggered | 53 (14) | 4/5.58/7 (0.78) | 20.4/34.3/43.0 | 20.7% | 19/33 | 0 | 27.4 |
| M2 | Auto → manual skill-cluster (45–90) → auto (90–150) → manual (150–195) → auto · skewed · wave | 52 (11) | 3/5.47/7 (1.12) | 19.2/33.5/44.0 | 25.9% | 25/61 | 0 | 29.3 |
| M3 | Full auto + 5 manual overrides (longest-wait / skill-cluster) | 52 (4) | 4/5.47/6 (0.64) | 20.4/36.0/41.4 | 7.6% | 11/16 | 0 | 26.6 |
| M4 | Auto → manual random (60–150) → auto · top-heavy · trickle arrivals | 47 (18) | 2/4.95/8 (1.72) | 14.9/39.1/61.3 | 13.3% | 23/31 | 102 | 57.4 |
| R1 | Full auto + `MATCHMAKING_REMATCH_DEFER=on` | 52 (0) | 4/5.47/6 (0.60) | 20.4/37.3/42.4 | 7.1% | 9/17 | 0 | 33.3 |
| X1 | Control: full auto, seed 201 (matches D1's seed/pattern) | 52 (0) | 4/5.47/7 (0.72) | 19.6/36.6/41.4 | 12.9% | 14/26 | 0 | 21.0 |
| X2 | Control: draft mode, seed 101 (matches A1's seed/pattern) | 52 (0) | 5/5.47/6 (0.50) | 21.7/36.4/41.4 | 25.9% | 38/76 | 0 | 36.3 |

`Consec-opponent` = share of a player's back-to-back games that shared at least one opponent (the repo's `scripts/replay/metrics.ts` headline). `Idle min` = total court-minutes idle out of 960.

### Findings

1. **Draft mode (auto-publish OFF) materially worsens variety when the organizer publishes promptly.** Matched controls: X2 draft (seed 101) **25.9%** consecutive-opponent vs A1 full auto **1.2%**; D1 draft (seed 201) **37.6%** vs X1 full auto **12.9%**. Mechanism visible in DB samples: draft cap counts only *unpublished* pending matches, so "Publish All" frees the cap and the engine immediately drafts another batch. Max drafted players reached **24** (X2) / 12 (D1) vs 0–3 in auto-publish; average waiting pool fell to **2.9–4.7** vs **7.5–10.1**; `rematch_fallback_committed` fired **39–46** times in 52 matches vs 23 for A1. A smaller waiting pool means the engine rarely finds a clean four, yields rematch fallbacks, and the same clusters cycle.
2. **Manual windows can dominate the night's repeat rate depending on pick rule.** Longest-wait manual matches: M1 manual-created 14 matches averaged **77.8%** consecutive-opponent (manual window 73.3% of matches); M3's 4 manual overrides were 75%. Skill-cluster manual matches (M2, 11) had 0% within their own subset, but the overall session still rose to 25.9% (engine-created matches after switching were 19% vs 11.1% for pure-auto A2). Random manual (M4) had 11.4% manual vs 16.7% engine, and overall 13.3% — but random pick widened games to 2–8 (σ 1.72), raised first-game max wait to 57.4 min and left some players waiting 61 min. Manual picks bypass all engine caps/history.
3. **Wide skill spread is costly for variety.** A3 (wide, wave) had 29.6% consecutive-opponent, 16 rematch matches / 58 pairs, 56 rematch fallbacks (vs 23 for balanced A1) and 3–7 games (σ 1.12). Still no one sat out.
4. **Cheap fairness wins:** all 38 players got ≥2 games in every scenario (0 sat out; first-game waits ≤57 min worst case). Games spread in pure auto was tight: A1 4–6 (σ 0.55), A2 4–6 (σ 0.75); late arrivals naturally get fewer (A4 early 6.29 vs later 4.24; per-hour-present 1.38–1.61). Team skill gap averaged 0.37–0.60 on a 1–6 scale; mixed-level matches 2–22 depending on skill spread. Partnership hard cap held everywhere (max 2, 0 over-cap pairs). Soft opponent cap was exceeded in stressed runs (A3 maxOpp 5 / 4 pairs over cap; D1 10 pairs over cap).
5. **The rematch-defer flag helps.** R1 (flag ON) recorded 17 `rematch_deferred`, 5 `escape_hold`, 6 `late_seat`, 4 `least_rematch_refresh`, 29 rematch fallbacks and 7.1% consecutive-opponent with 52 matches and 0 idle minutes — better variety than the same-seed-style full-auto controls. Worth considering as the production default (it is currently opt-in/explicit `on`).
6. **Arrival patterns:** staggered/wave/late sessions had no idle in A1–A3/A4 except A4 44 min (late arrivals create fewer eligible players early); M4 (trickle arrivals + random manual) had 102 idle court-minutes. This is mostly an arrival-mix effect, not an engine stall: idle occurred while fewer than 4 eligible players were present or manual mode had no matching policy.
7. **No integrity errors:** every match had 4 distinct players, no double-booked court/player, no failed action in any of the 13 runs.

### Practical recommendations

- **Fix the draft-mode cap/trigger asymmetry** (product/engine decision): count published on-deck matches against the draft cap as well (or cap total pending), and/or don't auto-trigger a new drafting burst on Publish All. This is the single largest fairness improvement found.
- **Make manual selection fairness-aware:** warn when a manual match repeats an immediate opponent / exceeds shared-game caps, or default manual suggestions to the existing “Suggest a fresher four” (already implemented for one case), instead of pure longest-wait. Longest-wait manual blocks were the worst repeat offenders.
- **Try `MATCHMAKING_REMATCH_DEFER=on`** in a controlled production rollout; it reduced repeats without reducing match count or increasing idle.
- **Watch wide-skill nights** (or combine wide skill mix with the rematch-defer flag) – the ±2 skill window leaves few clean fours at the extremes, pushing rematch fallbacks.
- For future regression tests, add a slower integration simulation (not on every push) covering at least: full auto balanced, draft mode (with publish prompt), auto→manual longest-wait→auto, and wide-skill wave.

### PICT model (pairwise) — 36 cases

Fixed: Roster=38, Courts=4, SessionMinutes=240, Toggle auto ON when in auto regimes.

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

### Generated test-case matrix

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

**Expected outcomes for every case:** no action errors; every match exactly 4 distinct players and one court; no player double-booked; engine-created partnerships never exceed cap 2; no player has 0 games when the pool had ≥4 waiting from their arrival; record games σ, wait p50/p90/max, consecutive-opponent %, rematch pairs, idle court-minutes, first-game max wait. Full-auto controls are the baseline; flag any regime where consecutive-opponent >2× the matched full-auto control, σ >1.5, or first-game wait >45 min. Pauses/Dropouts rows were not executed in this pass (harness has no pause/leave injection).
