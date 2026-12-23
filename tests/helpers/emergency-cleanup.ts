#!/usr/bin/env tsx
// ============================================================
// Emergency Sandbox Cleanup — Full Audit Report
// ============================================================
// Wipes the E2E sandbox session and prints an exact log of
// every row deleted, so you can confirm nothing real was touched.
//
// Usage:
//   npx tsx tests/helpers/emergency-cleanup.ts
//
// Guards (same as teardown.ts):
//   - TEST_SESSION_ID must be set
//   - Session name must start with "🤖 E2E SANDBOX"
//   Will refuse to run against any other session.
// ============================================================

import "dotenv/config";
import * as dotenv from "dotenv";
import { resolve } from "path";
import { createClient } from "@supabase/supabase-js";
import type { Database } from "../../src/types/database";

dotenv.config({ path: resolve(process.cwd(), ".env.test") });
dotenv.config({ path: resolve(process.cwd(), ".env.local"), override: false });

const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
const key = process.env.SUPABASE_SERVICE_ROLE_KEY ?? "";
const sessionId = process.env.TEST_SESSION_ID ?? "";

function isMissingEngineEvents(error: { message: string; code?: string }): boolean {
  const code = error.code ?? "";
  if (code === "42P01" || code === "PGRST205") return true;
  return /engine_events/i.test(error.message) && /does not exist|schema cache/i.test(error.message);
}

if (!url || !key || !sessionId) {
  console.error(
    "❌  Missing NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, or TEST_SESSION_ID in .env.test"
  );
  process.exit(1);
}

const db = createClient<Database>(url, key, {
  auth: { autoRefreshToken: false, persistSession: false },
});

// ── ANSI helpers ──────────────────────────────────────────────
const bold = (s: string) => `\x1b[1m${s}\x1b[0m`;
const green = (s: string) => `\x1b[32m${s}\x1b[0m`;
const red = (s: string) => `\x1b[31m${s}\x1b[0m`;
const dim = (s: string) => `\x1b[2m${s}\x1b[0m`;
const amber = (s: string) => `\x1b[33m${s}\x1b[0m`;

