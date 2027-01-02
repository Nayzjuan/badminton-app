# Interactive Features — Implementation Plan

- **Status:** reviewed against source and ready to implement. No feature code, migration, or production write has been made.
- **Source brief:** `docs/plans/INTERACTIVE_FEATURES_PLAN.md`. Where the two disagree, **this document wins**; §2 says why.
- **Scope:** F-01, F-05, F-07, F-09, F-10, F-11, F-12, F-13, F-16. The ideas discarded in brief §7 stay discarded.
- **Decisions:** all settled (§9). PR-12b has one launch condition: the leaked `service_role` key must be revoked before players can see each other's career pages.
- **Lifecycle:** delete each PR section when it ships. Delete this file and the brief when the last one does.

---

## 1. Sequence

One PR at a time, in this order. Each starts from fresh `origin/main` and is merged, migrated and verified before the next begins. Several PRs edit the same files (`match-alert.tsx`, `wrapped-shell.tsx`, `use-leaderboard.ts`, `use-organizer-broadcast.ts`), so parallel branches would conflict.

| PR | Feature | Delivers | Migration | Size | Depends on |
|---|---|---|---|---|---|
| 00 | — | Docs baseline, `MEMORY.md` headroom | no | S | — |
| 01 | F-01 | Matchup Card | **yes** (read function) | M | 00 |
| 02 | F-10a | Session share card (PNG) | no | M | 00 |
| 03 | F-10b | Session Wrapped story | no | M | 02 |
| 04 | F-09 | Night's best + Compare | no | M | 03 |
| 05 | F-13 | Night Recap | no | M | 02, 04 |
| 06 | F-07a | "I'm ready" | **yes** | M | 01 |
| 07 | F-07b | Queue ETA, gated by a backtest | no | M | 06 |
| 08 | F-16 | Live notices | **yes** | M | 07 |
| 09 | F-11a | Session Momentum lens + lens selector | no | S | 00 |
| 10 | F-11b | Club scope: Duos and Rivals | **yes** | M | 09 |
| 11 | F-11c | Monthly rank movement | no | S | 09 |
| 12a | — | Make member removal stick (security fix) | **yes** | M | 00 |
| 12b | F-12 | Career page, launched in stages | **yes** | L | 10, 12a |
| 13 | F-05a | Pick 'Em database layer, no UI | **yes** | L | 00 |
| 14 | F-05b | Pick 'Em player UI | no | M | 07, 13 |
| 15 | F-05c | Pick 'Em standings lens | **yes** | M | 09, 14 |

**Why this order**

1. Read-only features first: none of PRs 01–05 writes new data, and each is undone by reverting one commit.
2. PR-02 creates the canvas helpers that PR-05 reuses; PR-04's pure "night's best" model also feeds PR-05.
3. PR-06 follows PR-01 because both change the pending `MatchAlert` layout. PR-08 follows PR-07 because it reuses its session-access helper.
4. Pick 'Em goes last. It adds a trigger to `matches`, the most central table, so its database layer ships alone with nothing calling it.

PR-12a fixes a hole that exists today, so it can move up to any point after PR-00. Nothing depends on PR-12b: if its launch condition is not met, merge it at stage `self` and continue.

**Stop points:** after PR-05, PR-08 and PR-12b, check one real club night before continuing.

---

## 2. Accuracy review of the brief

Most of the brief's inventory (files, tables, RPCs, guard patterns) is correct. The items below are wrong, missing, or contradicted by production data. Data was read with SELECT-only queries on 2027-01-02, excluding hidden sessions.

### 2.1 What production data says

| Question | Result | Consequence |
|---|---|---|
| How often does the exact same 2v2 repeat? | 26 of 1,977 matches (1.3%) | The brief's F-01 MVP would show "first meeting" about 99% of the time |
| How often does a player have history with someone in the match? | Any: 78%. An opponent: 74%. Their partner: 40% | F-01 must lead with personal history |
| How long is a match? | Median 15.3 min; middle half 13.7–17.1; p95 21.4 | Regular enough to base an ETA on |
| Duration outliers? | 40 under 3 min, 16 over 45 min | Clamp or use medians, never means |
| How long between a player's games? | Median 16.6 min; middle half 12.4–23.4 | A range is honest; a single number is not |
| How long is a player on deck before playing? | Median 5.5 min; p10 about 9 s; p90 12.9 min | Pick 'Em and Ready must work in one tap |
| Pairs in the club with 5+ games | 101 partner pairs, 299 opponent pairs | A 5-game minimum still fills both lists |
| Completed matches without a winner | 0 | Settlement needs no tie rule, but must stay null-safe |
| Identity migrations | 692 rows, 559 followed by another | UUID links go stale; the resolver must follow chains |

### 2.2 Corrections

