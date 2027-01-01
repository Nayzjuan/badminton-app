// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { cleanup, render as renderDom } from "@testing-library/react";
import { YearWrappedStory } from "@/components/year-wrapped/year-wrapped-story";
import { YearWrappedShell } from "@/components/year-wrapped/year-wrapped-shell";
import type { YearWrappedData } from "@/lib/year-wrapped-types";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
}));

afterEach(cleanup);

const visible = Array.from({ length: 7 }, () => true);
const handlers = {
  registerSection: () => {},
  shareBusy: false,
  onShare: () => {},
  onDownload: () => {},
  onCopy: () => {},
  onExit: () => {},
  exitLabel: "Enter session",
};

const monthly = Array.from({ length: 12 }, (_, i) => ({
  month: i + 1,
  games: i >= 3 ? (i === 9 ? 55 : 20) : 0,
  wins: i >= 3 ? 12 : 0,
  losses: i >= 3 ? 8 : 0,
  points_for: 0,
  points_against: 0,
  win_pct: i >= 3 ? 60 : 0,
}));

function makeData(overrides: Partial<YearWrappedData> = {}): YearWrappedData {
  return {
    year: 2026,
    clubSlug: "chillax",
    clubName: "Chillax",
    playerId: "player-1",
    playerName: "Stelle",
    sharePath: "/c/chillax/wrapped/year/2026/player-1",
    stats: {
      games: 302,
      wins: 207,
      losses: 95,
      pointsFor: 8791,
      pointsAgainst: 7914,
      pointDiff: 877,
      winPct: 68.5,
      sessions: 51,
      activeMonths: 9,
      clubActiveMonths: 9,
      clubPlayers: 327,
      clubMatches: 1919,
      longestWinStreak: 13,
      streakStart: "2026-07-23",
      streakEnd: "2026-08-06",
    },
    monthly,
    topPartners: [
      {
        player_id: "p1",
        name: "Frank",
        games: 26,
        wins: 18,
        losses: 8,
        win_pct: 69.2,
        sessions: 19,
      },
      {
        player_id: "p2",
        name: "Alvin DG",
        games: 25,
        wins: 21,
        losses: 4,
        win_pct: 84,
        sessions: 23,
      },
    ],
    topRivals: [
      {
        player_id: "r1",
        name: "Veejay Banda",
        games: 56,
        wins: 44,
        losses: 12,
        win_pct: 78.6,
        sessions: 34,
      },
    ],
    honors: [
      { slug: "volume", data: { tier: "iron_court", games: 302 } },
      {
        slug: "night_of_year",
        data: { wins: 7, losses: 0, date: "2026-07-25", games: 7 },
      },
      { slug: "longest_night", data: { games: 8, date: "2026-07-04" } },
      { slug: "best_month", data: { month: 7, games: 41, win_pct: 80.5 } },
      {
        slug: "closest_win",
        data: { points_for: 31, points_against: 30, margin: 1, date: "2026-12-05" },
      },
      {
        slug: "biggest_blowout",
        data: { points_for: 31, points_against: 12, margin: 19, date: "2026-06-25" },
      },
    ],
    ...overrides,
  };
}

function render(data: YearWrappedData, viewerMode: "self" | "public" = "self"): string {
  return renderToStaticMarkup(
    <YearWrappedStory data={data} viewerMode={viewerMode} visible={visible} {...handlers} />
  );
}

