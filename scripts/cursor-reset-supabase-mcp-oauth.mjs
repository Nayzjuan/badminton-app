#!/usr/bin/env node
/**
 * Clear stale Supabase MCP OAuth registrations in Cursor.
 *
 * Fixes browser auth showing: {"message":"Unrecognized client_id"}
 * when Cursor reuses an expired dynamic client registration.
 *
 * Quit Cursor completely before running. Then reopen, reload MCP, and
 * click Authenticate on the Supabase server.
 *
 * Usage:
 *   node scripts/cursor-reset-supabase-mcp-oauth.mjs
 *   node scripts/cursor-reset-supabase-mcp-oauth.mjs --dry-run
 */

import { homedir } from "os";
import { join } from "path";
import { execFileSync } from "child_process";

const dryRun = process.argv.includes("--dry-run");
const dbPath = join(
  homedir(),
  "Library/Application Support/Cursor/User/globalStorage/state.vscdb"
);

function sql(query) {
  return execFileSync("sqlite3", [dbPath, query], { encoding: "utf8" }).trim();
}

const rawKeys = sql("SELECT key FROM ItemTable WHERE key LIKE 'mcpOAuth.global.%';")
  .split("\n")
  .filter(Boolean);

const all = rawKeys.filter((key) => {
  const blob = key.replace("mcpOAuth.global.", "");
  let id = blob;
  try {
    id = Buffer.from(blob, "base64").toString();
  } catch {
    /* keep raw */
  }
  const lower = id.toLowerCase();
  if (lower.includes("supabase")) return true;
  if (lower.includes("mcp.supabase.com")) return true;
  // base64 blobs sometimes omit readable text; match known Cursor identifiers
  if (blob.includes("c3VwYWJhc2U")) return true; // "supabase" in base64
  return false;
});

console.log(
  dryRun
    ? `[dry-run] Would delete ${all.length} Supabase MCP OAuth key(s)`
    : `Deleting ${all.length} Supabase MCP OAuth key(s)…`
);

for (const key of all) {
  const label = Buffer.from(key.replace("mcpOAuth.global.", ""), "base64").toString();
  console.log(`  - ${label}`);
  if (!dryRun) {
    const escaped = key.replace(/'/g, "''");
    sql(`DELETE FROM ItemTable WHERE key = '${escaped}';`);
  }
}

if (!dryRun) {
  console.log("Done. Reopen Cursor → Settings → Tools & MCP → Authenticate Supabase.");
}