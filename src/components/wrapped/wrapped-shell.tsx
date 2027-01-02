"use client";

// ============================================================
// WrappedShell — client shell for the Wrapped page
// ============================================================
// Orchestrates:
//   1. WrappedIntro full-screen overlay (auto-shows, dismissable)
//   2. Award feed beneath (revealed once intro is dismissed)
//
// Server passes all data as props so this component has zero
// data-fetching logic — just presentation.
// ============================================================

import { useState, useCallback, useMemo } from "react";
import { useRouter } from "next/navigation";
import { Share2 } from "lucide-react";
import { WrappedIntro } from "@/components/wrapped/wrapped-intro";
import { topAwardsByRarity } from "@/lib/wrapped-awards";
import { dismissWrappedIntro } from "@/app/actions/wrapped";
import { useClubSlug } from "@/hooks/use-club-slug";
import { clubBase, sessionWrappedSharePath } from "@/lib/club-paths";
import { buildSessionShareCardModel } from "@/lib/session-wrapped-share-card";
import { copyShareText } from "./share-canvas";
import { downloadSessionShareCard, shareSessionShareCard } from "./session-wrapped-share";
import { WrappedStatsCard } from "./wrapped-stats-card";
import { WrappedAwardsFeed } from "./wrapped-awards-feed";
import { WrappedMatchRecap } from "./wrapped-match-recap";
import type { MatchHistory as MatchHistoryRow } from "@/types/database";

// ── Types ──────────────────────────────────────────────────────

export type WrappedStats = {
  playerName: string;
  games: number;
  wins: number;
  losses: number;
  pointsFor: number;
  pointsAgainst: number;
  pointDiff: number;
  winPct: number;
  sessionRank: number | null;
  earnedAwards: string[];
  awardData: Record<string, Record<string, unknown>>;
};

interface WrappedShellProps {
  stats: WrappedStats;
  sessionId: string;
  playerId: string;
  matchHistory: MatchHistoryRow[];
  /** True when intro_dismissed_at is already set in DB — skip the overlay immediately. */
  introDismissed: boolean;
  sessionName: string;
  /** Session created_at (ISO) — the night's local Manila date on the card. */
  sessionDate: string | null;
  clubName: string | null;
}

const secondaryButtonStyle = {
  flex: 1,
  minHeight: 44,
  padding: "0.75rem",
  borderRadius: "0.875rem",
  border: "1px solid rgba(255,255,255,0.12)",
  background: "rgba(255,255,255,0.05)",
  color: "rgba(255,255,255,0.78)",
  fontSize: "0.8125rem",
  fontWeight: 700,
  cursor: "pointer",
} as const;

const focusRing =
  "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-400";

// ── Component ──────────────────────────────────────────────────

