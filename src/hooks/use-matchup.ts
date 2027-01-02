"use client";

// ============================================================
// useMatchup — personal history for the other three in the match
// ============================================================
// Keyed on the match id AND the sorted roster ids, so a mid-match
// roster swap refetches while an unrelated re-render (new match
// object, same people) does not. A monotonic fetchSeq drops stale
// responses, and the stored result is tagged with the key it was
// fetched for so an old match's story is never painted against a
// new roster for the single render before the effect runs.
//
// Returns { story: null } while loading, after a failed read and
// when the action says unavailable. The overlay renders nothing in
// those states.
// ============================================================

import { useEffect, useMemo, useRef, useState } from "react";
import { getMyMatchup } from "@/app/actions/matchup";
import { buildMatchupStory, type MatchupData, type MatchupStory } from "@/lib/matchup-story";

export type MatchupRosterEntry = {
  id: string;
  displayName: string;
  role: "partner" | "opponent";
};

export type MatchupStatus = "loading" | "ready" | "unavailable";

type LoadedMatchup = {
  matchId: string;
  rosterKey: string;
  data: MatchupData;
};

export function useMatchup(
  matchId: string | null,
  roster: MatchupRosterEntry[]
): { story: MatchupStory | null; status: MatchupStatus } {
  const [loaded, setLoaded] = useState<LoadedMatchup | null>(null);
  const [status, setStatus] = useState<MatchupStatus>("loading");
  const fetchSeq = useRef(0);

  // The RPC splits each person's record by their role in THIS match, so the
  // key must include role as well as identity: a same-match team swap keeps
  // the match id and the three ids while flipping who is partner/opponent.
  // Names can change without changing whose history is being read.
  const rosterKey = JSON.stringify(roster.map((person) => `${person.id}:${person.role}`).sort());

  useEffect(() => {
    const seq = ++fetchSeq.current;

    if (!matchId) {
      // The key disappeared; clearing the loaded result is the effect's job.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setLoaded(null);
      setStatus("unavailable");
      return;
    }

    // Clear the previous match's story immediately. Showing player A's
    // history while player B's request is in flight would be a lie.
    setLoaded(null);
    setStatus("loading");
    // The effect's own closure key: what the request was actually issued for.
    const keyAtRequest = rosterKey;

    getMyMatchup(matchId)
      .then((result) => {
        if (seq !== fetchSeq.current) return;
        if (result.status === "ready") {
          setLoaded({ matchId, rosterKey: keyAtRequest, data: result.data });
          setStatus("ready");
        } else {
          setLoaded(null);
          setStatus("unavailable");
        }
      })
      .catch(() => {
        if (seq !== fetchSeq.current) return;
        setLoaded(null);
        setStatus("unavailable");
      });

    return () => {
      // Invalidate this request when the key changes or the hook unmounts.
      if (fetchSeq.current === seq) fetchSeq.current += 1;
    };
  }, [matchId, rosterKey]);

  const story = useMemo(() => {
    if (!loaded || loaded.matchId !== matchId || loaded.rosterKey !== rosterKey) {
      return null;
    }
    const people = loaded.data.people
      .map((stats) => {
        const entry = roster.find((person) => person.id === stats.playerId);
        return entry ? { ...stats, role: entry.role, displayName: entry.displayName } : null;
      })
      .filter((person): person is NonNullable<typeof person> => person !== null);
    return buildMatchupStory({ exact: loaded.data.exact, people });
  }, [loaded, matchId, rosterKey, roster]);

  return { story, status };
}
