# Supabase MCP in this repo

**This app’s project ref:** `usxftpexoimletqmrggb` (not `dlkqqanjvwhiqfftzzwa` tournaments, not `dkkrdfwfjurlsfoplkzc` queue).

## Config

Project MCP lives in [`.cursor/mcp.json`](mcp.json):

- `supabase-badminton-app` — hosted MCP scoped to `usxftpexoimletqmrggb`
- `vercel` — Vercel MCP for this monorepo deploy

Global `~/.cursor/mcp.json` should **not** pin a `project_ref` (that caused stale OAuth for the wrong project).

## If auth shows `{"message":"Unrecognized client_id"}`

Cursor is reusing an old OAuth client id that Supabase no longer recognizes.

1. **Quit Cursor completely** (all windows).
2. Run: `node scripts/cursor-reset-supabase-mcp-oauth.mjs`
3. Reopen Cursor → **Settings → Tools & MCP**.
4. Find **supabase-badminton-app** (or **supabase**) → **Authenticate** / **Connect**.
5. Complete login in the browser (you should see Supabase’s UI, not raw JSON).

## PAT fallback (no browser OAuth)

If OAuth still fails, use a scoped [personal access token](https://supabase.com/dashboard/account/tokens) and add to the server entry in `.cursor/mcp.json`:

```json
"headers": {
  "Authorization": "Bearer ${env:SUPABASE_ACCESS_TOKEN}"
}
```

Export `SUPABASE_ACCESS_TOKEN` in the environment **before** launching Cursor (`.env.local` is not read for MCP headers).

## Schema capture without MCP

Digital Twin schema snapshots use Postgres introspection:

```bash
cd digital-twin && npm run capture-schema   # needs DATABASE_URL
npm run extract
```