export function WrappedShell({
  stats,
  sessionId,
  playerId,
  matchHistory,
  introDismissed,
  sessionName,
  sessionDate,
  clubName,
}: WrappedShellProps) {
  // If the player already dismissed the intro (DB flag set), skip it immediately.
  // This prevents the overlay from reappearing on every page load / device.
  const [introVisible, setIntroVisible] = useState(!introDismissed);
  // Guard against double-click: set true before the async action, reset on error.
  const [isDismissing, setIsDismissing] = useState(false);
  const [dismissError, setDismissError] = useState<string | null>(null);
  const [shareBusy, setShareBusy] = useState(false);
  const [shareMessage, setShareMessage] = useState<{
    kind: "status" | "error";
    text: string;
  } | null>(null);
  const router = useRouter();
  // Resolves to the club slug when rendered under /c/[clubSlug]/wrapped/... and
  // null on the root /wrapped/... route — same pathname-derived pattern as
  // PwaNavBar's "go home" button, no prop threading needed.
  const clubSlug = useClubSlug();

  const shareModel = useMemo(
    () =>
      buildSessionShareCardModel({
        playerName: stats.playerName,
        sessionName,
        sessionDate,
        clubName,
        games: stats.games,
        wins: stats.wins,
        losses: stats.losses,
        pointDiff: stats.pointDiff,
        winPct: stats.winPct,
        sessionRank: stats.sessionRank,
        earnedAwards: stats.earnedAwards,
        awardData: stats.awardData,
      }),
    [stats, sessionName, sessionDate, clubName]
  );

  // Built from the canonical path, never window.location.href: a visit with
  // ?recap=1 must share the clean link, and the query never leaks.
  const shareUrl = useCallback(
    () => `${window.location.origin}${sessionWrappedSharePath(clubSlug, sessionId, playerId)}`,
    [clubSlug, sessionId, playerId]
  );

  const handleShare = useCallback(async () => {
    if (shareBusy || !shareModel.hasGames) return;
    setShareBusy(true);
    setShareMessage(null);
    try {
      const outcome = await shareSessionShareCard(shareModel, { url: shareUrl() });
      if (outcome === "downloaded") {
        setShareMessage({ kind: "status", text: "Image saved." });
      } else if (outcome === "error") {
        setShareMessage({ kind: "error", text: "Couldn't build the card. Try again." });
      }
      // "shared" is shown by the OS share sheet; "cancelled" is silent.
    } catch (err) {
      console.error("[WrappedShell] shareSessionShareCard threw:", err);
      setShareMessage({ kind: "error", text: "Couldn't build the card. Try again." });
    } finally {
      setShareBusy(false);
    }
  }, [shareBusy, shareModel, shareUrl]);

  const handleSaveImage = useCallback(async () => {
    if (shareBusy || !shareModel.hasGames) return;
    setShareBusy(true);
    setShareMessage(null);
    try {
      const outcome = await downloadSessionShareCard(shareModel);
      if (outcome === "downloaded") {
        setShareMessage({ kind: "status", text: "Image saved." });
      } else {
        setShareMessage({ kind: "error", text: "Couldn't build the card. Try again." });
      }
    } catch (err) {
      console.error("[WrappedShell] downloadSessionShareCard threw:", err);
      setShareMessage({ kind: "error", text: "Couldn't build the card. Try again." });
    } finally {
      setShareBusy(false);
    }
  }, [shareBusy, shareModel]);

  const handleCopyLink = useCallback(async () => {
    const ok = await copyShareText(shareUrl());
    setShareMessage(
      ok
        ? { kind: "status", text: "Link copied." }
        : { kind: "error", text: "Couldn't copy the link." }
    );
  }, [shareUrl]);

  // Top 6 by rarity — keeps the feed scannable on phone screens and
  // guarantees the most prestigious tier (legendary/rare) appears first
  // when a player earns many awards.
  const sorted = topAwardsByRarity(stats.earnedAwards, 6);

  /**
   * Persist the dismiss to the DB then navigate to the lobby.
   * Called only when the player explicitly clicks "Done" or "Back to Lobby" —
   * not when they tap "See Your Awards →" (which just closes the overlay
   * to reveal the awards without marking the session as fully seen).
   *
   * Guarded against double-click via `isDismissing`.  If the server action
   * fails, we stay on the page so the player can retry rather than silently
   * navigating away with an un-persisted dismiss.
   */
  const handleDone = useCallback(async () => {
    if (isDismissing) return;
    setIsDismissing(true);
    setDismissError(null);
    let result: Awaited<ReturnType<typeof dismissWrappedIntro>>;
    try {
      result = await dismissWrappedIntro(sessionId, playerId);
    } catch (err) {
      // A transport/network rejection must not leave isDismissing stuck true
      // (which would make every later Done click a silent no-op).
      console.error("[WrappedShell] dismissWrappedIntro threw:", err);
      setDismissError("Couldn't save this recap just now. Please try again.");
      setIsDismissing(false);
      return;
    }
    if (!result.success) {
      console.error("[WrappedShell] dismissWrappedIntro failed:", result.error);
      setDismissError("Couldn't save this recap just now. Please try again.");
      setIsDismissing(false); // let player retry
      return;
    }
    if (result.dismissed === false) {
      // Nothing to stamp: either already dismissed, or — the case worth
      // knowing about — there is no stats row for this pair at all, so this
      // recap is the all-zero fallback and the intro will replay next visit.
      // Still navigate; the player has nothing to do about it.
      console.warn(
        "[WrappedShell] dismissWrappedIntro stamped no row (already dismissed, or no stats row for this session/player)."
      );
    }
    router.push(clubSlug ? clubBase(clubSlug) : "/play");
  }, [isDismissing, sessionId, playerId, router, clubSlug]);

  return (
    <>
      {/* ── Intro overlay (sits on top of everything) ─────── */}
      {introVisible && (
        <WrappedIntro
          playerName={stats.playerName}
          games={stats.games}
          wins={stats.wins}
          onDismiss={() => setIntroVisible(false)}
        />
      )}

      {/* ── Award feed ────────────────────────────────────── */}
      {!introVisible && (
        <main
          className="min-h-screen"
          style={{
            background: "#060D1B",
            paddingBottom: "env(safe-area-inset-bottom, 24px)",
          }}
        >
          {/* Header */}
          <div
            style={{
              background: "rgba(6,13,27,0.95)",
              borderBottom: "1px solid rgba(255,255,255,0.06)",
              padding: "1rem 1.25rem 0.75rem",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              position: "sticky",
              top: 0,
              zIndex: 10,
            }}
          >
            <div>
              <p
                style={{
                  fontSize: "10px",
                  fontWeight: "900",
                  letterSpacing: "0.2em",
                  textTransform: "uppercase",
                  color: "rgba(245,158,11,0.7)",
                  margin: 0,
                }}
              >
                Session Wrapped
              </p>
              <p
                style={{
                  fontSize: "1.25rem",
                  fontWeight: "800",
                  color: "#FFFFFF",
                  margin: 0,
                  lineHeight: 1.2,
                }}
              >
                {stats.playerName}&rsquo;s Night
              </p>
            </div>

            <button
              onClick={handleDone}
              style={{
                fontSize: "11px",
                fontWeight: "700",
                letterSpacing: "0.12em",
                textTransform: "uppercase",
                color: "rgba(255,255,255,0.5)",
                background: "transparent",
                border: "1px solid rgba(255,255,255,0.12)",
                borderRadius: "999px",
                padding: "6px 14px",
                cursor: "pointer",
              }}
            >
              Done
            </button>
          </div>

          {/* ── Stats summary card ──────────────────────── */}
          <WrappedStatsCard stats={stats} />

          {/* ── Awards section ──────────────────────────── */}
          <WrappedAwardsFeed stats={stats} sorted={sorted} />

          {/* ── Match Recap ───────────────────────────── */}
          <WrappedMatchRecap matchHistory={matchHistory} />

          {/* ── Footer: share + done ──────────────────── */}
          {dismissError && (
            <p
              role="alert"
              style={{
                padding: "0 1.25rem",
                margin: 0,
                color: "#FCA5A5",
                fontSize: "0.8rem",
                textAlign: "center",
              }}
            >
              {dismissError}
            </p>
          )}
          {shareMessage && (
            <p
              role={shareMessage.kind === "error" ? "alert" : "status"}
              aria-live={shareMessage.kind === "error" ? undefined : "polite"}
              style={{
                padding: "0 1.25rem",
                margin: 0,
                color: shareMessage.kind === "error" ? "#FCA5A5" : "rgba(255,255,255,0.68)",
                fontSize: "0.8rem",
                textAlign: "center",
              }}
            >
              {shareMessage.text}
            </p>
          )}
          <div
            style={{
              padding: "1rem 1.25rem",
              width: "100%",
              maxWidth: "640px",
              margin: "0 auto",
              display: "flex",
              flexDirection: "column",
              gap: "0.75rem",
              animation: "wi-up 400ms cubic-bezier(0.22,1,0.36,1) 300ms both",
            }}
          >
            {shareModel.hasGames && (
              <button
                type="button"
                onClick={handleShare}
                aria-disabled={shareBusy}
                aria-busy={shareBusy}
                className={focusRing}
                style={{
                  width: "100%",
                  minHeight: 48,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: "0.5rem",
                  padding: "0.875rem",
                  borderRadius: "0.875rem",
                  background: shareBusy ? "rgba(245,158,11,0.55)" : "#F59E0B",
                  color: "#060D1B",
                  fontSize: "0.875rem",
                  fontWeight: 900,
                  letterSpacing: "0.06em",
                  textTransform: "uppercase",
                  border: "none",
                  cursor: shareBusy ? "default" : "pointer",
                }}
              >
                <Share2 size={16} aria-hidden="true" />
                {shareBusy ? "Preparing…" : "Share"}
              </button>
            )}

            <div style={{ display: "flex", gap: "0.75rem" }}>
              {shareModel.hasGames && (
                <button
                  type="button"
                  onClick={handleSaveImage}
                  aria-disabled={shareBusy}
                  className={focusRing}
                  style={{
                    ...secondaryButtonStyle,
                    opacity: shareBusy ? 0.55 : 1,
                    cursor: shareBusy ? "default" : "pointer",
                  }}
                >
                  Save image
                </button>
              )}
              <button
                type="button"
                onClick={handleCopyLink}
                className={focusRing}
                style={secondaryButtonStyle}
              >
                Copy link
              </button>
            </div>

            <button
              onClick={handleDone}
              className={focusRing}
              style={{
                width: "100%",
                minHeight: 44,
                padding: "0.875rem",
                borderRadius: "0.875rem",
                border: "1px solid rgba(255,255,255,0.16)",
                background: "rgba(255,255,255,0.04)",
                color: "rgba(255,255,255,0.82)",
                fontSize: "0.875rem",
                fontWeight: 800,
                letterSpacing: "0.04em",
                cursor: "pointer",
              }}
            >
              Back to Lobby
            </button>
          </div>
        </main>
      )}
    </>
  );
}
