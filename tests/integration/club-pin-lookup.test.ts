// ============================================================
// Club PIN lookup — live Supabase integration suite
// ============================================================
// The club-scoped second authority: owner reveal, tenancy bind, dual-member
// global PIN, self-leave lifecycle, hierarchy, passcode organizer untouched,
// and the locked limiter's two arms under real concurrency.
// ============================================================

import { describe, it, expect, afterEach, vi } from "vitest";
import { createClient } from "@supabase/supabase-js";
import { Faker, en } from "@faker-js/faker";
import { makeProfile, makeSession, makeQueueEntry, TEST_USER_PASSWORD } from "./factories";

// The club actions call revalidatePath; outside a Next request there is no
// static-generation store, so the real implementation throws E263.
vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
}));

import { serviceClient, truncateTracked, trackAuthUser } from "./helpers/truncate";
import { mockAuthAs, clearMockAuth } from "./helpers/mock-auth";
import {
  getClubMemberPin,
  listClubMembersForPinLookup,
  resetClubMemberPin,
} from "@/app/actions/club-pin-lookup";
import { getPlayerPin } from "@/app/actions/profile";
import { leaveClub, restoreMember } from "@/app/actions/clubs";
import { ensureClubMembership } from "@/lib/clubs";
import { reconnectPlayer } from "@/app/actions/auth";

const faker = new Faker({ locale: [en] });
faker.seed(21721);

const BOOTSTRAP_PROFILE_ID = "00000000-0000-0000-0000-000000000000";

let nameSeq = 0;
function uniqueName(label: string): string {
  nameSeq += 1;
  return `PL ${label} ${nameSeq}`;
}

afterEach(async () => {
  clearMockAuth();
  await truncateTracked();
});

async function makeClub(slugPrefix: string): Promise<{ id: string; slug: string }> {
  const client = serviceClient();
  const suffix = crypto.randomUUID().slice(0, 8);
  const slug = `${slugPrefix}-${suffix}`;
  const { data, error } = await client
    .from("clubs")
    .insert({
      name: `PL Club ${suffix}`,
      slug,
      created_by: BOOTSTRAP_PROFILE_ID,
    })
    .select("id, slug")
    .single();
  if (error || !data) throw new Error(`[makeClub] ${error?.message ?? "no row"}`);
  return data;
}

async function addMember(
  clubId: string,
  playerId: string,
  role: "owner" | "admin" | "member" = "member"
): Promise<string> {
  const client = serviceClient();
  const { data, error } = await client
    .from("club_members")
    .insert({ club_id: clubId, player_id: playerId, role })
    .select("id")
    .single();
  if (error || !data) throw new Error(`[addMember] ${error?.message ?? "no row"}`);
  return data.id;
}

async function makePlayer(label: string, pin = "4821") {
  return makeProfile({ faker, displayName: uniqueName(label), pin });
}

async function auditRows(filter?: { clubId?: string; actorId?: string }) {
  const client = serviceClient();
  let q = client
    .from("club_pin_lookups")
    .select("id, club_id, actor_user_id, target_player_id, kind");
  if (filter?.clubId) q = q.eq("club_id", filter.clubId);
  if (filter?.actorId) q = q.eq("actor_user_id", filter.actorId);
  const { data, error } = await q;
  if (error) throw new Error(`[auditRows] ${error.message}`);
  return data ?? [];
}

