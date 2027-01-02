# Interactive Features Plan — Discovery Brief

- **Status:** proposal for analysis. No code, migration, or schema change exists for any item below.
- **Date:** 2027-01-02 (Asia/Manila)
- **Scope:** nine user-selected feature ideas for the Badminton Queue app, described as a brief that is ready to be reviewed, decided on, and then turned into an implementation plan.
- **Feature numbering:** the IDs below (`F-01`, `F-05`, `F-07`, `F-09`, `F-10`, `F-11`, `F-12`, `F-13`, `F-16`) keep the numbering of the original suggestion list so earlier conversation references still match.

## How to use this document

1. Read **§1 Feature index** and **§2 Guardrails** first.
2. Work through **§3 Feature briefs** and resolve the **Open decisions** in each. Those are the questions that must be answered before an implementation plan can be cut into tasks.
3. Use **§4 Sequencing**, **§5 New schema objects at a glance**, and **§6 Open decisions register** to build the implementation plan and its phases.
4. Anything not listed in §1 is **out of scope** (§7). The earlier list also contained features the user removed; do not re-import them.

Anchors used throughout: `src/types/database.ts` (schema source of truth), `APP_MANIFEST.md` §3.7 (Wrapped), §3.8d/§3.9 (leaderboard read scoping), §3.11 (H2H), §3.13 (pings), §3.16 (history), §4 (UI rules), `docs/slices/RESULTS.md`, `docs/slices/SURFACES.md`, `CLAUDE.md`.

---

## 1. Feature index

| ID | Feature | Primary surface | Schema change? | Rough size | Notes |
|----|---------|-----------------|----------------|------------|-------|
| **F-01** | Player-facing Matchup Card (in `MatchAlert`) | Player dashboard / match alert | None for MVP; optional read RPC for v1.1 | S–M | Reuses `get_h2h_record` |
| **F-05** | Wait-time Pick 'Em (match winner predictions) | Player waits, Leaderboard | New `match_predictions` table, RPC(s), settlement trigger | M–L | Largest new interaction loop |
| **F-07** | Smarter queue ETA + "I'm ready" ack | My Status, organizer on-deck panel | One column on `queue_entries` | S–M | Read helper + one action |
| **F-09** | Compare with a friend Wrapped + Club superlatives | Session Wrapped | None (reads `session_wrapped_stats`); optional H2H read RPC | M | Snapshot-based, stable |
| **F-10** | Session Wrapped gets the Year Wrapped treatment | Session Wrapped | None | M | Ports existing `year-wrapped-*` patterns |
| **F-11** | Momentum & relationship leaderboard lenses | Leaderboard (all variants) | Read RPCs for relationship lenses; Δ derived from existing board reads | M–L | Access rules must follow §3.8d |
| **F-12** | Shareable Player Career Page | New public player page | Read RPC/action over existing history + stats tables | M–L | Privacy decision required |
| **F-13** | Organizer "Club Night Recap" one-tap share | Closed session (organizer), public recap link | None (lazy read from existing rows) | M | Do not add work to `closeSession` critical path |
| **F-16** | Organizer live notices / club announcement banner | Organizer compose, player banner, TV banner | New `session_notices` table + broadcast event | M | Uses existing private session channel |

**Dependencies at a glance:** F-11's Pick 'Em lens depends on F-05. F-13's share card can reuse F-10's PNG primitives. F-09, F-12 and F-01 all benefit from one shared "matchup / relationship reads" module. F-12 links into F-10 / Year Wrapped surfaces.

---

## 2. Guardrails that every feature must respect

These come from `CLAUDE.md`, `APP_MANIFEST.md`, and the slice briefs. They are stated once here and assumed in every feature brief.

**Data & schema**
- New/changed schema is a hand-applied migration; merging the PR ships TypeScript only. Update `src/types/database.ts` to the exact change, add the prod stamp to the `MEMORY.md` migration ledger, and update the relevant `APP_MANIFEST.md` section.
- All row types stay `type` aliases (never `interface`); every table/view entry in `Database` keeps `Relationships: []`.
- Set explicit grants and RLS on any new table. `SECURITY DEFINER` functions must set `search_path`; browser client selects must use `PUBLIC_PROFILE_COLUMNS` / `PUBLIC_SESSION_COLUMNS`, never `select("*")` on `profiles` or `sessions`.
- `createServiceClient` bypasses RLS: only for auth, PINs/dupes, and explicitly public share surfaces (TV, Wrapped). Standard reads keep RLS scoping.

**Read scoping (leaderboards and public reads — §3.8d)**
- **Session** board: service client, scoped by the mandatory `p_session_id` (deliberately public share surface).
- **Monthly**: caller's client / `SECURITY INVOKER` RPC; RLS does the scoping.
- **Annual**: service client after an explicit auth gate, with the caller's active club ids resolved (`getMyActiveClubIds`); refuse an unauthorized `clubSlug`.
- Any new lens over club-wide ledgers (`player_rivalries`, `player_partnerships`) must be authorized explicitly (auth + club membership) and must never become an unscoped browser-callable RPC.

**Server actions & realtime**
- Actions return `{ success: boolean, message?: string, error?: string }` (plus typed fields where needed); never throw unhandled errors. Authorize before lookup and bind writes to the id you authorized.
- Race-prone concurrent fetches use a monotonic sequence ref (`fetchSeq`); React 19 hook rules apply (`set-state-in-effect` is linted — use the sanctioned patterns already in the repo).
- Realtime: the subscription stability pattern is load-bearing — `ref`-based callback (`fetchXxxRef.current = fetchXxx`), a `channelPrefix`, `setAuth` before `subscribe`. Extend existing subscriptions rather than opening new channels when possible.
- Broadcast helpers in `src/lib/broadcast.ts` are `server-only` and must never be exported through a `"use server"` module. Server sends use `postBroadcast` on the private `session-events:{sessionId}` topic; never add `"use client"` imports of it.
- Web Push (`pushToPlayers`) is server-triggered with `after()`; new push types must respect the existing `COURT_CALL` / `ON_DECK_WARNING` handling, and notices are not pushed in v1.

**UI / design**
- "Court Nights" token system; organizer uses `cc-*` tokens; player surfaces use the player palette. No box-in-a-box, no gradient CTAs, no neon on non-VIP elements, min 44 px touch targets.
- Motion respects reduced-motion. Wrapped award cards are captured as images, so their styling must stay inline/capture-safe (see `wrapped-award-card.tsx` header note).
- TV is read-only display (invariant in `docs/slices/SURFACES.md`): new inputs (predictions, notices, "I'm ready") belong on the phone/organizer UI, never the TV.

**Lifecycle invariants to preserve**
- Live scores settle only through `complete_match_with_score` (CAS), never a direct `UPDATE matches → completed` from the client (`docs/slices/RESULTS.md` §8).
- `closeSession` computes Wrapped within a shared deadline budget; do not add heavy work there — new recap computations are lazy or read-only.
- Stored Wrapped rows are a **snapshot of the rules as they were**. Any feature that reads `session_wrapped_stats` must not recompute awards; recompute of old sessions still changes some awards (see `APP_MANIFEST.md` §3.7). Comparison/superlatives features read stored rows only.
- Hidden sessions are not access control: they stay readable by id (TV/Wrapped pattern). New public share routes should mirror that behaviour unless decided otherwise.
- Notifications: `session_notifications` is the organizer-facing inbox for player events. Do not overload it with organizer-to-player announcements.

**Validation & completion workflow (for the later implementation)**
- `npx tsc --noEmit` → `npm run lint` → `npm run test:unit` (0 failures) → `npm run build` when routes/config/deps change → `git status --porcelain -- src tests` empty. `git add` new tests explicitly.
- Code review gate: a review agent after code changes; fixes at every severity; commit with explicit pathspecs, never `git add -A`.
- A lifecycle-changing item needs a test that drives the object out of its new state to a terminal state; do not set lifecycle columns by hand in tests claiming to cover the lifecycle.
- Update living docs (`APP_MANIFEST.md` present-tense section, `MEMORY.md` short entry + migration stamp, `src/types/database.ts`) when the feature ships.

---

## 3. Feature briefs

Each brief has the same shape: goal, what exists today, proposed behaviour, implementation sketch, access/security, edge cases, acceptance criteria, test plan, open decisions, size/risk.

