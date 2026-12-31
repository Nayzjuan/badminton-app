/**
 * Annual leaderboard scoring and ordering.
 *
 * The database returns exact integer totals. Everything that decides rank
 * happens here with integer cross-products, so two rows can never be ordered
 * by a rounded display value or by floating-point subtraction.
 */

import type { AnnualLeaderboardEntry, AnnualScoreMode } from "@/types/leaderboard";

export const ANNUAL_SCORE_GAME_LIMIT = 100;

export type RankedAnnualLeaderboardEntry = AnnualLeaderboardEntry & {
  rank: number;
  score: number;
  score_mode: AnnualScoreMode;
  win_pct: number;
  raw_win_pct: number;
  win_streak: 0;
  rank_movement: null;
};

type RankingFields = Pick<
  AnnualLeaderboardEntry,
  "player_id" | "display_name" | "games_played" | "wins" | "points_for" | "points_against"
>;

const NAME_COLLATOR = new Intl.Collator("en", { sensitivity: "base" });

export function annualScoreModeFor(gamesPlayed: number): AnnualScoreMode {
  return gamesPlayed < ANNUAL_SCORE_GAME_LIMIT ? "wins" : "win_pct";
}

export function annualScoreModeLabel(mode: AnnualScoreMode): string {
  return mode === "wins" ? "wins" : "win %";
}

function scoreFraction(row: RankingFields): [bigint, bigint] {
  if (row.games_played < ANNUAL_SCORE_GAME_LIMIT) {
    return [BigInt(row.wins), BigInt(1)];
  }
  return [BigInt(row.wins) * BigInt(100), BigInt(row.games_played)];
}

function rawWinFraction(row: RankingFields): [bigint, bigint] {
  return [BigInt(row.wins), BigInt(row.games_played)];
}

/** Negative when a sorts ahead of b, per the Array.sort comparator contract. */
function compareProductsDesc(aNum: bigint, aDen: bigint, bNum: bigint, bDen: bigint): number {
  const a = aNum * bDen;
  const b = bNum * aDen;
  if (a === b) return 0;
  return a > b ? -1 : 1;
}

function compareScores(a: RankingFields, b: RankingFields): number {
  const [aNum, aDen] = scoreFraction(a);
  const [bNum, bDen] = scoreFraction(b);
  return compareProductsDesc(aNum, aDen, bNum, bDen);
}

function compareRawWinPct(a: RankingFields, b: RankingFields): number {
  const [aNum, aDen] = rawWinFraction(a);
  const [bNum, bDen] = rawWinFraction(b);
  return compareProductsDesc(aNum, aDen, bNum, bDen);
}

function comparePointsFor(a: RankingFields, b: RankingFields): number {
  if (a.points_for === b.points_for) return 0;
  return a.points_for > b.points_for ? -1 : 1;
}

function pointDiff(row: RankingFields): number {
  return row.points_for - row.points_against;
}

function comparePointDiff(a: RankingFields, b: RankingFields): number {
  const aDiff = pointDiff(a);
  const bDiff = pointDiff(b);
  if (aDiff === bDiff) return 0;
  return aDiff > bDiff ? -1 : 1;
}

function compareNames(a: RankingFields, b: RankingFields): number {
  const byCollator = NAME_COLLATOR.compare(a.display_name, b.display_name);
  if (byCollator !== 0) return byCollator;
  if (a.display_name === b.display_name) return 0;
  return a.display_name > b.display_name ? 1 : -1;
}

function compareRankingCriteria(a: RankingFields, b: RankingFields): number {
  return (
    compareScores(a, b) ||
    compareRawWinPct(a, b) ||
    comparePointDiff(a, b) ||
    comparePointsFor(a, b) ||
    compareNames(a, b)
  );
}

/** Full ordering, including the technical player_id fallback for stable rendering. */
export function compareAnnualLeaderboardEntries(a: RankingFields, b: RankingFields): number {
  const byCriteria = compareRankingCriteria(a, b);
  if (byCriteria !== 0) return byCriteria;
  if (a.player_id === b.player_id) return 0;
  return a.player_id < b.player_id ? -1 : 1;
}

/**
 * Sort and assign competition ranks (1, 1, 3). Rows with zero completed games
 * are not part of the annual board.
 */
export function rankAnnualLeaderboard(
  rows: AnnualLeaderboardEntry[]
): RankedAnnualLeaderboardEntry[] {
  const sorted = [...rows]
    .filter((row) => row.games_played > 0)
    .sort(compareAnnualLeaderboardEntries);

  let rank = 1;
  return sorted.map((row, index) => {
    if (index > 0 && compareRankingCriteria(sorted[index - 1], row) !== 0) {
      rank = index + 1;
    }
    const score =
      row.games_played < ANNUAL_SCORE_GAME_LIMIT ? row.wins : (row.wins / row.games_played) * 100;
    const rawWinPct = (row.wins / row.games_played) * 100;
    return {
      ...row,
      rank,
      score,
      score_mode: annualScoreModeFor(row.games_played),
      win_pct: rawWinPct,
      raw_win_pct: rawWinPct,
      win_streak: 0,
      rank_movement: null,
    };
  });
}

export function formatAnnualScore(score: number): string {
  return score.toFixed(2);
}

export type AnnualOrderingReason =
  | { criterion: "exact_score"; previous: string; current: string }
  | { criterion: "raw_win_pct"; previous: string; current: string }
  | { criterion: "point_diff"; previous: string; current: string }
  | { criterion: "points_for"; previous: string; current: string }
  | { criterion: "name"; previous: string; current: string };

function scoreExpression(row: RankingFields): string {
  return row.games_played < ANNUAL_SCORE_GAME_LIMIT
    ? `${row.wins} wins`
    : `${row.wins}/${row.games_played} x 100`;
}

function rawWinExpression(row: RankingFields): string {
  return `${row.wins}/${row.games_played} (${((row.wins / row.games_played) * 100).toFixed(4)}%)`;
}

function signed(value: number): string {
  return value > 0 ? `+${value}` : String(value);
}

/**
 * When two adjacent rows show the same two-decimal score, explain the first
 * ordering criterion that differs. Returns null when the scores are visibly
 * different or every criterion through name is tied.
 */
export function describeAnnualOrderingReason(
  previous: RankingFields & { score: number },
  current: RankingFields & { score: number }
): AnnualOrderingReason | null {
  if (formatAnnualScore(previous.score) !== formatAnnualScore(current.score)) return null;

  if (compareScores(previous, current) !== 0) {
    return {
      criterion: "exact_score",
      previous: scoreExpression(previous),
      current: scoreExpression(current),
    };
  }
  if (compareRawWinPct(previous, current) !== 0) {
    return {
      criterion: "raw_win_pct",
      previous: rawWinExpression(previous),
      current: rawWinExpression(current),
    };
  }
  if (comparePointDiff(previous, current) !== 0) {
    return {
      criterion: "point_diff",
      previous: signed(pointDiff(previous)),
      current: signed(pointDiff(current)),
    };
  }
  if (comparePointsFor(previous, current) !== 0) {
    return {
      criterion: "points_for",
      previous: String(previous.points_for),
      current: String(current.points_for),
    };
  }
  if (compareNames(previous, current) !== 0) {
    return {
      criterion: "name",
      previous: previous.display_name,
      current: current.display_name,
    };
  }
  return null;
}
