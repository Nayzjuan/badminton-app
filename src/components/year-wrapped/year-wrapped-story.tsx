"use client";

// ============================================================
// Year Wrapped story — the seven scroll chapters
// ============================================================
// Presentational only: the shell owns intro/chapter navigation/scroll
// observation and the share actions. Every visible value comes from the
// immutable snapshot; copy adapts for low-volume and zero-game seasons.
// ============================================================

import type { CSSProperties, ReactNode } from "react";
import {
  buildHonorViews,
  formatMonthName,
  formatPercent,
  formatStreakRange,
  formatWholeNumber,
  plural,
  YEAR_WRAPPED_HONOR_RULES,
} from "@/lib/year-wrapped-honors";
import type {
  YearWrappedData,
  YearWrappedHonor,
  YearWrappedViewerMode,
} from "@/lib/year-wrapped-types";
import type { YearWrappedPerson } from "@/types/database";
import { HonorIcon } from "./year-wrapped-icons";
import { useCountUp } from "./use-count-up";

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

const delay = (ms: number): CSSProperties => ({ "--d": `${ms}ms` }) as CSSProperties;

const SHARE_HONOR = YEAR_WRAPPED_HONOR_RULES;

type StoryProps = {
  data: YearWrappedData;
  viewerMode?: YearWrappedViewerMode;
  visible: boolean[];
  registerSection: (index: number, el: HTMLElement | null) => void;
  shareBusy: boolean;
  onShare: () => void;
  onDownload: () => void;
  onCopy: () => void;
  onExit?: () => void;
  exitLabel?: string;
};

