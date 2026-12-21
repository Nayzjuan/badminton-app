/**
 * Returns true when a Supabase RPC error carries PGRST202, which
 * indicates the function does not exist in the database yet.
 * Used by every action that wraps a new atomic RPC with a graceful
 * fallback for environments where the migration hasn't been applied.
 */
export function isRpcNotFound(error: { code?: string } | null): boolean {
  return error?.code === "PGRST202";
}

/**
 * Returns true when a Supabase/PostgREST error means the relation is not in
 * the database (yet): SQLSTATE 42P01, or the PostgREST schema-cache miss
 * PGRST205 ("Could not find the table ... in the schema cache").
 *
 * Both are real: a direct Postgres error carries 42P01 while PostgREST serves
 * an absent table from a stale schema cache as PGRST205. The message fallback
 * mirrors isMissingNoticeTable in session-notice-write.ts.
 */
export function isMissingTableError(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  if (error.code === "42P01" || error.code === "PGRST205") return true;
  const msg = (error.message ?? "").toLowerCase();
  return (
    msg.includes("schema cache") ||
    ((msg.includes("relation") || msg.includes("table")) && msg.includes("does not exist"))
  );
}