describe("Year Wrapped story copy and states", () => {
  it("renders the full six-honor, winning template with the player's data", () => {
    const html = render(makeData());
    expect(html).toContain("A winning");
    expect(html).toContain("year.");
    expect(html).toContain("Iron Court");
    expect(html).toContain("Season mileage");
    expect(html).toContain("302 / 300+");
    expect(html).toContain("95 losses");
    expect(html).not.toContain("losss");
    expect(html).toContain("1,919 matches");
    expect(html).not.toContain("matchs");
    expect(html).toContain("Night of the Year");
    expect(html).toContain("7–0 on 25 Jul. A perfect night.");
    expect(html).toContain("Longest Night");
    expect(html).toContain("8 games on 4 Jul. You stayed for every one.");
    expect(html).toContain("Best Month");
    expect(html).toContain("July. 80.5% across 41 games.");
    expect(html).toContain("Closest Win");
    expect(html).toContain("31–30 on 5 Dec. One point was enough.");
    expect(html).toContain("Biggest Blowout");
    expect(html).toContain("31–12 on 25 Jun. A statement win.");
    expect(html).toContain("6 things");
    // This copy only exists for players who qualify for Best Month (10+ games).
    expect(html).not.toContain("Most games in the club");
    expect(html).toContain("Stelle");
  });

  it("does not call a losing or partially-games season a winning year", () => {
    const html = render(
      makeData({
        playerName: "Ravi",
        stats: {
          ...makeData().stats,
          games: 18,
          wins: 2,
          losses: 16,
          winPct: 11.1,
          pointsFor: 250,
          pointsAgainst: 400,
          pointDiff: -150,
          longestWinStreak: 1,
          streakStart: "2026-06-25",
          streakEnd: "2026-06-25",
          sessions: 4,
          activeMonths: 3,
          clubActiveMonths: 9,
        },
        honors: [{ slug: "volume", data: { tier: "season_starter", games: 18 } }],
      })
    );
    expect(html).not.toContain("A winning");
    expect(html).not.toContain("The scoreboard kept your side.");
    expect(html).toContain("A year in");
    expect(html).toContain("Every close one counts.");
    expect(html).toContain("Season Starter");
  });

  it("renders an honest zero-game Wrapped without fake honors or partner cards", () => {
    const zeroData = makeData({
      playerName: "New Player",
      stats: {
        games: 0,
        wins: 0,
        losses: 0,
        pointsFor: 0,
        pointsAgainst: 0,
        pointDiff: 0,
        winPct: 0,
        sessions: 0,
        activeMonths: 0,
        clubActiveMonths: 9,
        clubPlayers: 327,
        clubMatches: 1919,
        longestWinStreak: 0,
        streakStart: null,
        streakEnd: null,
      },
      monthly: monthly.map((m) => ({
        ...m,
        games: 0,
        wins: 0,
        losses: 0,
        win_pct: 0,
      })),
      topPartners: [],
      topRivals: [],
      honors: [],
    });
    const html = render(zeroData);
    expect(html).toContain("The record");
    expect(html).toContain("starts here.");
    expect(html).toContain("ready for the next season.");
    expect(html).toContain("No partners yet in 2026.");
    expect(html).toContain("No rivals yet in 2026.");
    expect(html).toContain("No honors yet this year.");
    expect(html).toContain("No win streak yet.");
    expect(html).not.toContain("A winning");
    expect(html).not.toContain("The scoreboard kept your side.");
    expect(html).not.toContain('class="honor-card');
    expect(html).not.toContain("You basically moved in.");
    expect(html).not.toContain("Most games in the club");
    expect(html).toContain("0 sessions · 0 months");
    expect(html).not.toContain(">Busiest<");
    expect(html).not.toContain(">Partner<");
    expect(html).not.toContain(">Rival<");
  });

  it("renders the share card as a recap of every chapter", () => {
    const html = render(makeData());
    expect(html).toContain("Year Wrapped");
    expect(html).toContain("games played");
    expect(html).toContain("207–95");
    expect(html).toContain("68.5%");
    expect(html).toContain("51 sessions · 9 months");
    expect(html).toContain("Iron Court");
    expect(html).toContain("Busiest");
    expect(html).toContain("October · 55");
    expect(html).toContain("13 wins");
    expect(html).toContain("23 Jul → 6 Aug 2026");
    expect(html).toContain("Frank");
    expect(html).toContain("26 games · 18–8");
    expect(html).toContain("Veejay Banda");
    expect(html).toContain("56 games · 44–12");
    expect(html).toContain("Night of the Year");
    expect(html).toContain("7–0 · 25 Jul");
    expect(html).toContain("Longest Night");
    expect(html).toContain("Best Month");
    expect(html).toContain("Closest Win");
    expect(html).toContain("Biggest Blowout");
    expect(html).not.toContain("share-card-rail");
  });

  it("uses singular units for a one-game, one-session year", () => {
    const base = makeData();
    const html = render(
      makeData({
        stats: {
          ...base.stats,
          games: 1,
          wins: 1,
          losses: 0,
          winPct: 100,
          sessions: 1,
          activeMonths: 1,
          clubActiveMonths: 1,
          clubMatches: 1,
        },
        topPartners: [
          {
            ...base.topPartners[0],
            games: 1,
            wins: 1,
            losses: 0,
            win_pct: 100,
            sessions: 1,
          },
        ],
        topRivals: [{ ...base.topRivals[0], games: 1, wins: 1, losses: 0, sessions: 1 }],
        honors: [],
      })
    );
    expect(html).toContain("1 session");
    expect(html).toContain("1 month");
    expect(html).toContain("1 game");
    expect(html).toContain("1 win");
    expect(html).toContain("1 time");
    expect(html).toContain("1 match");
    expect(html).not.toContain("1 sessions");
    expect(html).not.toContain("1 months");
    expect(html).not.toContain("1 games");
    expect(html).not.toContain("1 wins");
    expect(html).not.toContain("1 times");
    expect(html).not.toContain("1 matches");
  });

  it("renders a public share in third person and uses count-aware People headings", () => {
    const html = render(makeData(), "public");
    expect(html).toContain("Stelle’s top 2");
    expect(html).toContain("partners.");
    expect(html).toContain("Stelle’s top");
    expect(html).toContain("rival.");
    expect(html).toContain("The teammates Stelle shared the most games with in 2026.");
    expect(html).toContain("The players Stelle met most across the net in 2026.");
    expect(html).toContain("Stelle met");
    expect(html).toContain("had Stelle on court");
    expect(html).toContain("Stelle played every month the club did.");
    expect(html).toContain("Share this year");
    expect(html).not.toContain("Share your year");
    expect(html).not.toContain("Your year is saved here");
    expect(html).not.toContain("Your top 3");
    expect(html).toContain("Stelle basically moved in.");
    expect(html).toContain("Stelle stayed for every one.");
    expect(html).not.toContain("You basically moved in.");
    expect(html).not.toContain("You stayed for every one.");
  });

  it("uses singular intro labels for one player, match, game, session, and month", () => {
    const base = makeData();
    const { container, unmount } = renderDom(
      <YearWrappedShell
        data={makeData({
          stats: {
            ...base.stats,
            clubPlayers: 1,
            clubMatches: 1,
            games: 1,
            sessions: 1,
            activeMonths: 1,
            clubActiveMonths: 1,
          },
          topPartners: [],
          topRivals: [],
          honors: [],
        })}
        exitHref="/"
        exitLabel="Home"
      />
    );
    expect(container.querySelector(".greet-stat--players span")?.textContent).toBe("player");
    expect(container.querySelector(".greet-stat--matches span")?.textContent).toBe("match");
    expect(container.querySelector(".intro-scope")?.textContent).toContain("1 player · one season");
    const teaser = container.querySelector(".intro-teaser")?.textContent ?? "";
    expect(teaser).toContain("game");
    expect(teaser).toContain("session");
    expect(teaser).toContain("month");
    expect(teaser).not.toContain("games");
    expect(teaser).not.toContain("sessions");
    expect(teaser).not.toContain("months");
    unmount();
  });

  it("uses the English plural on the greeting for more than one match", () => {
    const { container, unmount } = renderDom(
      <YearWrappedShell data={makeData()} exitHref="/" exitLabel="Home" />
    );
    expect(container.querySelector(".greet-stat--matches span")?.textContent).toBe("matches");
    expect(container.textContent).not.toContain("matchs");
    unmount();
  });

  it("shows the player's name in the public header before the story", () => {
    const html = renderToStaticMarkup(
      <YearWrappedShell
        data={makeData()}
        autoStart
        viewerMode="public"
        exitHref="/c/chillax"
        exitLabel="Back to club"
      />
    );
    expect(html).toMatch(/class="app-mark"[\s\S]*?Stelle[\s\S]*?2026 Wrapped/);
    expect(html).toContain("Share this year");
    expect(html).toContain("Top 2 partners");
    expect(html).not.toContain("Top 3 partners");
    expect(html).not.toContain("Your year is saved here");
    expect(html).toContain("app-exit");
    expect(html).toContain("Back to club");
  });

  it("hides in-app leave controls on a public share with no exit", () => {
    const html = renderToStaticMarkup(
      <YearWrappedShell data={makeData()} autoStart viewerMode="public" />
    );
    expect(html).toContain("Copy link");
    expect(html).not.toContain("app-exit");
    expect(html).not.toContain("final-exit");
    expect(html).not.toContain("Open Badminton Queue");
    expect(html).not.toContain("Back to club");
  });
});
