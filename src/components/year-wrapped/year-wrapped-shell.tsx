"use client";

// ============================================================
// Year Wrapped shell — opening, chapter navigation, sharing
// ============================================================
// The shell is mounted only after the one-time claim succeeded (or for a
// replay/share). It never claims by itself. The only launch write happens in
// the prep component's server action.
// ============================================================

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { useRouter } from "next/navigation";
import type { YearWrappedData, YearWrappedViewerMode } from "@/lib/year-wrapped-types";
import { formatWholeNumber, plural } from "@/lib/year-wrapped-honors";
import { YearWrappedFireworks } from "./year-wrapped-fireworks";
import { ShuttlecockIcon } from "./year-wrapped-icons";
import { YearWrappedStory } from "./year-wrapped-story";
import { useCountUp } from "./use-count-up";
import { copyYearLink, downloadYearCard, shareYearWrapped } from "./year-wrapped-share";

type IntroPhase = "greet" | "reveal" | null;

const SECTION_IDS = [
  "ch-number",
  "ch-season",
  "ch-record",
  "ch-partners",
  "ch-rivals",
  "ch-honors",
  "ch-share",
] as const;

function peopleSectionLabel(kind: "partners" | "rivals", count: number): string {
  if (count <= 0) return kind === "partners" ? "Partners" : "Rivals";
  if (count === 1) return kind === "partners" ? "Top partner" : "Top rival";
  if (count === 2) return `Top 2 ${kind}`;
  return `Top 3 ${kind}`;
}

const SPARK_COLORS = ["#f5a524", "#ffd38a", "#f5f0e6", "#f5a524", "#ffb13b"];
const RAYS = Array.from({ length: 10 }, (_, i) => ({
  "--rot": `${i * 36 + 11}deg`,
  "--len": `${108 + (i % 3) * 20}px`,
  "--delay": `${(i % 4) * 0.025}s`,
})) as CSSProperties[];

function buildSparks(): CSSProperties[] {
  let seed = 1977;
  const rnd = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  return Array.from({ length: 26 }, (_, i) => {
    const long = i % 3 !== 0;
    const spark: Record<string, string> = {
      "--rot": `${(i * 13.8 + rnd() * 12).toFixed(1)}deg`,
      "--dist": `${Math.floor(90 + rnd() * 160)}px`,
      "--delay": `${(rnd() * 0.18).toFixed(2)}s`,
      "--w": long ? "2px" : "4px",
      "--h": long ? `${Math.floor(8 + rnd() * 15)}px` : "4px",
      "--c": SPARK_COLORS[i % SPARK_COLORS.length],
    };
    return spark as CSSProperties;
  });
}

const SPARKS = buildSparks();

export type YearWrappedShellProps = {
  data: YearWrappedData;
  /** Recap/share open on the content instead of replaying the greeting. */
  autoStart?: boolean;
  /** public = the visitor opened a share link for another player's year. */
  viewerMode?: YearWrappedViewerMode;
  /** Destination when the user leaves (validated on the server). Omitted on public shares for guests. */
  exitHref?: string;
  exitLabel?: string;
};