describe("club PIN lookup — authorize + tenancy", () => {
  it("owner reveals an active member PIN and writes one reveal audit row", async () => {
    const clubA = await makeClub("pl-a");
    const owner = await makePlayer("Owner");
    const target = await makePlayer("Target", "4821");
    await addMember(clubA.id, owner.id, "owner");
    await addMember(clubA.id, target.id, "member");

    mockAuthAs(owner.id);
    const res = await getClubMemberPin(clubA.id, target.id);
    expect(res).toEqual({ success: true, message: "OK", pin: "4821" });

    const rows = await auditRows({ clubId: clubA.id });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: "reveal",
      club_id: clubA.id,
      actor_user_id: owner.id,
      target_player_id: target.id,
    });
  });

  it("club-A owner cannot reveal a club-B-only member; zero audit; PIN unchanged", async () => {
    const clubA = await makeClub("pl-a");
    const clubB = await makeClub("pl-b");
    const ownerA = await makePlayer("OwnerA");
    const playerB = await makePlayer("PlayerB", "4821");
    await addMember(clubA.id, ownerA.id, "owner");
    await addMember(clubB.id, playerB.id, "member");

    mockAuthAs(ownerA.id);
    const res = await getClubMemberPin(clubA.id, playerB.id);
    expect(res).toEqual({ success: false, message: "Not allowed." });
    expect(await auditRows({ clubId: clubA.id })).toHaveLength(0);

    const { data } = await serviceClient()
      .from("profiles")
      .select("pin")
      .eq("id", playerB.id)
      .single();
    expect(data?.pin).toBe("4821");
  });

  it("a dual member's global PIN is revealable by both clubs' owners and is the same value", async () => {
    const clubA = await makeClub("pl-a");
    const clubB = await makeClub("pl-b");
    const ownerA = await makePlayer("OwnerA");
    const ownerB = await makePlayer("OwnerB");
    const dual = await makePlayer("Dual", "9317");
    await addMember(clubA.id, ownerA.id, "owner");
    await addMember(clubB.id, ownerB.id, "owner");
    await addMember(clubA.id, dual.id, "member");
    await addMember(clubB.id, dual.id, "member");

    mockAuthAs(ownerA.id);
    const a = await getClubMemberPin(clubA.id, dual.id);
    mockAuthAs(ownerB.id);
    const b = await getClubMemberPin(clubB.id, dual.id);

    expect(a).toEqual({ success: true, message: "OK", pin: "9317" });
    expect(b).toEqual({ success: true, message: "OK", pin: "9317" });
    expect(await auditRows({ clubId: clubA.id })).toHaveLength(1);
    expect(await auditRows({ clubId: clubB.id })).toHaveLength(1);
  });

  it("admin cannot reveal/reset an owner; pin unchanged and no audit", async () => {
    const clubA = await makeClub("pl-a");
    const owner = await makePlayer("Owner", "4821");
    const admin = await makePlayer("Admin");
    await addMember(clubA.id, owner.id, "owner");
    await addMember(clubA.id, admin.id, "admin");

    mockAuthAs(admin.id);
    expect(await getClubMemberPin(clubA.id, owner.id)).toEqual({
      success: false,
      message: "Not allowed.",
    });
    expect(await resetClubMemberPin(clubA.id, owner.id)).toEqual({
      success: false,
      message: "Not allowed.",
    });
    expect(await auditRows({ clubId: clubA.id })).toHaveLength(0);
    const { data } = await serviceClient()
      .from("profiles")
      .select("pin")
      .eq("id", owner.id)
      .single();
    expect(data?.pin).toBe("4821");
  });
});

describe("club PIN lookup — voluntary leave lifecycle", () => {
  it("leaveClub -> admin restore -> still denied -> ensureClubMembership -> allowed", async () => {
    const clubA = await makeClub("pl-a");
    const owner = await makePlayer("Owner");
    const player = await makePlayer("Leaver", "2468");
    await addMember(clubA.id, owner.id, "owner");
    await addMember(clubA.id, player.id, "member");

    mockAuthAs(player.id);
    const left = await leaveClub(clubA.id, clubA.slug);
    expect(left.success).toBe(true);

    const { data: row } = await serviceClient()
      .from("club_members")
      .select("id, deactivation_kind")
      .eq("club_id", clubA.id)
      .eq("player_id", player.id)
      .single();
    expect(row?.deactivation_kind).toBe("self");

    mockAuthAs(owner.id);
    const restored = await restoreMember(clubA.id, row!.id, clubA.slug);
    expect(restored.success).toBe(true);

    expect(await getClubMemberPin(clubA.id, player.id)).toEqual({
      success: false,
      message: "Not allowed.",
    });

    mockAuthAs(player.id);
    const enrolled = await ensureClubMembership(clubA.slug, player.id);
    expect(enrolled.ok).toBe(true);

    mockAuthAs(owner.id);
    expect(await getClubMemberPin(clubA.id, player.id)).toEqual({
      success: true,
      message: "OK",
      pin: "2468",
    });
  });

  it("organizer removal -> restore -> PIN eligible again", async () => {
    const clubA = await makeClub("pl-a");
    const owner = await makePlayer("Owner");
    const player = await makePlayer("Removed", "1357");
    await addMember(clubA.id, owner.id, "owner");
    const rowId = await addMember(clubA.id, player.id, "member");

    const client = serviceClient();
    const { error } = await client
      .from("club_members")
      .update({ is_active: false, deactivation_kind: "admin" })
      .eq("id", rowId);
    expect(error).toBeNull();

    mockAuthAs(owner.id);
    expect((await restoreMember(clubA.id, rowId, clubA.slug)).success).toBe(true);
    const res = await getClubMemberPin(clubA.id, player.id);
    expect(res).toEqual({ success: true, message: "OK", pin: "1357" });
  });
});

