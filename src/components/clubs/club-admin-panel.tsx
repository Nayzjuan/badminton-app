"use client";

// ============================================================
// ClubAdminPanel — member roster · invite links · new session
// ============================================================
// Owner/admin surface for a club. Creates club-scoped sessions (createSession
// with clubId), generates one-time invite links, and lists members.
// ============================================================

import { useCallback, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Loader2, Copy, Check, Link2, Users, UserMinus } from "lucide-react";
import {
  createClubInvite,
  removeMember,
  restoreMember,
  changeMemberRole,
} from "@/app/actions/clubs";
import { createSession } from "@/app/actions/sessions";
import { clubOrganizer } from "@/lib/club-paths";
import { canManageClubTarget } from "@/lib/club-permissions";
import { normalizeName } from "@/lib/normalize-name";
import { ClubPinRevealControls } from "@/components/clubs/club-pin-reveal-controls";
import { SKILL_LEVELS, type ClubRole, type ScoringFormat, type SkillLevel } from "@/types/database";

type AdminMember = {
  id: string;
  player_id: string;
  role: ClubRole;
  display_name: string;
  joined_at: string;
  is_active: boolean;
  deactivation_kind: "self" | "admin" | null;
  skill_level: SkillLevel;
  needs_rename: boolean;
};

const ROLE_LABEL: Record<ClubRole, string> = { owner: "Owner", admin: "Admin", member: "Member" };

/** Role → brand color classes for the role badge / select (UI-only styling). */
const ROLE_BADGE_CLASS: Record<ClubRole, string> = {
  owner: "bg-command/12 text-command border border-command/40",
  admin: "bg-cc-blue-dim text-cc-blue border border-cc-blue/40",
  member: "bg-cc-bg-3 text-cc-t2 border border-cc-border",
};