| # | Feature | Brief says | Actual | Plan |
|---|---|---|---|---|
| C1 | F-01 | Ship the exact pairing, add personal history later | See 2.1 | Personal history is the MVP; the exact pairing appears only when it exists. Read completed matches, not the ledgers, which can lag or partly include tonight |
| C2 | F-01 | All-zero record or error → first-meeting copy | `getH2HRecord` returns `null` for unauthenticated, no access **and** RPC error; a queue-only non-member gets zeros from RLS | Typed result; say "first meeting" only when history was actually read |
| C3 | F-05 | RPC guards: pending and not started | Omits drafts. An unpublished or held draft would be predictable by id, which reveals it | Require `is_published = true`. Do **not** require `is_held = false`: that generated column stays true after a held draft is published |
| C4 | F-05 | Only a seated player's own pick is deleted | Everyone else's pick stays attached to a lineup they never saw | Store the lineup with the pick; a changed lineup voids it |
| C5 | F-05 | Revert keeps settled picks | Stale `is_correct` while the match is live again | Revert clears settlement; completion settles again |
| C6 | F-05, F-16 | Not mentioned | PIN reconnect and guest merge repoint rows and delete the old profile. New foreign keys would lose rows or block reconnect | Move picks with a profile trigger; notice author is `ON DELETE SET NULL` |
| C7 | F-07 | Ready button in `QueueStatus` | An on-deck player sees the full-screen `MatchAlert`, not `QueueStatus` | Put the button in the pending `MatchAlert` |
| C8 | F-07 | Clear `ready_at` in each action | Many SQL and TypeScript paths change queue status | One `BEFORE UPDATE` trigger |
| C9 | F-07 | ETA from players ahead ÷ courts | The engine is not first-in-first-out | Simulate court releases, show a range, and ship only if the backtest passes |
| C10 | F-07 | Player "leaves / pauses" clears readiness | On-deck players cannot self-leave, and pausing is organizer-only | Covered by the same trigger |
| C11 | F-09, F-13 | "Longest streak" | `session_wrapped_stats.win_streak` is the night's **maximum**; the leaderboard's `win_streak` is the **current** streak | Label them "Best run" and "On a run" |
| C12 | F-09 | "Club superlatives" | The data is one session | Call it "Night's best" |
| C13 | F-09, F-13 | Stored rows are the source | `resolveScoreCorrection` changes a score without refreshing ledgers or Wrapped | PR-04 makes it refresh closed sessions; open ones refresh at close |
| C14 | F-10 | Preserve "see all awards" | It does not exist; the shell shows the top six | Build it |
| C15 | F-11 | Absent last period → "NEW" | The monthly action applies a minimum-games filter, so a regular can look new | Compare against the unfiltered previous month |
| C16 | F-11 | Annual Δ in v1 | `ANNUAL_LEADERBOARD_PLAN.md` deferred it on purpose | Monthly only |
| C17 | F-11 | `rank_movement` is ready to use | `null` is documented as "new entrant" but used as "not applicable", and the renderers disagree on it | Explicit union type |
| C18 | F-11 | Lists ledger pairs | Ledgers store each pair twice, once per direction | One row per pair in both lists |
| C19 | F-12 | Stable URL by player UUID | UUIDs change on reconnect | Resolve through `identity_migrations` and redirect |
| C20 | F-16 | `isSessionOrganizer(sessionId)` | The signature is `(userId, sessionId)` | Use the real one |
| C21 | F-16 | Payload includes `createdBy` | It would put a profile UUID in a public TV payload | Omit it |
| C22 | F-16 | TV picks it up through `getTvData` | `useTvBoard` currently keeps only `matches` from that result | Change the hook and board props too |
| C23 | F-12, F-13 | New public routes | `PwaNavBar` hides only on `/wrapped/`, and `isYearWrappedRefreshPath` defaults to true | Update both, with tests |

---

## 3. Rules for every PR

`CLAUDE.md` applies in full. The parts that are easy to miss:

**Start:** `git fetch origin && git switch -c <branch> origin/main`. Read the relevant guide in `node_modules/next/dist/docs/` before touching routes, metadata or caching.

**Migrations**
1. The filename sorts after the newest file in `supabase/migrations`. SQL comments are ASCII.
2. New functions set `search_path`. Grant `service_role` first, then revoke from `public, anon, authenticated`.
3. New tables enable RLS and declare grants explicitly.
4. Confirm the project is `usxftpexoimletqmrggb` before applying anything.
5. Order: test locally → PR approved → **apply to production → verify with `list_migrations` and one read query → merge**. Every migration here is additive, so the old code runs safely against the new schema.
6. In the same PR: update `src/types/database.ts`, the relevant `APP_MANIFEST.md` section, and the `MEMORY.md` ledger.

**Before merge**
1. `npx tsc --noEmit`, `npm run lint`, `npm run test:unit`; `npm run build` when routes, config or dependencies change.
2. `npm run test:integration` for any PR with a migration.
3. Commit with explicit pathspecs; then `git status --porcelain -- src tests` is empty.
4. Review gate: at most two rounds, every finding fixed.
5. `gh pr merge <n> --squash`, never `--delete-branch`.

**E2E runs against the live production sandbox session.** Run only the named scenario, never during a club night.

**Rollback:** revert the PR. Leave additive columns and tables in place. PR-13 has its own off switch.

---

## 4. Design direction (/impeccable)

Design context comes from `PRODUCT.md` and `.impeccable.md`. Existing fonts and tokens are kept; the skill's font rejection list does not override an established identity.

**The scene:** someone holding a racket, phone in one hand, under bright hall lights, glancing for two seconds between games. That decides most questions below.

| Surface | Register | Means |
|---|---|---|
| Player live (F-01, F-05, F-07, F-16 banner) | Stadium scoreboard | One fact dominant, one action, readable at arm's length |
| Story and share (F-10, F-13 card) | Broadcast graphics | Expressive type, one idea per chapter |
| Reading (F-09, F-11, F-12, F-13 page) | Timing sheet | Aligned columns, tabular numerals, rules instead of cards |
| Organizer (Ready mark, notice composer) | Command center | `cc-*` tokens, dense, no decoration |

**Applies everywhere**