describe("club PIN lookup — passcode-only session organizer stays queue-scoped", () => {
  it("a session_organizers-only caller cannot club-lookup or list; queue Reveal still works", async () => {
    const clubA = await makeClub("pl-a");
    const owner = await makePlayer("Owner");
    const outsider = await makePlayer("PasscodeOrg");
    const queued = await makePlayer("Queued", "8181");
    await addMember(clubA.id, owner.id, "owner");
    await addMember(clubA.id, queued.id, "member");

    const session = await makeSession({
      faker,
      organizer: owner.id,
      clubId: clubA.id,
    });
    await makeQueueEntry({ sessionId: session.id, playerId: queued.id });
    const client = serviceClient();
    const { error: orgErr } = await client.from("session_organizers").insert({
      session_id: session.id,
      user_id: outsider.id,
    });
    expect(orgErr).toBeNull();

    mockAuthAs(outsider.id);
    expect(await getClubMemberPin(clubA.id, queued.id)).toEqual({
      success: false,
      message: "Not allowed.",
    });
    expect(await listClubMembersForPinLookup(clubA.id)).toEqual({
      success: false,
      message: "Not allowed.",
      members: [],
    });
    const queueRes = await getPlayerPin(session.id, queued.id);
    expect(queueRes).toEqual({ success: true, message: "OK", pin: "8181" });
  });
});

describe("club PIN lookup — limiter under real concurrency", () => {
  it("59 club admissions then two concurrent reveals -> exactly one more", async () => {
    const clubA = await makeClub("pl-a");
    const owner = await makePlayer("Owner");
    const target = await makePlayer("Target", "4821");
    await addMember(clubA.id, owner.id, "owner");
    await addMember(clubA.id, target.id, "member");

    const filler = Array.from({ length: 59 }, () => ({
      club_id: clubA.id,
      actor_user_id: crypto.randomUUID(),
      target_player_id: target.id,
      kind: "reveal" as const,
    }));
    const ins = await serviceClient().from("club_pin_lookups").insert(filler);
    expect(ins.error).toBeNull();

    mockAuthAs(owner.id);
    const results = await Promise.all([
      getClubMemberPin(clubA.id, target.id),
      getClubMemberPin(clubA.id, target.id),
    ]);
    expect(results.filter((r) => r.success)).toHaveLength(1);
    expect(results.filter((r) => !r.success)).toHaveLength(1);
    expect(await auditRows({ clubId: clubA.id })).toHaveLength(60);
  });

  it("29 actor admissions then concurrent lookups in two clubs -> exactly one admitted (actor arm is cross-club)", async () => {
    const clubA = await makeClub("pl-a");
    const clubB = await makeClub("pl-b");
    const owner = await makePlayer("Owner");
    const targetA = await makePlayer("TargetA", "4821");
    const targetB = await makePlayer("TargetB", "4821");
    await addMember(clubA.id, owner.id, "owner");
    await addMember(clubB.id, owner.id, "owner");
    await addMember(clubA.id, targetA.id, "member");
    await addMember(clubB.id, targetB.id, "member");

    const filler = Array.from({ length: 29 }, () => ({
      club_id: clubA.id,
      actor_user_id: owner.id,
      target_player_id: targetA.id,
      kind: "reset" as const,
    }));
    const ins = await serviceClient().from("club_pin_lookups").insert(filler);
    expect(ins.error).toBeNull();

    mockAuthAs(owner.id);
    const results = await Promise.all([
      getClubMemberPin(clubA.id, targetA.id),
      getClubMemberPin(clubB.id, targetB.id),
    ]);
    expect(results.filter((r) => r.success)).toHaveLength(1);
    expect(results.filter((r) => !r.success)).toHaveLength(1);
    expect(await auditRows({ actorId: owner.id })).toHaveLength(30);
  });
});

