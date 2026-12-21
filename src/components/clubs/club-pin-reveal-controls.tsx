"use client";

// ============================================================
// ClubPinRevealControls — the one shared Reveal / Reset / Hide / Copy control
// ============================================================
// Used by the admin roster row and the dashboard Find PIN sheet so the
// hide/reset/copy/auto-hide/Google behaviour cannot drift. It calls the
// club-scoped actions (never the session-scoped getPlayerPin).
//
// The visible PIN lives in the parent's Map<player_id, pin>: this component
// is controlled. Nothing is written to localStorage.
// ============================================================

import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { getClubMemberPin, resetClubMemberPin } from "@/app/actions/club-pin-lookup";

export interface ClubPinRevealControlsProps {
  clubId: string;
  playerId: string;
  playerName: string;
  /** Caller may reveal/reset this row AND the row is PIN-eligible. */
  canManage: boolean;
  /** Another visible roster row shares normalizeName(display_name). */
  duplicateName?: boolean;
  pin: string | null;
  googleMessage: string | null;
  /**
   * Parent visibility generation: changes whenever the parent clears/prunes
   * the PIN maps (query change, prop sync, eligibility loss, dialog close).
   * A response that started under an older generation is dropped, so a late
   * reveal/reset cannot resurrect a cleared PIN without a new action.
   */
  pinEpoch?: string | number;
  onPinChange: (playerId: string, pin: string | null) => void;
  onGoogleMessage: (playerId: string, message: string | null) => void;
}

const BTN_SECONDARY =
  "clip-cut-sm inline-flex min-h-[44px] min-w-[44px] items-center justify-center gap-1.5 " +
  "border border-cc-border bg-cc-bg-3 px-3 text-xs font-bold uppercase tracking-wide " +
  "text-cc-t2 transition-colors hover:bg-cc-bg-2 hover:text-cc-t1 " +
  "disabled:cursor-not-allowed disabled:opacity-50";
const BTN_PRIMARY =
  "clip-cut-sm inline-flex min-h-[44px] min-w-[44px] items-center justify-center gap-1.5 " +
  "bg-cc-accent px-3 text-xs font-bold uppercase tracking-wide text-cc-btn-on-accent " +
  "transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50";

const DUPLICATE_WARNING =
  "Another player has this name. Reset a unique PIN — Returning matches name+PIN, " +
  "and two people who share both are indistinguishable.";

