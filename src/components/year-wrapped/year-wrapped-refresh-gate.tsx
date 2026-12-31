"use client";

// ============================================================
// Year Wrapped — full-document-load refresh gate
// ============================================================
// Mounted in the root layout. A layout survives client navigations and
// router.refresh(), so this effect runs only when the browser has loaded a
// fresh document. It never runs for in-app RSC refreshes, live visibility
// refreshes, or the session-close flow; those paths keep their existing
// behavior. A late server response is ignored if the document has navigated
// away or unmounted. The server check is read-only and fails open.
// ============================================================

import { useEffect, useRef } from "react";
import { getYearWrappedRefreshRedirect } from "@/app/actions/year-wrapped";
import { isYearWrappedRefreshPath } from "@/lib/auth-entry";

export function YearWrappedRefreshGate({ navigate }: { navigate?: (url: string) => void }) {
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;

    const next = `${window.location.pathname}${window.location.search}`;
    if (!isYearWrappedRefreshPath(next)) return;

    let cancelled = false;
    // Defer one tick so cleanup can reset the latch. That keeps React
    // StrictMode's mount → cleanup → mount sequence able to fire the
    // action exactly once (same pattern as YearWrappedLaunch).
    const timer = window.setTimeout(() => {
      void getYearWrappedRefreshRedirect({ next })
        .then((target) => {
          if (cancelled || !target) return;
          const current = `${window.location.pathname}${window.location.search}`;
          if (current !== next || !isYearWrappedRefreshPath(current)) return;
          if (navigate) navigate(target);
          else window.location.replace(target);
        })
        .catch(() => {
          // Fail open: a network/action failure must never block the app.
        });
    }, 0);

    return () => {
      clearTimeout(timer);
      cancelled = true;
      started.current = false;
    };
  }, [navigate]);

  return null;
}