export function YearWrappedShell({
  data,
  autoStart = false,
  viewerMode = "self",
  exitHref,
  exitLabel,
}: YearWrappedShellProps) {
  const router = useRouter();
  const isPublic = viewerMode === "public";
  const canExit = Boolean(exitHref && exitLabel);
  const [phase, setPhase] = useState<IntroPhase>(() => (autoStart ? null : "greet"));
  const [leaving, setLeaving] = useState(false);
  const [armed, setArmed] = useState(false);
  const [reduceMotion, setReduceMotion] = useState(false);
  const [activeChapter, setActiveChapter] = useState(0);
  const [visible, setVisible] = useState<boolean[]>(() =>
    Array.from({ length: SECTION_IDS.length }, (_, i) => autoStart && i === 0)
  );
  const [focusHeroAfter, setFocusHeroAfter] = useState(false);
  const [shareBusy, setShareBusy] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const introRef = useRef<HTMLDivElement | null>(null);
  const storyRef = useRef<HTMLElement | null>(null);
  const greetCtaRef = useRef<HTMLButtonElement | null>(null);
  const revealCtaRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDetailsElement | null>(null);
  const prevRef = useRef<HTMLButtonElement | null>(null);
  const nextRef = useRef<HTMLButtonElement | null>(null);
  const timersRef = useRef<number[]>([]);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sectionRefs = useRef<(HTMLElement | null)[]>([]);

  const clearTimers = useCallback(() => {
    timersRef.current.forEach((timer) => clearTimeout(timer));
    timersRef.current = [];
  }, []);

  const markVisible = useCallback((index: number) => {
    setVisible((prev) => (prev[index] ? prev : prev.map((v, i) => (i === index ? true : v))));
  }, []);

  const showToast = useCallback((message: string) => {
    setToast(message);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(null), 2400);
  }, []);

  // Respect reduced motion on first render: skip the opening entirely.
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const apply = () => {
      setReduceMotion(mq.matches);
      if (!mq.matches) return;
      clearTimers();
      setLeaving(false);
      setArmed(false);
      setPhase(null);
      setVisible((prev) => (prev[0] ? prev : prev.map((v, i) => (i === 0 ? true : v))));
    };
    apply();
    if (typeof mq.addEventListener === "function") {
      mq.addEventListener("change", apply);
      return () => mq.removeEventListener("change", apply);
    }
    return undefined;
  }, [clearTimers]);

  useEffect(() => {
    if (phase === null) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previous;
    };
  }, [phase]);

  useEffect(() => {
    if (!storyRef.current) return;
    const el = storyRef.current as HTMLElement & { inert?: boolean };
    el.inert = phase !== null;
  }, [phase]);

  useEffect(() => () => clearTimers(), [clearTimers]);

  useEffect(() => {
    if (phase !== "greet") return;
    const timer = window.setTimeout(() => {
      greetCtaRef.current?.focus({ preventScroll: true });
    }, 1000);
    return () => clearTimeout(timer);
  }, [phase]);

  useEffect(() => {
    if (phase !== "reveal" || !armed) return;
    const timer = window.setTimeout(() => {
      revealCtaRef.current?.focus({ preventScroll: true });
    }, 50);
    return () => clearTimeout(timer);
  }, [phase, armed]);

  const openStory = useCallback(() => {
    if (leaving) return;
    clearTimers();
    setLeaving(true);
    const timer = window.setTimeout(() => {
      setLeaving(false);
      setPhase(null);
      setArmed(false);
      setActiveChapter(0);
      setVisible(Array.from({ length: SECTION_IDS.length }, (_, i) => i === 0));
      window.scrollTo(0, 0);
      setFocusHeroAfter(true);
    }, 620);
    timersRef.current.push(timer);
  }, [clearTimers, leaving]);

  const beginReveal = useCallback(() => {
    if (phase !== "greet") return;
    clearTimers();
    setPhase("reveal");
    setArmed(false);
    const timer = window.setTimeout(() => setArmed(true), 2300);
    timersRef.current.push(timer);
  }, [clearTimers, phase]);

  const replayOpening = useCallback(() => {
    if (phase !== null) return;
    clearTimers();
    if (reduceMotion) {
      setActiveChapter(0);
      setVisible(Array.from({ length: SECTION_IDS.length }, (_, i) => i === 0));
      window.scrollTo(0, 0);
      return;
    }
    setLeaving(false);
    setArmed(false);
    setVisible(Array(SECTION_IDS.length).fill(false));
    setActiveChapter(0);
    setPhase("greet");
    window.scrollTo(0, 0);
  }, [clearTimers, phase, reduceMotion]);

  const handleIntroClick = useCallback(() => {
    if (phase === "reveal" && armed && !leaving) openStory();
  }, [armed, leaving, openStory, phase]);

  useEffect(() => {
    if (phase === null) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        openStory();
        return;
      }
      if (event.key !== "Tab") return;
      const root = introRef.current;
      if (!root) return;
      const items = Array.from(root.querySelectorAll<HTMLElement>("button:not([disabled])")).filter(
        (el) => el.offsetParent !== null
      );
      if (items.length === 0) return;
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement;
      if (!root.contains(active)) {
        event.preventDefault();
        first.focus();
      } else if (event.shiftKey && active === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [openStory, phase]);

  useEffect(() => {
    if (phase !== null) return;
    const sections = sectionRefs.current.filter((el): el is HTMLElement => el !== null);
    if (sections.length === 0) return;

    if (typeof IntersectionObserver === "undefined") {
      setVisible(Array(SECTION_IDS.length).fill(true));
      return;
    }

    const revealObserver = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            const index = Number((entry.target as HTMLElement).dataset.chapter);
            if (Number.isInteger(index)) markVisible(index);
          }
        });
      },
      { threshold: 0.22 }
    );
    const navObserver = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (!entry.isIntersecting) return;
          const index = Number((entry.target as HTMLElement).dataset.chapter);
          if (Number.isInteger(index)) setActiveChapter(index);
        });
      },
      { rootMargin: "-35% 0px -55% 0px", threshold: 0.01 }
    );

    sections.forEach((el) => {
      revealObserver.observe(el);
      navObserver.observe(el);
    });
    return () => {
      revealObserver.disconnect();
      navObserver.disconnect();
    };
  }, [markVisible, phase]);

  useEffect(() => {
    if (phase !== null || !focusHeroAfter) return;
    const timer = window.setTimeout(() => {
      const heading = document.querySelector<HTMLElement>(".yw-root .chapter--number h2");
      heading?.focus({ preventScroll: true });
      setFocusHeroAfter(false);
    }, 40);
    return () => clearTimeout(timer);
  }, [focusHeroAfter, phase]);

  useEffect(() => {
    if (activeChapter <= 0 && document.activeElement === prevRef.current) {
      nextRef.current?.focus();
    }
    if (activeChapter >= SECTION_IDS.length - 1 && document.activeElement === nextRef.current) {
      prevRef.current?.focus();
    }
  }, [activeChapter]);

  const registerSection = useCallback((index: number, el: HTMLElement | null) => {
    sectionRefs.current[index] = el;
  }, []);

  const scrollToChapter = useCallback(
    (index: number) => {
      const target = sectionRefs.current[index];
      if (!target) return;
      setActiveChapter(index);
      target.scrollIntoView({
        behavior: reduceMotion ? "auto" : "smooth",
        block: "start",
      });
    },
    [reduceMotion]
  );

  const closeMenu = useCallback(() => {
    if (menuRef.current) menuRef.current.open = false;
  }, []);

  const goExit = useCallback(() => {
    if (leaving || !exitHref) return;
    router.replace(exitHref);
  }, [exitHref, leaving, router]);

  const shareUrl = useCallback(
    () => `${window.location.origin}${data.sharePath}`,
    [data.sharePath]
  );

  const handleShare = useCallback(async () => {
    if (shareBusy) return;
    setShareBusy(true);
    try {
      const outcome = await shareYearWrapped(data, { publicView: isPublic, url: shareUrl() });
      if (outcome === "downloaded") showToast("Card downloaded");
      else if (outcome === "error") showToast("Could not build the card. Try again.");
    } catch {
      showToast("Could not build the card. Try again.");
    } finally {
      setShareBusy(false);
    }
  }, [data, isPublic, shareBusy, shareUrl, showToast]);

  const handleDownload = useCallback(async () => {
    if (shareBusy) return;
    setShareBusy(true);
    try {
      const outcome = await downloadYearCard(data);
      showToast(
        outcome === "downloaded" ? "Card downloaded" : "Could not build the card. Try again."
      );
    } catch {
      showToast("Could not build the card. Try again.");
    } finally {
      setShareBusy(false);
    }
  }, [data, shareBusy, showToast]);

  const handleCopy = useCallback(async () => {
    const ok = await copyYearLink(shareUrl());
    showToast(ok ? "Link copied" : "Copy the URL from your address bar.");
  }, [shareUrl, showToast]);

  const greetPlayers = useCountUp(data.stats.clubPlayers, phase === "greet");
  const greetMatches = useCountUp(data.stats.clubMatches, phase === "greet");
  const revealGames = useCountUp(data.stats.games, phase === "reveal", {
    duration: 1250,
    delay: 1680,
  });
  const revealSessions = useCountUp(data.stats.sessions, phase === "reveal", {
    duration: 950,
    delay: 1800,
  });
  const revealMonths = useCountUp(data.stats.activeMonths, phase === "reveal", {
    duration: 700,
    delay: 1920,
  });

  const sectionLabels = [
    "The number",
    "The long season",
    "The record",
    peopleSectionLabel("partners", data.topPartners.length),
    peopleSectionLabel("rivals", data.topRivals.length),
    "The honors",
    "Share card",
  ];
  const activeSectionLabel = sectionLabels[activeChapter] ?? sectionLabels[0];
  const activeStep = activeChapter + 2;
  const progress = useMemo(() => Array.from({ length: 8 }, (_, i) => i < activeStep), [activeStep]);

  const introClass = [
    "intro",
    phase === "reveal" ? "is-boom" : "",
    armed ? "is-armed" : "",
    leaving ? "is-leaving" : "",
  ]
    .filter(Boolean)
    .join(" ");

  const monthActive = (month: number) => data.monthly.some((m) => m.month === month && m.games > 0);

  return (
    <div className="yw-root">
      {phase !== null && (
        <div
          ref={introRef}
          className={introClass}
          data-phase={phase}
          role="dialog"
          aria-modal="true"
          aria-label={`${data.year} Wrapped opening`}
          onClick={handleIntroClick}
        >
          <div className="intro-glow" aria-hidden="true" />
          <div className="intro-grid" aria-hidden="true" />
          <YearWrappedFireworks active={phase === "reveal" && !leaving && !reduceMotion} />
          <div className="intro-rail" aria-hidden="true">
            {Array.from({ length: 12 }, (_, i) => (
              <span
                key={i}
                className={monthActive(i + 1) ? "on" : ""}
                style={{ "--i": i } as CSSProperties}
              />
            ))}
          </div>
          <div className="intro-top" aria-hidden="true">
            <span>{data.clubName}</span>
            <span>
              <b>Year Wrapped</b> · {data.year}
            </span>
          </div>
          <div className="intro-flash" aria-hidden="true" />
          <div className="intro-shock" aria-hidden="true" />

          <div className="intro-greet">
            <p className="greet-kicker">
              {data.clubName} · {data.year} Wrapped
            </p>
            <h1 className="greet-title">
              Happy
              <br />
              <em>New Year.</em>
            </h1>
            <p className="greet-ready">
              {isPublic ? (
                <>
                  Ready to see
                  <br />
                  <strong>
                    {data.playerName}&rsquo;s {data.year} Wrapped?
                  </strong>
                </>
              ) : (
                <>
                  Are you ready for your
                  <br />
                  <strong>{data.year} Wrapped?</strong>
                </>
              )}
            </p>
            <div className="greet-stats">
              <div className="greet-stat greet-stat--players">
                <strong>{formatWholeNumber(greetPlayers)}</strong>
                <span>{plural(data.stats.clubPlayers, "player")}</span>
              </div>
              <div className="greet-stat greet-stat--matches">
                <strong>{formatWholeNumber(greetMatches)}</strong>
                <span>{plural(data.stats.clubMatches, "match", "matches")}</span>
              </div>
            </div>
            <p className="greet-season">one season · {data.year}</p>
            <button
              ref={greetCtaRef}
              className="greet-cta"
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                beginReveal();
              }}
            >
              I&rsquo;m ready <span>→</span>
            </button>
            <p className="greet-hint">One tap before the fireworks.</p>
          </div>

          <div className="intro-rays" aria-hidden="true">
            {RAYS.map((style, i) => (
              <span key={i} className="ray" style={style} />
            ))}
          </div>
          <div className="intro-sparks" aria-hidden="true">
            {SPARKS.map((style, i) => (
              <span key={i} className="spark" style={style} />
            ))}
          </div>
          <div className="intro-reveal">
            <div className="intro-kicker">
              {isPublic ? `${data.playerName}’s year in badminton` : "Your year in badminton"}
            </div>
            <div className="intro-emblem" aria-hidden="true">
              <ShuttlecockIcon />
            </div>
            <div className="intro-year">{data.year}</div>
            <h1 className="intro-word">WRAPPED</h1>
            <p className="intro-name">{data.playerName}&rsquo;s Year</p>
            <p className="intro-scope">
              {formatWholeNumber(data.stats.clubPlayers)} {plural(data.stats.clubPlayers, "player")}{" "}
              · one season
            </p>
            <p className="intro-teaser">
              <strong>{formatWholeNumber(revealGames)}</strong> {plural(data.stats.games, "game")}{" "}
              <i>·</i> <strong>{formatWholeNumber(revealSessions)}</strong>{" "}
              {plural(data.stats.sessions, "session")} <i>·</i>{" "}
              <strong>{formatWholeNumber(revealMonths)}</strong>{" "}
              {plural(data.stats.activeMonths, "month")}
            </p>
            <button
              ref={revealCtaRef}
              className="intro-cta"
              type="button"
              disabled={!armed}
              onClick={(event) => {
                event.stopPropagation();
                openStory();
              }}
            >
              {isPublic ? "Open the year" : "Open your year"} <span>→</span>
            </button>
          </div>
          <p className="intro-hint">
            {isPublic ? "Tap anywhere to open the year" : "Tap anywhere to open your year"}
          </p>
          <button
            className="intro-skip"
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              openStory();
            }}
          >
            Skip
          </button>
        </div>
      )}

      <main ref={storyRef} className="app" aria-hidden={phase !== null}>
        <header className="app-top">
          <div className="app-mark">
            {isPublic ? (
              <>
                {data.playerName}&rsquo;s {data.year} Wrapped
              </>
            ) : (
              <>
                {data.clubName} <span>/ {data.year} Wrapped</span>
              </>
            )}
          </div>
          <div className="app-progress" aria-hidden="true">
            {progress.map((on, i) => (
              <span key={i} className={on ? "on" : ""} />
            ))}
          </div>
          <details className="app-menu" ref={menuRef}>
            <summary aria-label="Jump to section">Sections</summary>
            <nav className="chapter-menu" aria-label="Chapters">
              {SECTION_IDS.map((sectionId, index) => (
                <a
                  key={sectionId}
                  href={`#${sectionId}`}
                  onClick={(event) => {
                    event.preventDefault();
                    closeMenu();
                    scrollToChapter(index);
                  }}
                >
                  <b>{String(index + 2).padStart(2, "0")}</b>
                  {sectionLabels[index]}
                </a>
              ))}
            </nav>
          </details>
          <button
            className="app-replay"
            type="button"
            aria-label="Replay the opening"
            title="Replay the opening"
            onClick={replayOpening}
          >
            ↻
          </button>
          {canExit && (
            <button
              className="app-exit"
              type="button"
              aria-label={exitLabel}
              title={exitLabel}
              onClick={goExit}
            >
              ×
            </button>
          )}
        </header>

        <YearWrappedStory
          data={data}
          viewerMode={viewerMode}
          visible={visible}
          registerSection={registerSection}
          shareBusy={shareBusy}
          onShare={handleShare}
          onDownload={handleDownload}
          onCopy={handleCopy}
          onExit={canExit ? goExit : undefined}
          exitLabel={canExit ? exitLabel : undefined}
        />

        <nav className="chapter-nav" aria-label="Wrapped sections">
          <button
            ref={prevRef}
            className="chapter-nav-btn"
            id="nav-prev"
            type="button"
            aria-label="Previous section"
            disabled={activeChapter <= 0}
            onClick={() => scrollToChapter(activeChapter - 1)}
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
          <div className="chapter-nav-mid">
            <span>{String(activeStep).padStart(2, "0")} / 08</span>
            <strong aria-live="polite">{activeSectionLabel}</strong>
          </div>
          <button
            ref={nextRef}
            className="chapter-nav-btn"
            id="nav-next"
            type="button"
            aria-label="Next section"
            disabled={activeChapter >= SECTION_IDS.length - 1}
            onClick={() => scrollToChapter(activeChapter + 1)}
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
        </nav>
      </main>

      <div className={`toast ${toast ? "show" : ""}`} role="status" aria-live="polite">
        {toast}
      </div>
    </div>
  );
}