async function run() {
  console.log(bold("\n🧹  Emergency Sandbox Cleanup\n"));
  const start = Date.now();

  // ── Safety guard ─────────────────────────────────────────────
  const { data: session } = await db
    .from("sessions")
    .select("id, name, is_active, is_auto_matchmaking_on")
    .eq("id", sessionId)
    .single();

  if (!session) {
    console.error(red(`❌  Session ${sessionId} not found.`));
    process.exit(1);
  }

  if (!session.name.startsWith("🤖 E2E SANDBOX")) {
    console.error(red(`❌  SAFETY GUARD: "${session.name}" is not a sandbox session. Refusing.`));
    process.exit(1);
  }

  console.log(`${bold("Session")}  ${dim(session.id)}`);
  console.log(`${bold("Name")}     ${session.name}`);
  console.log(
    `${bold("Active")}   ${session.is_active ? "yes" : "no"}   Auto: ${session.is_auto_matchmaking_on ? "ON" : "OFF"}`
  );
  console.log();

  // ── Pre-delete audit: gather everything to be deleted ────────

  // Courts
  const { data: courts } = await db
    .from("courts")
    .select("id, name, status")
    .eq("session_id", sessionId);

  // Matches with their players
  const { data: matches } = await db
    .from("matches")
    .select("id, status, created_method, is_published, team_a_score, team_b_score")
    .eq("session_id", sessionId);

  const matchIds = (matches ?? []).map((m) => m.id);

  // match_players with profile names
  const { data: matchPlayers } =
    matchIds.length > 0
      ? await db
          .from("match_players")
          .select("match_id, team, player_id, profiles(display_name)")
          .in("match_id", matchIds)
      : { data: [] };

  // Queue entries with player names
  const { data: queueEntries } = await db
    .from("queue_entries")
    .select("id, player_id, status, games_played, profiles(display_name)")
    .eq("session_id", sessionId);

  // Wrapped stats
  const { count: wrappedCount } = await db
    .from("session_wrapped_stats")
    .select("id", { count: "exact", head: true })
    .eq("session_id", sessionId);

  // Match events — counted by session_id, not through matchIds. match_events.match_id
  // is ON DELETE SET NULL, so rows orphaned by an earlier run have a null match_id and
  // would be invisible to a matches-based count. Without this the "already clean"
  // short-circuit below would return before deleting a session holding nothing but
  // orphaned audit rows — the exact state that let 171 of them pile up.
  const { count: matchEventCount } = await db
    .from("match_events")
    .select("id", { count: "exact", head: true })
    .eq("session_id", sessionId);

  // Queue status events — same shape as match_events and counted for the same
  // reason. `queue_status_events` has NO foreign key to queue_entries at all
  // (session_id / player_id are plain uuid columns), so deleting the queue rows
  // cannot cascade it, and its trigger fires on EVERY status transition the
  // harness makes. Left out of this count, a session holding nothing but audit
  // rows would hit the "already clean" short-circuit below and never be
  // cleaned. The 171 match_events rows were NOT this script's doing — they
  // piled up because the automatic teardown never deleted them (teardown.ts
  // step 4), and this script could not have reclaimed them either, because
  // until now it neither counted nor deleted them. Same leak, one layer out.
  const { count: queueStatusCount } = await db
    .from("queue_status_events")
    .select("id", { count: "exact", head: true })
    .eq("session_id", sessionId);

  const engineEventsRes = await db
    .from("engine_events")
    .select("id", { count: "exact", head: true })
    .eq("session_id", sessionId);
  const engineEventsMissing =
    !!engineEventsRes.error && isMissingEngineEvents(engineEventsRes.error);
  if (engineEventsRes.error && !engineEventsMissing) {
    throw new Error(`[emergency-cleanup] engine_events: ${engineEventsRes.error.message}`);
  }
  const engineEventCount = engineEventsMissing ? 0 : (engineEventsRes.count ?? 0);

  // Bot profiles — fetched here rather than at the delete step so the preview
  // and the "already clean" check below can see them. Excludes E2E_OrganizerBot,
  // the permanent account reused by every spec: deleting it invalidates the
  // saved storage state and breaks every sign-in until `npm run test:setup`
  // re-creates it. Mirrors the guard in teardown.ts step 8.
  const { data: botProfiles } = await db
    .from("profiles")
    .select("id, display_name")
    .like("display_name", "E2E_%")
    .neq("display_name", "E2E_OrganizerBot");

  // ── Print what will be deleted ────────────────────────────────

  // Courts
  if ((courts ?? []).length === 0) {
    console.log(dim("Courts:         none"));
  } else {
    console.log(bold(`Courts (${courts!.length}):`));
    for (const c of courts!) {
      console.log(`  ${amber("▸")} ${c.name}  ${dim(`[${c.status}]  ${c.id}`)}`);
    }
  }
  console.log();

  // Matches
  if ((matches ?? []).length === 0) {
    console.log(dim("Matches:        none"));
  } else {
    console.log(bold(`Matches (${matches!.length}):`));
    const playersByMatch = new Map<string, { team: string; name: string }[]>();
    for (const mp of matchPlayers ?? []) {
      const name =
        (mp.profiles as unknown as { display_name: string } | null)?.display_name ?? mp.player_id;
      const arr = playersByMatch.get(mp.match_id) ?? [];
      arr.push({ team: mp.team, name });
      playersByMatch.set(mp.match_id, arr);
    }
    for (const m of matches!) {
      const statusLabel = m.status === "in_progress" ? red(m.status) : dim(m.status);
      const publishLabel = m.is_published ? "" : dim(" [draft]");
      const scoreLabel = m.team_a_score != null ? dim(` ${m.team_a_score}–${m.team_b_score}`) : "";
      console.log(`  ${amber("▸")} ${statusLabel}${publishLabel}${scoreLabel}  ${dim(m.id)}`);
      const players = playersByMatch.get(m.id) ?? [];
      const teamA = players
        .filter((p) => p.team === "a")
        .map((p) => p.name)
        .join(", ");
      const teamB = players
        .filter((p) => p.team === "b")
        .map((p) => p.name)
        .join(", ");
      if (teamA || teamB) {
        console.log(`     Team A: ${teamA || dim("—")}   Team B: ${teamB || dim("—")}`);
      }
    }
  }
  console.log();

  // Queue entries
  if ((queueEntries ?? []).length === 0) {
    console.log(dim("Queue entries:  none"));
  } else {
    console.log(bold(`Queue entries (${queueEntries!.length}):`));
    const byStatus = new Map<string, string[]>();
    for (const q of queueEntries!) {
      const name =
        (q.profiles as unknown as { display_name: string } | null)?.display_name ?? q.player_id;
      const label = `${name} (${q.games_played}gp)`;
      const arr = byStatus.get(q.status) ?? [];
      arr.push(label);
      byStatus.set(q.status, arr);
    }
    for (const [status, names] of byStatus) {
      console.log(`  ${amber("▸")} ${status}: ${names.join(", ")}`);
    }
  }
  console.log();

  if ((wrappedCount ?? 0) > 0) {
    console.log(bold(`Wrapped stats:  ${wrappedCount}`));
    console.log();
  }

  if ((matchEventCount ?? 0) > 0) {
    console.log(bold(`Match events:   ${matchEventCount}`));
    console.log();
  }

  if ((queueStatusCount ?? 0) > 0) {
    console.log(bold(`Queue status:   ${queueStatusCount}`));
    console.log();
  }

  if (engineEventCount > 0) {
    console.log(bold(`Engine events:  ${engineEventCount}`));
    console.log();
  }

  if ((botProfiles ?? []).length > 0) {
    console.log(bold(`Bot profiles (${botProfiles!.length}):`));
    console.log(`  ${amber("▸")} ${botProfiles!.map((p) => p.display_name).join(", ")}`);
    console.log();
  }

  // ── Confirmation (unless --yes flag) ─────────────────────────
  const autoConfirm = process.argv.includes("--yes");
  if (!autoConfirm) {
    const totalRows =
      (courts?.length ?? 0) +
      (matches?.length ?? 0) +
      (matchPlayers?.length ?? 0) +
      (queueEntries?.length ?? 0) +
      (wrappedCount ?? 0) +
      (matchEventCount ?? 0) +
      (queueStatusCount ?? 0) +
      engineEventCount +
      (botProfiles?.length ?? 0);

    if (totalRows === 0) {
      console.log(green("✓  Session already clean — nothing to delete.\n"));
      return;
    }

    // setRawMode throws on a non-TTY stdin (CI, pipes). Require --yes there.
    if (!process.stdin.isTTY) {
      console.log(
        amber(`\nNon-interactive stdin — re-run with --yes to confirm deleting ${totalRows} rows.`)
      );
      return;
    }

    process.stdout.write(amber(`Delete ${totalRows} rows from "${session.name}"? [y/N] `));
    const answer = await new Promise<string>((resolve) => {
      process.stdin.setRawMode(true);
      process.stdin.resume();
      process.stdin.once("data", (buf) => {
        process.stdin.setRawMode(false);
        process.stdin.pause();
        resolve(buf.toString().toLowerCase().trim());
      });
    });
    console.log(answer);
    if (answer !== "y") {
      console.log(dim("Aborted.\n"));
      return;
    }
  }

  // ── Execute deletion ──────────────────────────────────────────
  console.log("\nDeleting…");

  // wrapped stats
  await db.from("session_wrapped_stats").delete().eq("session_id", sessionId);

  // match_events — deleted unconditionally, NOT inside the matchIds branch.
  // match_events.match_id is ON DELETE SET NULL, so a previous run that
  // deleted the matches left these rows behind with a null match_id; they are
  // still reachable by session_id and would survive forever otherwise.
  await db.from("match_events").delete().eq("session_id", sessionId);

  // queue_status_events — deleted unconditionally for the same reason as
  // match_events above: nothing cascades it, so it survives every other delete
  // here. Scoped by session_id; the trigger that writes it fires on UPDATE OF
  // status only, so this DELETE cannot regenerate rows.
  await db.from("queue_status_events").delete().eq("session_id", sessionId);

  // Always attempt the delete. A HEAD count on a missing table can look like
  // `error: null, count: null` (PGRST 404 with an empty body), so skipping
  // based on engineEventsMissing would then throw on the DELETE and abort
  // after already wiping other tables. Fail-open only for a missing relation.
  const { error: engineEventsDelErr } = await db
    .from("engine_events")
    .delete()
    .eq("session_id", sessionId);
  if (engineEventsDelErr && !isMissingEngineEvents(engineEventsDelErr)) {
    throw new Error(
      `[emergency-cleanup] Failed to delete engine_events: ${engineEventsDelErr.message}`
    );
  }

  // match_players → matches
  if (matchIds.length > 0) {
    await db.from("match_players").delete().in("match_id", matchIds);
    await db.from("matches").delete().eq("session_id", sessionId);
  }

  // queue_entries
  await db.from("queue_entries").delete().eq("session_id", sessionId);

  // courts
  await db.from("courts").delete().eq("session_id", sessionId);

  // bot users (E2E_ prefix) — the list was gathered in the audit phase above,
  // behind the same E2E_OrganizerBot exclusion.
  let botUsersDeleted = 0;
  for (const p of botProfiles ?? []) {
    const { error } = await db.auth.admin.deleteUser(p.id);
    if (error) {
      console.warn(dim(`  ⚠  Could not delete bot user ${p.display_name}: ${error.message}`));
    } else {
      botUsersDeleted++;
    }
  }

  // reset session row
  await db
    .from("sessions")
    .update({ is_active: true, is_auto_matchmaking_on: false, ended_at: null })
    .eq("id", sessionId);

  // ── Final report ─────────────────────────────────────────────
  const elapsed = ((Date.now() - start) / 1000).toFixed(1);
  console.log();
  console.log(green(bold(`✅  Cleanup complete in ${elapsed}s`)));
  console.log();
  console.log(`  ${bold("Courts deleted:")}         ${courts?.length ?? 0}`);
  console.log(`  ${bold("Matches deleted:")}         ${matches?.length ?? 0}`);
  console.log(`  ${bold("Match players deleted:")}   ${matchPlayers?.length ?? 0}`);
  console.log(`  ${bold("Queue entries deleted:")}   ${queueEntries?.length ?? 0}`);
  console.log(`  ${bold("Bot users deleted:")}       ${botUsersDeleted}`);
  console.log(`  ${bold("Wrapped stats deleted:")}   ${wrappedCount ?? 0}`);
  console.log(`  ${bold("Match events deleted:")}    ${matchEventCount ?? 0}`);
  console.log(`  ${bold("Queue status deleted:")}    ${queueStatusCount ?? 0}`);
  console.log();
  console.log(dim(`  Session row preserved: ${sessionId}`));
  console.log(dim("  is_active=true  is_auto_matchmaking_on=false  ended_at=null"));
  console.log();
}

void run().catch((err) => {
  console.error(red("❌  Cleanup failed:"), err);
  process.exit(1);
});
