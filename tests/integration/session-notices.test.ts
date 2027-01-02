// ============================================================
// Live session notices — real DB actions, TTL/removal/close, gates, TV
// ============================================================

import { describe, it, expect, afterEach } from "vitest";
import { Faker, en } from "@faker-js/faker";
import { makeProfile, makeSession, makeQueueEntry } from "./factories";
import { serviceClient, truncateTracked } from "./helpers/truncate";
import { mockAuthAs, clearMockAuth } from "./helpers/mock-auth";
import { queryCommitted } from "./helpers/withTx";
import {
  sendSessionNotice,
  removeSessionNotice,
  getActiveSessionNotices,
} from "@/app/actions/session-notices";
import { getTvData } from "@/app/actions/tv";
import { closeSession } from "@/app/actions/sessions";

const faker = new Faker({ locale: [en] });
faker.seed(58001);

afterEach(async () => {
  clearMockAuth();
  await truncateTracked();
});

async function makeOrgSession() {
  const organizer = await makeProfile({ faker });
  const session = await makeSession({ faker, organizer: organizer.id });
  return { organizer, session };
}

describe("session_notices — real database", () => {
  it("organizer sends; player/TV read only active fields; non-organizers are refused", async () => {
    const { organizer, session } = await makeOrgSession();
    const player = await makeProfile({ faker });
    await makeQueueEntry({ sessionId: session.id, playerId: player.id, status: "waiting" });
    const stranger = await makeProfile({ faker });
    await serviceClient().from("club_members").delete().eq("player_id", stranger.id);

    mockAuthAs(organizer.id);
    const sent = await sendSessionNotice(session.id, "  Court 2\nclosing\t early  ", 15);
    expect(sent.success).toBe(true);
    expect(sent.notice?.body).toBe("Court 2 closing early");
    const noticeId = sent.notice!.id;

    const stored = await serviceClient()
      .from("session_notices")
      .select("session_id, body, created_by, removed_at")
      .eq("id", noticeId)
      .single();
    expect(stored.data).toMatchObject({
      session_id: session.id,
      body: "Court 2 closing early",
      created_by: organizer.id,
      removed_at: null,
    });

    mockAuthAs(player.id);
    const read = await getActiveSessionNotices(session.id);
    expect(read.success).toBe(true);
    expect(read.notices).toHaveLength(1);
    expect(Object.keys(read.notices![0]).sort()).toEqual(["body", "createdAt", "expiresAt", "id"]);

    const tv = await getTvData(session.id);
    expect(tv.notices).toHaveLength(1);
    expect(Object.keys(tv.notices[0]).sort()).toEqual(["body", "createdAt", "expiresAt", "id"]);
    expect(tv.notices[0]).not.toHaveProperty("createdBy");
    expect(tv.notices[0].body).toBe("Court 2 closing early");

    expect(await sendSessionNotice(session.id, "Player spoof", 15)).toMatchObject({
      success: false,
    });
    expect(await removeSessionNotice(session.id, noticeId)).toMatchObject({ success: false });

    mockAuthAs(stranger.id);
    expect(await getActiveSessionNotices(session.id)).toMatchObject({ success: false });
    expect(await sendSessionNotice(session.id, "Stranger spoof", 15)).toMatchObject({
      success: false,
    });

    clearMockAuth();
    expect(await sendSessionNotice(session.id, "Anon spoof", 15)).toMatchObject({
      success: false,
    });
    expect(await removeSessionNotice(session.id, noticeId)).toMatchObject({ success: false });
    expect(await getActiveSessionNotices(session.id)).toMatchObject({ success: false });
  });

  it("allows a co-organizer to send and remove and re-authenticates the author after reconnect", async () => {
    const { organizer, session } = await makeOrgSession();
    const coOrganizer = await makeProfile({ faker });
    const add = await serviceClient()
      .from("session_organizers")
      .insert({ session_id: session.id, user_id: coOrganizer.id });
    if (add.error) throw new Error(add.error.message);

    mockAuthAs(coOrganizer.id);
    const sent = await sendSessionNotice(session.id, "Co-organizer notice", 60);
    expect(sent.success).toBe(true);
    const removed = await removeSessionNotice(session.id, sent.notice!.id);
    expect(removed.success).toBe(true);

    // A disconnected client re-establishes PIN auth as the same organizer.
    clearMockAuth();
    mockAuthAs(coOrganizer.id);
    await queryCommitted(
      `update public.session_notices set created_at = now() - interval '11 seconds' where id = $1`,
      [sent.notice!.id]
    );
    const reconnected = await sendSessionNotice(session.id, "After reconnect", 15);
    expect(reconnected.success).toBe(true);
    expect(organizer.id).not.toBe(coOrganizer.id);
  });

  it("enforces the 10-second cooldown and the three-active-notice cap", async () => {
    const { organizer, session } = await makeOrgSession();
    mockAuthAs(organizer.id);

    expect((await sendSessionNotice(session.id, "First", 15)).success).toBe(true);
    const cooldown = await sendSessionNotice(session.id, "Too soon", 15);
    expect(cooldown.success).toBe(false);
    expect(cooldown.error).toMatch(/few seconds/i);

    const rollbackTime = async () => {
      await queryCommitted(
        `update public.session_notices set created_at = now() - interval '11 seconds' where session_id = $1`,
        [session.id]
      );
    };
    await rollbackTime();
    expect((await sendSessionNotice(session.id, "Second", 15)).success).toBe(true);
    await rollbackTime();
    expect((await sendSessionNotice(session.id, "Third", 15)).success).toBe(true);
    await rollbackTime();

    const capped = await sendSessionNotice(session.id, "Fourth", 15);
    expect(capped.success).toBe(false);
    expect(capped.error).toMatch(/three notices/i);
  });

  it("serializes parallel sends so limiter races cannot add multiple notices", async () => {
    const { organizer, session } = await makeOrgSession();
    mockAuthAs(organizer.id);

    const results = await Promise.all(
      [1, 2, 3, 4].map((i) => sendSessionNotice(session.id, `Parallel ${i}`, 15))
    );
    expect(results.filter((result) => result.success)).toHaveLength(1);

    const stored = await serviceClient()
      .from("session_notices")
      .select("id")
      .eq("session_id", session.id);
    expect(stored.error).toBeNull();
    expect(stored.data).toHaveLength(1);
  });

  it("removal is session-bound; expiry, removal and close each hide a notice", async () => {
    const { organizer, session } = await makeOrgSession();
    const second = await makeSession({ faker, organizer: organizer.id });
    mockAuthAs(organizer.id);

    const first = await sendSessionNotice(session.id, "Bound notice", 15);
    expect(first.success).toBe(true);
    const noticeId = first.notice!.id;

    const wrongSession = await removeSessionNotice(second.id, noticeId);
    expect(wrongSession.success).toBe(false);
    expect((await getActiveSessionNotices(session.id)).notices?.map((n) => n.id)).toContain(
      noticeId
    );

    expect((await removeSessionNotice(session.id, noticeId)).success).toBe(true);
    expect((await getActiveSessionNotices(session.id)).notices).toEqual([]);

    await queryCommitted(
      `update public.session_notices set created_at = now() - interval '11 seconds' where id = $1`,
      [noticeId]
    );
    const expiring = await sendSessionNotice(session.id, "Expiring soon", 15);
    expect(expiring.success).toBe(true);
    await serviceClient()
      .from("session_notices")
      .update({ expires_at: new Date(Date.now() - 1_000).toISOString() })
      .eq("id", expiring.notice!.id);
    expect((await getActiveSessionNotices(session.id)).notices).toEqual([]);

    await queryCommitted(
      `update public.session_notices set created_at = now() - interval '11 seconds' where id = $1`,
      [expiring.notice!.id]
    );
    const live = await sendSessionNotice(session.id, "Hidden by close", 720);
    expect(live.success).toBe(true);
    expect((await getActiveSessionNotices(session.id)).notices).toHaveLength(1);

    const closed = await closeSession(session.id);
    expect(closed.success).toBe(true);
    expect((await getActiveSessionNotices(session.id)).notices).toEqual([]);
    expect((await getTvData(session.id)).notices).toEqual([]);
    expect(await sendSessionNotice(session.id, "After close", 15)).toMatchObject({
      success: false,
    });
  });

  it("keeps a notice readable when its author profile is deleted (created_by SET NULL)", async () => {
    const { organizer, session } = await makeOrgSession();
    const author = await makeProfile({ faker });
    const added = await serviceClient()
      .from("session_organizers")
      .insert({ session_id: session.id, user_id: author.id });
    if (added.error) throw new Error(added.error.message);

    mockAuthAs(author.id);
    const sent = await sendSessionNotice(session.id, "Author will be deleted", 15);
    expect(sent.success).toBe(true);
    const noticeId = sent.notice!.id;

    const deleted = await serviceClient().from("profiles").delete().eq("id", author.id);
    expect(deleted.error).toBeNull();
    const stored = await serviceClient()
      .from("session_notices")
      .select("created_by")
      .eq("id", noticeId)
      .single();
    expect(stored.data?.created_by).toBeNull();

    mockAuthAs(organizer.id);
    expect((await getActiveSessionNotices(session.id)).notices?.map((n) => n.id)).toContain(
      noticeId
    );
    expect((await removeSessionNotice(session.id, noticeId)).success).toBe(true);
  });

  it("is RLS-enabled, service-role-only and outside the Realtime publication", async () => {
    const meta = await queryCommitted(
      `select c.relrowsecurity,
              to_regclass('public.session_notices') is not null as exists,
              has_table_privilege('anon','public.session_notices','SELECT') as anon,
              has_table_privilege('authenticated','public.session_notices','SELECT') as authenticated,
              has_table_privilege('service_role','public.session_notices','SELECT') as service_role
       from pg_class c where c.oid = 'public.session_notices'::regclass`
    );
    expect(meta.rows[0]).toMatchObject({
      exists: true,
      relrowsecurity: true,
      anon: false,
      authenticated: false,
      service_role: true,
    });

    const publication = await queryCommitted(
      `select count(*)::int as n from pg_publication_tables
       where schemaname = 'public' and tablename = 'session_notices'`
    );
    expect(publication.rows[0].n).toBe(0);

    const trigger = await queryCommitted(
      `select p.proname from pg_trigger t
       join pg_proc p on p.oid = t.tgfoid
       where t.tgname = 'trg_guard_session_notice_limits'
         and t.tgrelid = 'public.session_notices'::regclass`
    );
    expect(trigger.rows[0]?.proname).toBe("guard_session_notice_limits");
  });
});
