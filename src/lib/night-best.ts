// ============================================================
// night-best — the four superlatives of one stored Wrapped night
// ============================================================
// Pure and deterministic. Reads the stored session_wrapped_stats
// snapshot; numeric values may arrive as strings from PostgREST
// numeric columns and are coerced here.
//
// Metrics, in display order:
//   most_games   games played (games >= 1)
//   win_pct      best win % (games >= 3)
//   win_streak   best run (win_streak >= 2; this is the night's maximum)
//   point_diff   biggest point difference (above 0)
//
// Ties are ordered by display name, then player id; at most two
// names are shown and the remaining tied players are counted in
// `extra` (rendered as "+N").
// ============================================================

export type NightBestMetric = "most_games" | "win_pct" | "win_streak" | "point_diff";

/** The stored stats columns night-best needs, with numeric strings allowed. */
export type NightBestPlayer = {
  playerId: string;
  displayName: string;
  gamesPlayed: number | string;
  winPct: number | string;
  winStreak: number | string;
  pointDiff: number | string;
};

export type NightBestEntry = {
  metric: NightBestMetric;
  label: string;
  /** Formatted value, e.g. "8", "63%", "5 wins", "+28". */
  value: string;
  /** Up to two tied display names, ordered by display name then id. */
  names: string[];
  /** Tied players beyond the two names (rendered as "+N"). */
  extra: number;
};

export type NightBest = NightBestEntry[];

const MIN_GAMES_FOR_WIN_PCT = 3;
const MIN_WIN_STREAK = 2;

function toNumber(value: number | string, fallback = 0): number {
  if (typeof value === "number") return Number.isFinite(value) ? value : fallback;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : fallback;
  }
  return fallback;
}

function displayNameOf(player: NightBestPlayer): string {
  const name = typeof player.displayName === "string" ? player.displayName.trim() : "";
  return name || "Player";
}

function byNameThenId(a: NightBestPlayer, b: NightBestPlayer): number {
  const byName = displayNameOf(a).localeCompare(displayNameOf(b));
  if (byName !== 0) return byName;
  return a.playerId.localeCompare(b.playerId);
}

function namesForTies(tied: NightBestPlayer[]): { names: string[]; extra: number } {
  const sorted = [...tied].sort(byNameThenId);
  const shown = sorted.slice(0, 2).map(displayNameOf);
  return { names: shown, extra: Math.max(0, sorted.length - shown.length) };
}

type Candidate = {
  player: NightBestPlayer;
  value: number;
};

function best(
  players: NightBestPlayer[],
  valueOf: (player: NightBestPlayer) => number,
  eligible: (value: number, player: NightBestPlayer) => boolean
): Candidate[] {
  const candidates = players
    .map((player) => ({ player, value: valueOf(player) }))
    .filter(({ value, player }) => Number.isFinite(value) && eligible(value, player));
  if (candidates.length === 0) return [];
  const top = Math.max(...candidates.map((candidate) => candidate.value));
  return candidates.filter((candidate) => candidate.value === top);
}

export function buildNightBest(players: NightBestPlayer[]): NightBest {
  const entries: NightBestEntry[] = [];

  const mostGames = best(
    players,
    (player) => toNumber(player.gamesPlayed),
    (games) => games >= 1
  );
  if (mostGames.length > 0) {
    const value = mostGames[0].value;
    const { names, extra } = namesForTies(mostGames.map((c) => c.player));
    entries.push({ metric: "most_games", label: "Most games", value: `${value}`, names, extra });
  }

  const bestWinPct = best(
    players,
    (player) => toNumber(player.winPct),
    (_pct, player) => toNumber(player.gamesPlayed) >= MIN_GAMES_FOR_WIN_PCT
  );
  if (bestWinPct.length > 0) {
    const value = bestWinPct[0].value;
    const { names, extra } = namesForTies(bestWinPct.map((c) => c.player));
    entries.push({
      metric: "win_pct",
      label: "Best win rate",
      value: `${Math.round(value)}%`,
      names,
      extra,
    });
  }

  const bestRun = best(
    players,
    (player) => toNumber(player.winStreak),
    (streak) => streak >= MIN_WIN_STREAK
  );
  if (bestRun.length > 0) {
    const value = bestRun[0].value;
    const { names, extra } = namesForTies(bestRun.map((c) => c.player));
    entries.push({
      metric: "win_streak",
      label: "Best run",
      value: `${value} wins`,
      names,
      extra,
    });
  }

  const biggestDiff = best(
    players,
    (player) => toNumber(player.pointDiff),
    (diff) => diff > 0
  );
  if (biggestDiff.length > 0) {
    const value = biggestDiff[0].value;
    const { names, extra } = namesForTies(biggestDiff.map((c) => c.player));
    entries.push({
      metric: "point_diff",
      label: "Biggest point difference",
      value: `+${value}`,
      names,
      extra,
    });
  }

  return entries;
}
