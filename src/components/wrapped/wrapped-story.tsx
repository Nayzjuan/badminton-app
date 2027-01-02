"use client";

// ============================================================
// WrappedStory — Session Wrapped's five-chapter story
// ============================================================
// Chapters are selected by the pure model in
// src/lib/session-wrapped-story.ts; an empty chapter is never rendered.
// Every chapter's content is in the DOM immediately (no animation gate):
// an award, a match or the next chapter is reachable before any motion
// finishes. Only the numbers count up.
//
// Navigation copies Year Wrapped: a fixed Prev / Next bar, a polite
// live chapter label, and an IntersectionObserver that tracks the
// chapter currently in view. Reduced-motion users jump instead of
// scrolling smoothly and see final numbers at once.
// ============================================================

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { MatchHistory as MatchHistoryRow } from "@/types/database";
import { useCountUp } from "@/components/year-wrapped/use-count-up";
import {
  buildSessionStory,
  type SessionStoryChapterId,
  type SessionStoryModel,
} from "@/lib/session-wrapped-story";
import { formatSessionShareDate } from "@/lib/session-wrapped-share-card";
import type { WrappedStats } from "./wrapped-shell";
import { WrappedAwardCard } from "./wrapped-award-card";
import { WrappedCompare } from "./wrapped-compare";
import { WrappedMatchRecap } from "./wrapped-match-recap";
import styles from "./wrapped-story.module.css";

export type WrappedStoryProps = {
  stats: WrappedStats;
  matchHistory: MatchHistoryRow[];
  sessionId: string;
  playerId: string;
  sessionName: string;
  sessionDate: string | null;
  clubName: string | null;
};

function Eyebrow({ index, total, label }: { index: number; total: number; label: string }) {
  return (
    <p className={styles.eyebrow}>
      {String(index + 1).padStart(2, "0")} / {String(total).padStart(2, "0")} · {label}
    </p>
  );
}

function NightChapter({
  stats,
  sessionName,
  sessionDate,
  clubName,
  index,
  total,
}: {
  stats: WrappedStats;
  sessionName: string;
  sessionDate: string | null;
  clubName: string | null;
  index: number;
  total: number;
}) {
  const dateLabel = formatSessionShareDate(sessionDate);
  const meta = [dateLabel, clubName?.trim()].filter(Boolean).join(" · ");
  const sessionTitle = sessionName.trim() || "Badminton night";
  return (
    <div className={styles.inner}>
      <Eyebrow index={index} total={total} label="The night" />
      <h2 id="story-night-title" className={styles.title}>
        {sessionTitle}
      </h2>
      {meta && <p className={styles.meta}>{meta}</p>}
      <p className={styles.record} aria-hidden="true">
        {stats.wins}–{stats.losses}
      </p>
      <p className={styles.recordCaption}>
        {stats.games} games · {stats.wins} wins · {stats.losses} losses
      </p>
    </div>
  );
}

function NumbersChapter({
  stats,
  start,
  index,
  total,
}: {
  stats: WrappedStats;
  start: boolean;
  index: number;
  total: number;
}) {
  const winPctTarget = Number.isFinite(stats.winPct) ? Math.round(stats.winPct) : 0;
  const pointsTarget = Number.isFinite(stats.pointsFor) ? stats.pointsFor : 0;
  const diffTarget = Number.isFinite(stats.pointDiff) ? stats.pointDiff : 0;
  const rankTarget = stats.sessionRank ?? 0;

  const winPct = useCountUp(winPctTarget, start);
  const points = useCountUp(pointsTarget, start);
  const pointDiff = useCountUp(diffTarget, start);
  const rank = useCountUp(rankTarget, start);

  const hasGames = stats.games > 0;
  const diffLabel = pointDiff > 0 ? `+${pointDiff}` : String(pointDiff);
  const rankLabel = stats.sessionRank === null || rank <= 0 ? "—" : `#${rank}`;

  const metrics = [
    { label: "Win rate", value: hasGames ? `${winPct}%` : "—" },
    { label: "Points scored", value: points.toLocaleString("en-US") },
    { label: "Point difference", value: diffLabel },
    { label: "Night rank", value: rankLabel },
  ];

  return (
    <div className={styles.inner}>
      <Eyebrow index={index} total={total} label="The numbers" />
      <h2 id="story-numbers-title" className={styles.title}>
        The numbers.
      </h2>
      <div className={styles.numbers}>
        {metrics.map((metric) => (
          <div key={metric.label} className={styles.metric}>
            <p className={styles.metricLabel}>{metric.label}</p>
            <p className={styles.metricValue}>{metric.value}</p>
          </div>
        ))}
      </div>
    </div>
  );
}