- **Hierarchy:** the position number, court call and score entry always outrank a new feature. If a new element competes at 360 px wide, the new element shrinks.
- **Color:** amber = you / on deck, emerald = success, sky = Team A, amber = Team B. Never color alone: pair it with a word or shape. In the amber `MatchAlert`, use its existing ink colors, not new accents.
- **Structure:** hairlines and spacing, not boxes. No nested cards, side stripes, gradient text, glass, or neon outside VIP.
- **Type:** Barlow Condensed italic for numerals, JetBrains Mono for stat columns, Inter for text. `font-command` falls back to Inter on club `(full)` routes, so check organizer work there.
- **Motion:** 150–250 ms, transform and opacity only, to show a state change. Only the Wrapped story gets choreography. Reduced motion shows the final state at once.
- **Touch:** 44 px minimum, with live-player actions in the lower half of the screen.
- **States:** every control has default, focus, pressed, pending, failed and disabled. Every list has loading, empty and failed. A failure never looks like an empty result.
- **Accessibility:** WCAG AA contrast, visible focus, real buttons. Use `aria-live="polite"` for notices and pick results, never for the ETA.

**Visual check per UI PR:** 360×640, 390×844 and desktop; light and dark where the surface supports both; reduced motion; a 24-character name; and an organizer board at 1280 px. Attach screenshots to the PR.

---

## 5. PRs 00–05: read-only features

### PR-00 — Baseline
Branch `chore/interactive-features-baseline`

The edits are already in the working tree: the `court_release_occupancy` stamp was checked against production, and closed `MEMORY.md` entries were moved to `docs/archive/MEMORY_HISTORY.md` to make room under the 40,000-byte cap.

1. Carry those two files, the brief and this plan to the new branch.
2. Run `npm run docs:index` and commit with explicit pathspecs. Leave the other untracked files alone.

**Done when:** the commit hook passes and the PR contains only documentation.

### PR-01 — F-01 Matchup Card
Branch `feat/matchup-card`

**Player sees:** one line inside `MatchAlert`, under the roster, with the strongest true fact. At most one supporting line.

| Priority | Condition | Copy |
|---|---|---|
| 1 | This exact 2v2 was played before | "Same four as before. You lead 2–1." |
| 2 | 3+ games against an opponent | "You're 4–2 against Marco." |
| 3 | 3+ games with this partner | "You and Ana: 5 wins in 8." |
| 4 | 1–2 games with either | "Met Marco once. You won." |
| 5 | History was read and is empty | "First time on court with these three." |
| — | Loading, failed or no access | Nothing |

With several qualifying opponents, choose the most games, then the most recent. Numbers are live and include tonight's completed games.

**Migration:** `get_player_matchup(p_match_id, p_player_id)`, service role only, read-only. It returns games, wins and last result for the player with each other person on that match's roster, split by partner and opponent, plus the exact pairing. It counts completed matches in the same club and skips hidden sessions other than the current one. Why not existing sources: the ledgers refresh at session close *and* after some corrections, so they can be stale or partly include tonight; `v_match_history` gives teammates and opponents as display names only, without ids.

**Tasks**
1. `src/lib/matchup-story.ts`: pure `buildMatchupStory(input)` implementing the table, with the record oriented to the viewer's team.
2. `src/app/actions/matchup.ts`: `getMyMatchup(matchId)`.
   - Authenticate, then confirm the caller is on the roster of that **published** match before reading anything else.
   - Call `get_player_matchup` with the match id and the caller's own id. Never accept a player id from the client.
   - Return `{ status: "ready", ... }` or `{ status: "unavailable" }`. Never turn an error into zeros.
3. `src/hooks/use-matchup.ts`: keyed on match id plus sorted roster, guarded by `fetchSeq`.
4. `src/components/player/matchup-line.tsx`, rendered in the pending and in-progress layouts. `MatchAlertPresence` stores its exit snapshot only when the match status changes, so a story that loads later would vanish during the exit. Keep the latest props for the same status in the snapshot. PR-06 relies on this too.
5. Leave `useH2H`, `getH2HRecord` and the organizer's `H2HStrip` unchanged.

**Tests:** every row of the priority table; ties; orientation when the viewer is Team B; `unavailable` renders nothing; non-roster caller and unpublished match refused; a roster swap refetches; a story that loads after mount survives the exit animation; two players with the same name stay separate; a game finished earlier tonight is counted; score entry and court call keep their position.

**Done when:** at 360×640 the line never pushes score entry or the court name off screen.

### PR-02 — F-10a Session share card
Branch `feat/session-share-card`

**Tasks**
1. `src/lib/session-wrapped-share-card.ts`: pure model with name, session and date, W–L, games, win %, rank, point difference and up to three awards. Reuse `fitShareCardText`.
2. `src/components/wrapped/share-canvas.ts`: generic helpers (font readiness, text fitting, blob export, share or download) **copied** from `year-wrapped-share.ts`. Do not refactor Year Wrapped in this PR.
3. `session-wrapped-share.ts`: draw the 1080×1350 card.
4. Share control in `WrappedShell`: one primary "Share", with "Save image" and "Copy link" as secondary. Use native share with a file when `navigator.canShare` allows it, otherwise download. Build the link from the canonical route, not `window.location.href`, so `?recap=1` does not leak into shared links.

**Design:** a scoreboard, not a shrunken web page. The W–L record fills the upper half; awards are a typeset list; the club name signs it off. A 0-game player gets no image option.

**Tests:** zero, one and many awards; long, emoji and CJK names; cancelled share is silent; failed share falls back to download; canonical link from both route families.

### PR-03 — F-10b Session Wrapped story
Branch `feat/session-wrapped-story`

**Chapters**
1. **The night:** record and session name.
2. **The numbers:** win %, points, difference and rank, with count-up.
3. **The awards:** top three by rarity, then "See all N awards" expanding the full list in place.
4. **The people:** partner and nemesis from `award_data`. Omit the chapter when there is no data.
5. **Every match:** the existing recap, then share and Done.

**Tasks**
1. `src/lib/session-wrapped-story.ts`: pure chapter selection, so empty chapters are never rendered.
2. `src/components/wrapped/wrapped-story.tsx` with its own styles. Reuse `use-count-up`; copy Year Wrapped's navigation pattern.
3. Swap the body in `WrappedShell`. Keep `WrappedIntro`, `?recap=1`, and the Done → `dismissWrappedIntro` behavior.
4. Keep award cards' inline styles, which image capture depends on.

