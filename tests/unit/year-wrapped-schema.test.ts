import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const MIGRATIONS = path.join(process.cwd(), "supabase", "migrations");
const tablesSql = fs.readFileSync(
  path.join(MIGRATIONS, "20261231000000_year_wrapped_tables.sql"),
  "utf8"
);
const rpcsSql = fs.readFileSync(
  path.join(MIGRATIONS, "20261231000001_year_wrapped_rpcs.sql"),
  "utf8"
);
const refreshSql = fs.readFileSync(
  path.join(MIGRATIONS, "20261231000002_year_wrapped_identity_refresh.sql"),
  "utf8"
);
const launchSql = fs.readFileSync(
  path.join(MIGRATIONS, "20261231000004_year_wrapped_service_launch.sql"),
  "utf8"
);
const allSql = `${tablesSql}\n${rpcsSql}\n${refreshSql}\n${launchSql}`;

describe("Year Wrapped SQL contract", () => {
  it("creates every required table and function", () => {
    const required = [
      "year_wrapped_publications",
      "year_wrapped_stats",
      "year_wrapped_views",
      "_move_year_wrapped_identity",
      "sync_year_wrapped_identity",
      "_year_wrapped_compute",
      "compute_year_wrapped",
      "ensure_year_wrapped",
      "claim_year_wrapped_launch",
      "get_year_wrapped_gate",
      "get_year_wrapped_replays",
      "_refresh_year_wrapped_identity",
      "defer_year_wrapped_identity_refresh",
    ];
    for (const name of required) {
      expect(allSql).toContain(name);
    }
  });

  it("recomputes touched snapshots after an identity migration at commit", () => {
    expect(refreshSql).toContain(
      "CREATE OR REPLACE FUNCTION public._refresh_year_wrapped_identity("
    );
    expect(refreshSql).toContain(
      "CREATE OR REPLACE FUNCTION public.defer_year_wrapped_identity_refresh()"
    );
    expect(refreshSql).toContain(
      "CREATE CONSTRAINT TRIGGER trg_year_wrapped_profile_insert_refresh"
    );
    expect(refreshSql).toContain(
      "CREATE CONSTRAINT TRIGGER trg_year_wrapped_profile_delete_refresh"
    );
    expect(refreshSql).toContain("DEFERRABLE INITIALLY DEFERRED");
    expect(refreshSql).toContain(
      "PERFORM public._year_wrapped_compute(v_pair.club_id, v_pair.year, true)"
    );
    expect(refreshSql).toContain("WHERE s.player_id IN (p_old, p_new)");
    expect(refreshSql).toContain("WHERE im.old_id = OLD.id");
  });

  it("puts RLS on every new table and exposes no direct client grants", () => {
    expect(tablesSql).toContain(
      "ALTER TABLE public.year_wrapped_publications ENABLE ROW LEVEL SECURITY"
    );
    expect(tablesSql).toContain(
      "ALTER TABLE public.year_wrapped_stats        ENABLE ROW LEVEL SECURITY"
    );
    expect(tablesSql).toContain(
      "ALTER TABLE public.year_wrapped_views        ENABLE ROW LEVEL SECURITY"
    );
    expect(tablesSql).toContain(
      "REVOKE ALL ON TABLE public.year_wrapped_publications FROM PUBLIC, anon, authenticated"
    );
    expect(tablesSql).toContain(
      "REVOKE ALL ON TABLE public.year_wrapped_stats        FROM PUBLIC, anon, authenticated"
    );
    expect(tablesSql).toContain(
      "REVOKE ALL ON TABLE public.year_wrapped_views        FROM PUBLIC, anon, authenticated"
    );
    expect(tablesSql).toContain(
      "GRANT ALL ON TABLE public.year_wrapped_stats        TO service_role"
    );
  });

  it("stores the snapshot shape and generated point difference", () => {
    expect(tablesSql).toContain("PRIMARY KEY (player_id, club_id, year)");
    expect(tablesSql).toContain(
      "point_diff          integer     GENERATED ALWAYS AS (points_for - points_against) STORED"
    );
    expect(tablesSql).toContain("monthly             jsonb       NOT NULL DEFAULT '[]'::jsonb");
    expect(tablesSql).toContain("top_partners        jsonb       NOT NULL DEFAULT '[]'::jsonb");
    expect(tablesSql).toContain("earned_honors       text[]      NOT NULL DEFAULT '{}'::text[]");
    expect(tablesSql).toContain("club_active_months");
    expect(tablesSql).toContain("club_players");
    expect(tablesSql).toContain("club_matches");
  });

  it("keeps identity migrations in sync through profile triggers", () => {
    expect(tablesSql).toContain("CREATE OR REPLACE FUNCTION public._move_year_wrapped_identity(");
    expect(tablesSql).toContain("CREATE OR REPLACE FUNCTION public.sync_year_wrapped_identity()");
    expect(tablesSql).toContain("CREATE TRIGGER trg_year_wrapped_profile_insert");
    expect(tablesSql).toContain("AFTER INSERT ON public.profiles");
    expect(tablesSql).toContain("CREATE TRIGGER trg_year_wrapped_profile_delete");
    expect(tablesSql).toContain("BEFORE DELETE ON public.profiles");
    expect(tablesSql).toContain("LEAST(n.launched_at, o.launched_at)");
    expect(tablesSql).toContain("WHERE im.new_id = NEW.id");
  });

  it("pins the completed, non-null score, hidden-session, and Manila year predicates", () => {
    expect(rpcsSql).toContain("s.is_hidden = false");
    expect(rpcsSql).toContain("m.status = 'completed'");
    expect(rpcsSql).toContain("m.team_a_score IS NOT NULL");
    expect(rpcsSql).toContain("m.team_b_score IS NOT NULL");
    expect(rpcsSql).toContain("make_timestamptz(p_year, 1, 1, 0, 0, 0, 'Asia/Manila')");
    expect(rpcsSql).toContain("make_timestamptz(p_year + 1, 1, 1, 0, 0, 0, 'Asia/Manila')");
    expect(rpcsSql).toContain("pg_advisory_xact_lock");
  });

  it("never overwrites an existing snapshot on a client ensure, but allows service refresh", () => {
    expect(rpcsSql).toContain("PERFORM public._year_wrapped_compute(p_club_id, p_year, false)");
    expect(rpcsSql).toContain("SELECT public._year_wrapped_compute(p_club_id, p_year, true)");
    expect(rpcsSql).toContain("WHERE p_overwrite");
    expect(rpcsSql).toContain("ON CONFLICT (player_id, club_id, year) DO UPDATE SET");
    expect(rpcsSql).toContain("IF NOT EXISTS (");
  });

  it("ensures stats before claiming and refuses claim without a snapshot", () => {
    expect(rpcsSql).toContain("Year Wrapped snapshot is not ready");
    expect(rpcsSql).toContain("INSERT INTO public.year_wrapped_views (player_id, club_id, year)");
    expect(rpcsSql).toContain("ON CONFLICT DO NOTHING");
    expect(rpcsSql).toContain("GET DIAGNOSTICS v_rows = ROW_COUNT");
    expect(rpcsSql).toContain("RETURN v_rows > 0");
  });

  it("moves launch writes to service-role RPCs with an explicit player id", () => {
    expect(launchSql).toContain(
      "DROP FUNCTION IF EXISTS public.ensure_year_wrapped(uuid, integer)"
    );
    expect(launchSql).toContain(
      "DROP FUNCTION IF EXISTS public.claim_year_wrapped_launch(uuid, integer)"
    );
    expect(launchSql).toContain("CREATE OR REPLACE FUNCTION public.ensure_year_wrapped(");
    expect(launchSql).toContain("CREATE OR REPLACE FUNCTION public.claim_year_wrapped_launch(");
    expect(launchSql).toContain("p_player_id uuid");
    expect(launchSql).toContain(
      "GRANT EXECUTE ON FUNCTION public.ensure_year_wrapped(uuid, integer, uuid) TO service_role"
    );
    expect(launchSql).toContain(
      "GRANT EXECUTE ON FUNCTION public.claim_year_wrapped_launch(uuid, integer, uuid) TO service_role"
    );
    expect(launchSql).toContain(
      "REVOKE ALL ON FUNCTION public.ensure_year_wrapped(uuid, integer, uuid)\n  FROM PUBLIC, anon, authenticated"
    );
    expect(launchSql).toContain(
      "REVOKE ALL ON FUNCTION public.claim_year_wrapped_launch(uuid, integer, uuid)\n  FROM PUBLIC, anon, authenticated"
    );
    expect(launchSql).not.toContain("TO authenticated");
  });

  it("keeps read RPCs authenticated and leaves service-only compute alone", () => {
    expect(rpcsSql).toContain(
      "GRANT EXECUTE ON FUNCTION public.compute_year_wrapped(uuid, integer) TO service_role"
    );
    expect(rpcsSql).toContain(
      "GRANT EXECUTE ON FUNCTION public.get_year_wrapped_gate(uuid) TO authenticated"
    );
    expect(rpcsSql).toContain(
      "GRANT EXECUTE ON FUNCTION public.get_year_wrapped_replays() TO authenticated"
    );
  });

  it("defines the required honor families and thresholds", () => {
    expect(rpcsSql).toContain("'volume'::text");
    expect(rpcsSql).toContain("'night_of_year'::text");
    expect(rpcsSql).toContain("'longest_night'::text");
    expect(rpcsSql).toContain("'best_month'::text");
    expect(rpcsSql).toContain("'closest_win'::text");
    expect(rpcsSql).toContain("'biggest_blowout'::text");
    expect(rpcsSql).toContain("WHEN t.games_played >= 300 THEN 'iron_court'");
    expect(rpcsSql).toContain("WHERE ss.games >= 3");
    expect(rpcsSql).toContain("WHERE (e.elem ->> 'games')::int >= 10");
  });
});
