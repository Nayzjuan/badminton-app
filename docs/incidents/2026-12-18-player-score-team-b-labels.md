# Player scores flipped for Team B — labels and correction order

**Files:** `src/components/player/score-input-card.tsx`,
`src/components/player/score-correction-request.tsx`,
`src/components/player/match-history.tsx`, `src/components/organizer/score-modal.tsx`

## What happened

A Team B player who followed the player score form's labels submitted the
opposite result. The first box (`myScoreValue`) was the caller's `teamBScore`,
but its heading was `Opponents` for `myTeam === "b"`; the second box was
`teamAScore`, headed `Your Team`. The handlers followed the state keys, so the
two labels pointed each caller at the other team's score.

The bug was present from the first self-scoring commit (`fc80bba`, 15 Apr 2026)
and moved unchanged into `ScoreInputCard` (`bbc2609`, 17 May 2026). It was not
introduced by the later scorer-attribution migration: `complete_match_with_score`
writes `p_score_a` to `team_a_score` and `p_score_b` to `team_b_score` verbatim,
and the server has no score-flipping trigger.

## Evidence

A read-only production query on 18 Dec 2026 covered the 29 `player_submit`
scored events logged since attribution went live. Team A players submitted 13
and received no score-correction requests. Team B players submitted 16; 7 of
those matches drew a correction request, and all 7 proposed the exact reverse
of the submitted score. Six requests came from the Team B submitter and one
from a Team A opponent. Two examples were accepted by an organizer: Team B's
31–23 became 23–31, and 31–14 became 14–31.

The history feed was already correct because it selects the score with
`match.team`. The correction form named the teams correctly, but displayed
fixed Team A–Team B order directly below a player-first score; Team B saw the
two forms in opposite orders. Its pending confirmation was also fixed to
Team A–Team B. That is a separate orientation trap, not the inverted label bug.

## Why tests missed it

The E2E scoring scenario explicitly used the organizer on Team A, so it never
exercised the Team B labels. `use-score-input` tested that the hook passes
`(teamA, teamB)` in order, but the hook has no `myTeam` or labels to get wrong.
The Team B race test rendered the card but only asserted its terminal message;
it never checked the arguments sent after typing into the labelled fields.

## Fix and pins

- `ScoreInputCard` labels are always player-relative. Only the value/setter
  mapping selects team A or B. `SP-1` and `SP-2` assert both submitted argument
  orders after typing into the visible `Your Team` and `Opponents` fields.
- `ScoreCorrectionRequest` takes the caller's `myTeam`, orders its inputs and
  pending confirmation own-first (with the team names shown), and retains the
  fixed `(team_a_score, team_b_score)` payload. `MatchHistory` passes
  `match.team`. `SCP-1`–`SCP-3` cover both teams' submission order and the
  Team B pending confirmation.

## Validation finding: modal focus was stolen mid-entry

The full pre-push unit run failed `SM-1` with Team A showing `218` while Team B
held `1`: `ScoreModal` had an 80 ms timer to focus Team A, and under load it
fired after the player had already focused Team B. The next digit was then
redirected into Team A. `DialogContent`'s `onOpenAutoFocus` now prevents
Radix's default and focuses Team A only while its focus trap is being set up;
no timer survives to steal focus. `SMF-1` pins the initial Team A focus and
`SMF-2` pins that a focus already on Team B cannot be moved by elapsed time.

No database or server-side score logic changed.