**Tests:** chapter selection for 0 games, no awards and 7+ awards; keyboard and screen-reader navigation; reduced motion shows final numbers; `wrapped-shell-dismiss.test.tsx` and `scenario-d` still pass.

**Done when:** every award and every match is reachable without the animation finishing.

### PR-04 — F-09 Night's best and Compare
Branch `feat/wrapped-compare`

**Tasks**
1. **Fix stale wraps first (C13), as its own commit.** Move the private `refreshLedgersAfterMatchCorrection` out of `match-lifecycle.ts` into a `server-only` module in `src/lib/`. Do **not** export it where it is: that file is `"use server"`, so an export becomes an endpoint with no authorization. `updateMatchDetails` keeps its current behavior; `resolveScoreCorrection` calls the helper only when the session is closed, because closing an open one refreshes everything anyway. A refresh failure is logged and does not undo the saved score.
2. `src/lib/night-best.ts`: pure. Most games, best win % (3+ games), best run (2+), biggest point difference (above 0). On a tie, show up to two names, then "+N". Order ties by display name, then id.
3. `src/lib/wrapped-compare.ts`: pure comparison rows, coercing numeric strings, ending with each player's rarest award.
4. `src/app/actions/wrapped-social.ts`, public by session id like Wrapped:
   - `getNightBoard(sessionId, clubSlug?)` returns participants and night's best.
   - `getWrappedComparison(sessionId, playerA, playerB)`, where both must have a stored row in that session.
   - Both select only `id` and `display_name` from `profiles`.
5. UI in the story, before the sign-off. "Compare with…" opens a searchable list in place. Both players then share one table: name A | metric | name B.

**Design:** mark the better value with weight and a small marker, not green and red. This is friends comparing a night, not a verdict. Rank reads "3rd of 24".

**Tests:** ties, thresholds, string coercion, club mismatch, outsider id refused, no stored rows hides the section; a closed-session correction updates Wrapped, and one on an open session does not call the helper.

**Not in v1:** shareable compare URLs and public all-time head-to-head.

### PR-05 — F-13 Night Recap
Branch `feat/night-recap`

**Tasks**
1. `src/lib/night-recap.ts`: pure. Players, matches, total points, widest win, plus `night-best` and up to three rare awards. Milestones come from stored `award_data`, not `club_milestones`.
2. `src/lib/night-recap-data.ts`: `server-only` loader using the service client. It checks that the session belongs to the club and is closed.
3. Route `src/app/c/[clubSlug]/recap/[sessionId]/page.tsx`, **outside** the `(app)` and `(full)` groups because those require membership. Include metadata and `robots: noindex`.
4. Add `clubRecap(slug, sessionId)` to `club-paths.ts`. Hide `PwaNavBar` on `/recap/` and exclude it in `isYearWrappedRefreshPath`.
5. `SessionRecap` header: "Share night recap" and "Preview".
6. PNG card using PR-02's `share-canvas.ts`.
7. Names link to that player's Wrapped; the footer links to the public session leaderboard.

**Design:** a printed results sheet. Date and club as masthead, three totals in one line, then a ruled list of names and feats. No tile grid of big numbers. Organizer buttons use `cc-*` tokens.

**Tests:** empty night, cancelled matches excluded, open session and wrong club return 404, hidden session still opens by link, logged-out access works, no `profiles` columns beyond the name, `closeSession` unchanged.

---

## 6. PRs 06–08: live features

### PR-06 — F-07a "I'm ready"
Branch `feat/player-ready`

**Migration**
1. `ALTER TABLE queue_entries ADD COLUMN ready_at timestamptz`.
2. `BEFORE UPDATE OF status, is_paused` trigger: set `ready_at := NULL` when the new status is not `on_deck` or the player is paused. This covers SQL paths, actions, kicks and session close.
3. Recreate `v_queue_full_with_wait_time` from its **latest** definition, with `ready_at` as the last column, then set `security_invoker = true` and its grants again.

**Tasks**
1. Add the field to the types and to the optimistic `QueueEntry` literal in `use-queue.ts`.
2. `setMyReady(sessionId, ready)` in `queue.ts`: authenticate with `auth.getUser()`, then write with the service client, because client UPDATE on `queue_entries` is revoked. One update bound to the caller's id, the session, `status = 'on_deck'` and not paused. On zero rows, re-read the caller's row: paused says "You're paused. Ask the organizer.", otherwise "You're not on deck any more."
3. Pending `MatchAlert`: full-width button in the free space at the bottom. Optimistic, with rollback on failure.
4. Organizer: add `ready_at` to `ReuseQueueRow` and pass it from `OnDeckPanel`'s existing `queue` prop through `SortableCard` to the roster. Do not add a query or a channel.

**Design**
- Player: "I'm ready" becomes "Ready. Organizer can see it." Tapping again undoes it. The button keeps its size so nothing shifts.
- Organizer: a small check beside each ready player and "3/4 ready" on the card. Absence shows nothing: a player who has not tapped is not a problem to flag.

**Tests**
- Integration: on deck → ready → playing → waiting → on deck again, asserting `ready_at` is null the second time. Drive it with the real RPCs. Also cover kick, pause and close; another player's row is untouched; the view still enforces RLS.
- Unit: double tap, failure rollback, both zero-row messages, and a ready state set after mount surviving the overlay's exit.

### PR-07 — F-07b Queue ETA
Branch `feat/queue-eta`

