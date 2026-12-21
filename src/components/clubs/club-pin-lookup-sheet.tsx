"use client";

// ============================================================
// ClubPinLookupSheet — command-center "Find PIN" dialog (club admin only)
// ============================================================
// canLookupClubPins is PERMISSION, not data: the sheet fetches the roster via
// listClubMembersForPinLookup on open (no SSR roster, no cache). A passcode
// co-organizer never receives the button; a direct POST is denied server-side.
// Opening always refetches; a stale open request is discarded with fetchSeq.
// ============================================================

import { useCallback, useRef, useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ClubPinRevealControls } from "@/components/clubs/club-pin-reveal-controls";
import { listClubMembersForPinLookup } from "@/app/actions/club-pin-lookup";
import { normalizeName } from "@/lib/normalize-name";
import { SKILL_LEVELS } from "@/types/database";
import type { ClubPinLookupMember } from "@/lib/club-pin-lookup-types";

function pruneMap(map: Map<string, string>, ids: Set<string>): Map<string, string> {
  let changed = false;
  const next = new Map(map);
  for (const id of map.keys()) {
    if (!ids.has(id)) {
      next.delete(id);
      changed = true;
    }
  }
  return changed ? next : map;
}

export function ClubPinLookupSheet({
  clubId,
  canLookupClubPins,
}: {
  clubId: string;
  canLookupClubPins: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [members, setMembers] = useState<ClubPinLookupMember[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [visiblePins, setVisiblePins] = useState<Map<string, string>>(new Map());
  const [googleMessages, setGoogleMessages] = useState<Map<string, string>>(new Map());
  const fetchSeq = useRef(0);

  // Permission is re-computed by the server page and can flip via
  // router.refresh(). If it goes false while the dialog is open, close and
  // clear everything so a later re-promotion shows only the Find PIN button —
  // never a stale open dialog, roster, or visible PIN from the old permission.
  const [prevCanLookup, setPrevCanLookup] = useState(canLookupClubPins);
  if (prevCanLookup !== canLookupClubPins) {
    setPrevCanLookup(canLookupClubPins);
    if (!canLookupClubPins) {
      setOpen(false);
      setQuery("");
      setMembers([]);
      setError(null);
      setLoading(false);
      setVisiblePins(new Map());
      setGoogleMessages(new Map());
    }
  }

  const handlePinChange = useCallback((playerId: string, pin: string | null) => {
    setVisiblePins((prev) => {
      const next = new Map(prev);
      if (pin === null) next.delete(playerId);
      else next.set(playerId, pin);
      return next;
    });
  }, []);

  const handleGoogleMessage = useCallback((playerId: string, message: string | null) => {
    setGoogleMessages((prev) => {
      const next = new Map(prev);
      if (message === null) next.delete(playerId);
      else next.set(playerId, message);
      return next;
    });
  }, []);

  const loadMembers = useCallback(async () => {
    const seq = fetchSeq.current + 1;
    fetchSeq.current = seq;
    setLoading(true);
    setError(null);
    try {
      const result = await listClubMembersForPinLookup(clubId);
      if (seq !== fetchSeq.current) return;
      if (!result.success) {
        setMembers([]);
        setError(result.message);
        return;
      }
      setMembers(result.members);
      const ids = new Set(result.members.map((m) => m.player_id));
      setVisiblePins((prev) => pruneMap(prev, ids));
      setGoogleMessages((prev) => pruneMap(prev, ids));
    } catch {
      if (seq !== fetchSeq.current) return;
      setMembers([]);
      setError("Could not load members. Try again.");
    } finally {
      if (seq === fetchSeq.current) setLoading(false);
    }
  }, [clubId]);

  function handleOpenChange(next: boolean) {
    setOpen(next);
    if (next) {
      setQuery("");
      setMembers([]);
      setError(null);
      setVisiblePins(new Map());
      setGoogleMessages(new Map());
      void loadMembers();
    } else {
      // Invalidate any in-flight open so a slow response cannot paint after
      // close.
      fetchSeq.current += 1;
      setQuery("");
      setVisiblePins(new Map());
      setGoogleMessages(new Map());
      setLoading(false);
    }
  }

  function handleQueryChange(value: string) {
    setQuery(value);
    // Only render PIN text for currently visible rows.
    setVisiblePins(new Map());
    setGoogleMessages(new Map());
  }

  if (!canLookupClubPins) return null;

  const normalizedQuery = normalizeName(query);
  const filtered =
    normalizedQuery.length === 0
      ? members
      : members.filter((m) => normalizeName(m.display_name).includes(normalizedQuery));

  const nameCounts = new Map<string, number>();
  for (const m of members) {
    const key = normalizeName(m.display_name);
    nameCounts.set(key, (nameCounts.get(key) ?? 0) + 1);
  }

  return (
    <>
      <button
        type="button"
        onClick={() => handleOpenChange(true)}
        className="clip-cut-sm inline-flex min-h-[44px] items-center justify-center border border-cc-accent/55 bg-cc-accent-dim px-3 text-xs font-bold uppercase tracking-wide text-cc-accent-text transition-opacity hover:opacity-90"
      >
        Find PIN
      </button>
      <Dialog open={open} onOpenChange={handleOpenChange}>
        <DialogContent className="clip-cut max-h-[85vh] max-w-lg overflow-hidden border border-cc-border bg-cc-bg-2 font-command text-cc-t1">
          <div data-no-dnd="true" onPointerDown={(e) => e.stopPropagation()}>
            <DialogHeader>
              <DialogTitle className="font-display uppercase italic text-cc-t1">
                Find a PIN
              </DialogTitle>
              <DialogDescription className="text-xs text-cc-t3">
                Search this club&apos;s members. PIN recovery is for active members only.
              </DialogDescription>
            </DialogHeader>

            <div className="max-h-[60vh] overflow-y-auto px-6 pb-6">
              <div role="search" className="mb-3">
                <label
                  htmlFor="club-pin-lookup-search"
                  className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-cc-t2"
                >
                  Search members
                </label>
                <input
                  id="club-pin-lookup-search"
                  type="search"
                  value={query}
                  onChange={(e) => handleQueryChange(e.target.value)}
                  placeholder="Type a name…"
                  className="clip-cut-sm w-full border border-cc-border bg-cc-bg-3 px-3.5 py-2.5 text-sm text-cc-t1 outline-none placeholder:text-cc-t3 focus:border-cc-accent focus:ring-2 focus:ring-cc-accent/30"
                />
                <p aria-live="polite" className="mt-1 text-[11px] text-cc-t3">
                  {filtered.length} member{filtered.length === 1 ? "" : "s"} shown
                </p>
              </div>

              {loading ? (
                <p role="status" className="text-xs text-cc-t2">
                  Loading members…
                </p>
              ) : error ? (
                <p role="alert" className="text-xs font-medium text-cc-red">
                  {error}
                </p>
              ) : filtered.length === 0 ? (
                <div className="clip-cut border border-cc-border bg-cc-bg-3 p-4">
                  <p className="text-xs font-bold uppercase tracking-wide text-cc-t2">
                    {query.trim() ? "No members match that name." : "No members to show."}
                  </p>
                  <p className="mt-1 text-[11px] text-cc-t3">
                    Try a shorter name, or check that the player is an active member of this club.
                  </p>
                </div>
              ) : (
                <ul className="clip-cut divide-y divide-cc-border border border-cc-border bg-cc-bg-2">
                  {filtered.map((m) => (
                    <li key={m.player_id} className="px-3 py-3">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-medium text-cc-t1">{m.display_name}</span>
                        <span className="clip-cut-badge border border-cc-border bg-cc-bg-3 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-cc-t2">
                          {SKILL_LEVELS.find((l) => l.value === m.skill_level)?.label ?? ""}
                        </span>
                        <span className="clip-cut-badge border border-cc-border bg-cc-bg-3 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-cc-t3">
                          {m.role}
                        </span>
                        {m.needs_rename && (
                          <span className="clip-cut-badge border border-cc-accent/50 bg-cc-accent-dim px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-cc-accent-text">
                            Needs rename
                          </span>
                        )}
                      </div>
                      {m.manageable ? (
                        <ClubPinRevealControls
                          clubId={clubId}
                          playerId={m.player_id}
                          playerName={m.display_name}
                          canManage
                          duplicateName={(nameCounts.get(normalizeName(m.display_name)) ?? 0) > 1}
                          pin={visiblePins.get(m.player_id) ?? null}
                          googleMessage={googleMessages.get(m.player_id) ?? null}
                          pinEpoch={`${open}|${query}`}
                          onPinChange={handlePinChange}
                          onGoogleMessage={handleGoogleMessage}
                        />
                      ) : (
                        <p className="mt-1.5 text-[11px] text-cc-t3">
                          You can&apos;t manage this player&apos;s PIN.
                        </p>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
