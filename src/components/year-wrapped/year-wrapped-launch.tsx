"use client";

// ============================================================
// Year Wrapped launch prep
// ============================================================
// This is the "screen before": a real page, mounted only after login/QR has
// completed. The claim action runs after mount, never during an RSC render or
// prefetch. Navigation is disabled until the action returns. If the server
// cannot save the launch, it sets a short-lived bypass cookie so Continue to
// session cannot bounce back into this gate.
// ============================================================

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { prepareYearWrappedLaunch, setYearWrappedBypass } from "@/app/actions/year-wrapped";
import type { YearWrappedData } from "@/lib/year-wrapped-types";
import { YearWrappedShell } from "./year-wrapped-shell";

type LaunchState =
  | { kind: "loading" }
  | { kind: "ready"; data: YearWrappedData; alreadyClaimed: boolean }
  | { kind: "error"; message: string; canContinue: boolean };

export function YearWrappedLaunch({
  clubSlug,
  clubName,
  year,
  playerName,
  nextPath,
  exitLabel,
}: {
  clubSlug: string;
  clubName: string;
  year: number;
  playerName: string;
  nextPath: string;
  exitLabel: string;
}) {
  const router = useRouter();
  const [state, setState] = useState<LaunchState>({ kind: "loading" });
  const started = useRef(false);

  const run = useCallback(async () => {
    try {
      const result = await prepareYearWrappedLaunch({ clubSlug, year });
      if (result.success) {
        setState({
          kind: "ready",
          data: result.data,
          alreadyClaimed: result.alreadyClaimed,
        });
      } else {
        setState({ kind: "error", message: result.error, canContinue: true });
      }
    } catch {
      let canContinue = false;
      try {
        const fallback = await setYearWrappedBypass({ clubSlug, year });
        canContinue = fallback.success;
      } catch {
        canContinue = false;
      }
      setState({
        kind: "error",
        message: "Something went wrong while opening your Year Wrapped. Please try again.",
        canContinue,
      });
    }
  }, [clubSlug, year]);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    // Defer one tick so this effect does not synchronously set state. The
    // cleanup resets the latch, which keeps React StrictMode's mount ->
    // cleanup -> mount sequence able to fire the action exactly once.
    const timer = window.setTimeout(() => {
      void run();
    }, 0);
    return () => {
      clearTimeout(timer);
      started.current = false;
    };
  }, [run]);

  const retry = useCallback(() => {
    setState({ kind: "loading" });
    void run();
  }, [run]);

  if (state.kind === "ready") {
    return (
      <YearWrappedShell
        data={state.data}
        autoStart={state.alreadyClaimed}
        exitHref={nextPath}
        exitLabel={exitLabel}
      />
    );
  }

  return (
    <div className="yw-root">
      <div className="prep">
        <div className="prep-card">
          <p className="prep-kicker">
            {clubName} · {year} Wrapped
          </p>
          {state.kind === "loading" ? (
            <>
              <h1 className="prep-title">
                You&rsquo;re in.
                <em>Wrapping your year.</em>
              </h1>
              <p className="prep-copy">
                {playerName}, one moment while we get your {year} season ready.
              </p>
              <div className="prep-spinner" role="status" aria-label="Loading your Year Wrapped" />
            </>
          ) : (
            <>
              <h1 className="prep-title">
                Couldn&rsquo;t open
                <em>your year.</em>
              </h1>
              <p className="prep-copy">{state.message}</p>
              <div className="prep-actions">
                <button className="btn btn-primary" type="button" onClick={retry}>
                  Try again
                </button>
                {state.canContinue && (
                  <button
                    className="btn btn-ghost"
                    type="button"
                    onClick={() => router.replace(nextPath)}
                  >
                    {exitLabel}
                  </button>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