**Method:** `src/lib/queue-eta.ts`, pure and deterministic.
1. Use tonight's **median** duration after dropping matches under 3 or over 45 minutes. With fewer than 5 samples, use 15 minutes.
2. Each court frees at `started_at + duration`. If already overdue, assume 2 more minutes.
3. Seat on-deck matches first, then groups of four from the waiting list in displayed order.
4. Return the range covering the player's group and the next one, rounded to 5 minutes and at least 5 minutes wide.
5. Return a reason instead of a number when paused, drafted, on deck, no open courts, or fewer than four waiting players.

**Gate: backtest before any UI.** `scripts/backtest-queue-eta.ts` replays past sessions from `matches` and `queue_status_events`, read-only. Queue audit data starts on 2026-08-20 and logs only status **updates**: take the first wait from `queue_entries.created_at` and later ones from match completion. Pauses are not logged, so drop waits over 60 minutes and report how many were dropped. Sample each player's state once per waiting spell and compare with the actual start.

| Measure | Pass |
|---|---|
| Actual start falls inside the range | 70% or more |
| Median range width | 12 minutes or less |
| Called more than 5 minutes **earlier** than the range | 10% or less |

The third matters most: an early call is the one that makes a player miss a game. If the gate fails, tune on half the sessions and re-test on the other half. If it still fails, ship only "Games usually run about 15 min here" and record the result. **Do not loosen the thresholds to pass.**

**Build regardless of the gate:** `canReadSession(userId, sessionId)` in a `server-only` module, true for an organizer, a player with a queue row, or an active member of the session's club. No existing TypeScript helper covers all three. Any read error returns false.

**Tasks after the gate:** `getSessionPace(sessionId)` action, gated on `canReadSession`, returning median and sample count; refetch when a match completes; show in `QueueStatus`; recompute every 30 s without animation.

**Design:** the position number stays the hero. Beneath it: "About 10–20 min", and "Estimate. The organizer may call you sooner." No countdown: a ticking clock is a promise.

**Tests:** 0, 1 and 4 courts; overdue matches; outliers; small sample; stale clock; every suppression reason.

### PR-08 — F-16 Live notices
Branch `feat/session-notices`

**Migration:** `session_notices`
- `id`, `session_id` (cascade), `body` (trimmed length 1–280), `created_by` (**nullable, `ON DELETE SET NULL`**), `created_at`, `expires_at` (not null), `removed_at`.
- Partial index on `(session_id, created_at DESC) WHERE removed_at IS NULL`.
- RLS on, no client policies, service role only. Not added to the Realtime publication.

**Tasks**
1. `src/lib/session-notice.ts`: pure validation and active filter. Strip control characters and collapse line breaks.
2. `src/app/actions/session-notices.ts`:
   - `sendSessionNotice`: authenticate → `isSessionOrganizer(user.id, sessionId)` → require an active session → at most 3 active notices and 1 per 10 seconds → insert.
   - `removeSessionNotice`: same gate; the update is bound to both the notice and the session.
   - `getActiveSessionNotices`: requires `canReadSession` from PR-07. Returns `id`, `body`, `createdAt`, `expiresAt` only.
   - `isSessionActive` returns true on a read error, so use a strict check when sending.
3. `broadcastSessionNotice` in `broadcast.ts`, sent inside `after()`, for both sent and removed.
4. Add `onSessionNotice` to `OrganizerBroadcastHandlers` and pass it through `useOrganizerBroadcast` with the existing ref pattern. No new channel.
5. `use-session-notices.ts`: load on mount, on visibility and on reconnect; merge broadcasts by id; drop expired ones with a timer. Players who cannot join the private channel still get them on load and refocus.
6. TV: add notices to `getTvData`, then to `useTvBoard` and `TvBoard`.
7. Surfaces: composer in the organizer header, `SessionNoticeBanner` above the player tabs, and one line inside `MatchAlert`, because the overlay hides the banner.

**Design**
- Composer: text field, duration (15 min / 1 hour / Until close) and "Send to everyone". Show the character count only in the last 40. Active notices sit beneath with Remove. "Until close" stores 12 hours; closing hides it earlier.
- Player: full-width strip with the message as the headline and its age. Dismiss hides it on that device until reload. **No toast as well**: one message, one place.
- TV: a bottom band, one notice at a time, sized to read across the hall. It must not cover a court.

**Tests:** co-organizer allowed, player and anonymous refused; another session's notice cannot be removed; expiry, removal and close each hide it; broadcast before load does not duplicate; **PIN reconnect of the author succeeds**; existing broadcast events unaffected; no author id in the TV payload.

---

## 7. PRs 09–12: standings and career

### PR-09 — F-11a Lens selector and Momentum
Branch `feat/leaderboard-momentum`

1. Add `lens` to `useLeaderboard`, keyed `(scope, lens, period)` under the existing `fetchSeq`. Changing scope resets to Standings. Hide the selector when a scope has one lens.
2. Momentum re-sorts the session rows already loaded by current `win_streak`, then wins, then name. No new request. List only streaks of 2+.
3. **Design:** a quiet text row under the scope tabs, so there are not two equal tab bars. The streak takes the numeral column; the record moves to secondary. Empty: "No one's on a run yet. Two straight wins gets you here."

**Tests:** Standings output unchanged on all scopes; order and ties; keyboard use; logged-out session board still works; `scenario-n`.

### PR-10 — F-11b Duos and Rivals
Branch `feat/club-relationships`

**Migration:** two service-role-only read functions over the ledgers.
- `get_club_duos(p_club_id, p_min_games, p_limit)`: one row per pair (`player_id < partner_id`), ordered by win rate, then games.
- `get_club_rivalries(p_club_id, p_min_games, p_limit)`: one row per pair, leader first, ordered by games played, then closeness.