describe("club PIN lookup — table ACL", () => {
  it("an authenticated user gets permission denied on club_pin_lookups SELECT", async () => {
    const user = await makePlayer("AclUser");
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL!;
    const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;
    const client = createClient(url, anonKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const { error: signInErr } = await client.auth.signInWithPassword({
      email: user.email,
      password: TEST_USER_PASSWORD,
    });
    expect(signInErr).toBeNull();
    const { error } = await client.from("club_pin_lookups").select("id").limit(1);
    expect(error).not.toBeNull();
    expect(error?.code).toBe("42501");
  });
});

describe("club PIN lookup — reset and reconnect", () => {
  it("reset then reconnect with the new PIN succeeds; the old PIN fails", async () => {
    const clubA = await makeClub("pl-a");
    const owner = await makePlayer("Owner");
    const player = await makePlayer("Returning", "1111");
    await addMember(clubA.id, owner.id, "owner");
    await addMember(clubA.id, player.id, "member");

    mockAuthAs(owner.id);
    const reset = await resetClubMemberPin(clubA.id, player.id);
    expect(reset.success).toBe(true);
    expect(reset.pin).toMatch(/^\d{4}$/);
    const newPin = reset.pin!;
    expect(newPin).not.toBe("1111");

    const oldTry = await reconnectPlayer(player.displayName, "1111", clubA.slug);
    expect(oldTry.success).toBe(false);

    const newTry = await reconnectPlayer(player.displayName, newPin, clubA.slug);
    expect(newTry.success).toBe(true);

    const { data: migrated } = await serviceClient()
      .from("identity_migrations")
      .select("new_id")
      .eq("old_id", player.id)
      .single();
    expect(migrated?.new_id).toBeTruthy();
    trackAuthUser(migrated!.new_id);
  });

  it("same-name flagged duplicates: Reset on the selected row makes RETURNING land on it", async () => {
    const clubA = await makeClub("pl-a");
    const owner = await makePlayer("Owner");
    const first = await makePlayer("DupFirst", "1111");
    const second = await makePlayer("DupSecond", "1111");
    await addMember(clubA.id, owner.id, "owner");
    await addMember(clubA.id, first.id, "member");
    await addMember(clubA.id, second.id, "member");

    // Flagged duplicates are excluded from idx_profiles_unique_active_name, so
    // both may keep the same spelling.
    const client = serviceClient();
    for (const id of [first.id, second.id]) {
      const { error } = await client
        .from("profiles")
        .update({ display_name: "Same Name", needs_rename: true })
        .eq("id", id);
      expect(error).toBeNull();
    }
    // Give the sibling more history so a shared PIN would resolve to it.
    const { data: sess } = await client
      .from("sessions")
      .insert({
        name: "Dup history",
        created_by: owner.id,
        club_id: clubA.id,
      })
      .select("id")
      .single();
    await makeQueueEntry({ sessionId: sess!.id, playerId: second.id, status: "left" });

    mockAuthAs(owner.id);
    const reset = await resetClubMemberPin(clubA.id, first.id);
    expect(reset.success).toBe(true);
    const newPin = reset.pin!;
    expect(newPin).not.toBe("1111");

    const returned = await reconnectPlayer("Same Name", newPin, clubA.slug);
    expect(returned.success).toBe(true);
    const { data: mig } = await serviceClient()
      .from("identity_migrations")
      .select("old_id, new_id")
      .eq("old_id", first.id)
      .maybeSingle();
    expect(mig?.old_id).toBe(first.id);
    if (mig?.new_id) trackAuthUser(mig.new_id);
  });
});
