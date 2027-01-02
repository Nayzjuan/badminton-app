// ============================================================
// Queue readiness — real DB lifecycle, trigger reset and view RLS
// ============================================================
// "I'm ready" lives on queue_entries.ready_at. The trigger clears it whenever
// a row leaves on_deck or is paused; the view exposes it without dropping
// security_invoker. The lifecycle test drives the real match RPCs rather than
// writing queue statuses by hand.
// ============================================================

import { describe, it, expect, afterEach } from "vitest";
import { Faker, en } from "@faker-js/faker";
import { makeProfile, makeSession, makeQueueEntry, makeCourt, makeMatchViaRpc } from "./factories";
import { serviceClient, truncateTracked } from "./helpers/truncate";
import { mockAuthAs, clearMockAuth } from "./helpers/mock-auth";
import { queryCommitted, withTx } from "./helpers/withTx";
import { setMyReady, togglePlayerPause, removePlayerFromQueue } from "@/app/actions/queue";
import { closeSession } from "@/app/actions/sessions";

const faker = new Faker({ locale: [en] });
faker.seed(56001);

afterEach(async () => {
  clearMockAuth();
  await truncateTracked();
});

async function queueRow(sessionId: string, playerId: string) {
  const { data, error } = await serviceClient()
    .from("queue_entries")
    .select("status, ready_at, is_paused")
    .eq("session_id", sessionId)
    .eq("player_id", playerId)
    .single();
  if (error || !data) throw new Error(error?.message ?? "queue row missing");
  return data;
}

async function queueRows(sessionId: string, playerIds: string[]) {
  const { data, error } = await serviceClient()
    .from("queue_entries")
    .select("player_id, status, ready_at")
    .eq("session_id", sessionId)
    .in("player_id", playerIds);
  if (error || !data) throw new Error(error?.message ?? "queue rows missing");
  return data;
}

async function seedOnDeckMatch() {
  const organizer = await makeProfile({ faker });
  const session = await makeSession({ faker, organizer: organizer.id });
  const players = await Promise.all(
    [1, 2, 3, 4].map((n) => makeProfile({ faker, displayName: `Ready Player ${n}` }))
  );
  for (const player of players) {
    await makeQueueEntry({
      sessionId: session.id,
      playerId: player.id,
      status: "waiting",
    });
  }
  const court = await makeCourt({ sessionId: session.id, name: "Court 1", status: "available" });
  const match = await makeMatchViaRpc({
    sessionId: session.id,
    teamA: [players[0].id, players[1].id],
    teamB: [players[2].id, players[3].id],
    isPublished: true,
  });
  return { organizer, session, players, court, match };
}

async function seedReadyPair() {
  const organizer = await makeProfile({ faker });
  const session = await makeSession({ faker, organizer: organizer.id });
  const first = await makeProfile({ faker, displayName: "Ready One" });
  const second = await makeProfile({ faker, displayName: "Ready Two" });
  for (const player of [first, second]) {
    await makeQueueEntry({
      sessionId: session.id,
      playerId: player.id,
      status: "on_deck",
    });
    mockAuthAs(player.id);
    expect(await setMyReady(session.id, true)).toMatchObject({ success: true });
  }
  return { organizer, session, first, second };
}