---

### F-01 — Player-facing Matchup Card (in `MatchAlert`)

**Goal.** Let a player feel the history of the match they are about to play: all-time record against these exact opponents, the partnership with their teammate, and last meetings — shown right before / while they play, not only to the organizer.

**What exists today**
- `get_h2h_record(p_team_a, p_team_b, p_session_id, p_club_id)` returns `{ alltime_a, alltime_b, session_a, session_b }` for an exact 2v2 pairing (organizer card surface).
- `H2HStrip` (`src/components/organizer/h2h-strip.tsx`) renders it on organizer on-deck/draft cards; hidden when there is no prior history or on fetch error.
- `useH2H(teamAIds, teamBIds, sessionId)` (`src/hooks/use-h2h.ts`) fetches via the `getH2HRecord` server action; dep-keyed on sorted ids.
- Action gate in `src/app/actions/h2h.ts`: authenticated + session member (organizer or a `queue_entries` row). The RPC is invoker-rights, so `session_access_level` RLS is a second gate; a queue-entry-only non-club-member passes the gate but receives all-zero rows.
- Player side: `usePlayerMatch` returns `currentMatch` with `teammates: Profile[]` and `opponents: Profile[]` (ids available), `myTeam`, `onDeckPosition`, `totalOnDeck`. `PlayerDashboard` passes the active match into `MatchAlertPresence`; the full-screen `MatchAlert` takeover covers the Status tab.

**Proposed behaviour**
- **MVP (no schema):** inside `MatchAlert` (pending and in-progress states) show a compact Matchup strip/card: "Your team vs opponents — all-time W–L, tonight W–L" using the exact pairing, with narrative copy and graceful first-meeting state ("First time facing these two — no history yet").
- Do not show a blank skeleton; match the existing H2H strip's convention of a quiet/no-placeholder treatment when there is no history, but for players show the first-meeting line instead of vanishing so the feature is discoverable.
- Placement inside the alert must not compete with the score input or the court call; collapsible or below the roster is suggested. No box-in-a-box.
- **Extension (v1.1, new read endpoint):** partner chemistry (games together with your teammate from `player_partnerships`), personal series vs each opponent (from `player_rivalries`), last-meeting result. No existing app read path; these tables' RLS exposes only the caller's own rows (`player_id = auth.uid()`), so a small read action using the caller's client can serve the player's own rows without a new service-role RPC.

**Implementation sketch**
- Reuse `useH2H`; add it to the player `MatchAlert` props path (either fetch in `PlayerDashboard` and pass `record` down, or mount the hook in a small `PlayerMatchupCard` component inside `MatchAlert`). Key on sorted team ids as the hook already does.
- Keep the action gate as-is; verify a player in `match_players` always has a `queue_entries` row for the session (the queue status follows roster). If any legitimate player case lacks it, widen the gate to roster membership with a unit test.
- Cache: fetch per match; `useH2H` already handles errors → render first-meeting/neutral state.

**Access & security**
- No new data exposure: the player is part of the match. The same action and RPC already guard organizers.

**Edge cases**
- Unpublished drafts are hidden from `match_players` by the draft firewall — the card naturally only appears for published matches.
- Mid-match roster swap changes team ids → hook refetches (sorted ids key).
- Player is both organizer and player; the gate accepts organizers.
- All-zero record from RPC → first-meeting copy.

**Acceptance criteria**
- A player in an on-deck or in-progress published match sees their exact-pairing history in `MatchAlert` when history exists, a first-meeting line when it does not, and nothing misleading on fetch error.
- Organizer H2H strip behaviour is unchanged.
- No new schema/migration for the MVP.

**Test plan**
- Unit: card renders (history present / first meeting / error), hook behavior unchanged.
- Integration: action gate still passes for a queue-entry player and returns zeros for a no-history pairing.
- E2E: optional extension of the existing H2H scenario (`scenario-g-h2h-records`).

**Open decisions**
1. MVP exact-pairing record only, or wait for the v1.1 personal-series/partner-chemistry RPC? (Recommend: ship MVP, then extend.)
2. Placement: inside `MatchAlert` only, or also a small card on My Status?
3. Copy voice: playful ("They have your number…") vs factual.

**Size / risk:** S–M, low risk, no schema.

---

### F-05 — Wait-time Pick 'Em (match winner predictions)

**Goal.** Give waiting players a game to play with each other: predict the winner of upcoming matches (under the recommended lock rule) before they start, get settled automatically from real results, and show a predictors' leaderboard.

**What exists today**
- No match-prediction feature exists in `src/` today.
- Matches have `status` (`pending | in_progress | completed | cancelled`), `started_at`, `completed_at`, `team_a_score`, `team_b_score`, and rosters in `match_players`; `match_games` holds multi-set scores.
- Completion settles through `complete_match_with_score` (CAS). Score corrections go through `updateMatchDetails` and `resolveScoreCorrection`; both update `matches` (`docs/slices/RESULTS.md` §2).
- Realtime: match/queue subscriptions exist. Leaderboards have Session / Monthly / Annual scopes (see §3.8d of the manifest for read scoping).

**Proposed behaviour**
- A waiting player sees open matches on their phone and picks a winner. With the recommended lock rule that is pending (on-deck) matches only; whether in-progress matches are included is open decision 1. One pick per player per match; changing a pick is possible until the lock.
- **Recommended lock rule:** lock when the match starts (`started_at` is set / status becomes `in_progress`). Only predict pending matches. Reason: a player at the court can see the live score, so "predict during the match" is not fair. (See open decision 1.)
- On settlement: correct/incorrect state visible on the pick card and in a leaderboard lens ("Pick 'Em" standings): correct picks, total picks, accuracy %. Cancelled matches void picks (excluded from totals).
- Not a wagering feature: no money, points balance, or rewards.

**Data design (proposal)**
- New table `match_predictions`:
  - `id uuid pk`, `session_id uuid` (FK sessions), `match_id uuid` (FK matches, `ON DELETE CASCADE`), `player_id uuid` (FK profiles), `predicted_team "a" | "b"` (or the existing Team enum), `created_at`, `settled_at timestamptz null`, `is_correct boolean null`.
  - Unique `(match_id, player_id)` — one pick per match per player. Index on `(session_id, player_id)`.
  - No `club_id` column: club/period scoping joins through `session_id` → `sessions.club_id`.
- **Write path:** RPC `submit_match_prediction(p_match_id, p_team)` (SECURITY DEFINER, fixed `search_path`) that validates: session exists and is accessible, caller is a session participant, match belongs to that session, match is `pending` and not started, caller is not in the match's roster, then upserts the pick. One RPC keeps the cross-table guards in one place (mirrors how other writes in this repo are guarded).
- **Settlement:** a trigger on `matches` (`AFTER UPDATE OF status, team_a_score, team_b_score`) calling a security-definer function that:
  - when a match becomes `completed` with both scores present → sets `is_correct = (predicted_team = winning side)` and `settled_at = now()`;
  - when a completed match's score changes (score edit / correction) → re-settles `is_correct`;
  - when a match is `cancelled` → delete its predictions (excluded from totals); when a completed match is reverted to `in_progress`, keep the locked picks and re-settle them on the next completion;
  - a second small trigger on `match_players` (INSERT, or UPDATE of `player_id`) deletes that player's prediction for the match — needed because the `matches` trigger cannot see roster seating (e.g. a player swapped into the match). The trigger covers all seating paths; the swap RPCs need no extra code.
  - Why a trigger rather than editing `complete_match_with_score`: the trigger covers every settlement path (completion, score edit, correction, cancellation) without touching the central CAS RPC. Verify with tests that the trigger's guards don't fire on seeding or unrelated updates.
- **Reads:** session pick list (open matches + my pick state) via a read action; Pick 'Em standings via a server action / scoped RPC. Follow §3.8d: session reads public-by-session-id (service client, mandatory `p_session_id`); club/period aggregates must be authorized.

**Surfaces / components**
- Player: pick UI in the wait state (`LiveCourtsTab` and/or a new "Pick 'Em" card near the queue/status view); shows open matches and my current picks; settled result chip.
- Leaderboard: Pick 'Em lens (built alongside F-11's lens infrastructure). Minimum picks threshold (e.g. 3) to appear — open decision.
- Organizer: optional visibility ("N predictions in") — v1 can skip organizer UI.