function PeopleCards({
  people,
  variant,
  year,
  viewerMode = "self",
}: {
  people: YearWrappedPerson[];
  variant: "partners" | "rivals";
  year: number;
  viewerMode?: YearWrappedViewerMode;
}) {
  if (people.length === 0) {
    const isPublic = viewerMode === "public";
    return (
      <div className="empty-panel">
        {variant === "partners"
          ? `No partners yet in ${year}.${isPublic ? "" : " Your first match will start this list."}`
          : `No rivals yet in ${year}.${isPublic ? "" : " The next game across the net will start this list."}`}
      </div>
    );
  }

  const [featured, ...rest] = people;
  const isPartner = variant === "partners";

  return (
    <div className="people-cards">
      <article className="person-card featured" data-reveal style={delay(170)}>
        <div className="person-top">
          <span className="person-rank">01</span>
          <span className="person-type">{isPartner ? "Most played with" : "Most met rival"}</span>
        </div>
        <div className="person-main">
          <div>
            <div className="person-name">{featured.name}</div>
            <div className="person-meta">
              {featured.sessions} {plural(featured.sessions, "session")}{" "}
              {isPartner ? "together" : "against each other"}
            </div>
          </div>
          <div className="person-games">
            <b>{featured.games}</b>
            <span>{plural(featured.games, "game")}</span>
          </div>
        </div>
        <div className="person-record">
          <span className="wl">
            {featured.wins}–{featured.losses}
          </span>
          <span className="sep" />
          <span className="pct">{formatPercent(featured.win_pct)} win rate</span>
        </div>
      </article>

      {rest.length > 0 && (
        <div
          className="person-subgrid"
          style={rest.length === 1 ? { gridTemplateColumns: "1fr" } : undefined}
        >
          {rest.map((person, index) => (
            <article
              key={person.player_id}
              className="person-card compact"
              data-reveal
              style={delay(250 + index * 80)}
            >
              <div className="person-top">
                <span className="person-rank">{String(index + 2).padStart(2, "0")}</span>
                <span className="person-type">
                  {person.sessions} {plural(person.sessions, "session")}
                </span>
              </div>
              <div className="person-name">{person.name}</div>
              <div className="person-games">
                <b>{person.games}</b>
                <span>{plural(person.games, "game")}</span>
              </div>
              <div className="person-record">
                <span className="wl">
                  {person.wins}–{person.losses}
                </span>
                <span className="sep" />
                <span className="pct">{formatPercent(person.win_pct)}</span>
              </div>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}

function HonorCards({
  honors,
  viewerMode,
  playerName,
}: {
  honors: YearWrappedHonor[];
  viewerMode: YearWrappedViewerMode;
  playerName: string;
}) {
  const views = buildHonorViews(honors, { viewerMode, playerName });
  if (views.length === 0) {
    return (
      <div className="empty-panel">
        No honors yet this year. A first completed match unlocks the next chapter.
      </div>
    );
  }

  return (
    <div className="honors-grid">
      {views.map((view, index) => (
        <article
          key={view.slug}
          className={`honor-card ${view.wide ? "wide" : "small"} ${view.rarity}`}
          data-reveal
          style={delay(170 + index * 70)}
        >
          <div className="honor-top">
            <span className="honor-icon" aria-hidden="true">
              <HonorIcon icon={view.icon} />
            </span>
            <span className="honor-rarity">{view.category}</span>
          </div>
          {view.wide ? (
            <div className="honor-wide-main">
              <div>
                <h3 className="honor-title">{view.title}</h3>
                <p className="honor-desc">{view.description}</p>
              </div>
              {view.value !== null && (
                <div className="honor-big">
                  {view.value}
                  <span>{view.unit}</span>
                </div>
              )}
            </div>
          ) : (
            <>
              <h3 className="honor-title">{view.title}</h3>
              <p className="honor-desc">{view.description}</p>
            </>
          )}
        </article>
      ))}
    </div>
  );
}

export function YearWrappedStory({
  data,
  viewerMode = "self",
  visible,
  registerSection,
  shareBusy,
  onShare,
  onDownload,
  onCopy,
  onExit,
  exitLabel,
}: StoryProps) {
  const { stats, monthly, topPartners, topRivals, honors, year } = data;
  const isPublic = viewerMode === "public";
  const playerName = data.playerName;
  const whose = isPublic ? `${playerName}’s` : "your";
  const whoseCap = isPublic ? `${playerName}’s` : "Your";
  const heroGames = useCountUp(stats.games, visible[0]);

  const months =
    monthly.length > 0
      ? monthly
      : Array.from({ length: 12 }, (_, i) => ({
          month: i + 1,
          games: 0,
          wins: 0,
          losses: 0,
          points_for: 0,
          points_against: 0,
          win_pct: 0,
        }));
  const maxGames = Math.max(1, ...months.map((m) => m.games));
  const peakMonth = months.reduce((best, m) => (m.games > best.games ? m : best), months[0]);
  const hasPeak = peakMonth && peakMonth.games > 0;
  const monthsOver40 = months.filter((m) => m.games > 40).length;
  const averageActiveMonth =
    stats.activeMonths > 0 ? (stats.games / stats.activeMonths).toFixed(1) : "—";
  const gamesPerSession = stats.sessions > 0 ? (stats.games / stats.sessions).toFixed(1) : "—";

  const honorsView = buildHonorViews(honors, { viewerMode, playerName });
  const volumeHonor = honorsView.find((h) => h.slug === "volume");
  const milestoneTarget =
    stats.games < 50 ? 50 : stats.games < 100 ? 100 : stats.games < 200 ? 200 : 300;
  const milestoneLabel = milestoneTarget === 300 ? "300+" : String(milestoneTarget);
  const milestoneFill = Math.min(100, (stats.games / milestoneTarget) * 100);

  const chartLabel = months.map((m) => `${formatMonthName(m.month)} ${m.games}`).join(", ");

  const recordHeading =
    stats.games === 0 ? (
      <>
        The record
        <br />
        <em>starts here.</em>
      </>
    ) : stats.wins === 0 ? (
      <>
        The next
        <br />
        <em>win.</em>
      </>
    ) : stats.winPct >= 50 ? (
      <>
        A winning
        <br />
        <em>year.</em>
      </>
    ) : (
      <>
        A year in
        <br />
        <em>the grind.</em>
      </>
    );

  const recordQuote =
    stats.games === 0
      ? "The next win is waiting."
      : stats.winPct >= 50
        ? isPublic
          ? `The scoreboard kept ${whose} side.`
          : "The scoreboard kept your side."
        : stats.wins === 0
          ? "The next win is waiting."
          : "Every close one counts.";

  const seasonHeading =
    stats.games === 0 ? (
      <>
        {isPublic ? `${playerName}’s next` : "Your next season"}
        <br />
        <em>{isPublic ? "season starts here." : "starts here."}</em>
      </>
    ) : (
      <>
        {stats.activeMonths} of {Math.max(stats.clubActiveMonths, stats.activeMonths)}
        <br />
        <em>months.</em>
      </>
    );

  const seasonDeck =
    stats.games === 0
      ? isPublic
        ? `Once ${playerName} steps on court, their months will start filling in.`
        : "Once you step on court, your months will start filling in."
      : stats.activeMonths === stats.clubActiveMonths
        ? isPublic
          ? `${playerName} played every month the club did.`
          : "You played every month the club did."
        : isPublic
          ? `${playerName} played ${stats.activeMonths} of the club's ${stats.clubActiveMonths} active months.`
          : `You played ${stats.activeMonths} of the club's ${stats.clubActiveMonths} active months.`;

  const seasonQuote =
    stats.games === 0
      ? isPublic
        ? `The court will be here when ${playerName} is ready.`
        : "The court will be here when you're ready."
      : isPublic
        ? `${playerName} didn’t just show up. They kept coming back.`
        : "You didn't just show up. You kept coming back.";

  const bestReturningPartner = [...topPartners]
    .filter((p) => p.games >= 5)
    .sort((a, b) => b.win_pct - a.win_pct || b.games - a.games)[0];
  const topPartner = topPartners[0];
  const topRival = topRivals[0];
  const partnerCount = topPartners.length;
  const rivalCount = topRivals.length;

  const partnerHeading =
    partnerCount === 0 ? (
      <>
        No
        <br />
        <em>partners yet.</em>
      </>
    ) : partnerCount === 1 ? (
      <>
        {whoseCap} top
        <br />
        <em>partner.</em>
      </>
    ) : (
      <>
        {whoseCap} top {partnerCount === 2 ? 2 : 3}
        <br />
        <em>partners.</em>
      </>
    );

  const rivalHeading =
    rivalCount === 0 ? (
      <>
        No
        <br />
        <em>rivals yet.</em>
      </>
    ) : rivalCount === 1 ? (
      <>
        {whoseCap} top
        <br />
        <em>rival.</em>
      </>
    ) : (
      <>
        {whoseCap} top {rivalCount === 2 ? 2 : 3}
        <br />
        <em>rivals.</em>
      </>
    );

  const partnerDeck = isPublic
    ? `The teammates ${playerName} shared the most games with in ${year}.`
    : `The teammates you shared the most games with in ${year}.`;
  const rivalDeck = isPublic
    ? `The players ${playerName} met most across the net in ${year}.`
    : `The players you met most across the net in ${year}.`;

  const honorTitle =
    honorsView.length === 0 ? (
      <>
        {whoseCap} {year}
        <br />
        <em>honors.</em>
      </>
    ) : (
      <>
        {honorsView.length} {honorsView.length === 1 ? "thing" : "things"} {year}
        <br />
        <em>gave {isPublic ? playerName : "you"}.</em>
      </>
    );

  const shareCopy: ReactNode =
    isPublic && stats.games > 0 && stats.clubMatches > 0 ? (
      <>
        <strong>
          {formatWholeNumber(stats.games)} of the club&rsquo;s{" "}
          {formatWholeNumber(stats.clubMatches)} {plural(stats.clubMatches, "match")}
        </strong>{" "}
        had {playerName} on court in {year}.
      </>
    ) : !isPublic && stats.games > 0 && stats.clubMatches > 0 ? (
      <>
        <strong>
          {formatWholeNumber(stats.games)} of the club&rsquo;s{" "}
          {formatWholeNumber(stats.clubMatches)} {plural(stats.clubMatches, "match")}
        </strong>{" "}
        had you on court in {year}.
      </>
    ) : isPublic && stats.games > 0 ? (
      <>
        {playerName} played{" "}
        <strong>
          {formatWholeNumber(stats.games)} {plural(stats.games, "game")}
        </strong>{" "}
        in {year}.
      </>
    ) : !isPublic && stats.games > 0 ? (
      <>
        You played{" "}
        <strong>
          {formatWholeNumber(stats.games)} {plural(stats.games, "game")}
        </strong>{" "}
        in {year}.
      </>
    ) : (
      <>
        {isPublic
          ? `${playerName} is ready for the next season.`
          : "You’re ready for the next season."}
      </>
    );

  const volumeTitle =
    volumeHonor?.title ?? (stats.games > 0 ? `Season Starter` : `${year} Wrapped`);

  return (
    <>
      {/* 02 · THE NUMBER */}
      <section
        className={`chapter chapter--number ${visible[0] ? "is-visible" : ""}`}
        id="ch-number"
        data-chapter="0"
        ref={(el) => registerSection(0, el)}
      >
        <div className="chapter-inner">
          <div className="number-top">
            <div>
              <p className="eyebrow" data-reveal>
                02 <span>The number</span>
              </p>
              <h2 data-reveal style={delay(70)} tabIndex={-1}>
                The year,
                <br />
                <em>counted.</em>
              </h2>
            </div>
            {volumeHonor && (
              <div className="game-badge" data-reveal style={delay(150)}>
                {volumeHonor.title}
              </div>
            )}
          </div>

          <div className="hero-number" aria-label={`${stats.games} ${plural(stats.games, "game")}`}>
            {formatWholeNumber(heroGames)}
          </div>
          <p className="hero-label" data-reveal style={delay(240)}>
            Games played in {year}
          </p>
          <p className="hero-deck" data-reveal style={delay(300)}>
            {stats.sessions > 0 ? (
              <>
                {stats.sessions} {plural(stats.sessions, "session")}. {stats.activeMonths}{" "}
                {plural(stats.activeMonths, "month")}. <strong>{gamesPerSession} games</strong>{" "}
                every time {isPublic ? playerName : "you"} stepped on court.
              </>
            ) : (
              <>
                {isPublic
                  ? `${playerName}’s first game is waiting.`
                  : "Your first game is waiting."}
              </>
            )}
          </p>

          <div className="milestones" data-reveal style={delay(360)}>
            <div className="milestone-head">
              <span>Season mileage</span>
              <strong>
                {stats.games} / {milestoneLabel}
              </strong>
            </div>
            <div className="milestone-track" aria-hidden="true">
              <div
                className="milestone-fill"
                style={{ width: visible[0] ? `${milestoneFill}%` : "0%" }}
              />
              <div className="milestone-marker" />
            </div>
            <div className="milestone-ticks" aria-hidden="true">
              <span>50</span>
              <span>100</span>
              <span>200</span>
              <span>300+</span>
            </div>
          </div>
          <p className="definition" data-reveal style={delay(420)}>
            Games = completed matches played.
          </p>
          <div className="scroll-cue" data-reveal style={delay(470)}>
            <span>Scroll for the season</span>
            <svg
              width="13"
              height="13"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M12 3v18M6 15l6 6 6-6" />
            </svg>
          </div>
        </div>
      </section>

      {/* 03 · THE LONG SEASON */}
      <section
        className={`chapter chapter--season ${visible[1] ? "is-visible" : ""}`}
        id="ch-season"
        data-chapter="1"
        ref={(el) => registerSection(1, el)}
      >
        <div className="chapter-inner">
          <p className="eyebrow" data-reveal>
            03 <span>The long season</span>
          </p>
          <h2 data-reveal style={delay(70)} tabIndex={-1}>
            {seasonHeading}
          </h2>
          <p className="deck" data-reveal style={delay(140)}>
            {seasonDeck}
          </p>

          <div
            className="month-chart"
            data-reveal
            style={delay(200)}
            role="img"
            aria-label={`Games per month in ${year}: ${chartLabel}.`}
          >
            {months.map((month, index) => {
              const isPeak = hasPeak && month.month === peakMonth?.month && month.games > 0;
              return (
                <div
                  key={month.month}
                  className={`bar-col ${month.games > 0 ? "on" : "zero"} ${isPeak ? "peak" : ""}`}
                >
                  <span className="bar-value">{month.games > 0 ? month.games : ""}</span>
                  <div
                    className="bar"
                    style={
                      {
                        "--h": `${month.games > 0 ? (month.games / maxGames) * 100 : 0}%`,
                        "--d": `${index * 30}ms`,
                      } as CSSProperties
                    }
                  />
                  <span className="bar-label">{MONTH_SHORT[month.month - 1]}</span>
                </div>
              );
            })}
          </div>
          <div className="chart-caption" data-reveal style={delay(300)}>
            <span>Games per month</span>
            <span>
              <b>{stats.games}</b> in total
            </span>
          </div>

          <div className="season-insights" data-reveal style={delay(360)}>
            <div className="season-insight">
              <span>Busiest month</span>
              <strong>
                {hasPeak ? (
                  <>
                    {formatMonthName(peakMonth.month)} ·{" "}
                    <em>
                      {peakMonth.games} {plural(peakMonth.games, "game")}
                    </em>
                  </>
                ) : (
                  "—"
                )}
              </strong>
            </div>
            <div className="season-insight">
              <span>Months over 40</span>
              <strong>{monthsOver40}</strong>
            </div>
            <div className="season-insight">
              <span>Average active month</span>
              <strong>{averageActiveMonth === "—" ? "—" : `${averageActiveMonth} games`}</strong>
            </div>
          </div>

          <div className="chapter-foot" data-reveal style={delay(420)}>
            <p className="season-quote">{seasonQuote}</p>
          </div>
        </div>
      </section>

      {/* 04 · THE RECORD */}
      <section
        className={`chapter chapter--record ${visible[2] ? "is-visible" : ""}`}
        id="ch-record"
        data-chapter="2"
        ref={(el) => registerSection(2, el)}
      >
        <div className="chapter-inner">
          <p className="eyebrow" data-reveal>
            04 <span>The record</span>
          </p>
          <h2 data-reveal style={delay(70)} tabIndex={-1}>
            {recordHeading}
          </h2>

          <div className="winrate-giant" data-reveal style={delay(130)}>
            {stats.winPct.toFixed(1)}
            <span>%</span>
          </div>
          <p className="record-deck" data-reveal style={delay(190)}>
            <strong>
              {stats.wins} {plural(stats.wins, "win")}
            </strong>{" "}
            · {stats.losses} {plural(stats.losses, "loss", "losses")}{" "}
            <span style={{ color: "var(--dim)" }}>
              / {stats.games} {plural(stats.games, "game")}
            </span>
          </p>
          <div className="winbar" data-reveal style={delay(230)} aria-hidden="true">
            <span style={{ width: visible[2] ? `${Math.min(100, stats.winPct)}%` : "0%" }} />
          </div>

          <div className="record-metrics" data-reveal style={delay(280)}>
            <div className="metric">
              <strong>{formatWholeNumber(stats.pointsFor)}</strong>
              <span>Points won</span>
            </div>
            <div className="metric">
              <strong>{formatWholeNumber(stats.pointsAgainst)}</strong>
              <span>Points allowed</span>
            </div>
            <div className="metric">
              <strong className="plus">
                {stats.pointDiff >= 0 ? "+" : ""}
                {formatWholeNumber(stats.pointDiff)}
              </strong>
              <span>Point diff</span>
            </div>
          </div>

          <div className="streak-card" data-reveal style={delay(350)}>
            <div className="streak-copy">
              <span>Longest win streak</span>
              <strong>
                {stats.longestWinStreak > 0
                  ? `${stats.longestWinStreak} straight win${stats.longestWinStreak === 1 ? "" : "s"}.`
                  : "No win streak yet."}
              </strong>
              <small>
                {formatStreakRange(stats.streakStart, stats.streakEnd) || "Next season."}
              </small>
            </div>
            <div className="streak-num">
              {stats.longestWinStreak}
              <span>in a row</span>
            </div>
          </div>

          <div className="chapter-foot" data-reveal style={delay(420)}>
            <p className="season-quote">{recordQuote}</p>
          </div>
        </div>
      </section>

      {/* 05 · TOP PARTNERS */}
      <section
        className={`chapter chapter--partners ${visible[3] ? "is-visible" : ""}`}
        id="ch-partners"
        data-chapter="3"
        ref={(el) => registerSection(3, el)}
      >
        <div className="chapter-inner">
          <p className="eyebrow" data-reveal>
            05 <span>The people · partners</span>
          </p>
          <h2 data-reveal style={delay(60)} tabIndex={-1}>
            {partnerHeading}
          </h2>
          <p className="deck" data-reveal style={delay(120)}>
            {partnerDeck}
          </p>
          <PeopleCards
            people={topPartners}
            variant="partners"
            year={year}
            viewerMode={viewerMode}
          />
          {bestReturningPartner && (
            <p className="people-insight" data-reveal style={delay(390)}>
              <span>
                <strong>{bestReturningPartner.name}</strong> was{" "}
                {isPublic ? `${playerName}’s` : "your"} best-returning partner:{" "}
                <strong>{formatPercent(bestReturningPartner.win_pct)}</strong> together.
              </span>
            </p>
          )}
          <div className="people-foot" data-reveal style={delay(440)}>
            <p className="ranking-note">
              Ranked by games played together. Ties broken by wins, then point differential.
            </p>
          </div>
        </div>
      </section>

      {/* 06 · TOP RIVALS */}
      <section
        className={`chapter chapter--rivals ${visible[4] ? "is-visible" : ""}`}
        id="ch-rivals"
        data-chapter="4"
        ref={(el) => registerSection(4, el)}
      >
        <div className="chapter-inner">
          <p className="eyebrow" data-reveal>
            06 <span>The people · rivals</span>
          </p>
          <h2 data-reveal style={delay(60)} tabIndex={-1}>
            {rivalHeading}
          </h2>
          <p className="deck" data-reveal style={delay(120)}>
            {rivalDeck}
          </p>
          <PeopleCards people={topRivals} variant="rivals" year={year} viewerMode={viewerMode} />
          {topRival && (
            <p className="people-insight" data-reveal style={delay(390)}>
              <span>
                {isPublic ? playerName : "You"} met <strong>{topRival.name}</strong>{" "}
                {topRival.games} {plural(topRival.games, "time")}.{" "}
                {topPartner && topRival.games > topPartner.games
                  ? "More than any teammate. Badminton is complicated."
                  : "A familiar face across the net."}
              </span>
            </p>
          )}
          <div className="people-foot" data-reveal style={delay(440)}>
            <p className="ranking-note">
              Ranked by games against. Ties broken by wins, then point differential.
            </p>
          </div>
        </div>
      </section>

      {/* 07 · HONORS */}
      <section
        className={`chapter chapter--honors ${visible[5] ? "is-visible" : ""}`}
        id="ch-honors"
        data-chapter="5"
        ref={(el) => registerSection(5, el)}
      >
        <div className="chapter-inner">
          <p className="eyebrow" data-reveal>
            07 <span>The honors</span>
          </p>
          <h2 className="honors-title" data-reveal style={delay(60)} tabIndex={-1}>
            {honorTitle}
          </h2>
          <p className="deck honors-sub" data-reveal style={delay(120)}>
            Year-level honors. Partner and rivalry honors stay on their cards.
          </p>
          <HonorCards honors={honors} viewerMode={viewerMode} playerName={playerName} />
          <details className="honor-rules" data-reveal style={delay(580)}>
            <summary>How honors work</summary>
            <p>{SHARE_HONOR}</p>
          </details>
        </div>
      </section>

      {/* 08 · SHARE */}
      <section
        className={`chapter chapter--share ${visible[6] ? "is-visible" : ""}`}
        id="ch-share"
        data-chapter="6"
        ref={(el) => registerSection(6, el)}
      >
        <div className="chapter-inner">
          <p className="eyebrow" data-reveal>
            08 <span>Take it with you</span>
          </p>
          <h2 className="share-lead" data-reveal style={delay(60)} tabIndex={-1}>
            {isPublic ? `${playerName}’s` : "Your"} year,
            <br />
            <em>in one card.</em>
          </h2>

          <div className="share-wrap">
            <div className="share-card" data-reveal>
              <div className="share-card-top">
                <span>{data.playerName}</span>
                <span>{year}</span>
              </div>
              <div className="share-card-mark">Year Wrapped</div>
              <div className="share-card-number">{stats.games}</div>
              <div className="share-card-games">games played</div>
              <div className="share-card-rail" aria-hidden="true">
                {Array.from({ length: 12 }, (_, i) => (
                  <span
                    key={i}
                    className={months.some((m) => m.month === i + 1 && m.games > 0) ? "on" : ""}
                  />
                ))}
              </div>
              <div className="share-card-record">
                <span>
                  {stats.wins}–{stats.losses}
                </span>
                <i />
                <span>{formatPercent(stats.winPct)}</span>
              </div>
              <div className="share-card-foot">
                <span>
                  {stats.sessions} {plural(stats.sessions, "session")} · {stats.activeMonths}{" "}
                  {plural(stats.activeMonths, "month")}
                </span>
                <span>{volumeTitle}</span>
              </div>
            </div>
          </div>

          <p className="share-copy" data-reveal style={delay(220)}>
            {shareCopy}
          </p>
          <div className="share-actions" data-reveal style={delay(280)}>
            <button
              className="btn btn-primary"
              type="button"
              data-share
              disabled={shareBusy}
              onClick={onShare}
            >
              {isPublic ? "Share this year" : "Share your year"}
            </button>
            <div className="share-secondary">
              <button
                className="btn btn-ghost"
                type="button"
                data-download
                disabled={shareBusy}
                onClick={onDownload}
              >
                Download card
              </button>
              <button className="btn btn-ghost" type="button" data-copy onClick={onCopy}>
                Copy link
              </button>
            </div>
          </div>
          {!isPublic && (
            <p className="share-note" data-reveal style={delay(310)}>
              Your year is saved here. Come back any time.
            </p>
          )}
          <div className="closing" data-reveal style={delay(340)}>
            <strong>See you in {year + 1}.</strong>
            <span>
              Same court.
              <br />
              Bigger year.
            </span>
          </div>
          {onExit && exitLabel && (
            <button className="final-exit" type="button" onClick={onExit}>
              {exitLabel}
            </button>
          )}
        </div>
      </section>
    </>
  );
}
