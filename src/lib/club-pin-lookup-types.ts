// ============================================================
// Club PIN lookup — result types shared by the server actions and their UI
// ============================================================
// These live in a plain module on purpose: a "use server" module must not
// carry an export clause (it emits a runtime specifier for an erased type and
// takes the whole action entry down).
// ============================================================

import type { ClubRole, SkillLevel } from "@/types/database";

export type ClubPinLookupResult = {
  success: boolean;
  message: string;
  pin?: string;
  googleSignIn?: boolean;
};

/** One PIN-eligible club member. Never carries a PIN. */
export type ClubPinLookupMember = {
  player_id: string;
  display_name: string;
  role: ClubRole;
  skill_level: SkillLevel;
  needs_rename: boolean;
  /** The caller may reveal/reset this row (self, or within the role hierarchy). */
  manageable: boolean;
};

export type ClubPinLookupListResult = {
  success: boolean;
  message: string;
  members: ClubPinLookupMember[];
};
