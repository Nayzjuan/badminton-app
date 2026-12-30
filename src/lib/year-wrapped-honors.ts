// ============================================================
// Year Wrapped — honor + display formatting (pure)
// ============================================================
// The database stores only honor slugs and their data. Titles, categories,
// icons and copy live here so a copy/design fix never requires refreshing a
// published snapshot.
// ============================================================

import type {
  YearWrappedHonor,
  YearWrappedHonorSlug,
  YearWrappedVolumeTier,
} from "@/lib/year-wrapped-types";

export type HonorRarity = "legendary" | "rare" | "uncommon";

export type HonorIconKey = "medal" | "moon" | "clock" | "calendar" | "target" | "flame";

export type HonorView = {
  slug: YearWrappedHonorSlug;
  title: string;
  category: string;
  description: string;
  value: string | null;
  unit: string | null;
  rarity: HonorRarity;
  icon: HonorIconKey;
  wide: boolean;
};

export const YEAR_WRAPPED_HONOR_ORDER: YearWrappedHonorSlug[] = [
  "volume",
  "night_of_year",
  "longest_night",
  "best_month",
  "closest_win",
  "biggest_blowout",
];

export const VOLUME_HONORS: Record<
  YearWrappedVolumeTier,
  { title: string; description: string; rarity: HonorRarity }
> = {
  season_starter: {
    title: "Season Starter",
    description: "You put your first games in the book.",
    rarity: "uncommon",
  },
  on_the_board: {
    title: "On the Board",
    description: "Fifty games in. You found your rhythm.",
    rarity: "uncommon",
  },
  century_season: {
    title: "Century Season",
    description: "A hundred games. You made it a habit.",
    rarity: "rare",
  },
  double_century: {
    title: "Double Century",
    description: "Two hundred games. A serious season.",
    rarity: "rare",
  },
  iron_court: {
    title: "Iron Court",
    description: "You basically moved in.",
    rarity: "legendary",
  },
};

const STATIC_HONORS: Record<
  Exclude<YearWrappedHonorSlug, "volume">,
  { title: string; category: string; rarity: HonorRarity; icon: HonorIconKey; wide: boolean }
> = {
  night_of_year: {
    title: "Night of the Year",
    category: "Peak night",
    rarity: "rare",
    icon: "moon",
    wide: false,
  },
  longest_night: {
    title: "Longest Night",
    category: "Marathon",
    rarity: "uncommon",
    icon: "clock",
    wide: false,
  },
  best_month: {
    title: "Best Month",
    category: "Hot month",
    rarity: "uncommon",
    icon: "calendar",
    wide: false,
  },
  closest_win: {
    title: "Closest Win",
    category: "Photo finish",
    rarity: "rare",
    icon: "target",
    wide: false,
  },
  biggest_blowout: {
    title: "Biggest Blowout",
    category: "Blowout",
    rarity: "legendary",
    icon: "flame",
    wide: true,
  },
};

export const YEAR_WRAPPED_HONOR_RULES =
  "One honor per family. Volume pays the highest tier only: under 50 Season Starter, 50+ On the Board, 100+ Century Season, 200+ Double Century, 300+ Iron Court. Night of the Year needs at least 3 games in one session; Best Month needs at least 10 games in one month. A night or month can win twice only when the measures differ, such as peak win rate and most games.";

/** Mirrors the SQL volume-tier thresholds. Used for UI copy/tests. */
export function volumeTierForGames(games: number): YearWrappedVolumeTier {
  if (games >= 300) return "iron_court";
  if (games >= 200) return "double_century";
  if (games >= 100) return "century_season";
  if (games >= 50) return "on_the_board";
  return "season_starter";
}

const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

const MONTH_SHORT = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

function num(data: Record<string, unknown>, key: string, fallback = 0): number {
  const value = data[key];
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) {
    return Number(value);
  }
  return fallback;
}

function str(data: Record<string, unknown>, key: string): string {
  const value = data[key];
  return typeof value === "string" ? value : "";
}

/** Parse a snapshot YYYY-MM-DD without going through local timezone offsets. */
export function parseSnapshotDate(
  value: string
): { year: number; month: number; day: number } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (!Number.isInteger(year) || month < 1 || month > 12 || day < 1 || day > 31) return null;
  return { year, month, day };
}