**Access & security**
- Players only predict matches they are not playing in (fairness), via the RPC guard.
- Do not let anonymous non-participants write predictions: require a session participant identity (queue entry or organizer) — matching the `get_h2h_record` gate style.
- No client INSERT policy on `match_predictions`; writes go through the RPC. Read policy or read action scoped to session access.
- Never surface other players' individual picks before the lock/completion (avoid copying the crowd). Show aggregated counts only after lock if desired.

**Edge cases**
- Match cancelled → picks deleted and excluded from totals. A reverted match keeps its locked picks and re-settles when completed.
- Score correction flips the winner → re-settle.
- Player joins the match after predicting (e.g. swapped into the roster) → their pick for that match is deleted by the roster-seating guard.
- Duplicate submit → upsert while open, no duplicate rows.
- Session close mid-predictions → nothing to settle; picks on unfinished matches stay unsettled and are excluded from accuracy denominators.

**Acceptance criteria**
- A queue participant can submit exactly one pick per open match, cannot pick matches they are playing in, cannot pick after a match starts (under the recommended lock rule), and sees a settled correct/incorrect result after completion.
- Score edits and cancellations re-settle/void predictions correctly.
- Pick 'Em standings list accuracy for players above the threshold; cancelled matches excluded.
- Unit tests for pure accuracy/settlement logic; integration tests for the RPC guards and the triggers' out-state paths (pending → completed, completed → score edit, pending → cancelled, predictor seated into the roster).

**Open decisions**
1. Lock rule: lock at start (recommended) vs allow picks until completion.
2. Who may predict: queue participants only, or any active club member?
3. Scoring: accuracy % only, or points with an optional confidence factor?
4. Minimum picks to appear on the leaderboard, and whether cancelled/voided matches count.
5. Should Pick 'Em offer a Wrapped award (e.g. "Crowd Oracle")? — suggest out of scope for v1.

**Size / risk:** M–L. New interaction loop with a new table, RPC, and settlement trigger on a central table — needs thorough integration coverage.

---

### F-07 — Smarter queue ETA + "I'm ready" readiness

**Goal.** Reduce the "where am I / how long?" anxiety: a realistic, clearly-labelled queue ETA on the player side, and a one-tap "I'm ready" signal for on-deck players that organizers can see.

**What exists today**
- `v_queue_with_wait_time` / `QueueWithWaitTime` exposes `wait_minutes`, `is_bottleneck`; `v_queue_full_with_wait_time` (`QueueFullWithWaitTime`) adds `status_priority`. `QueueStatus` in `my-status-tab.tsx` shows position, wait minutes, games played, total in queue; `OnDeckAlert` for approaching.
- `sessions.court_time_limit_minutes` (nullable = no limit); `match-timer.tsx` renders elapsed from `started_at` (live or static); `WaitTimeMonitor` is the organizer bottleneck view using `BOTTLENECK_THRESHOLD_MINUTES`.
- `queue_entries`: `status`, `is_paused`, `paused_at`, `joined_at`, `games_played`, `position`.
- Matches carry `started_at` / `completed_at`; `useSessionData` loads `inProgressMatches` and `onDeckMatches` for the player dashboard (it does not load every completed match).
- Push: `COURT_CALL` and `ON_DECK_WARNING` pings already exist.

