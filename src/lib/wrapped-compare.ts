// ============================================================
// wrapped-compare — two stored Wrapped nights side by side
// ============================================================
// Pure: takes two stored session_wrapped_stats snapshots and produces
// the labelled rows the story table renders. Numeric strings from
// PostgREST numeric columns are coerced; non-numeric values fall back
// to zero (the row still renders, it simply cannot win the marker).
//
// Each row names the better side ("a" | "b" | null). It is a weight +
// marker in the UI, not a red/green verdict. The final row is each
// player's rarest award and is never marked better.
// ============================================================

import { AWARD_META, sortAwardsByRarity } from "@/lib/wrapped-awards";

export type WrappedComparePlayer = {
  playerId: string;
  displayName: string;
  gamesPlayed: number | string;
  wins: number | string;
  losses: number | string;
  pointsFor: number | string;
  pointsAgainst: number | string;
  winPct: number | string;
  winStreak: number | string;
  pointDiff: number | string;
  sessionRank: number | string | null;
  earnedAwards: string[];
};

export type WrappedComparisonRow = {
  key:
    | "games"
    | "wins"
    | "losses"
    | "win_pct"
    | "points_for"
    | "points_against"
    | "point_diff"
    | "win_streak"
    | "rank"
    | "rarest_award";
  label: string;
  a: string;
  b: string;
  better: "a" | "b" | null;
};

export type WrappedComparison = {
  playerA: { playerId: string; displayName: string };
  playerB: { playerId: string; displayName: string };
  rows: WrappedComparisonRow[];
};

function toNumber(value: number | string, fallback = 0): number {
  if (typeof value === "number") return Number.isFinite(value) ? value : fallback;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : fallback;
  }
  return fallback;
}

function rankOf(value: number | string | null): number | null {
  if (value === null || value === undefined) return null;
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

export function ordinal(n: number): string {
  const rem100 = n % 100;
  if (rem100 >= 11 && rem100 <= 13) return `${n}th`;
  switch (n % 10) {
    case 1:
      return `${n}st`;
    case 2:
      return `${n}nd`;
    case 3:
      return `${n}rd`;
    default:
      return `${n}th`;
  }
}

function rankLabel(rank: number | null, totalParticipants: number): string {
  if (rank === null) return "—";
  const total = Math.max(0, Math.floor(toNumber(totalParticipants)));
  return total > 0 ? `${ordinal(rank)} of ${total}` : ordinal(rank);
}

function signed(value: number): string {
  if (value > 0) return `+${value}`;
  return String(value);
}

function displayName(value: string): string {
  const trimmed = typeof value === "string" ? value.trim() : "";
  return trimmed || "Player";
}

function awardTitle(slug: string): string {
  const meta = AWARD_META[slug];
  if (meta) return meta.title;
  return slug
    .split("_")
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

export function rarestAward(earnedAwards: string[] | undefined): string {
  const earned = Array.isArray(earnedAwards) ? earnedAwards : [];
  const sorted = sortAwardsByRarity(earned);
  return sorted.length > 0 ? awardTitle(sorted[0]) : "No awards";
}

function higherBetter(a: number, b: number): "a" | "b" | null {
  if (a > b) return "a";
  if (b > a) return "b";
  return null;
}

function lowerBetter(a: number | null, b: number | null): "a" | "b" | null {
  if (a === null && b === null) return null;
  if (a === null) return "b";
  if (b === null) return "a";
  if (a < b) return "a";
  if (b < a) return "b";
  return null;
}

export function buildWrappedComparison(
  playerA: WrappedComparePlayer,
  playerB: WrappedComparePlayer,
  totalParticipants: number
): WrappedComparison {
  const gamesA = toNumber(playerA.gamesPlayed);
  const gamesB = toNumber(playerB.gamesPlayed);
  const winsA = toNumber(playerA.wins);
  const winsB = toNumber(playerB.wins);
  const lossesA = toNumber(playerA.losses);
  const lossesB = toNumber(playerB.losses);
  const pctA = toNumber(playerA.winPct);
  const pctB = toNumber(playerB.winPct);
  const pointsA = toNumber(playerA.pointsFor);
  const pointsB = toNumber(playerB.pointsFor);
  const pointsAgainstA = toNumber(playerA.pointsAgainst);
  const pointsAgainstB = toNumber(playerB.pointsAgainst);
  const diffA = toNumber(playerA.pointDiff);
  const diffB = toNumber(playerB.pointDiff);
  const streakA = toNumber(playerA.winStreak);
  const streakB = toNumber(playerB.winStreak);
  const rankA = rankOf(playerA.sessionRank);
  const rankB = rankOf(playerB.sessionRank);

  const rows: WrappedComparisonRow[] = [
    {
      key: "games",
      label: "Games played",
      a: String(gamesA),
      b: String(gamesB),
      better: higherBetter(gamesA, gamesB),
    },
    {
      key: "wins",
      label: "Wins",
      a: String(winsA),
      b: String(winsB),
      better: higherBetter(winsA, winsB),
    },
    {
      key: "losses",
      label: "Losses",
      a: String(lossesA),
      b: String(lossesB),
      better: lowerBetter(lossesA, lossesB),
    },
    {
      key: "win_pct",
      label: "Win rate",
      a: gamesA > 0 ? `${Math.round(pctA)}%` : "—",
      b: gamesB > 0 ? `${Math.round(pctB)}%` : "—",
      better:
        gamesA === 0 && gamesB === 0
          ? null
          : gamesA === 0
            ? "b"
            : gamesB === 0
              ? "a"
              : higherBetter(pctA, pctB),
    },
    {
      key: "points_for",
      label: "Points scored",
      a: String(pointsA),
      b: String(pointsB),
      better: higherBetter(pointsA, pointsB),
    },
    {
      key: "points_against",
      label: "Points allowed",
      a: String(pointsAgainstA),
      b: String(pointsAgainstB),
      better: lowerBetter(pointsAgainstA, pointsAgainstB),
    },
    {
      key: "point_diff",
      label: "Point difference",
      a: signed(diffA),
      b: signed(diffB),
      better: higherBetter(diffA, diffB),
    },
    {
      key: "win_streak",
      label: "Best run",
      a: String(streakA),
      b: String(streakB),
      better: higherBetter(streakA, streakB),
    },
    {
      key: "rank",
      label: "Night rank",
      a: rankLabel(rankA, totalParticipants),
      b: rankLabel(rankB, totalParticipants),
      better: lowerBetter(rankA, rankB),
    },
    {
      key: "rarest_award",
      label: "Rarest award",
      a: rarestAward(playerA.earnedAwards),
      b: rarestAward(playerB.earnedAwards),
      better: null,
    },
  ];

  return {
    playerA: {
      playerId: playerA.playerId,
      displayName: displayName(playerA.displayName),
    },
    playerB: {
      playerId: playerB.playerId,
      displayName: displayName(playerB.displayName),
    },
    rows,
  };
}