export function formatShortDate(value: string): string {
  const parsed = parseSnapshotDate(value);
  if (!parsed) return value;
  return `${parsed.day} ${MONTH_SHORT[parsed.month - 1]}`;
}

export function formatLongDate(value: string): string {
  const parsed = parseSnapshotDate(value);
  if (!parsed) return value;
  return `${parsed.day} ${MONTH_SHORT[parsed.month - 1]} ${parsed.year}`;
}

export function formatMonthName(month: number): string {
  if (!Number.isInteger(month) || month < 1 || month > 12) return "";
  return MONTH_NAMES[month - 1];
}

export function formatPercent(value: number, digits = 1): string {
  const safe = Number.isFinite(value) ? value : 0;
  return `${safe.toFixed(digits)}%`;
}

export function formatWholeNumber(value: number): string {
  return Math.round(Number.isFinite(value) ? value : 0).toLocaleString("en-US");
}

export function formatStreakRange(start: string | null, end: string | null): string {
  if (!start) return "";
  if (!end || start === end) return formatLongDate(start);
  return `${formatShortDate(start)} → ${formatLongDate(end)}`;
}

function volumeTitle(data: Record<string, unknown>): string {
  const tier = str(data, "tier") as YearWrappedVolumeTier;
  return VOLUME_HONORS[tier]?.title ?? VOLUME_HONORS.season_starter.title;
}

function volumeDescription(data: Record<string, unknown>): string {
  const tier = str(data, "tier") as YearWrappedVolumeTier;
  return VOLUME_HONORS[tier]?.description ?? VOLUME_HONORS.season_starter.description;
}

/** Convert a stored honor slug/data pair into the UI card model. */
export function buildHonorView(honor: YearWrappedHonor): HonorView {
  const { slug, data } = honor;

  if (slug === "volume") {
    const tier = (str(data, "tier") as YearWrappedVolumeTier) || "season_starter";
    const meta = VOLUME_HONORS[tier] ?? VOLUME_HONORS.season_starter;
    return {
      slug,
      title: volumeTitle(data),
      category: "Volume",
      description: volumeDescription(data),
      value: String(num(data, "games")),
      unit: "games",
      rarity: meta.rarity,
      icon: "medal",
      wide: true,
    };
  }

  const meta = STATIC_HONORS[slug];
  if (!meta) {
    return {
      slug,
      title: "Honor",
      category: "Honor",
      description: "",
      value: null,
      unit: null,
      rarity: "uncommon",
      icon: "medal",
      wide: false,
    };
  }

  const base = {
    slug,
    title: meta.title,
    category: meta.category,
    rarity: meta.rarity,
    icon: meta.icon,
    wide: meta.wide,
    value: null as string | null,
    unit: null as string | null,
  };

  if (slug === "night_of_year") {
    const wins = num(data, "wins");
    const losses = num(data, "losses");
    const date = formatShortDate(str(data, "date"));
    return {
      ...base,
      description: `${wins}–${losses} on ${date}. ${losses === 0 ? "A perfect night." : "A night to remember."}`,
    };
  }

  if (slug === "longest_night") {
    return {
      ...base,
      description: `${num(data, "games")} games on ${formatShortDate(str(data, "date"))}. You stayed for every one.`,
    };
  }

  if (slug === "best_month") {
    const month = formatMonthName(num(data, "month"));
    return {
      ...base,
      description: `${month}. ${formatPercent(num(data, "win_pct"))} across ${num(data, "games")} games.`,
    };
  }

  if (slug === "closest_win") {
    const margin = num(data, "margin");
    return {
      ...base,
      description: `${num(data, "points_for")}–${num(data, "points_against")} on ${formatShortDate(str(data, "date"))}. ${
        margin === 1 ? "One point was enough." : "A photo finish."
      }`,
    };
  }

  // biggest_blowout
  const margin = num(data, "margin");
  return {
    ...base,
    description: `${num(data, "points_for")}–${num(data, "points_against")} on ${formatShortDate(str(data, "date"))}. A statement win.`,
    value: String(margin),
    unit: "point margin",
  };
}

export function buildHonorViews(honors: YearWrappedHonor[]): HonorView[] {
  const rank = new Map(YEAR_WRAPPED_HONOR_ORDER.map((slug, index) => [slug, index]));
  return [...honors]
    .sort((a, b) => (rank.get(a.slug) ?? 99) - (rank.get(b.slug) ?? 99))
    .map(buildHonorView);
}