**Proposed behaviour**
- **ETA:** show an honest range above/below the wait — e.g. "Estimated ~9–15 min" — derived from: how many players are ahead (waiting + on-deck), active court count, average match duration (tonight's completed matches; fall back to a club default/session limit), and `court_time_limit_minutes` as a ceiling. Label it "estimate based on tonight's pace" and recompute as realtime queue/match events arrive.
  - If no courts are active or no completed matches in the session: show "Waiting for a court" or a soft "usually about X min" instead of a fake precise number.
  - Paused players: keep "Paused" state, no ETA.
  - On-deck / drafted: keep the existing "Match forming" state (no ETA).
  - Never present the ETA as a commitment.
- **"I'm ready" ack:** on-deck (or any in-queue) player taps a button; the organizer's on-deck panel shows a "Ready" chip on that player. New column `queue_entries.ready_at timestamptz null`.
  - Reset rules (open decision): suggested — set when the player taps; clear when they leave/pause or when their match completes and they return to waiting (i.e. readiness is per next call); or let it persist for the session. Pick one and state it in the UI copy ("Ready for next call").
- Organizer: `OnDeckPanel` row chip showing "Ready" / timestamp; wrong-player risk none — it is an informational badge.

**Implementation sketch**
- **ETA pure helper** (e.g. `src/lib/queue-eta.ts`): `estimateQueueEta({ position, onDeckAhead, activeCourts, avgMatchMinutes, courtTimeLimitMinutes, sampleSize })` returning `{ minMinutes, maxMinutes } | null`. Unit-test it thoroughly (0 courts, 1 court, 4 courts, limit lower than average, tiny sample).
- **Data for the ETA:** the client already has `myPosition`, `myWaitMinutes`, `totalWaiting`, `myEntry`, and in-progress matches. Add a small read-only server action `getSessionPace(sessionId)` returning average completed-match duration + sample count (from `matches` of the session, maybe last N). Or compute in SQL. Avoid a new realtime channel; reuse the existing queue/match refetch.
- **Ready action:** server action `markPlayerReady(sessionId, ready: boolean)` (or a toggle) that resolves the current user's queue entry and stamps/clears `ready_at`; return the standard result shape. If the player is not a session participant / not in queue → error. Consider a companion organizer-side reset if needed.
- **Schema:** `queue_entries.ready_at timestamptz null` — migration + `database.ts` `QueueEntry` / `QueueEntryUpdate`. `useQueue` selects `queue_entries.*` directly, so players get the column once types are updated; the organizer panel reads `v_queue_full_with_wait_time`, so add `ready_at` as a trailing column there (recreate the view with `security_invoker = true` preserved, as the existing queue-view migrations do). No index needed.
- **UI:** `QueueStatus`/MyStatusTab gets the ETA range and the "I'm ready" button; `OnDeckPanel`/on-deck card gets the Ready chip; ensure push `COURT_CALL` copy can mention readiness if useful.

**Access & security**
- ETA is derived from already-visible session data; no new exposure.
- `markPlayerReady` authorizes by auth user → their own `queue_entries` row, binding the write to that id.

**Edge cases**
- Session uses a best-of-3/5 scoring format — average duration should be computed from actual `started_at → completed_at`, not from score; fine.
- Court count 0 / all courts closed → no ETA or "waiting for a court".
- Player was reinstated with old `ready_at` → reset semantics must cover it (clear on leave/pause/checkout).
- Timezones: durations are absolute timestamps, no TZ issue; formatting on client.

**Acceptance criteria**
- Player waiting in queue sees an ETA range that changes with realtime queue/match changes and is suppressed (with an explanatory state) when there is no basis (no active court / paused / match forming).
- On-deck player taps "I'm ready" → organizer sees the Ready chip within the realtime update; leaving the queue/pausing clears it.
- Migration applied, `database.ts` updated, existing queue views still work.

**Test plan**
- Unit: `estimateQueueEta` across cases; action result/gating.
- Integration: readiness write is bound to the caller's queue entry; `ready_at` cleared on leave/pause/match completion as decided; view column still readable.
- E2E: optional — tap ready and see chip; ETA presence on the waiting state.

**Open decisions**
1. Readiness reset semantics (per next call vs per session).
2. ETA basis and fallback numbers; whether the ETA is a range or single number (recommend range).
3. Whether "I'm ready" is an option for waiting players too, or only on-deck.

**Size / risk:** S–M. One column + one action + a pure helper + two small UI touches.

---

### F-09 — Compare with a friend Wrapped + Club superlatives

**Goal.** Make Session Wrapped social and comparative: side-by-side with a friend from the same night, plus a club-level "superlatives" strip for the whole session.

**What exists today**
- Session Wrapped is a public share page (`/wrapped/[sessionId]/[playerId]` and `/c/[clubSlug]/wrapped/...`). `getWrappedData(sessionId, playerId)` uses the service client and returns `{ sessionClubId, profile: { display_name }, stats: WrappedStats, matchHistory, introDismissed }`; `WrappedStats` includes games, wins, losses, pointsFor, pointsAgainst, pointDiff, winPct, sessionRank, earnedAwards, awardData.
- `session_wrapped_stats` is computed by `compute_session_wrapped` at close and recomputed for closed sessions by `updateMatchDetails` and `fixPlayerRecord` (`resolveScoreCorrection` does not recompute it); it is a stored snapshot. `award_data` is `Record<string, Record<string, unknown>>` per slug; award metadata in `src/lib/wrapped-awards.ts` (`AWARD_META`, `topAwardsByRarity`).
- Wrapped UI: `WrappedShell` renders intro overlay, stats card, awards feed (top 6), match recap, share (navigator.share / clipboard link).
- Player-to-player all-time relationship data: `player_rivalries` and `player_partnerships` (club-scoped, directional, running totals). There is currently **no app read path** for those ledgers (they are written by `refresh_cross_session_stats` / read only inside SQL), and their RLS exposes only the caller's own rows (`player_id = auth.uid()`). `get_h2h_record` is for exact 2v2 team pairings, not individual player-vs-player.

**Proposed behaviour**
- **Compare with a friend:** on the Wrapped page, a "Compare" control opens a participant picker (from that session's wrapped participants) and shows both players' side-by-side: games, W–L, win%, points for/against, point diff, session rank, top awards. A clear "this is tonight's numbers" framing (stored snapshot).
- **Club superlatives ("Night's best"):** a strip on the Wrapped page (and/or at the bottom) generated from the session's stored `session_wrapped_stats` rows: e.g. most games, best win% (min games threshold), longest streak, biggest point diff, top awards. Plus optionally "biggest win margin" derived from match rows. Do not recompute awards; read stored rows.
- **Optional v1.1:** all-time H2H ("you lead 3–2"). Needs a new read endpoint over `player_rivalries` (club-scoped, auth/visibility decision) — v1 can stay with tonight-only comparison to avoid new public exposure of long-term relationship records.

**Implementation sketch**
- New server actions (service client, public like Wrapped):
  - `getSessionWrappedParticipants(sessionId)` → `{ playerId, displayName }[]` from `session_wrapped_stats` joined to profiles (select only `display_name`; respect `PUBLIC_PROFILE_COLUMNS` semantics for profile reads, or select the name column only).
  - `getClubSuperlatives(sessionId)` → ordered list of `{ label, value, playerId, playerName }` computed from stats rows. Validation: session↔club check as in the club page.
  - Optionally `getWrappedComparison(sessionId, playerAId, playerBId)` returning both stat sets — or reuse two `getWrappedData` calls keyed by player id from the client. Prefer a single action returning both to avoid two full history fetches.
- Pure helper `src/lib/wrapped-compare.ts` to build the comparison rows (with correct number formatting — `winPct` may be a numeric string; cast with `Number()`), and to pick superlatives with thresholds (e.g. min 3 games for win% superlative). Unit-test ordering and tie handling.
- UI components: `wrapped-compare.tsx` (side-by-side section + participant picker sheet), `wrapped-superlatives.tsx`. Render after the stats/awards; do not interfere with the intro overlay or `?recap=1` intro skip. Analytics optional.
- If a compared player has no stats row (0 games), either exclude them from the picker or show a "no games tonight" state.

**Access & security**
- Wrapped is already public; selecting a participant does not expose anything beyond what that participant's own Wrapped page already exposes (display name, night stats). Do not add PINs or private columns. `profiles` read via service client selects `display_name` only (or the public columns list).
- Club superlatives expose names already on the public leaderboard; same posture. Confirm the club slug ↔ session relation for the club route (existing pattern in the club Wrapped page).
- If the v1.1 all-time H2H endpoint ships, it must be scoped by `p_club_id` and only expose aggregates, never private fields.

**Edge cases**
- Session has no stats rows (compute failed / zero completed matches) → superlatives section hidden/empty state; picker empty.
- Ties in superlatives → deterministic tie-break (e.g. lower player id or both shown) — unit test.
- Numeric strings from `numeric` columns must be coerced (`Number`) — `session_wrapped_stats.win_pct` stored as number in TS type but DB numeric may serialize as string; existing `getWrappedData` already does `Number(statsRow.win_pct)`.
- Stored wrap is a snapshot: do not advertise it as live.

**Acceptance criteria**
- From a Wrapped page, a viewer can pick another participant and see both players' night stats side-by-side.
- Club superlatives render correctly for a session with data and are omitted for a session with none; ties resolved deterministically.
- No change to how wraps are stored or recomputed.

**Test plan**
- Unit: comparison row builder, superlative selection and tie-breaks, participant list shaping.
- Action tests (mock/service role) for new actions incl. empty states and club-session mismatch.
- E2E: open a Wrapped, open compare, pick a participant, see rows.

**Open decisions**
1. Is the comparison a client-side local state (not shareable) in v1, or also a shareable URL (`?compare=`)? (Recommend local state first.)
2. Which superlatives are v1 (stats-only vs also match-derived like biggest margin)?
3. Is the v1.1 all-time H2H worth exposing publicly, or member-only?

**Size / risk:** M. Read-only; no table changes (optional v1.1 read RPC).

---

### F-10 — Session Wrapped gets the Year Wrapped treatment

**Goal.** Bring the Session Wrapped up to the narrative quality of the annual Year Wrapped: chaptered story, count-up stats, and a downloadable/shareable PNG card.

**What exists today**
- **Year Wrapped** is the mature surface: `year-wrapped-story.tsx` (seven scroll chapters), `year-wrapped-shell.tsx`, `year-wrapped-share.ts` (canvas-rendered 1080×1350 4:5 PNG via `makeShareCardBlob(data)`, `shareTextFor`, native share / download), `year-wrapped-share-card.tsx`, `year-wrapped-honors.ts` (copy/rules), `use-count-up.ts`, `year-wrapped-fireworks.tsx`. It handles reduced motion and public (`viewerMode: "public"`) third-person copy, and the share card model is pure (`src/lib/year-wrapped-share-card.ts`).
- **Session Wrapped** is the simpler sibling: `wrapped-shell.tsx` + `wrapped-intro.tsx` (staged intro overlay; the shell's Done/Back to Lobby handler persists `intro_dismissed_at` through `dismissWrappedIntro`), `wrapped-stats-card.tsx`, `wrapped-awards-feed.tsx` (top 6 by rarity), `wrapped-match-recap.tsx`, and link/clipboard share only. Routes `/wrapped/...` and `/c/[slug]/wrapped/...`. `getWrappedData` / dismiss action.

**Proposed behaviour**
- Convert the post-intro Wrapped body into a short chaptered story (e.g.: 1. The Night — name, games, W–L headline; 2. The Numbers — win%, points, point diff, rank with count-up; 3. The Awards — top awards as slide/highlight; 4. Rivals & Partners — highlights from `award_data` (nemesis, partner); 5. Sign-off — share). Keep sections navigation and Prev/Next like Year Wrapped.
- Add **Share PNG** (same canvas approach as `year-wrapped-share.ts`, 4:5) with download/copy/native share; keep the link share.
- Preserve: `intro_dismissed_at` semantics, `?recap=1` intro skip, the `Done`/`Back to Lobby` flow, public root and club routes, and the existing award rendering (inline-style capture-safe). Do not lose the "see all awards" access if the story shows only top awards.
- Reuse or generalize `use-count-up`, `plural`, reduced-motion handling. Year Wrapped is `year-wrapped-*`; either add `session-wrapped-*` equivalents or extract shared primitives if low-risk. Avoid a risky refactor of Year Wrapped in the same change — prefer copying the pattern first.

**Implementation sketch**
- Pure model: `src/lib/session-wrapped-share-card.ts` with `buildSessionShareCardModel(stats: WrappedStats)` (games, W–L, win%, top 3 awards, rank, name). Canvas render in `src/components/wrapped/session-wrapped-share.ts` modelled on `year-wrapped-share.ts` (font detection, fallback fonts, `document.fonts.ready`, `canvas.toBlob`).
- Story component: `src/components/wrapped/wrapped-story.tsx` (chapters populated from `stats`, `matchHistory`, `AWARD_META`); `WrappedShell` swaps its body to the story. Keep `WrappedIntro` first-run behaviour.
- Share actions: share button opens a small sheet (Download PNG / Share / Copy link) following Year Wrapped's share code; keep the existing link copy.
- Reduced motion: skip intro animations when `prefers-reduced-motion` (Year Wrapped already does this; port).

**Access & security**
- No change: public by session+player id (existing model). No new data exposed.

**Edge cases**
- Player with 0 games / no awards: chapters must render gracefully with empty states (Year Wrapped handles low-volume copy; session wraps may exist for 0-game players? `compute_session_wrapped` upserts only players with games_played > 0 per RESULTS.md, so a missing row yields EMPTY_STATS — keep the existing all-zero fallback).
- Player has many awards (more than 6): story must not hide the rest permanently; provide access to the full feed.
- `introDismissed` already true → story opens without intro (existing behaviour).
- Share capture on mobile: canvas available in all target browsers; must handle `navigator.share` missing → download fallback (Year Wrapped pattern).

**Acceptance criteria**
- Wrapped page after intro shows a chaptered story with count-up numbers and Prev/Next/sections navigation; reduced-motion users get static content; awards and match recap remain reachable.
- Share sheet offers PNG download/share and link copy.
- Existing wrapped dismiss e2e behaviour still passes; `?recap=1` still skips the intro.

**Test plan**
- Unit: `buildSessionShareCardModel` (all shapes incl. zero stats), story chapter data mapping, reduced-motion path.
- Component tests: chapter navigation, focus/keyboard, intro skip behaviour.
- E2E: open Wrapped, dismiss intro, navigate chapters, trigger share fallback (download) in a browser context; existing scenario-d wrapped dismiss spec remains green.

**Open decisions**
1. Chapter count/content and whether the existing awards feed + match recap stay as separate sections below the story or fold into chapters.
2. Portrait 4:5 only, or also a story-ratio (9:16) card?
3. Keep the current intro overlay exactly as is, or shorten it.

**Size / risk:** M. Mostly client composition reusing proven patterns; watch for capture/layout regressions on small screens.

---

### F-11 — Momentum & relationship leaderboard lenses

**Goal.** Make the leaderboards tell more interesting stories than volume/win-rate: momentum, duos/rivalries, movement, and (once F-05 ships) Pick 'Em accuracy.

**What exists today**
- `LeaderboardPage` + `useLeaderboard` with scope tabs `session | monthly | annual`; the Session board is public per `sessionId` and merges win streaks from `get_player_streaks` inside the action; Monthly uses the caller's client (`SECURITY INVOKER` RPCs, including `get_leaderboard_months`); Annual uses service-only RPCs after an auth gate (`get_year_leaderboard`, `get_leaderboard_years`). Types `LeaderboardRow` / `AnnualLeaderboardRow`; components `StadiumLeaderboard`, `AnnualLeaderboard`, `YouStrip`, `LeaderboardHeroCard`, `AdvancedStatsToggle`. Monthly and Annual rows pin `win_streak: 0` and `rank_movement: null`; the existing flash (`flashedIds`) marks players **new to the board** since the last refetch — a new-entrant pulse, not rank movement.
- Relationship ledgers exist: `player_partnerships` (club_id, player_id, partner_id, games_together, wins_together, losses_together, sessions_together, last_session_id, last_played_at) and `player_rivalries` (club_id, player_id, rival_id, wins_vs, losses_vs, sessions_faced, last_session_id, last_faced_at). **No app read path today** — they are read only inside SQL (`compute_session_wrapped`) and written by `refresh_cross_session_stats`. RLS exposes only the caller's own rows (`player_id = auth.uid()`), so a club-wide lens needs a service-role read after an explicit authorization check.
- `get_session_player_streaks(p_session_id)` is browser-callable and session-gated (returns zero rows without access); `get_player_streaks` is service-role only.
- No rank movement on Monthly/Annual.

**Proposed behaviour**
- Add a **lens selector** below the scope tabs (chips or a second segmented row) with the default lens "Standings" unchanged. Lenses depend on scope; show only the ones that apply (§ below).
- **Lens A — Momentum / Streaks**
  - Session scope: the session rows already carry `win_streak` (merged in `getSessionLeaderboard`); rank by it for the lens. No new fetch or RPC needed. Show streak count and wins/losses for context.
  - Monthly/annual: a live streak computation for the period would need a new read; recommend confining this lens to the session scope for v1.
- **Lens B — Duos & Rivals (club / all-time)**
  - "Best duo": top partnerships ordered by `wins_together` / `games_together` with win rate; show both names.
  - "Most feared rival": top rivalries ordered by `losses_vs` (or net deficit) — "who has your number".
  - These ledgers are club-scoped all-time totals (no period dimension) and do not fit the session/monthly/annual period scopes. **Recommendation:** add a fourth scope tab (**"Club"**, all-time) for them; lens chips then apply within each scope (Session: Standings / Momentum / Pick 'Em; Club: Duos / Rivals).
  - Needs a new read RPC/action (e.g. `get_club_relationship_lenses(p_club_id)`): service-only RPC after an explicit auth + club-membership gate (matching the annual board pattern), because the ledger RLS exposes only the caller's own rows.
- **Lens C — Rank movement Δ (monthly / annual)**
  - Show "▲ 4 / ▼ 2 / NEW" against the previous period. Derive by reading the previous month's / previous year's board (the same read paths, one period back; January looks back to December of the previous year) in the server action and computing each player's previous rank; players absent from the previous period show "NEW". No schema change.
  - The existing new-entrant flash stays; this adds a Δ column for monthly/annual.
- **Lens D — Pick 'Em** (only shipping with F-05)
  - Accuracy standings for the selected scope (session, or period if the action aggregates by `session_id`). Shows correct/total/accuracy %.

**Implementation sketch**
- `useLeaderboard`: add a `lens` state + per-lens data fetch keyed by `(scope, lens, period)`; keep monotonic `fetchSeq` guards; only fetch the active lens. Respect the current hook's pattern for session/monthly/annual fetch and error handling.
- Server actions: extend `src/app/actions/leaderboard.ts` with lens reads, each returning typed rows with an explicit access model as above (session → service client + p_session_id; relationship lenses → explicit auth gate + club membership check, service-role RPC; keep the annual-style explicit gates).
- Types in `src/types/leaderboard.ts` (`RelationshipLensRow`, `MovementRow` etc.).
- UI: lens chips (keyboard-operable tablist or buttons — mind the existing scope tablist semantics), new table renderers reusing `StadiumLeaderboard` styling; hero card and "You" strip handling per lens (Duos/Rivals are pair rows — recommend highlighting rows containing the current user instead of a "You" hero card).
- Keep the session board's public share path intact (no auth added to session reads).

**Access & security**
- Session lens: same public-by-session-id posture.
- Monthly: invoker/RLS.
- Annual and the new relationship lens: explicit authorization + club scoping; never return club data to a non-member. For public/session viewers, relationship lenses should be hidden or limited to their own club membership.
- No client-side direct queries to the ledgers.

**Edge cases**
- Ties and small samples in duos/rivals (e.g. 1 game together) — enforce a minimum-games threshold (recommend ≥3 games together for duos, ≥2 meetings for rivals) and always show GP.
- Players with multiple rows (one per partner/rival) — lens is a pair list, not a player ranking; unique title/name pair, handle duplicate player names.
- Previous-period board read fails → Δ column simply absent; don't fail the current board.
- Lens unsupported for the selected scope → hide the chip rather than show empty.

**Acceptance criteria**
- Default "Standings" lens is unchanged on the existing three scopes (regression).
- Session Momentum lens ranks by current streak with the same access as the session board.
- Duos & Rivals lens lists ordered pairs from the ledgers and is only visible to someone authorized for the club.
- Monthly/Annual Δ shows movement vs the previous period or "NEW"; missing previous data degrades gracefully.
- Pick 'Em lens appears once F-05 ships.

**Test plan**
- Unit: lens pure helpers (rank movement, duo/rival ordering, thresholds, tie-breaks).
- Action tests: scoping/authorization for each lens (session public; relationship members only; annual fails closed; previous-period failure degrades).
- Component tests: lens selector a11y, conditional lens visibility.
- E2E: existing scenario-n leaderboard stays green; optionally add lens toggle scenario.

**Open decisions**
1. Lens placement: 4th "Club" scope vs lenses under existing scopes.
2. Which lenses ship in v1 (recommend: session Momentum + club Duos/Rivals + monthly/annual Δ; Pick 'Em with F-05).
3. Minimum-games thresholds for duo/rival entries and whether to show both sides of a pair.

**Size / risk:** M–L. UI + action reads; the relationship lens needs careful scoping and a new read RPC.

---

### F-12 — Shareable Player Career Page

**Goal.** Give players a persistent identity beyond one night: a shareable career page with lifetime totals, partners/rivals, season-by-season history, and their Wrapped recaps.

**What exists today**
- `/play` (no session) shows the player's across-session history and session picker; `AllSessionsHistory` bottom sheet calls `getAllSessionsHistory(playerId)` (auth: caller must be that player; reads `v_match_history` + `sessions` + wrapped ids). `MatchHistory` / `v_match_history` exposes per-match rows including teammates, opponents, scores, court, provenance.
- `v_alltime_leaderboard_mat` (club_id, player_id, display_name, games/wins/losses/points/point_diff/win_pct) exists for lifetime totals and is used by Wrapped awards; the annual leaderboard is a live yearly RPC (`get_year_leaderboard`). `year_wrapped_stats` holds per-club-year snapshots (games, wins, sessions, monthly[], top_partners[], top_rivals[], honors) — service-role only. `session_wrapped_stats` holds per-session snapshots + ranks. `player_rivalries` / `player_partnerships` hold club-scoped lifetime partner/rival totals (no app read path today).
- Public-share precedents: Wrapped and Year Wrapped routes, TV, and the leaderboard boards. `profiles` reads for public share pages go through the service client selecting only `display_name`; `PUBLIC_PROFILE_COLUMNS` excludes `pin`.

**Proposed behaviour**
- New shareable route, e.g. `/c/[clubSlug]/players/[playerId]` (club-scoped, public like Wrapped/TV) plus an in-app entry from `/play` and from the leaderboard names.
- Page content:
  - Header: display name, club, member-since, share button.
  - Lifetime stats: games, W–L, win%, points for/against, point diff, current streak.
  - Top partner + top rival (from club ledgers, limited to names + counts).
  - Season/year strip: per-year games/W–L/win% (from `year_wrapped_stats` when present, otherwise computed) with links to Year Wrapped replays.
  - Recent sessions list: session name/date, games, W–L, rank, link to that session's Wrapped.
  - Selected honors: the shared awards that exist (session awards from `session_wrapped_stats` are per-session; an aggregate "trophy case" could show unique award slugs with counts). Keep this lightweight.
- Share: copy link + native share; optionally PNG card (can reuse F-10 primitives later).

**Implementation sketch**
- Server action `getPlayerCareer(clubSlug, playerId)` using the service client:
  - resolve club by slug (existing `getClubBySlug` pattern), verify the player has activity in this club;
  - profile read with `PUBLIC_PROFILE_COLUMNS`-equivalent minimal columns;
  - totals: a live aggregate from `v_match_history` (counts/wins/losses/points), preferably one `get_player_career(p_club_id, p_player_id)` read RPC for a single round-trip. Do not read `v_alltime_leaderboard_mat` for the career page — it is debounced and kept for Wrapped awards;
  - top partner/rival: read from `player_partnerships` / `player_rivalries` via the shared relationship read RPC (same one F-11 needs).
  - year breakdown: `year_wrapped_stats` rows for (club, player) when present; fallback compute from match history or hide the section.
  - sessions: `session_wrapped_stats` rows + session names/dates.
- Route files: `src/app/c/[clubSlug]/players/[playerId]/page.tsx` (public segment) with metadata; path builder `clubPlayer(slug, playerId)` in `src/lib/club-paths.ts`; add links from `LeaderboardRow`/`YouStrip` and wrapped page. Keep `/play` (the self picker) as is or link to the career page.
- Consider SEO/OG metadata (existing public pages do metadata).

**Access & security**
- **Privacy decision required:** a persistent public page per player vs members-only. Wrapped/TV/leaderboard set a precedent for public-by-link share surfaces; a career page is more durable, so an explicit decision (and possibly an opt-out or "unlisted only" approach) is needed before building. Never expose PIN, email, auth ids, or other clubs' data. Only aggregate badminton stats and display name.
- Verify the club-slug ↔ player relationship: a player may belong to multiple clubs; scope everything by `club_id`.
- Public route reads via service client, server-side only; no client `select("*")`.

**Edge cases**
- Player with zero games in this club → not-found/empty state rather than an empty page (or a "new player" card).
- Player left the club → the page remains while stats exist (same as Wrapped pages after leaving).
- Duplicate names across players → route uses player UUID; display names may repeat.
- Year stats snapshot rules changed over time (see §3.7 recompute caveats) → label years as "as recorded at the time".

**Acceptance criteria**
- Opening a player's career URL shows lifetime totals, top partner/rival, year links, and recent sessions; sharing copies the URL.
- Leaderboard and Wrapped link to the page; navigation back works.
- No private fields; all data scoped to the route's club.

**Test plan**
- Unit: pure career model (totals, top partner/rival pick, empty state).
- Action tests: club scope, unknown slug/player, non-member player (if any), minimal profile fields.
- E2E: open from leaderboard → career page → session wrapped link.

**Open decisions**
1. Public vs members-only (opt-out?) — the main blocker.
2. Route path and whether it replaces/supplements the `/play` history sheet.
3. Which sections are v1 (recommend: lifetime stats, top partner/rival, recent sessions, year links; trophy case optional).

**Size / risk:** M–L. More reads than UI code; privacy decision gates the design.

---

### F-13 — Organizer "Club Night Recap" one-tap share

**Goal.** At session close, let the organizer share one link/card that summarises the whole night for the club group chat: matches, points, standout performances, milestones.

**What exists today**
- Closed sessions render `SessionRecap` (`src/components/organizer/session-recap.tsx`): a read-only header + `MatchHistoryPanel` — no share or summary.
- `closeSession` runs `refresh_cross_session_stats` + `compute_session_wrapped` under a shared deadline budget (with `wrappedReady` flag and broadcast). Do not add heavy compute there.
- Data available after close: `matches` (status, scores, `created_method`/final_classification, started/completed), `match_players`, `match_games`, `session_wrapped_stats` (per-player games/wins/losses/points/win_pct/streak/rank/awards/award_data), `match_events`, `club_milestones` (`first_to_100_games`; clients have no access — service-role read only). Wrapped `getWrappedData` pattern (service client, public share) and `wrapped-awards.ts` metadata.
- Public share precedents: TV (display-only) and Wrapped routes.

**Proposed behaviour**
- In a closed session's organizer recap (and hub card), a "Share night recap" button opens a recap with a Share (native/clipboard) and optional PNG card.
- Recap contents (all derived from stored rows, no recompute): night title/date, players and matches played, total points, biggest win margin, most games, top win% (min games), longest streak, award highlights (e.g. undefeated champion, deuce magnet), and any club milestone hit that night (if available in the stored data). Keep a fixed small set of ~6 metrics for the share card.
- Public shareable route e.g. `/c/[clubSlug]/recap/[sessionId]` (public like Wrapped) so the link opens for non-members. The share button lives in organizer UI; the link itself is unauthenticated like Wrapped/TV. (Decision: public link vs organizer-only.)
- Compute lazily on view/share (server action), not during `closeSession`.

**Implementation sketch**
- Pure model `src/lib/night-recap.ts`: `buildNightRecap({ statsRows, matches, ... })` → typed `NightRecap` with the headline metrics and deterministic ordering; unit-test ties/empty states (min-size guards).
- Server action `getClubNightRecap(sessionId)` (service client for public link; or auth-gated if organizer-only): fetch session + `session_wrapped_stats` rows for the session + completed `matches` (and `match_games` if deuce/margin facts come from there) and build the recap model. Club slug ↔ session check on the club route, as the club Wrapped page does.
- UI: `NightRecap` component (club route page + optionally inline in `SessionRecap`); share button copies URL / native share; reuse F-10's canvas PNG helper with a recap-specific card model (or defer PNG to v1.1 — link only v1).
- Where the button lives: `SessionRecap` header (closed session) and/or the organizer hub's session card.

**Access & security**
- Public link exposes only aggregate night stats and display names (already public on leaderboard/TV/Wrapped). Same unlisted-by-id posture. Verify the club route's session↔club guard.
- Hidden sessions: `is_hidden` is not access control (still readable by id) — mirror TV/Wrapped, so the recap page renders for hidden sessions too.
- No writes; no new schema unless a stored snapshot is later desired.

**Edge cases**
- Session with no stats rows (compute failed / no games) → recap renders an empty state ("No completed matches"), not division by zero.
- Ties on superlatives and small samples → thresholds / deterministic ordering.
- Cancelled matches excluded from aggregates.
- `win_pct` numeric-string coercion.
- Sessions with 0-minute/zero-score anomalies → clamp.

**Acceptance criteria**
- An organizer can open a closed session and copy/share a night-recap link; the public recap page renders the summary and links to leaderboard/Wrapped.
- No extra work inside `closeSession`; no new heavy queries on the live board.
- Empty-state and guard behavior covered.

**Test plan**
- Unit: recap model (headline metrics, ties, thresholds, empty).
- Action tests: session not found, no stats, club mismatch.
- E2E: closed session → share recap → open public route → see metrics.

**Open decisions**
1. Public link vs organizer-only (recommend public, unlisted like Wrapped).
2. Which metrics are on the card (recommend 5–6) and whether PNG is v1 or v1.1.
3. Button location: SessionRecap header and/or organizer hub card.
4. Whether to include `match_events` provenance fun facts (e.g. manual vs auto matches) in the recap.

**Size / risk:** M. Read-only; the main risk is the shape of the aggregate queries and member-facing privacy.

---

### F-16 — Organizer live notices / club announcement banner

**Goal.** Let the organizer talk to the room without shouting: a short live notice ("Court 2 closing early", "new players grab me for a court") shown to players and on the TV.

**What exists today**
- Organizer→player messaging is only **structured** events, not free text: `broadcastOrganizerIntervention` (`on_deck_cleared`, `match_cancelled`, `active_roster_changed`) and `broadcastQueueNotice` (`player_left`, `player_checked_out`, `player_paused_long`, `score_correction`) on the private `session-events:{sessionId}` topic. `src/lib/broadcast.ts` is `server-only`; the channel is private with realtime.messages RLS; the module comments warn never to expose senders via `"use server"`.
- Player-side listener `useOrganizerBroadcast` (`src/hooks/use-organizer-broadcast.ts`) handles `organizer_intervention` (toast) and `session_closed` (via `useSessionClosedWatcher`); organizer board shares the session channel.
- `session_notifications` is the organizer-facing inbox for player events with a moderate payload; not a player-facing announcement store.
- TV board (`TvBoard`) is display-only; `getTvData` and the TV board already show session/match data.
- `isSessionOrganizer(sessionId)` / organizer server-action gate pattern; push types `COURT_CALL`, `ON_DECK_WARNING` only.

**Proposed behaviour**
- Organizer composes a short plain-text notice (e.g. 280 chars) from the live board (header overflow / a small "Notice" popover); optional expiry (auto-expire after X minutes or at session close); can remove a notice.
- Players see a banner at the top of the session dashboard (any tab) with the latest active notice; dismiss locally per notice; older-but-active notices accessible in a small list.
- TV shows the latest active notice (display only — no input).
- The authoritative state is persisted in a table, not just the broadcast: `postBroadcast` is fire-and-forget with no replay, so a backgrounded tab or reconnect would miss a broadcast-only notice. The table read on load + the broadcast for instant delivery.
- Not in v1: Web Push for notices (optional follow-up; would need a push type + permission considerations), threaded/multi-message chat, per-player targeting.

**Data design (proposal)**
- New table `session_notices`:
  - `id uuid pk`, `session_id uuid` (FK), `body text` (checked length, 1..280), `created_by uuid` (profile id), `created_at timestamptz default now()`, `expires_at timestamptz null`, `removed_at timestamptz null` (soft delete).
  - Index on `(session_id, created_at desc)` where `removed_at is null`.
  - RLS: enable; no client policies at all — writes and reads go through server actions using the service role (the TV/Wrapped posture). The read action is scoped by the session id and returns only non-expired, non-removed notices for an active session.
- **Write path:** server action `sendSessionNotice(sessionId, body, expiresInMinutes?)`:
  - authenticate, then `isSessionOrganizer(sessionId)` (organizer/co-organizer; same gate as other organizer actions) — authorize before lookup;
  - validate body (trim, length, reject empty/control chars), cap active notices (e.g. latest N or rate-limit);
  - insert via the service role inside the action after the explicit gate (no client insert policy exists), then call a new server-only `broadcastSessionNotice(sessionId, payload)` helper in `src/lib/broadcast.ts` (it wraps the module-private `postBroadcast`) to emit `session_notice` with `{ id, body, createdBy, createdAt, expiresAt }` on the existing private `session-events:{sessionId}` topic;
  - return the standard result shape + the row.
  - `removeSessionNotice(sessionId, noticeId)` — authorize `isSessionOrganizer(sessionId)` first, then set `removed_at = now()` on a notice bound to that session, and broadcast the removal on the same channel (clients fall back to the load/visibility refetch).
- **Broadcast:** add `broadcastSessionNotice(sessionId, payload)` to `src/lib/broadcast.ts` (server-only), event name e.g. `session_notice`; add the payload type to the realtime subscribe options (`subscribeToOrganizerBroadcast` in `src/lib/realtime.ts`) following the existing pattern. Do **not** create a new channel.
- **Read path:** `getActiveSessionNotices(sessionId)` (service-role read, scoped by session id): returns non-expired, non-removed notices newest first, limited to the most recent few; nothing is returned once the session is not active. The player dashboard loads it on mount and refreshes on visibility/reconnect; the realtime event prepends/replaces. The TV board seeds notices through `getTvData` and picks up changes on its existing 15 s polling cycle — the wall-mounted TV is typically an anonymous viewer, and the private `session-events` channel is `authenticated`-only (`realtime.messages` policy), so TV cannot subscribe to that broadcast.
- **UI:**
  - Organizer: compose control in the header overflow / a small popover (subject to the Court Nights / command-center design tokens and 44px targets); list with remove.
  - Player: banner component (e.g. `SessionNoticeBanner`) at the top of the dashboard body, dismissible per notice id in component state (dismissal is local and resets on reload), toast on arrival for the realtime event (reuse the `useOrganizerBroadcast` listener).
  - TV: show latest active notice in the TV board (display-only invariant).
- **Realtime stability:** extend `useOrganizerBroadcast` with a `session_notice` handler using the existing ref pattern (`handleSessionNoticeRef.current`), no new subscription; the listener is additive and optional.

**Access & security**
- Only organizers/co-organizers can send/remove (gate via `isSessionOrganizer`).
- Plain text only — React escapes; no markdown/HTML/links rendering in v1 (prevents injection and moderation issues).
- Cap active notices and/or throttle to avoid spam from a compromised co-organizer. Notices stop being returned once the session closes or their TTL passes (no extra write on close needed).
- Broadcast module stays server-only; never add it to a `"use server"` re-export list. Read action returns only session-scoped notices.
- Do not put notice text in push notifications in v1.

**Edge cases**
- Session already closed / ended → sending returns a validation error; players who open a closed session don't see notices.
- Realtime miss on reconnect → the persisted row is fetched on load/visibility; no lost notices once loaded.
- Multiple notices active → show newest first, limit list; dismissing one shouldn't hide others.
- Expiry: filter `expires_at is null or expires_at > now()` at read time; cleanup can be lazy.
- Notice sent while a player is in a match alert takeover → the banner is on the dashboard below; also a toast on the existing channel so it's noticed.

**Acceptance criteria**
- An organizer can send a short notice; connected players show it within the realtime window and the TV picks it up on its poll cycle (≤15 s); a player who reloads or reconnects still sees the latest active notice(s).
- Non-organizers cannot call the send/remove action; the action returns the standard error shape.
- Notices expire or can be removed; none are shown once the session closes.
- `useOrganizerBroadcast` still handles the existing events without regression; no second realtime channel is opened.

**Test plan**
- Unit: notice validation/expiry helpers, `useOrganizerBroadcast` handler updates (existing tests extended), banner render states.
- Integration: action gate (organizer only; player/anon refused), row insert + read scoping, expiry filtering.
- E2E (optional): organizer sends notice → player dashboard shows banner → TV shows it.

**Open decisions**
1. Who can send: primary organizer only, or co-organizers too? (Recommend: both via the existing `isSessionOrganizer` gate.)
2. Max length and whether links are allowed (recommend plain text only).
3. Auto-expiry default (e.g. 15 min) vs manual removal only vs both.
4. Whether TVs/players show only the latest active notice or a short stack.
5. Read posture: server-action read (reuse TV-style public-by-session-id) vs RLS SELECT policy for session participants.

**Size / risk:** M. New table + one action pair + broadcast event + banner; security-sensitive (live text to all players/TV) so gate tests matter.

---

## 4. Sequencing (suggested)

The order below minimises schema churn and lets later features reuse earlier primitives. It is a proposal to validate against the team's priorities.

### Wave 1 — read-only UI, no table changes (fastest to ship)
1. **F-01** Matchup Card MVP (S–M) — pure front-end reuse of `useH2H` + `get_h2h_record`.
2. **F-10** Session Wrapped story + PNG share (M) — establishes the share-card primitive.
3. **F-09** Compare + Club superlatives (M) — reads stored wraps.
4. **F-13** Club Night Recap share (M) — can reuse F-10's canvasing; adds the public recap route.
5. **F-12** Player Career Page (M–L) — the biggest read-only build; may want the shared relationship read RPC that F-11 also needs. Resolve privacy first.

*(Order within Wave 1 is flexible; F-10 before F-13 lets F-13 reuse the PNG helper. F-12 and F-11 should share one relationship-read RPC design. No table or column changes in Wave 1: F-01, F-09, F-10 and F-13 need no migration at all; if F-12 adds a read RPC, that function still ships in a normal migration.)*

### Wave 2 — light schema / small interactions
6. **F-07** ETA + "I'm ready" (S–M) — one column, one action, one pure helper.
7. **F-16** Live notices (M) — one table, action pair, broadcast extension, banner. Do this before any other realtime-heavy item, as it extends the existing channel.
8. **F-11** Leaderboard lenses (M–L) — new read RPCs + hook/UI work; Δ and Momentum can land without F-05; Pick 'Em lens lands with F-05.

### Wave 3 — the new interaction loop
9. **F-05** Pick 'Em (M–L) — new table + RPC + settlement trigger; then wire its leaderboard lens via F-11.

### Suggested first cut for an implementation plan
- Decide the **Open decisions register** (§6) — most are product calls, a few are engineering guards to confirm in code.
- Then cut an implementation plan per wave: for each feature, tasks = migration (if any) → types → RPC/action + tests → hook/component + tests → e2e → docs/stamp. Keep Wave 1 items independent PRs so each is reviewable and revertible on its own.

---

## 5. New schema objects at a glance (all proposals — none applied)

| Feature | Object | Kind | Notes |
|---|---|---|---|
| F-07 | `queue_entries.ready_at timestamptz null` | Column | Player readiness ack; reset rules TBD |
| F-16 | `session_notices` table | New table | `id`, `session_id`, `body`, `created_by`, `created_at`, `expires_at`, `removed_at`; RLS on, no client policies (service-role actions only) |
| F-05 | `match_predictions` table | New table | `id`, `session_id`, `match_id`, `player_id`, `predicted_team`, `created_at`, `settled_at`, `is_correct`; unique `(match_id, player_id)` |
| F-05 | `submit_match_prediction` RPC | New function | Security definer + `search_path`; guards: participant, not in roster, match pending/not started |
| F-05 | settlement triggers (`matches` + `match_players`) | New trigger/function | Re-settle on completion/score edit; delete picks on cancel or when the predictor is seated in the roster |
| F-11, F-12, F-09 (v1.1) | relationship read RPC(s) | New read function | Read `player_rivalries` / `player_partnerships` with explicit club scoping/auth gate (service role, since RLS exposes only own rows) |
| F-12 | `get_player_career` (or composed reads) | New read action/RPC | Preferred single read RPC `get_player_career(p_club_id, p_player_id)`; or compose from existing views (live aggregate, not the matview) |
| F-13, F-10, F-09 | none | — | Read stored rows; share cards are pure client models |

Every schema change: add a migration file, apply by hand, record the prod stamp in `MEMORY.md`, update `src/types/database.ts` (`Row`/`Insert`/`Update` aliases and `Database` entry), and update the relevant `APP_MANIFEST.md` section.

---

## 6. Open decisions register

| # | Decision | Feature | Recommendation |
|---|---|---|---|
| 1 | MVP matchup scope: exact pairing only vs personal series | F-01 | Exact pairing MVP; personal series/partner chemistry follow-up |
| 2 | Pick 'Em lock rule | F-05 | Lock at match start (predict pending only) |
| 3 | Pick 'Em eligibility | F-05 | Queue participants only; not players in the match |
| 4 | Pick 'Em scoring & leaderboard threshold | F-05 | Accuracy %; min 3 picks; cancelled matches excluded |
| 5 | Readiness reset semantics | F-07 | Per next call: clear on leave/pause/match completion |
| 6 | ETA presentation | F-07 | Range + "estimate based on tonight's pace"; suppress when no basis |
| 7 | Compare shareability | F-09 | Local picker in v1; shareable `?compare=` later |
| 8 | Superlative set | F-09 | Stats-only v1 (games, win%, streak, point diff, top awards) |
| 9 | Wrapped story content & share format | F-10 | 5 chapters, 4:5 PNG + link; keep intro flow |
| 10 | Leaderboard lens placement | F-11 | Lens chips within each scope; add a fourth "Club" (all-time) scope for the relationship ledgers |
| 11 | Which leaderboard lenses v1 | F-11 | Session Momentum, Club Duos/Rivals, Monthly/Annual Δ; Pick 'Em with F-05 |
| 12 | Career page privacy | F-12 | Public unlisted like Wrapped — but needs explicit sign-off (or members-only) |
| 13 | Career page sections v1 | F-12 | Lifetime stats, top partner/rival, recent sessions, year links |
| 14 | Recap link visibility | F-13 | Public unlisted (Wrapped/TV posture) |
| 15 | Recap metrics + PNG timing | F-13 | 5–6 metrics; link v1, PNG v1.1 |
| 16 | Notice senders, length, expiry | F-16 | Organizers + co-organizers; 280 chars plain text; default 15-min expiry with manual removal |
| 17 | Notice read posture | F-16 | Server-action read scoped to session id (TV-style); no client policies at all |
| 18 | Notice display depth | F-16 | Latest active notice prominence; short list of others |

---

## 7. Out of scope (explicitly discarded)

The following earlier suggestions are **not** part of this plan and should not be implemented under it:

- Instant post-score recap / immediate personal recap card (earlier #2)
- Live personal quests / milestone ticker (earlier #3)
- Courtside crowd reactions / hype counter (earlier #4)
- Soft "rematch / partner up again" intent signal (earlier #6)
- Persistent Award Vault / badge collection (earlier #8)
- Live point-by-point scoring with live TV scoreboard (earlier #14)
- Session RSVP / "I'm in tonight" (earlier #15)
- "Play up" opt-in skill tier (earlier #17)
- Mini-event mode: King of the Court / round robin (earlier #18)

Also out of scope for this plan: wagering/money for Pick 'Em, Web Push for notices, any change to matchmaking behaviour, and any recompute of historical Wrapped rows.

---

## 8. What "ready to plan" means here

Before an implementation plan is cut, the team should:

1. Resolve or explicitly defer every item in **§6 Open decisions register** (or mark the affected feature as blocked on that decision).
2. Confirm the **read-scoping approach** for the relationship-ledger RPCs (F-11, F-12, F-09 v1.1) against the §3.8d rules — a single shared read module is preferable to three one-off endpoints.
3. Confirm the **privacy posture** for F-12 (and F-13's public links) as a product decision.
4. Confirm migration sequencing: F-07, F-16 and F-05 change tables/triggers; F-11 and F-12 (and F-09 v1.1) add read RPCs, which are functions and still ship as migrations. Each migration is hand-applied and stamped.
5. Confirm the validation and review workflow (§2) is applied per PR; tests land in the same commit (`git add` explicitly).

Once those are settled, each feature brief can be turned into an implementation plan with concrete tasks, files, migrations, and test IDs.
