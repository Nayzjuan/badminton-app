// ============================================================
// night-recap — pure "printed results sheet" model for one night
// ============================================================
// Everything comes from stored rows: session_wrapped_stats (players,
// awards, award_data milestones) and the session's completed matches
// (totals + widest win). No recompute, no ledger writes, no
// club_milestones read. Cancelled matches are excluded; numeric
// strings from PostgREST numeric columns are coerced.
// ============================================================

import { AWARD_META, sortAwardsByRarity, type AwardRarity } from "@/lib/wrapped-awards";
import { buildNightBest, type NightBest } from "@/lib/night-best";

/** One-time awards whose stored award_data is the milestone source. */
export const MILESTONE_AWARD_SLUGS = ["first_to_100", "century_club", "the_veteran"] as const;
export type MilestoneAwardSlug = (typeof MILESTONE_AWARD_SLUGS)[number];

export type NightRecapStatsRow = {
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
  awardData: Record<string, Record<string, unknown>>;
};

export type NightRecapMatch = {
  id: string;
  status: string;
  teamAScore: number | string | null;
  teamBScore: number | string | null;
  teamANames: string[];
  teamBNames: string[];
};

export type NightRecapInput = {
  statsRows: NightRecapStatsRow[];
  matches: NightRecapMatch[];
};

export type NightRecapPlayer = {
  playerId: string;
  displayName: string;
  gamesPlayed: number;
  wins: number;
  losses: number;
  pointsFor: number;
  pointsAgainst: number;
  winPct: number;
  winStreak: number;
  pointDiff: number;
  sessionRank: number | null;
  /** Earned award slugs, rarest first. */
  awards: string[];
};

export type NightRecapRareAward = {
  slug: string;
  title: string;
  playerId: string;
  playerName: string;
  rarity: AwardRarity;
};

export type NightRecapMilestone = {
  slug: MilestoneAwardSlug;
  title: string;
  playerId: string;
  playerName: string;
  alltimeGames: number | null;
};

export type NightRecapWidestWin = {
  matchId: string;
  margin: number;
  winnerScore: number;
  loserScore: number;
  winnerNames: string[];
  loserNames: string[];
};

export type NightRecap = {
  /** No stored stats rows and no completed matches. */
  isEmpty: boolean;
  players: NightRecapPlayer[];
  playerCount: number;
  matchCount: number;
  totalPoints: number;
  widestWin: NightRecapWidestWin | null;
  nightBest: NightBest;
  rareAwards: NightRecapRareAward[];
  milestones: NightRecapMilestone[];
};

/** What the recap page and its share card receive from the loader. */
export type NightRecapData = {
  sessionId: string;
  sessionName: string;
  clubSlug: string;
  clubName: string;
  /** Session created_at (ISO) — the night's local date on the masthead. */
  sessionDate: string;
  endedAt: string | null;
  recap: NightRecap;
};

function toNumber(value: unknown, fallback = 0): number {
  if (typeof value === "number") return Number.isFinite(value) ? value : fallback;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : fallback;
  }
  return fallback;
}