describe("queue readiness — real database", () => {
  it("F-07a-1: on deck → ready → playing → waiting → on deck again resets readiness", async () => {
    const { organizer, session, players, court, match } = await seedOnDeckMatch();
    const ids = players.map((player) => player.id);

    mockAuthAs(players[0].id);
    const ready = await setMyReady(session.id, true);
    expect(ready).toMatchObject({ success: true });
    expect(ready.readyAt).toBeTruthy();
    expect(await queueRow(session.id, players[0].id)).toMatchObject({
      status: "on_deck",
      ready_at: ready.readyAt,
    });

    const started = await serviceClient().rpc("start_match_on_court", {
      p_match_id: match.id,
      p_session_id: session.id,
      p_court_id: court.id,
      p_trigger: "call_next",
      p_actor_type: "organizer",
      p_actor_id: organizer.id,
      p_actor_name: "Organizer",
      p_trigger_match_id: null,
      p_trigger_actor_id: null,
      p_trigger_actor_name: null,
    });
    expect(started.error).toBeNull();
    expect(started.data?.success).toBe(true);

    const playing = await queueRows(session.id, ids);
    expect(playing).toHaveLength(4);
    for (const row of playing) {
      expect(row.status).toBe("playing");
      expect(row.ready_at).toBeNull();
    }

    const completed = await serviceClient().rpc("complete_match_with_score", {
      p_match_id: match.id,
      p_session_id: session.id,
      p_score_a: 21,
      p_score_b: 15,
      p_actor_type: "organizer",
      p_actor_id: organizer.id,
      p_actor_name: "Organizer",
      p_via: "organizer_end",
    });
    expect(completed.error).toBeNull();
    expect(completed.data?.success).toBe(true);

    const requeued = await serviceClient().rpc("requeue_finished_players", {
      p_session_id: session.id,
      p_player_ids: ids,
      p_drafted_ids: [],
    });
    expect(requeued.error).toBeNull();

    const waiting = await queueRows(session.id, ids);
    for (const row of waiting) {
      expect(row.status).toBe("waiting");
      expect(row.ready_at).toBeNull();
    }

    await makeMatchViaRpc({
      sessionId: session.id,
      teamA: [players[0].id, players[1].id],
      teamB: [players[2].id, players[3].id],
      isPublished: true,
    });
    const secondCall = await queueRows(session.id, ids);
    for (const row of secondCall) {
      expect(row.status).toBe("on_deck");
      expect(row.ready_at).toBeNull();
    }
  });

  it("F-07a-2: pausing one on-deck player clears only that player's readiness", async () => {
    const { organizer, session, first, second } = await seedReadyPair();
    expect((await queueRow(session.id, first.id)).ready_at).toBeTruthy();
    expect((await queueRow(session.id, second.id)).ready_at).toBeTruthy();

    mockAuthAs(organizer.id);
    const paused = await togglePlayerPause(session.id, first.id, true);
    expect(paused.success).toBe(true);

    expect(await queueRow(session.id, first.id)).toMatchObject({
      is_paused: true,
      ready_at: null,
    });
    const untouched = await queueRow(session.id, second.id);
    expect(untouched.status).toBe("on_deck");
    expect(untouched.ready_at).toBeTruthy();
  });

  it("F-07a-3: kicking one on-deck player clears their readiness and leaves another row ready", async () => {
    const { organizer, session, first, second } = await seedReadyPair();

    mockAuthAs(organizer.id);
    const kicked = await removePlayerFromQueue(session.id, first.id);
    expect(kicked.success).toBe(true);

    expect(await queueRow(session.id, first.id)).toMatchObject({
      status: "left",
      ready_at: null,
    });
    const untouched = await queueRow(session.id, second.id);
    expect(untouched.status).toBe("on_deck");
    expect(untouched.ready_at).toBeTruthy();
  });

  it("F-07a-4: closing the session moves ready players to left and clears ready_at", async () => {
    const { organizer, session, first, second } = await seedReadyPair();
    expect((await queueRow(session.id, first.id)).ready_at).toBeTruthy();

    mockAuthAs(organizer.id);
    const closed = await closeSession(session.id);
    expect(closed.success).toBe(true);

    for (const player of [first, second]) {
      expect(await queueRow(session.id, player.id)).toMatchObject({
        status: "left",
        ready_at: null,
      });
    }
  });

  it("F-07a-5: view carries ready_at, stays security_invoker and still enforces RLS", async () => {
    const { session, first } = await seedReadyPair();
    const source = await queueRow(session.id, first.id);
    expect(source.ready_at).toBeTruthy();

    const meta = await queryCommitted(
      `select has_table_privilege('anon','public.v_queue_full_with_wait_time','SELECT') as anon,
              (select array_to_string(reloptions, ',') from pg_class
                where relname = 'v_queue_full_with_wait_time') as opts,
              exists(select 1 from information_schema.columns
                where table_schema = 'public'
                  and table_name = 'v_queue_full_with_wait_time'
                  and column_name = 'ready_at') as has_ready,
              (select p.proname from pg_trigger t
                join pg_proc p on p.oid = t.tgfoid
                where t.tgname = 'trg_clear_queue_ready_at'
                  and t.tgrelid = 'public.queue_entries'::regclass) as trigger_fn`
    );
    expect(meta.rows[0]).toMatchObject({
      anon: true,
      has_ready: true,
      trigger_fn: "clear_queue_ready_at",
    });
    expect(meta.rows[0].opts).toContain("security_invoker=true");

    const { data, error } = await serviceClient()
      .from("v_queue_full_with_wait_time")
      .select("ready_at")
      .eq("session_id", session.id)
      .eq("player_id", first.id)
      .single();
    expect(error).toBeNull();
    expect(data?.ready_at).toBe(source.ready_at);

    const visibleToAnon = await withTx(async (db) => {
      await db.query(`set local role anon`);
      const res = await db.query(
        `select player_id from public.v_queue_full_with_wait_time where session_id = $1`,
        [session.id]
      );
      return res.rowCount ?? 0;
    });
    expect(visibleToAnon).toBe(0);
  });
});