function AwardsChapter({
  model,
  stats,
  showAll,
  onToggle,
  index,
  total,
}: {
  model: SessionStoryModel;
  stats: WrappedStats;
  showAll: boolean;
  onToggle: () => void;
  index: number;
  total: number;
}) {
  const visible = showAll ? model.awards : model.topAwards;
  const canExpand = model.awards.length > model.topAwards.length;

  return (
    <div className={styles.inner}>
      <Eyebrow index={index} total={total} label="The awards" />
      <h2 id="story-awards-title" className={styles.title}>
        The awards.
      </h2>
      <div id="story-awards-list" className={styles.awards}>
        {visible.map((slug, cardIndex) => (
          <WrappedAwardCard
            key={`${slug}-${cardIndex}`}
            slug={slug}
            data={stats.awardData[slug] ?? {}}
            index={cardIndex}
          />
        ))}
      </div>
      {canExpand && (
        <button
          type="button"
          className={styles.more}
          aria-expanded={showAll}
          aria-controls="story-awards-list"
          onClick={onToggle}
        >
          {showAll
            ? `Show top ${model.topAwards.length} awards`
            : `See all ${model.awards.length} awards`}
        </button>
      )}
    </div>
  );
}

function PeopleChapter({
  model,
  index,
  total,
}: {
  model: SessionStoryModel;
  index: number;
  total: number;
}) {
  return (
    <div className={styles.inner}>
      <Eyebrow index={index} total={total} label="The people" />
      <h2 id="story-people-title" className={styles.title}>
        The people.
      </h2>
      <div className={styles.people}>
        {model.partner && (
          <div className={styles.person}>
            <p className={styles.personLabel}>Partner</p>
            <p className={styles.personName}>{model.partner.name}</p>
            {model.partner.games !== null && (
              <p className={styles.personDetail}>
                {model.partner.games} {model.partner.games === 1 ? "game" : "games"} together
                tonight
              </p>
            )}
          </div>
        )}
        {model.nemesis && (
          <div className={styles.person}>
            <p className={styles.personLabel}>Nemesis</p>
            <p className={styles.personName}>{model.nemesis.name}</p>
            {model.nemesis.losses !== null && (
              <p className={styles.personDetail}>
                {model.nemesis.losses} {model.nemesis.losses === 1 ? "loss" : "losses"} to them
                tonight
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function MatchesChapter({
  matchHistory,
  index,
  total,
}: {
  matchHistory: MatchHistoryRow[];
  index: number;
  total: number;
}) {
  return (
    <>
      <div className={styles.inner}>
        <Eyebrow index={index} total={total} label="Every match" />
        <h2 id="story-matches-title" className={styles.title}>
          Every match.
        </h2>
      </div>
      <div className={styles.recapWrap}>
        <WrappedMatchRecap matchHistory={matchHistory} />
      </div>
    </>
  );
}

export function WrappedStory({
  stats,
  matchHistory,
  sessionId,
  playerId,
  sessionName,
  sessionDate,
  clubName,
}: WrappedStoryProps) {
  const model = useMemo(
    () =>
      buildSessionStory({
        games: stats.games,
        wins: stats.wins,
        losses: stats.losses,
        pointsFor: stats.pointsFor,
        pointsAgainst: stats.pointsAgainst,
        pointDiff: stats.pointDiff,
        winPct: stats.winPct,
        sessionRank: stats.sessionRank,
        earnedAwards: stats.earnedAwards,
        awardData: stats.awardData,
        matchCount: matchHistory.length,
      }),
    [stats, matchHistory.length]
  );

  const [activeChapter, setActiveChapter] = useState(0);
  const [showAllAwards, setShowAllAwards] = useState(false);
  const [reduceMotion, setReduceMotion] = useState(false);
  const sectionRefs = useRef<(HTMLElement | null)[]>([]);
  const prevRef = useRef<HTMLButtonElement | null>(null);
  const nextRef = useRef<HTMLButtonElement | null>(null);
  const pendingFocusRef = useRef<"prev" | "next" | null>(null);
  const programmaticScrollRef = useRef(false);
  const navTargetRef = useRef<number | null>(null);
  const settleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activeChapterRef = useRef(0);
  const total = model.chapters.length;

  const commitChapter = useCallback(
    (index: number) => {
      const next = Math.max(0, Math.min(total - 1, index));
      const atStart = next <= 0;
      const atEnd = next >= total - 1;
      const focusedPrev = document.activeElement === prevRef.current;
      const focusedNext = document.activeElement === nextRef.current;

      // A focused boundary button is about to disable itself. Remember the
      // handoff now: in a real browser the blur to <body> happens at commit,
      // before a passive effect could read the old activeElement.
      pendingFocusRef.current = null;
      if (atStart && focusedPrev) pendingFocusRef.current = "next";
      else if (atEnd && focusedNext) pendingFocusRef.current = "prev";

      activeChapterRef.current = next;
      setActiveChapter(next);
    },
    [total]
  );

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const apply = () => setReduceMotion(mq.matches);
    apply();
    if (typeof mq.addEventListener === "function") {
      mq.addEventListener("change", apply);
      return () => mq.removeEventListener("change", apply);
    }
    return undefined;
  }, []);

  useEffect(() => {
    if (typeof IntersectionObserver === "undefined") return;
    const sections = sectionRefs.current.filter(
      (section): section is HTMLElement => section !== null
    );
    if (sections.length === 0) return;

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          // A smooth programmatic scroll passes every intermediate chapter.
          // Ignore those crossings; the navigation target is already set.
          if (programmaticScrollRef.current) continue;
          const index = Number((entry.target as HTMLElement).dataset.chapter);
          if (Number.isInteger(index)) commitChapter(index);
        }
      },
      { rootMargin: "-35% 0px -55% 0px", threshold: 0.01 }
    );
    sections.forEach((section) => observer.observe(section));
    return () => observer.disconnect();
  }, [commitChapter]);

  // Apply the handoff after the sibling has become enabled.
  useEffect(() => {
    const target = pendingFocusRef.current;
    if (!target) return;
    pendingFocusRef.current = null;
    if (target === "prev") prevRef.current?.focus();
    else nextRef.current?.focus();
  }, [activeChapter, total]);

  useEffect(() => {
    const clearProgrammatic = () => {
      programmaticScrollRef.current = false;
      navTargetRef.current = null;
      if (settleTimerRef.current) {
        clearTimeout(settleTimerRef.current);
        settleTimerRef.current = null;
      }
    };
    const onScrollEnd = () => {
      if (!programmaticScrollRef.current) return;
      const targetIndex = navTargetRef.current;
      const target = targetIndex === null ? null : sectionRefs.current[targetIndex];
      if (!target) {
        clearProgrammatic();
        return;
      }
      // An interrupted smooth scroll also fires scrollend, while the target
      // is still off-screen. Only release suppression once the target has
      // actually landed in the reading band (or the fallback timer fires).
      const rect = target.getBoundingClientRect();
      const arrived = rect.top < window.innerHeight * 0.6 && rect.bottom > window.innerHeight * 0.2;
      if (arrived) clearProgrammatic();
    };
    window.addEventListener("scrollend", onScrollEnd);
    document.addEventListener("scrollend", onScrollEnd);
    // A manual gesture cancels a programmatic scroll; let IO track it again.
    window.addEventListener("wheel", clearProgrammatic, { passive: true });
    window.addEventListener("touchstart", clearProgrammatic, { passive: true });
    return () => {
      window.removeEventListener("scrollend", onScrollEnd);
      document.removeEventListener("scrollend", onScrollEnd);
      window.removeEventListener("wheel", clearProgrammatic);
      window.removeEventListener("touchstart", clearProgrammatic);
      if (settleTimerRef.current) {
        clearTimeout(settleTimerRef.current);
        settleTimerRef.current = null;
      }
    };
  }, []);

  const scrollToChapter = useCallback(
    (index: number) => {
      const next = Math.max(0, Math.min(total - 1, index));
      commitChapter(next);
      const target = sectionRefs.current[next];
      if (!target || typeof target.scrollIntoView !== "function") return;

      // Ignore IntersectionObserver crossings while the smooth scroll is in
      // flight; otherwise an intermediate chapter can overwrite the target
      // and the next rapid press computes from the wrong chapter.
      programmaticScrollRef.current = true;
      navTargetRef.current = next;
      if (settleTimerRef.current) clearTimeout(settleTimerRef.current);
      settleTimerRef.current = setTimeout(() => {
        programmaticScrollRef.current = false;
        navTargetRef.current = null;
        settleTimerRef.current = null;
      }, 2500);

      const behavior = reduceMotion ? "auto" : "smooth";
      // Let the chapter-label update commit before starting the smooth scroll,
      // otherwise the final hop can be dropped by the browser.
      requestAnimationFrame(() => {
        target.scrollIntoView({ behavior, block: "start" });
      });
    },
    [commitChapter, reduceMotion, total]
  );

  const stepChapter = useCallback(
    (delta: number) => {
      scrollToChapter(activeChapterRef.current + delta);
    },
    [scrollToChapter]
  );

  const numbersIndex = Math.max(
    0,
    model.chapters.findIndex((chapter) => chapter.id === "numbers")
  );
  const numbersStart =
    reduceMotion || typeof IntersectionObserver === "undefined" || activeChapter >= numbersIndex;

  const renderChapterBody = (id: SessionStoryChapterId, index: number) => {
    switch (id) {
      case "night":
        return (
          <NightChapter
            stats={stats}
            sessionName={sessionName}
            sessionDate={sessionDate}
            clubName={clubName}
            index={index}
            total={total}
          />
        );
      case "numbers":
        return <NumbersChapter stats={stats} start={numbersStart} index={index} total={total} />;
      case "awards":
        return (
          <AwardsChapter
            model={model}
            stats={stats}
            showAll={showAllAwards}
            onToggle={() => setShowAllAwards((value) => !value)}
            index={index}
            total={total}
          />
        );
      case "people":
        return <PeopleChapter model={model} index={index} total={total} />;
      case "matches":
        return <MatchesChapter matchHistory={matchHistory} index={index} total={total} />;
    }
  };

  const activeLabel = model.chapters[activeChapter]?.label ?? "";

  return (
    <div className={styles.root}>
      {model.chapters.map((chapter, index) => (
        <section
          key={chapter.id}
          id={`story-${chapter.id}`}
          data-chapter={index}
          ref={(element) => {
            sectionRefs.current[index] = element;
          }}
          className={styles.chapter}
          aria-labelledby={`story-${chapter.id}-title`}
        >
          {renderChapterBody(chapter.id, index)}
        </section>
      ))}

      <WrappedCompare sessionId={sessionId} playerId={playerId} />

      <nav className={styles.nav} aria-label="Wrapped chapters">
        <div className={styles.navInner}>
          <button
            ref={prevRef}
            type="button"
            className={styles.navBtn}
            aria-label="Previous chapter"
            disabled={activeChapter <= 0}
            onClick={() => stepChapter(-1)}
          >
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M15 18l-6-6 6-6" />
            </svg>
            <span>Prev</span>
          </button>

          <p className={styles.navMid} aria-live="polite">
            <span className={styles.navCount}>
              {String(activeChapter + 1).padStart(2, "0")} / {String(total).padStart(2, "0")}
            </span>
            <strong className={styles.navLabel}>{activeLabel}</strong>
          </p>

          <button
            ref={nextRef}
            type="button"
            className={styles.navBtn}
            aria-label="Next chapter"
            disabled={activeChapter >= total - 1}
            onClick={() => stepChapter(1)}
          >
            <span>Next</span>
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M9 18l6-6-6-6" />
            </svg>
          </button>
        </div>
      </nav>
    </div>
  );
}
