// ============================================================
// Club permission hierarchy — pure, shared by server actions and UI hints
// ============================================================
// Owners may manage admins, members, and other owners; admins may only
// manage plain members. Plain members manage nobody. This is the single
// definition behind removeMember / restoreMember and the club PIN lookup
// actions — a hierarchy living in two files will drift.
// ============================================================

import type { ClubRole } from "@/types/database";

export function canManageClubTarget(actorRole: ClubRole, targetRole: ClubRole): boolean {
  if (actorRole === "owner") return true;
  if (actorRole === "admin") return targetRole === "member";
  return false;
}
