// ============================================================
// Suite EE-DB — engine_events grants, RLS, and the app writer
// ============================================================
// Mirrors QSA-7 / QSA-10 for a table the APP writes (INSERT granted
// to service_role). A deferral has no match row, so the trail must
// exist independently of `matches`.
//
//   EE-DB-1  service_role SELECT + INSERT + DELETE; UPDATE/TRUNCATE withheld
//   EE-DB-2  anon and authenticated hold nothing
//   EE-DB-3  recordEngineEvent inserts a row the service client can read
//   EE-DB-4  CHECK rejects an unknown kind
//   EE-DB-5  RLS-with-no-policies still returns 0 after granting SELECT
//            to authenticated inside a rolled-back transaction
//
// Isolation: Layer B — truncateTracked() in afterEach.
// ============================================================

import { afterEach, describe, expect, it } from "vitest";
import { Faker, en } from "@faker-js/faker";
import { makeProfile, makeSession } from "./factories";
import { serviceClient, truncateTracked } from "./helpers/truncate";
import { withTx, queryCommitted } from "./helpers/withTx";
import { recordEngineEvent } from "@/lib/engine-events";

const faker = new Faker({ locale: [en] });
faker.seed(1223);

afterEach(async () => {
  await truncateTracked();
});

describe("Suite EE-DB — engine_events trail", () => {
  it("EE-DB-1: service_role can read, write and prune, but not update or truncate", async () => {
    const privs = await queryCommitted(
      `select has_table_privilege('service_role','public.engine_events','SELECT')   as sel,
              has_table_privilege('service_role','public.engine_events','DELETE')   as del,
              has_table_privilege('service_role','public.engine_events','INSERT')   as ins,
              has_table_privilege('service_role','public.engine_events','UPDATE')   as upd,
              has_table_privilege('service_role','public.engine_events','TRUNCATE') as trunc`
    );
    expect(privs.rows[0]).toEqual({
      sel: true,
      del: true,
      ins: true,
      upd: false,
      trunc: false,
    });
  });

  it("EE-DB-2: neither anon nor authenticated hold any privilege", async () => {
    const others = await queryCommitted(
      `select r.rolname as grantee,
              string_agg(p.priv, ',' order by p.priv) as held
         from unnest(array['anon','authenticated']) as r(rolname)
         cross join unnest(array['SELECT','INSERT','UPDATE','DELETE',
                                 'TRUNCATE','REFERENCES','TRIGGER',
                                 'MAINTAIN']) as p(priv)
        where has_table_privilege(r.rolname, 'public.engine_events', p.priv)
        group by r.rolname`
    );
    expect(others.rows).toEqual([]);
  });

  it("EE-DB-3: recordEngineEvent writes a row the service client can read", async () => {
    const organizer = await makeProfile({ faker });
    const session = await makeSession({ faker, organizer: organizer.id });
    await recordEngineEvent({
      sessionId: session.id,
      kind: "rematch_deferred",
      payload: { inProgressCount: 1, playerIds: ["a", "b", "c", "d"] },
    });
    const { data, error } = await serviceClient()
      .from("engine_events")
      .select("kind, match_id, payload")
      .eq("session_id", session.id);
    expect(error).toBeNull();
    expect(data).toEqual([
      {
        kind: "rematch_deferred",
        match_id: null,
        payload: { inProgressCount: 1, playerIds: ["a", "b", "c", "d"] },
      },
    ]);
  });

  it("EE-DB-4: CHECK rejects an unknown kind", async () => {
    const organizer = await makeProfile({ faker });
    const session = await makeSession({ faker, organizer: organizer.id });
    const forged = await serviceClient()
      .from("engine_events")
      .insert({
        session_id: session.id,
        kind: "not_a_kind" as never,
      });
    expect(forged.error).not.toBeNull();
    expect(forged.error?.message ?? "").toMatch(/engine_events_kind_check|check constraint/i);
  });

  it("EE-DB-5: RLS-with-no-policies hides the trail from authenticated even after a SELECT grant", async () => {
    const organizer = await makeProfile({ faker });
    const session = await makeSession({ faker, organizer: organizer.id });
    await recordEngineEvent({
      sessionId: session.id,
      kind: "engine_run",
      payload: { rematchDefer: true },
    });

    const visible = await withTx(async (db) => {
      await db.query(`grant select on public.engine_events to authenticated`);
      await db.query(`set local role authenticated`);
      await db.query(`select set_config('request.jwt.claims', $1, true)`, [
        JSON.stringify({ sub: organizer.id, role: "authenticated" }),
      ]);
      const res = await db.query(`select id from public.engine_events`);
      return res.rowCount ?? 0;
    });
    expect(visible).toBe(0);
  });
});