export function ClubPinRevealControls({
  clubId,
  playerId,
  playerName,
  canManage,
  duplicateName = false,
  pin,
  googleMessage,
  pinEpoch = "",
  onPinChange,
  onGoogleMessage,
}: ClubPinRevealControlsProps) {
  const [busy, setBusy] = useState<"reveal" | "reset" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const epochRef = useRef(pinEpoch);
  epochRef.current = pinEpoch;
  const mountedRef = useRef(true);
  const attemptRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      attemptRef.current += 1;
    };
  }, []);

  // Auto-hide after 15 seconds — the shoulder-surf control.
  useEffect(() => {
    if (!pin) return;
    const timer = setTimeout(() => {
      onPinChange(playerId, null);
    }, 15_000);
    return () => clearTimeout(timer);
  }, [pin, playerId, onPinChange]);

  async function handleReveal() {
    const attempt = ++attemptRef.current;
    const epochAtStart = epochRef.current;
    setError(null);
    setNotice(null);
    setCopied(false);
    setBusy("reveal");
    try {
      const result = await getClubMemberPin(clubId, playerId);
      if (
        !mountedRef.current ||
        attempt !== attemptRef.current ||
        epochRef.current !== epochAtStart
      ) {
        return;
      }
      if (result.success) {
        if (result.googleSignIn) {
          onPinChange(playerId, null);
          onGoogleMessage(playerId, result.message);
        } else if (result.pin) {
          onGoogleMessage(playerId, null);
          onPinChange(playerId, result.pin);
        } else {
          setNotice(result.message);
        }
      } else {
        setError(result.message);
        toast.error(result.message);
      }
    } catch {
      if (
        !mountedRef.current ||
        attempt !== attemptRef.current ||
        epochRef.current !== epochAtStart
      ) {
        return;
      }
      const message = "Could not look up the PIN. Try again.";
      setError(message);
      toast.error(message);
    } finally {
      if (mountedRef.current && attempt === attemptRef.current) setBusy(null);
    }
  }

  async function handleReset() {
    const attempt = ++attemptRef.current;
    const epochAtStart = epochRef.current;
    setError(null);
    setNotice(null);
    setCopied(false);
    setBusy("reset");
    try {
      const result = await resetClubMemberPin(clubId, playerId);
      if (
        !mountedRef.current ||
        attempt !== attemptRef.current ||
        epochRef.current !== epochAtStart
      ) {
        return;
      }
      if (result.success && result.pin) {
        onGoogleMessage(playerId, null);
        onPinChange(playerId, result.pin);
      } else if (result.success) {
        setNotice(result.message);
      } else {
        setError(result.message);
        toast.error(result.message);
      }
    } catch {
      if (
        !mountedRef.current ||
        attempt !== attemptRef.current ||
        epochRef.current !== epochAtStart
      ) {
        return;
      }
      const message = "Could not reset the PIN. Try again.";
      setError(message);
      toast.error(message);
    } finally {
      if (mountedRef.current && attempt === attemptRef.current) setBusy(null);
    }
  }

  function handleHide() {
    attemptRef.current += 1;
    setBusy(null);
    setCopied(false);
    onPinChange(playerId, null);
  }

  async function handleCopy() {
    if (!pin) return;
    try {
      if (typeof navigator === "undefined" || !navigator.clipboard) {
        throw new Error("clipboard unavailable");
      }
      await navigator.clipboard.writeText(pin);
      setCopied(true);
      setNotice(null);
    } catch {
      setNotice("PIN stays visible, copy failed");
    }
  }

  if (!canManage) return null;

  return (
    <div className="mt-1.5 space-y-1.5">
      {googleMessage ? (
        <p role="status" className="text-xs font-medium text-cc-t1">
          {googleMessage}
        </p>
      ) : pin ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="font-mono text-base font-bold tracking-wider text-cc-t1">{pin}</span>
          <button
            type="button"
            onClick={handleHide}
            aria-label={`Hide PIN for ${playerName}`}
            className={BTN_SECONDARY}
          >
            Hide
          </button>
          <button
            type="button"
            onClick={() => void handleReset()}
            disabled={busy !== null}
            aria-label={`Reset PIN for ${playerName}`}
            className={BTN_SECONDARY}
          >
            {busy === "reset" ? "Resetting…" : "Reset"}
          </button>
          <button
            type="button"
            onClick={() => void handleCopy()}
            aria-label={`Copy PIN for ${playerName}`}
            className={BTN_SECONDARY}
          >
            {copied ? "Copied" : "Copy"}
          </button>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-1.5">
          {duplicateName ? (
            <>
              <button
                type="button"
                onClick={() => void handleReset()}
                disabled={busy !== null}
                aria-label={`Reset PIN for ${playerName}`}
                className={BTN_PRIMARY}
              >
                {busy === "reset" ? "Resetting…" : "Reset PIN"}
              </button>
              <button
                type="button"
                onClick={() => void handleReveal()}
                disabled={busy !== null}
                aria-label={`Reveal PIN for ${playerName}`}
                className={BTN_SECONDARY}
              >
                {busy === "reveal" ? "Revealing…" : "Reveal PIN"}
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => void handleReveal()}
              disabled={busy !== null}
              aria-label={`Reveal PIN for ${playerName}`}
              className={BTN_PRIMARY}
            >
              {busy === "reveal" ? "Revealing…" : "Reveal PIN"}
            </button>
          )}
        </div>
      )}

      {duplicateName && (
        <p className="max-w-md text-[11px] leading-snug text-cc-t3">{DUPLICATE_WARNING}</p>
      )}

      {notice && (
        <p role="status" aria-live="polite" className="text-xs font-medium text-cc-t2">
          {notice}
        </p>
      )}
      {error && (
        <p role="alert" className="text-xs font-medium text-cc-red">
          {error}
        </p>
      )}
    </div>
  );
}
