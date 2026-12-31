"use client";

// ============================================================
// Year Wrapped — full-document-load refresh gate
// ============================================================
// Mounted in the root layout. A layout survives client navigations and
// router.refresh(), so this effect runs only when the browser has loaded a
// fresh document. It never runs for in-app RSC refreshes, live visibility
// refreshes, or the session-close flow; those paths keep their existing
// behavior. The server check is read-only and fails open.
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

    void getYearWrappedRefreshRedirect({ next })
      .then((target) => {
        if (!target) return;
        if (navigate) navigate(target);
        else window.location.replace(target);
      })
      .catch(() => {
        // Fail open: a network/action failure must never block the app.
      });
  }, [navigate]);

  return null;
}