**Tasks**
1. `getClubRelationships(clubSlug)`: authenticate → resolve the club → require active membership → then call the functions. An unknown or unauthorized slug is refused. Do not copy the monthly board's fallback to all visible clubs.
2. Add a fourth scope, "Club", on club routes only. Lenses: Duos and Rivals. Minimum 5 games, top 20.
3. Check the scope tabs at 360 px. If four do not fit, shorten labels instead of scrolling.

**Design:** pairs are the unit, so no podium and no "You" strip. Highlight pairs that include the viewer. Rivals read "Marco 9–6 Ana", most-played first. The brief's "most feared" list would publicly rank who loses most, so it is not used. Footer: "Updated when a session closes."

**Tests:** both directions give one row; non-member, logged-out and other-club access refused; browser roles cannot execute the functions; threshold and tie order.

### PR-11 — F-11c Monthly movement
Branch `feat/monthly-movement`

1. Replace `rank_movement: number | null` with `{ kind: "none" } | { kind: "new" } | { kind: "moved"; by: number }`. Update `LeaderboardRow`, `AnnualLeaderboardRow`, `src/lib/annual-leaderboard.ts`, all row renderers, `YouStrip` and test fixtures. Two things `tsc` will not flag: `LeaderboardPage` passes `showMovement={false}`, which must become true for the monthly scope only, and the hero card does not show movement today. `YouStrip` is not rendered anywhere, so update it for types only; the live "You" strip is inline in `StadiumLeaderboard`, whose top three use `PodiumCell`. Add movement to both.
2. Read the previous month with the same RPC, client and club filter. Rank it with the same minimum. Use its **unfiltered** rows to decide "new".
   - Ranked in both → `moved`.
   - No games last month → `new`.
   - Played last month but below the minimum → `none`.
3. January compares with December. If the previous month fails or is empty, hide the column and keep the board.
4. Label it "vs December". While the month is running, add "so far".

**Design:** "▲4", "▼2", "–", "New". Arrows and numbers carry the meaning. Use the same four forms in rows, the hero and the "You" strip.

**Tests:** all three kinds, year boundary, previous-read failure, session and annual boards unchanged.

### PR-12a — Make member removal stick
Branch `fix/member-removal`

**Problem today:** `ensureClubMembershipById` reactivates a removed member with their old role. A removed **admin** who opens a join link is an admin again. Admin invites they created earlier also still work.

**Migration**
- Table `career_page_access`: `club_id`, `player_id` (both cascade), `page_hidden` and `view_revoked` (both default false), primary key `(club_id, player_id)`. RLS on, no client policies, service role only. A missing row means both are false.
- `remove_club_member(...)`, service role only, one transaction: deactivate, set `view_revoked`, set the role to `member`, delete their unused `club_invites`.
- `restore_club_member(...)`, service role only, one transaction: reactivate and clear `view_revoked`. It restores them as `member`; an admin can promote them again.
- Identity: move the row with a profile trigger on the `sync_year_wrapped_identity` pattern, covering reconnect and guest merge. Move only when the target profile exists. On conflict **true wins** for both flags.
- Backfill `view_revoked = true` for members who are inactive now, unless `deactivation_kind` is `'self'`. Check the production values first. Anyone who was removed and has already rejoined cannot be detected, so ask the club owner to review the member list once.

**Tasks**
1. `removeMember` and `restoreMember` keep their current permission checks and call the functions. `leaveClub` does not set the flag.
2. Members who rejoined while flagged are active, so Restore is not offered. Add "Allow career pages" for them in the admin panel, with the same permission check.
3. Rejoining by link still works for playing. It gives the `member` role and leaves the flag set. Accepting an invite while flagged also gives `member`.

**Tests:** removed admin rejoins as member by link and by invite; their old invite fails on a second account; leaving voluntarily and rejoining sets no flag; a failure in any step changes nothing; flags survive reconnect and guest merge, including a conflict and an organizer whose old profile is kept.

### PR-12b — F-12 Career page
Branch `feat/player-career`

**Why "club members only" is not enough by itself**

| Gap found in the code | Closed by |
|---|---|
| Joining through a session link or QR creates a membership, so anyone holding a join link becomes a "member" | Rule 1: you must have played here |
| A removed member who uses a join link again is reactivated | PR-12a and rule 2: removal revokes viewing until an admin allows it |
| Next.js layouts do not re-run on client navigation, so the `(app)` layout check alone can be stale | The check lives in the data loader |
| Players never agreed to a lifetime page | Each player can hide theirs, and sees it before anyone else does |
| The leaked `service_role` key bypasses every rule in the app | Launch condition below |

**Who can open a page**
1. An active club member with at least one completed, non-hidden match in this club. **Owners and admins get no exemption**, so an admin invite opened on a new account reveals nothing.
2. Whose viewing has not been revoked.
3. And the page's owner has not hidden it. A player can always open their own page while they are an active member.

On 2027-01-02 data, all 337 players with games pass rule 1, and the 7 active members without games do not.

**Migration**
- `get_player_career(p_club_id, p_viewer_id, p_player_id)`, service role only. It applies all three rules **and** reads the data in one call, so no caller can skip the check. It returns JSON: live totals, current streak, year rows, last 10 sessions, top partner and top rival. Hidden sessions are excluded. If a partner or rival has hidden their page, use the next one.
- `resolve_player_id(p_player_id)`, service role only. Follows `identity_migrations` whenever the id's newest row lists it as `old_id`, **even if that profile still exists**, because an organizer who reconnects mid-session leaves an empty old profile behind. Otherwise returns the input. The result must have a live profile, or null. Cycle guard and depth limit; check the longest real chain first.