/** Drop map entries whose player is no longer PIN-eligible/manageable. */
function pruneMapToIds(map: Map<string, string>, ids: Set<string>): Map<string, string> {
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

interface ClubAdminPanelProps {
  clubId: string;
  clubSlug: string;
  clubName: string;
  members: AdminMember[];
  viewerRole: ClubRole;
  viewerId: string;
}

export function ClubAdminPanel({
  clubId,
  clubSlug,
  clubName,
  members,
  viewerRole,
  viewerId,
}: ClubAdminPanelProps) {
  const router = useRouter();

  // ── New session ──
  const [sessionName, setSessionName] = useState("");
  const [scoring, setScoring] = useState<ScoringFormat>("single");
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [creatingSession, startSession] = useTransition();

  function handleCreateSession(e: React.FormEvent) {
    e.preventDefault();
    setSessionError(null);
    if (!sessionName.trim()) return;
    startSession(async () => {
      const result = await createSession({ name: sessionName.trim(), scoring, clubId });
      if (result.success && result.sessionId) {
        router.push(clubOrganizer(clubSlug, result.sessionId));
      } else {
        setSessionError(result.message);
      }
    });
  }

  // ── Invite ──
  const [inviteRole, setInviteRole] = useState<ClubRole>("member");
  const [inviteLink, setInviteLink] = useState<string | null>(null);
  const [inviteError, setInviteError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [creatingInvite, startInvite] = useTransition();

  function handleCreateInvite() {
    setInviteError(null);
    setInviteLink(null);
    setCopied(false);
    startInvite(async () => {
      const result = await createClubInvite({ clubId, role: inviteRole });
      if (result.success && result.token) {
        const origin = typeof window !== "undefined" ? window.location.origin : "";
        setInviteLink(`${origin}/clubs/join?invite=${result.token}`);
      } else {
        setInviteError(result.message);
      }
    });
  }

  async function copyInvite() {
    if (!inviteLink) return;
    try {
      await navigator.clipboard.writeText(inviteLink);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // clipboard blocked — leave the link visible for manual copy
    }
  }

  // ── Members ──
  const [memberList, setMemberList] = useState<AdminMember[]>(members);
  const [visiblePins, setVisiblePins] = useState<Map<string, string>>(new Map());
  const [googleMessages, setGoogleMessages] = useState<Map<string, string>>(new Map());
  const [query, setQuery] = useState("");

  // Sync from the server props whenever anything observable about a row
  // changes — not just player ids (a restore / role / rename leaves ids in
  // place). Render-phase state adjustment per React's "storing information
  // from previous renders" pattern; no effect, so no one-render lag.
  const fingerprint = members
    .map((m) =>
      [
        m.id,
        m.player_id,
        m.role,
        m.is_active,
        m.display_name,
        m.needs_rename,
        m.deactivation_kind,
        m.skill_level,
      ].join("|")
    )
    .join(";");
  const [prevFingerprint, setPrevFingerprint] = useState(fingerprint);
  if (fingerprint !== prevFingerprint) {
    setPrevFingerprint(fingerprint);
    setMemberList(members);
    const presentIds = new Set(members.map((m) => m.player_id));
    setVisiblePins((prev) => {
      const next = new Map(prev);
      let changed = false;
      for (const id of prev.keys()) {
        if (!presentIds.has(id)) {
          next.delete(id);
          changed = true;
        }
      }
      return changed ? next : prev;
    });
    setGoogleMessages((prev) => {
      const next = new Map(prev);
      let changed = false;
      for (const id of prev.keys()) {
        if (!presentIds.has(id)) {
          next.delete(id);
          changed = true;
        }
      }
      return changed ? next : prev;
    });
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

  function updateMember(id: string, patch: Partial<AdminMember>) {
    setMemberList((prev) => prev.map((m) => (m.id === id ? { ...m, ...patch } : m)));
  }

  const normalizedQuery = normalizeName(query);
  const matchesQuery = (name: string) =>
    normalizedQuery.length === 0 || normalizeName(name).includes(normalizedQuery);
  const activeMembers = memberList.filter((m) => m.is_active && matchesQuery(m.display_name));
  const removedMembers = memberList.filter((m) => !m.is_active && matchesQuery(m.display_name));
  const nameCounts = new Map<string, number>();
  for (const m of memberList) {
    const key = normalizeName(m.display_name);
    nameCounts.set(key, (nameCounts.get(key) ?? 0) + 1);
  }

  // A visible PIN must not resurrect when a row loses eligibility/manageability
  // (Remove, Restore, a role change, or an admin-restored self-leaver) and later
  // becomes eligible again. The timer was cancelled when its controls unmounted;
  // the map entry would otherwise pass the old PIN straight back in.
  const pinEligibleIds = new Set(
    memberList
      .filter(
        (m) =>
          m.is_active &&
          m.deactivation_kind === null &&
          (m.player_id === viewerId || canManageClubTarget(viewerRole, m.role))
      )
      .map((m) => m.player_id)
  );
  const pinEligibleKey = Array.from(pinEligibleIds).sort().join("|");
  const [prevPinEligibleKey, setPrevPinEligibleKey] = useState(pinEligibleKey);
  if (pinEligibleKey !== prevPinEligibleKey) {
    setPrevPinEligibleKey(pinEligibleKey);
    setVisiblePins((prev) => pruneMapToIds(prev, pinEligibleIds));
    setGoogleMessages((prev) => pruneMapToIds(prev, pinEligibleIds));
  }
  // Any state transition that clears/prunes the PIN maps changes this epoch;
  // in-flight reveal/reset responses from before the transition are dropped.
  const pinEpoch = `${query}|${fingerprint}|${pinEligibleKey}`;

  function handleQueryChange(value: string) {
    setQuery(value);
    // Only render PIN text for currently visible rows.
    setVisiblePins(new Map());
    setGoogleMessages(new Map());
  }

  return (
    <div className="space-y-8">
      <div>
        <h1 className="font-display text-xl font-bold uppercase italic tracking-tight text-cc-t1">
          {clubName} · Admin
        </h1>
        <p className="mt-0.5 font-mono text-[11px] text-cc-t3">/c/{clubSlug}</p>
      </div>

      {/* New session */}
      <section className="clip-cut border border-cc-border bg-cc-bg-2 p-5">
        <h2 className="mb-3 font-command text-xs font-bold uppercase tracking-wide text-cc-t2">
          Start a session
        </h2>
        <form onSubmit={handleCreateSession} className="space-y-3">
          <div className="flex flex-col gap-3 sm:flex-row">
            <input
              type="text"
              value={sessionName}
              onChange={(e) => setSessionName(e.target.value)}
              maxLength={60}
              placeholder="Friday Night Smash"
              className="clip-cut-sm flex-1 border border-cc-border bg-cc-bg-3 px-3.5 py-2.5 text-sm text-cc-t1 outline-none transition-colors placeholder:text-cc-t3 focus:border-cc-accent focus:ring-2 focus:ring-cc-accent/30"
            />
            <select
              value={scoring}
              onChange={(e) => setScoring(e.target.value as ScoringFormat)}
              className="clip-cut-sm border border-cc-border bg-cc-bg-3 px-3 py-2.5 text-sm text-cc-t1 outline-none focus:border-cc-accent focus:ring-2 focus:ring-cc-accent/30"
            >
              <option value="single">Single game</option>
              <option value="best_of_3">Best of 3</option>
              <option value="best_of_5">Best of 5</option>
            </select>
          </div>
          {sessionError && (
            <p className="clip-cut-sm border border-cc-red/30 bg-cc-red-dim px-3 py-2 text-xs font-medium text-cc-red">
              {sessionError}
            </p>
          )}
          <button
            type="submit"
            disabled={creatingSession || !sessionName.trim()}
            className="clip-cut-sm inline-flex items-center justify-center gap-2 bg-cc-accent px-4 py-2.5 text-sm font-bold uppercase tracking-wide text-cc-btn-on-accent transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {creatingSession && <Loader2 className="h-4 w-4 animate-spin" />}
            {creatingSession ? "Creating…" : "Create session"}
          </button>
        </form>
      </section>

      {/* Invite */}
      <section className="clip-cut border border-cc-border bg-cc-bg-2 p-5">
        <h2 className="mb-3 flex items-center gap-1.5 font-command text-xs font-bold uppercase tracking-wide text-cc-t2">
          <Link2 className="h-3.5 w-3.5" />
          Invite players
        </h2>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
          <select
            value={inviteRole}
            onChange={(e) => setInviteRole(e.target.value as ClubRole)}
            className="clip-cut-sm border border-cc-border bg-cc-bg-3 px-3 py-2.5 text-sm text-cc-t1 outline-none focus:border-cc-accent focus:ring-2 focus:ring-cc-accent/30"
          >
            <option value="member">As member</option>
            <option value="admin">As admin</option>
          </select>
          <button
            type="button"
            onClick={handleCreateInvite}
            disabled={creatingInvite}
            aria-busy={creatingInvite}
            className="clip-cut-sm inline-flex items-center justify-center gap-2 border border-cc-accent/55 bg-cc-accent-dim px-4 py-2.5 text-sm font-bold uppercase tracking-wide text-cc-accent-text transition-opacity hover:opacity-90 disabled:opacity-50"
          >
            {creatingInvite && <Loader2 className="h-4 w-4 animate-spin" />}
            {creatingInvite ? "Generating…" : "Generate invite link"}
          </button>
        </div>

        {inviteError && (
          <p className="clip-cut-sm mt-3 border border-cc-red/30 bg-cc-red-dim px-3 py-2 text-xs font-medium text-cc-red">
            {inviteError}
          </p>
        )}

        {inviteLink && (
          <div
            role="status"
            aria-live="polite"
            className="clip-cut-sm mt-3 flex items-center gap-2 border border-cc-border bg-cc-bg-3 px-3 py-2"
          >
            <span className="min-w-0 flex-1 truncate font-mono text-xs text-cc-t2">
              {inviteLink}
            </span>
            <button
              type="button"
              onClick={copyInvite}
              aria-label="Copy invite link"
              className="clip-cut-sm inline-flex shrink-0 items-center gap-1 px-2 py-1 text-xs font-semibold text-cc-accent-text transition-colors hover:bg-cc-accent/15"
            >
              {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
              {copied ? "Copied" : "Copy"}
            </button>
          </div>
        )}
        <p className="mt-2 text-[11px] text-cc-t3">
          One-time link — it stops working after someone joins with it.
        </p>
      </section>

      {/* Members */}
      <section>
        <div role="search" className="mb-3">
          <label
            htmlFor="club-member-search"
            className="mb-1 block font-command text-[10px] font-bold uppercase tracking-wide text-cc-t2"
          >
            Search members
          </label>
          <input
            id="club-member-search"
            type="search"
            value={query}
            onChange={(e) => handleQueryChange(e.target.value)}
            onFocus={() => router.refresh()}
            placeholder="Type a name…"
            className="clip-cut-sm w-full border border-cc-border bg-cc-bg-3 px-3.5 py-2.5 text-sm text-cc-t1 outline-none transition-colors placeholder:text-cc-t3 focus:border-cc-accent focus:ring-2 focus:ring-cc-accent/30"
          />
          <p aria-live="polite" className="mt-1 text-[11px] text-cc-t3">
            {activeMembers.length + removedMembers.length} member
            {activeMembers.length + removedMembers.length === 1 ? "" : "s"} shown
          </p>
        </div>
        <h2 className="mb-2 flex items-center gap-1.5 font-command text-xs font-bold uppercase tracking-wide text-cc-t2">
          <Users className="h-3.5 w-3.5" />
          Members ({activeMembers.length})
        </h2>
        {activeMembers.length === 0 ? (
          <div className="clip-cut border border-cc-border bg-cc-bg-2 p-4">
            <p className="font-command text-xs font-bold uppercase tracking-wide text-cc-t2">
              {query.trim() ? "No active members match that name." : "No active members yet."}
            </p>
            <p className="mt-1 text-[11px] text-cc-t3">
              The search covers every member this club roster loaded — including removed members.
            </p>
          </div>
        ) : (
          <ul className="clip-cut divide-y divide-cc-border overflow-hidden border border-cc-border bg-cc-bg-2">
            {activeMembers.map((m) => (
              <MemberRow
                key={m.id}
                member={m}
                clubId={clubId}
                clubSlug={clubSlug}
                viewerRole={viewerRole}
                viewerId={viewerId}
                onUpdate={updateMember}
                pin={visiblePins.get(m.player_id) ?? null}
                googleMessage={googleMessages.get(m.player_id) ?? null}
                onPinChange={handlePinChange}
                onGoogleMessage={handleGoogleMessage}
                duplicateName={(nameCounts.get(normalizeName(m.display_name)) ?? 0) > 1}
                pinEpoch={pinEpoch}
              />
            ))}
          </ul>
        )}
      </section>

      {/* Removed members — restore-only */}
      {removedMembers.length > 0 && (
        <section>
          <h2 className="mb-2 font-command text-xs font-bold uppercase tracking-wide text-cc-t3">
            Removed ({removedMembers.length})
          </h2>
          <ul className="clip-cut divide-y divide-cc-border overflow-hidden border border-cc-border bg-cc-bg-3">
            {removedMembers.map((m) => (
              <MemberRow
                key={m.id}
                member={m}
                clubId={clubId}
                clubSlug={clubSlug}
                viewerRole={viewerRole}
                viewerId={viewerId}
                onUpdate={updateMember}
                pin={null}
                googleMessage={null}
                onPinChange={handlePinChange}
                onGoogleMessage={handleGoogleMessage}
                duplicateName={false}
                pinEpoch={pinEpoch}
              />
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

interface MemberRowProps {
  member: AdminMember;
  clubId: string;
  clubSlug: string;
  viewerRole: ClubRole;
  viewerId: string;
  onUpdate: (id: string, patch: Partial<AdminMember>) => void;
  pin: string | null;
  googleMessage: string | null;
  onPinChange: (playerId: string, pin: string | null) => void;
  onGoogleMessage: (playerId: string, message: string | null) => void;
  duplicateName: boolean;
  pinEpoch: string;
}

function MemberRow({
  member,
  clubId,
  clubSlug,
  viewerRole,
  viewerId,
  onUpdate,
  pin,
  googleMessage,
  onPinChange,
  onGoogleMessage,
  duplicateName,
  pinEpoch,
}: MemberRowProps) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  // Staged (not-yet-committed) role change — a role change, especially → Owner,
  // is high-stakes and irreversible, so it gets the same explicit confirm guard
  // as Remove instead of firing on a single native-select flick (P0 safety).
  const [pendingRole, setPendingRole] = useState<ClubRole | null>(null);

  const isSelf = member.player_id === viewerId;
  const manageable = !isSelf && canManageClubTarget(viewerRole, member.role);
  const pinEligible = member.is_active && member.deactivation_kind === null;
  const canManagePin = isSelf || canManageClubTarget(viewerRole, member.role);
  const skillLabel = SKILL_LEVELS.find((level) => level.value === member.skill_level)?.label ?? "";

  function handleRemove() {
    setError(null);
    startTransition(async () => {
      const result = await removeMember(clubId, member.id, clubSlug);
      if (result.success) {
        onUpdate(member.id, { is_active: false, deactivation_kind: "admin" });
        setConfirming(false);
        toast.success(`Removed ${member.display_name}`);
      } else {
        setError(result.message);
      }
    });
  }

  function handleRestore() {
    setError(null);
    startTransition(async () => {
      const result = await restoreMember(clubId, member.id, clubSlug);
      if (result.success) {
        onUpdate(member.id, {
          is_active: true,
          deactivation_kind: member.deactivation_kind === "self" ? "self" : null,
        });
        toast.success(`Restored ${member.display_name}`);
      } else {
        setError(result.message);
      }
    });
  }

  // Stage the selection only — never mutate on `change`.
  function handleRoleSelect(e: React.ChangeEvent<HTMLSelectElement>) {
    const next = e.target.value as ClubRole;
    setError(null);
    setPendingRole(next === member.role ? null : next);
  }

  // Commit the staged role change after explicit confirmation.
  function handleConfirmRole() {
    if (!pendingRole || pendingRole === member.role) {
      setPendingRole(null);
      return;
    }
    const newRole = pendingRole;
    setError(null);
    startTransition(async () => {
      const result = await changeMemberRole(clubId, member.id, newRole, clubSlug);
      if (result.success) {
        onUpdate(member.id, { role: newRole });
        setPendingRole(null);
        toast.success(`${member.display_name} is now ${ROLE_LABEL[newRole]}`);
      } else {
        setError(result.message);
      }
    });
  }

  return (
    <li className="flex flex-col gap-1.5 px-4 py-3">
      <div className="flex items-center justify-between gap-2">
        <span className="truncate font-medium text-cc-t1">{member.display_name}</span>
        <div className="flex shrink-0 items-center gap-2">
          {viewerRole === "owner" && !isSelf && member.is_active ? (
            <span className="inline-flex items-center gap-1.5">
              <select
                value={pendingRole ?? member.role}
                disabled={pending}
                onChange={handleRoleSelect}
                aria-label={`Change ${member.display_name}'s role`}
                aria-describedby={error ? `member-${member.id}-error` : undefined}
                className={`clip-cut-sm px-2 py-1 text-[11px] font-bold uppercase tracking-wider outline-none focus:border-cc-accent disabled:opacity-50 ${ROLE_BADGE_CLASS[pendingRole ?? member.role]}`}
              >
                <option value="member">Member</option>
                <option value="admin">Admin</option>
                <option value="owner">Owner</option>
              </select>
              {pendingRole && pendingRole !== member.role ? (
                <span className="inline-flex items-center gap-1">
                  <button
                    type="button"
                    onClick={handleConfirmRole}
                    disabled={pending}
                    aria-label={`Confirm: make ${member.display_name} ${ROLE_LABEL[pendingRole]}`}
                    className="clip-cut-badge inline-flex items-center gap-1 bg-cc-accent px-2 py-1 text-[11px] font-bold uppercase tracking-wide text-cc-btn-on-accent transition-opacity hover:opacity-90 disabled:opacity-50"
                  >
                    {pending ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      `Make ${ROLE_LABEL[pendingRole]}?`
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => setPendingRole(null)}
                    disabled={pending}
                    aria-label="Cancel role change"
                    className="clip-cut-badge px-2 py-1 text-[11px] font-medium text-cc-t2 transition-colors hover:bg-cc-bg-3 disabled:opacity-50"
                  >
                    No
                  </button>
                </span>
              ) : (
                pending && (
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-cc-t3" aria-hidden="true" />
                )
              )}
            </span>
          ) : (
            <span
              className={`clip-cut-badge px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider ${ROLE_BADGE_CLASS[member.role]}`}
            >
              {ROLE_LABEL[member.role]}
            </span>
          )}

          {manageable && member.is_active && !confirming && (
            <button
              type="button"
              onClick={() => setConfirming(true)}
              aria-label={`Remove ${member.display_name}`}
              className="clip-cut-sm flex h-8 w-8 items-center justify-center text-cc-t3 transition-colors hover:bg-cc-red-dim hover:text-cc-red"
            >
              <UserMinus className="h-3.5 w-3.5" />
            </button>
          )}

          {manageable && member.is_active && confirming && (
            <div className="flex items-center gap-1">
              <span className="text-[11px] font-medium text-cc-t2">Remove?</span>
              <button
                type="button"
                onClick={handleRemove}
                disabled={pending}
                className="clip-cut-badge bg-cc-red px-2 py-1 text-[11px] font-bold uppercase tracking-wide text-white transition-opacity hover:opacity-90 disabled:opacity-50"
              >
                {pending ? <Loader2 className="h-3 w-3 animate-spin" /> : "Yes"}
              </button>
              <button
                type="button"
                onClick={() => setConfirming(false)}
                disabled={pending}
                className="clip-cut-badge px-2 py-1 text-[11px] font-medium text-cc-t2 hover:bg-cc-bg-3 disabled:opacity-50"
              >
                No
              </button>
            </div>
          )}

          {manageable && !member.is_active && (
            <button
              type="button"
              onClick={handleRestore}
              disabled={pending}
              className="clip-cut-badge inline-flex items-center gap-1 border border-cc-accent/55 bg-cc-accent-dim px-2.5 py-1 text-[11px] font-bold uppercase tracking-wide text-cc-accent-text transition-opacity hover:opacity-90 disabled:opacity-50"
            >
              {pending && <Loader2 className="h-3 w-3 animate-spin" />}
              Restore
            </button>
          )}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="clip-cut-badge border border-cc-border bg-cc-bg-3 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-cc-t2">
          {skillLabel}
        </span>
        {member.needs_rename && (
          <span className="clip-cut-badge border border-cc-accent/50 bg-cc-accent-dim px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-cc-accent-text">
            Needs rename
          </span>
        )}
      </div>
      {pinEligible && canManagePin && (
        <ClubPinRevealControls
          clubId={clubId}
          playerId={member.player_id}
          playerName={member.display_name}
          canManage={canManagePin}
          duplicateName={duplicateName}
          pin={pin}
          googleMessage={googleMessage}
          pinEpoch={pinEpoch}
          onPinChange={onPinChange}
          onGoogleMessage={onGoogleMessage}
        />
      )}
      {member.is_active && member.deactivation_kind === "self" && (
        <p className="text-[11px] leading-snug text-cc-t3">
          They left this club — they must scan the club QR to re-enable PIN recovery.
        </p>
      )}
      {error && (
        <p id={`member-${member.id}-error`} role="alert" className="text-[11px] text-cc-red">
          {error}
        </p>
      )}
    </li>
  );
}