function toNumberOrNull(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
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

function rarityRank(rarity: AwardRarity): number {
  switch (rarity) {
    case "legendary":
      return 0;
    case "rare":
      return 1;
    case "uncommon":
      return 2;
    default:
      return 3;
  }
}

const MILESTONE_ORDER = new Map<string, number>(
  MILESTONE_AWARD_SLUGS.map((slug, index) => [slug, index])
);

export function buildNightRecap(input: NightRecapInput): NightRecap {
  const statsRows = Array.isArray(input.statsRows) ? input.statsRows : [];
  const matches = Array.isArray(input.matches) ? input.matches : [];

  const playersById = new Map<string, NightRecapPlayer>();
  const awardDataByPlayer = new Map<string, Record<string, Record<string, unknown>>>();

  for (const row of statsRows) {
    if (!row || !row.playerId) continue;
    const displayName = (row.displayName ?? "").trim() || "Player";
    const pointsFor = toNumber(row.pointsFor);
    const pointsAgainst = toNumber(row.pointsAgainst);
    const pointDiff = toNumber(row.pointDiff, pointsFor - pointsAgainst);
    const rankValue = toNumberOrNull(row.sessionRank);
    const earned = Array.isArray(row.earnedAwards) ? row.earnedAwards : [];

    playersById.set(row.playerId, {
      playerId: row.playerId,
      displayName,
      gamesPlayed: Math.max(0, toNumber(row.gamesPlayed)),
      wins: Math.max(0, toNumber(row.wins)),
      losses: Math.max(0, toNumber(row.losses)),
      pointsFor,
      pointsAgainst,
      winPct: toNumber(row.winPct),
      winStreak: Math.max(0, toNumber(row.winStreak)),
      pointDiff,
      sessionRank: rankValue !== null && rankValue > 0 ? rankValue : null,
      awards: sortAwardsByRarity(earned),
    });
    awardDataByPlayer.set(
      row.playerId,
      row.awardData && typeof row.awardData === "object" ? row.awardData : {}
    );
  }

  const rankOf = (player: NightRecapPlayer): number =>
    player.sessionRank === null ? Number.POSITIVE_INFINITY : player.sessionRank;

  const players = [...playersById.values()].sort((a, b) => {
    const rankA = rankOf(a);
    const rankB = rankOf(b);
    if (rankA !== rankB) return rankA - rankB;
    if (a.gamesPlayed !== b.gamesPlayed) return b.gamesPlayed - a.gamesPlayed;
    return a.displayName.localeCompare(b.displayName) || a.playerId.localeCompare(b.playerId);
  });

  const completed = matches.filter((match) => match.status === "completed");
  let totalPoints = 0;
  let widestWin: NightRecapWidestWin | null = null;

  for (const match of completed) {
    const scoreA = toNumberOrNull(match.teamAScore);
    const scoreB = toNumberOrNull(match.teamBScore);
    totalPoints += (scoreA ?? 0) + (scoreB ?? 0);
    if (scoreA === null || scoreB === null) continue;

    const margin = Math.abs(scoreA - scoreB);
    if (margin <= 0) continue;

    const teamAWon = scoreA > scoreB;
    const candidate: NightRecapWidestWin = {
      matchId: match.id,
      margin,
      winnerScore: Math.max(scoreA, scoreB),
      loserScore: Math.min(scoreA, scoreB),
      winnerNames: teamAWon ? match.teamANames : match.teamBNames,
      loserNames: teamAWon ? match.teamBNames : match.teamANames,
    };

    if (
      !widestWin ||
      candidate.margin > widestWin.margin ||
      (candidate.margin === widestWin.margin && candidate.winnerScore > widestWin.winnerScore) ||
      (candidate.margin === widestWin.margin &&
        candidate.winnerScore === widestWin.winnerScore &&
        candidate.matchId.localeCompare(widestWin.matchId) < 0)
    ) {
      widestWin = candidate;
    }
  }

  const nightBest = buildNightBest(
    players.map((player) => ({
      playerId: player.playerId,
      displayName: player.displayName,
      gamesPlayed: player.gamesPlayed,
      winPct: player.winPct,
      winStreak: player.winStreak,
      pointDiff: player.pointDiff,
    }))
  );

  const milestoneSet = new Set<string>(MILESTONE_AWARD_SLUGS);
  const seenAwardSlugs = new Set<string>();
  const allRareAwards: NightRecapRareAward[] = [];
  for (const player of players) {
    for (const slug of player.awards) {
      // Milestone awards have their own section (sourced from award_data).
      if (milestoneSet.has(slug) || seenAwardSlugs.has(slug)) continue;
      seenAwardSlugs.add(slug);
      const meta = AWARD_META[slug];
      allRareAwards.push({
        slug,
        title: awardTitle(slug),
        playerId: player.playerId,
        playerName: player.displayName,
        rarity: meta?.rarity ?? "common",
      });
    }
  }
  allRareAwards.sort(
    (a, b) =>
      rarityRank(a.rarity) - rarityRank(b.rarity) ||
      a.title.localeCompare(b.title) ||
      a.playerName.localeCompare(b.playerName) ||
      a.playerId.localeCompare(b.playerId)
  );
  const rareAwards = allRareAwards.slice(0, 3);

  const milestones: NightRecapMilestone[] = [];
  for (const player of players) {
    const data = awardDataByPlayer.get(player.playerId) ?? {};
    for (const slug of MILESTONE_AWARD_SLUGS) {
      const entry = data[slug];
      if (!entry || typeof entry !== "object") continue;
      milestones.push({
        slug,
        title: AWARD_META[slug]?.title ?? awardTitle(slug),
        playerId: player.playerId,
        playerName: player.displayName,
        alltimeGames: toNumberOrNull(entry.alltime_games),
      });
    }
  }
  milestones.sort(
    (a, b) =>
      (MILESTONE_ORDER.get(a.slug) ?? 99) - (MILESTONE_ORDER.get(b.slug) ?? 99) ||
      (b.alltimeGames ?? -1) - (a.alltimeGames ?? -1) ||
      a.playerName.localeCompare(b.playerName) ||
      a.playerId.localeCompare(b.playerId)
  );

  const matchCount = completed.length;
  return {
    isEmpty: players.length === 0 && matchCount === 0,
    players,
    playerCount: players.length,
    matchCount,
    totalPoints,
    widestWin,
    nightBest,
    rareAwards,
    milestones,
  };
}
