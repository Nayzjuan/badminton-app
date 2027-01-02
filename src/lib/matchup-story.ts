// ============================================================
// Matchup story — pure selection of the strongest true fact
// ============================================================
// F-01. Given the viewer's history with the other three people in
// their current match, pick the strongest line for MatchAlert.
//
// Priority (from the implementation plan):
//   1. The exact 2v2 was played before
//   2. 3+ games against an opponent
//   3. 3+ games with the current partner
//   4. 1–2 games with either
//   5. History was read and is empty
//
// Each candidate's numbers are live (they include a game finished
// earlier tonight). A failed or unavailable read never reaches
// this module: the caller renders nothing instead.
// ============================================================

export type MatchupLastResult = "win" | "loss" | "draw";

/** Exact-pairing record, oriented to the viewer's team. */
export type MatchupExact = {
  games: number;
  wins: number;
  lastResult: MatchupLastResult | null;
};

/** History with one other person on the current match's roster. */
export type MatchupPersonStats = {
  playerId: string;
  /** Their role in the CURRENT match, which decides which record is shown. */
  role: "partner" | "opponent";
  /** Games played WITH this person as a partner, or AGAINST them as an opponent. */
  games: number;
  /** Those games won by the viewer's team. */
  wins: number;
  lastResult: MatchupLastResult | null;
  lastPlayedAt: string | null;
};

/** Shape returned by the get_player_matchup RPC. */
export type MatchupData = {
  exact: MatchupExact;
  people: MatchupPersonStats[];
};

/** One other roster member, with the display name used in copy. */
export type MatchupStoryPerson = MatchupPersonStats & {
  displayName: string;
};

export type MatchupStoryInput = {
  exact: MatchupExact;
  people: MatchupStoryPerson[];
};

/** One primary line, plus at most one supporting line. */
export type MatchupStory = {
  primary: string;
  supporting: string | null;
};

type Candidate = {
  priority: number;
  games: number;
  lastPlayedAt: string | null;
  displayName: string;
  playerId: string;
  text: string;
};

function timeValue(iso: string | null): number {
  if (!iso) return 0;
  const parsed = Date.parse(iso);
  return Number.isNaN(parsed) ? 0 : parsed;
}

function lossesOf(games: number, wins: number): number {
  return Math.max(0, games - wins);
}

function metCopy(person: MatchupStoryPerson): string {
  const losses = lossesOf(person.games, person.wins);
  if (person.games === 1) {
    const result =
      person.wins > losses ? "You won." : person.wins === losses ? "It was level." : "You lost.";
    return `Met ${person.displayName} once. ${result}`;
  }
  // games >= 2 and fewer than 3 (3+ is handled as a full record above)
  const result =
    person.wins === person.games
      ? "You won both."
      : person.wins === 0
        ? "You lost both."
        : "You split.";
  return `Met ${person.displayName} twice. ${result}`;
}

function compareCandidates(a: Candidate, b: Candidate): number {
  if (a.priority !== b.priority) return a.priority - b.priority;
  if (a.games !== b.games) return b.games - a.games;
  const recency = timeValue(b.lastPlayedAt) - timeValue(a.lastPlayedAt);
  if (recency !== 0) return recency;
  const byName = a.displayName.localeCompare(b.displayName);
  if (byName !== 0) return byName;
  return a.playerId.localeCompare(b.playerId);
}

/**
 * Build the story for one viewer's match.
 *
 * Returns null when the input cannot describe the whole roster (the
 * roster is a four-player match, so three other people), or when all
 * history is present but has no qualifying line at all. A read of
 * empty history is expressed as the first-meeting line, not null.
 * People are keyed by playerId, never by display name, so two players
 * with the same name stay separate records.
 */
export function buildMatchupStory(input: MatchupStoryInput): MatchupStory | null {
  const { exact, people } = input;

  // A full roster has exactly three other people. A partial roster (a
  // draft without four seats) has no story to tell yet.
  if (people.length !== 3) return null;

  const candidates: Candidate[] = [];

  if (exact.games > 0) {
    const losses = lossesOf(exact.games, exact.wins);
    const standing =
      exact.wins > losses ? "You lead" : exact.wins < losses ? "You trail" : "You're level";
    candidates.push({
      priority: 1,
      games: exact.games,
      lastPlayedAt: null,
      displayName: "",
      playerId: "",
      text: `Same four as before. ${standing} ${exact.wins}–${losses}.`,
    });
  }

  for (const person of people) {
    if (person.role === "opponent" && person.games >= 3) {
      const losses = lossesOf(person.games, person.wins);
      candidates.push({
        priority: 2,
        games: person.games,
        lastPlayedAt: person.lastPlayedAt,
        displayName: person.displayName,
        playerId: person.playerId,
        text: `You're ${person.wins}–${losses} against ${person.displayName}.`,
      });
    } else if (person.role === "partner" && person.games >= 3) {
      const winsWord = person.wins === 1 ? "win" : "wins";
      candidates.push({
        priority: 3,
        games: person.games,
        lastPlayedAt: person.lastPlayedAt,
        displayName: person.displayName,
        playerId: person.playerId,
        text: `You and ${person.displayName}: ${person.wins} ${winsWord} in ${person.games}.`,
      });
    } else if (person.games >= 1) {
      candidates.push({
        priority: 4,
        games: person.games,
        lastPlayedAt: person.lastPlayedAt,
        displayName: person.displayName,
        playerId: person.playerId,
        text: metCopy(person),
      });
    }
  }

  if (candidates.length === 0) {
    if (exact.games === 0 && people.every((person) => person.games === 0)) {
      return { primary: "First time on court with these three.", supporting: null };
    }
    return null;
  }

  candidates.sort(compareCandidates);
  return {
    primary: candidates[0].text,
    supporting: candidates.length > 1 ? candidates[1].text : null,
  };
}
