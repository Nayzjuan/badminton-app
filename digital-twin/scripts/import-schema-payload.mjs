#!/usr/bin/env node
/** Merge MCP/SQL json_build_object payload into live-schema-snapshot.json */
import { readFileSync, writeFileSync } from "fs";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const out = resolve(__dirname, "../src/data/live-schema-snapshot.json");
const input = process.argv[2];
if (!input) {
  console.error("Usage: node import-schema-payload.mjs <path-to-sql-result.json>");
  process.exit(1);
}

let raw = JSON.parse(readFileSync(input, "utf8"));
if (raw && typeof raw.result === "string") {
  const text = raw.result;
  const start = text.indexOf("[{");
  const end = text.lastIndexOf("}]");
  if (start >= 0 && end > start) {
    try {
      raw = JSON.parse(text.slice(start, end + 2));
    } catch (err) {
      console.error("[import-schema-payload] Could not parse MCP JSON payload:", err instanceof Error ? err.message : err);
      process.exit(1);
    }
  }
}
const row = Array.isArray(raw) ? raw[0] : raw;
const payload = row.payload ?? row;
if (!payload?.tables) {
  console.error("No payload.tables in input");
  process.exit(1);
}

const doc = {
  _note:
    "Point-in-time snapshot of the live Supabase public schema. Generated via Supabase MCP execute_sql (json_build_object) or capture-schema-snapshot.ts against DATABASE_URL.",
  capturedAt: payload.capturedAt,
  tables: payload.tables,
  views: payload.views ?? [],
  functions: payload.functions ?? [],
  policies: (payload.policies ?? []).map((p) => ({
    table: p.table,
    name: p.name,
    cmd: p.cmd,
    roles: p.roles,
    using: p.using ?? p.qual ?? null,
    withCheck: p.withCheck ?? p.with_check ?? null,
  })),
};

writeFileSync(out, JSON.stringify(doc, null, 2) + "\n");
console.log(`[import-schema-payload] ✓ ${doc.capturedAt} → ${out}`);