# MCP Worker

Remote MCP server for openQomu, deployed on Cloudflare Workers. Every deployment hosts its own; there is no public openQomu MCP. Full guide: [`../docs/mcp.md`](../docs/mcp.md).

- Endpoint: `POST /mcp`.
- Public skill: `GET /skill/SKILL.md` (no authentication).
- Transport: Streamable HTTP.
- Authentication: `Authorization: Bearer openqomu_mcp_...`.
- Data: Firestore REST with a service account.
- Files: `upload_task_attachment` uses the same backend as the app (`FILE_STORAGE`: `firestore`, `storage`, `s3` or `supabase`).

The token is created in the app under **Settings → AI**. The Worker looks it up by its SHA-256 hash; only the owner can read the token document.

## Development

```bash
npm ci
cp .dev.vars.example .dev.vars
npm run dev
```

Local endpoint: `http://127.0.0.1:8788/mcp`.

## Tests and deployment

```bash
npm run typecheck
npm test
npm run deploy
```

Set `FIREBASE_PROJECT_ID`, `MCP_SERVER_URL` (your deployed URL with `/mcp`) and `MCP_ALLOWED_HOSTS` in `wrangler.jsonc`. For `upload_task_attachment`, set `FILE_STORAGE` and its backend credentials; when empty, the backend is inferred from the configured credentials (see [`../docs/mcp.md`](../docs/mcp.md#file-uploads)).

## Secrets

```bash
npx wrangler secret put FIREBASE_SERVICE_ACCOUNT
```

The service account needs `roles/datastore.user`, plus `roles/storage.objectAdmin` only when `FILE_STORAGE=storage`. Set `FIREBASE_PROJECT_ID` in `wrangler.jsonc`; it does not need to be a secret. Configure the app with `VITE_MCP_URL=https://<your-worker-host>/mcp`; when that variable is empty the AI section is hidden.

## Scopes

- `openqomu:read`: list workspaces, boards, tasks, members, comments, pages, channels and messages.
- `openqomu:write`: create, update, move and delete tasks, boards, comments, pages, channels and messages; upload attachments.

The canonical skill lives in `../skills/openqomu/SKILL.md`. After editing it run `npm run skill:sync` at the repository root; `npm run skill:check` fails when the copy in `src/skill-content.ts` is stale.