**Tasks**
1. `src/lib/player-career-data.ts`, `server-only`, the only caller of the function. The viewer id comes from `auth.getUser()`, never from the URL. Any error refuses access. Do not cache results across requests.
2. Route `/c/[clubSlug]/players/[playerId]` inside the `(app)` group. Redirect old ids only **after** access is granted, so the redirect reveals nothing.
3. Hidden, unknown, and never-played-here players all return the same "This page isn't available". A viewer who has not played yet sees "Play your first game here to see career pages", whichever id they tried.
4. The page title is always "Player career", with no name, stats or image in the metadata. Add `noindex`. Chat apps are not signed in, so their previews show the site default.
5. "Hide my career page" on the player's own page, as a server action bound to the caller's id. It writes `page_hidden` and applies on the next page load.
6. `CAREER_PAGE_STAGE`, server-only: `off` (default), `self`, `club`. An unknown value means `off`. Changing it needs a redeploy.
7. Add `clubPlayer()` to `club-paths.ts`. Link from club leaderboards and the player's own `/play`. Do **not** link from public Wrapped or recap pages.
8. Year Wrapped links only for a **published** year with a stored row. "Copy link" says "Only players in this club can open it."

**Launch**

| Step | Stage | Move on when |
|---|---|---|
| 1 | `off` | Migration applied; access tests pass |
| 2 | `self`, for at least two club nights | Players have been told about the page and the hide setting |
| 3 | `club` | The `service_role` key is revoked **and** the check below passes |

**Check before `club`, on production:** open one real link as logged out, a fresh join-link account with no games, a removed member who rejoined, and a normal player. Only the last may see data. Repeat with a hidden page: nobody but its owner may see it.

**If something goes wrong:** set the stage to `off` and redeploy. Links stop showing data but are not broken: the same address works again when the stage is restored.

**What this cannot prevent:** a player who is allowed in can still take a screenshot. Session Wrapped, published Year Wrapped and the session leaderboard also remain public by link, as today; hiding a career page does not hide them, and the setting should say so. This is why the page shows only badminton results and a display name.

**Design:** the back of a player card. Name and lifetime record lead, then a year table, partner and rival as two sentences, and recent nights as a list. No tiles, no charts. The hide setting sits at the bottom of your own page as a labelled switch: "Visible to players in this club". Footer: "Partner and rival update when a session closes", because totals are live and those two are not.

**Tests**
- Integration, one per viewer: logged out, member of another club, joined but never played, only played in a hidden session, removed, removed then rejoined, restored, normal player, admin without games (refused).
- Hidden page refused to players **and** admins, allowed to its owner; still hidden after reconnect and after guest merge, including a conflict.
- Browser roles cannot execute the functions or read the table.
- Hidden, unknown and never-played ids give identical responses; the preview never contains a name.
- Each stage, plus an unknown stage value; a database error refuses access.
- Chained, cyclic and unknown ids; no PIN, email or other club in the payload.

---

## 8. PRs 13–15: Pick 'Em

### PR-13 — F-05a Database layer
Branch `feat/pickem-db`. Nothing calls it yet.

**Table `match_predictions`**
- `id`, `session_id`, `match_id` (both cascade), `player_id` (cascade), `predicted_team`, `lineup_a uuid[]`, `lineup_b uuid[]`, `created_at`, `updated_at`, `settled_at`, `is_correct`.
- Unique `(match_id, player_id)`; index `(session_id, player_id)`. RLS on, no client policies, not in the Realtime publication.

| State | `settled_at` | `is_correct` |
|---|---|---|
| Open or locked | null | null |
| Right or wrong | set | true / false |
| Void | set | null |

**`submit_match_prediction(p_actor_id, p_match_id, p_team, p_lineup_a, p_lineup_b)`**, service role only. The action supplies the actor from `auth.getUser()`.
1. Lock the match row with `FOR SHARE`, so a pick cannot slip in while the match starts.
2. Require pending, published, and an active session. A published cross-court match still has `is_held = true` and must accept picks.
3. Require the actor to have a `queue_entries` row that is not `left`, and not to be on the roster. Read that row without locking it; locking both tables could deadlock with the queue RPCs.
4. Require the lineup the player **saw** to equal the current one, otherwise return `lineup_changed`.
5. Upsert the pick with that lineup.

Steps 2 and 3 return the same "not open" error, so the function cannot be used to discover drafts.

**Settlement trigger** on `matches`, `AFTER UPDATE OF status, team_a_score, team_b_score`. Its function is `SECURITY DEFINER` with a fixed `search_path`: organizers can update `matches` directly, and with invoker rights the write would be denied and the exception block would hide it.

| Change | Effect |
|---|---|
| → `completed` with a winner | Lineup matches: settle right or wrong. Lineup changed: void |
| → `completed` without a winner | Void |
| Score edited while completed | Re-settle right/wrong picks; void stays void |
| `completed` → `in_progress` | Clear settlement |
| → `cancelled` | Void |
| Match row deleted | Cascade |

- Compare lineups as sets, because array order is not stable.
- A swap needs no trigger on `match_players`: the stored lineup no longer matches, which also covers a predictor being seated in the match.
- Post-completion record fixes leave picks alone.
- The body runs in an exception block that raises a warning. **A Pick 'Em fault must never stop a match from completing.**

**Identity:** follow the `_move_year_wrapped_identity` precedent. When a profile is replaced, move its picks (on conflict keep the survivor's) and replace the old id inside `lineup_a` and `lineup_b` of **every** pick, settled ones included, because a reverted match is checked again. Move only when the target profile exists. Cover both `migrate_player_identity` and `merge_guest_play_into_profile`.

**Off switch:** `ALTER TABLE matches DISABLE TRIGGER <settlement trigger>`. Put the exact command in the migration header.

**Integration tests, using the real RPCs, no hand-set lifecycle columns**
- pending → picked → started → completed → settled.
- Settled → score flipped → re-settled. Settled → reverted → cleared → completed again.
- Cancel, clear on-deck, and session close.
- Swap before the start; swap during play; predictor seated.
- Unpublished drafts, held or not, refused with the same error as an unknown match.
- Held draft → ready → published → pick accepted.
- Settled → predictor or rostered player reconnects → reverted → completed: still right or wrong, not void.
- Two connections: a pick racing the start.
- Reconnect and guest merge with open and settled picks, including a conflict and a reused old id.
- An organizer's direct update settles picks too.
- A forced error inside the trigger still lets the match complete.

**After applying:** complete one sandbox match, then confirm no warnings in the logs.

### PR-14 — F-05b Player UI
Branch `feat/pickem-ui`

1. `src/app/actions/predictions.ts`: `submitPrediction`, and `getPickBoard(sessionId)` returning open matches, the caller's picks and recent results. Authenticate, require `canReadSession` from PR-07, and return only **published** pending matches. It never returns other players' picks or counts.
2. `src/hooks/use-pick-board.ts`: `fetchSeq`; refetch from the existing match subscription; no new channel.
3. Put the picker on the on-deck cards in Live Courts, where the lineups already are. `CourtMatchCard` is private to `live-courts-tab.tsx` and player-only, so wrap it there. `TeamsGrid` is shared with the organizer: any new prop is optional and its defaults do not change. My Status gets one line, "2 matches to call", only for waiting players, below position and ETA.
4. Server flag `PICKEM_ENABLED`, default off. Turn it on after one sandbox run.

**Design:** the two team halves of the card are the two buttons, with no separate form or confirm step. Half the on-deck windows are under 5.5 minutes, so one tap must be enough. Tapping the other side switches.

| State | Copy |
|---|---|
| Open | "Who takes it?" |
| Picked | "Your pick" on that side |
| Started | "Locked in" |
| Right / wrong | "Called it" / "Not this time" |
| Void | "Lineup changed. Pick didn't count." or "Match cancelled. Pick didn't count." |
| Picked match disappeared while pending | "Match cancelled. Pick didn't count." |
| Lineup changed before the start | "Lineup changed. Pick again." |
| Tapped too late | "Match already started." |

Clearing an on-deck match **deletes** it and its picks, so the client must notice that a picked match has gone and show the cancelled message once. After a reload it is simply absent.

No coins, odds, confetti or betting language.

**Tests:** logged-out and outside callers refused, unpublished matches never returned, each state, double tap, start during submit, own match has no picker, organizer board unchanged, flag off renders nothing.

### PR-15 — F-05c Standings
Branch `feat/pickem-standings`

**Migration:** two service-role-only functions, `get_session_pick_standings(p_session_id)` and `get_club_pick_standings(p_club_id, p_year, p_month)`. Count settled, non-void picks. Hidden sessions are excluded from the monthly one. Month boundaries use Asia/Manila, by match completion.

1. Session lens: same public-by-session-id access as the session board. Monthly lens: authenticated club members only, refused otherwise.
2. Minimums: 3 picks for a session, 10 for a month. Below that, the viewer sees their own progress: "2 of 3 picks to get on the board."
3. Order by accuracy, then correct picks, then name. Always show "7 of 9" beside the percentage.

**Tests:** void excluded, thresholds, ties, access per scope, month boundary in Manila time, lens hidden when the flag is off.

---

## 9. Decisions

### Settled
**Career pages are for club players only** (decided 2027-01-02). PR-12a and PR-12b enforce it with a played-here rule, lasting removal, a hide setting, a staged launch and an off switch.

Opening pages to the public later is a new decision. It would need each player's opt-in, not just a changed setting.

### Defaults used unless you object

| Topic | Default |
|---|---|
| F-01 | Inside `MatchAlert` only; factual voice with a light touch |
| F-05 | Queue participants only; locks at start; accuracy only; no Wrapped award |
| F-07 | Ready is on-deck only and resets for each call |
| F-09 | Tonight only; comparison is not a shareable URL |
| F-10 | 4:5 image; intro unchanged |
| F-11 | Club scope added; 5-game minimum; monthly movement only |
| F-13 | Public by link, closed sessions only, not indexed; includes the image |
| F-16 | Organizers and co-organizers; 280 characters; 15-minute default; at most 3 active |

---

## 10. Risks

| Risk | Where | Control |
|---|---|---|
| A new trigger blocks match completion | PR-13 | Exception block, forced-error test, off switch, ships with no UI |
| Reconnect breaks on a new foreign key | PR-08, 13 | `SET NULL`, identity move, reconnect tests |
| A draft lineup leaks | PR-01, 13, 14 | Published check; identical errors |
| Overlay crowds out score entry | PR-01, 06, 08 | 360×640 check; new content yields first |
| ETA misleads players | PR-07 | Backtest gate with a fallback |
| Recreated view loses RLS | PR-06 | Re-set `security_invoker`; RLS test |
| Reconnect or merge drops a hide or removal flag | PR-12a | Identity trigger, true wins, reconnect and merge tests |
| Career data reaches the wrong person | PR-12b | One database function checks and reads; refuses on error; hide setting; staged launch; off switch |
| The leaked `service_role` key bypasses all access rules | All, already true today | Revoke it; blocks PR-12b stage `club` |
| Club data reaches non-members | PR-10, 12b, 15 | Authorize before reading; service-role-only functions |
| Code ships before its migration | 01, 06, 08, 10, 12a, 12b, 13, 15 | Apply and verify before merge |

## 11. Out of scope

Everything in brief §7, plus: annual rank movement, period-wide Momentum, 9:16 share cards, push for notices, career-page images, a career trophy case, a recap button on the organizer hub card (the closed-session page has it), per-player notices, and refactoring Year Wrapped.
