# MCP server

[Español](mcp.es.md) · English

openQomu does not host a public MCP server. Every instance deploys its own on Cloudflare Workers. A token from one instance does not work on another.

This guide covers the full deployment: service account, Worker, app connection, tokens, skill installation and verification. The Worker is optional: without it the app still works, but **Settings → AI** is hidden.

## Requirements

- A Cloudflare account with Workers.
- A Firebase project with Firestore and the openQomu app already deployed.
- A Google Cloud service account with `roles/datastore.user` (plus `roles/storage.objectAdmin` only if you use the Firebase Storage file backend).
- Node.js and npm.
- An HTTPS host for the Worker: a custom domain or `<worker>.<account>.workers.dev`.

## 1. Service account

1. Open Google Cloud Console in the Firebase project.
2. Go to **IAM & Admin → Service accounts**.
3. Create a service account, for example `openqomu-mcp`.
4. Grant only the **Datastore User** role (`roles/datastore.user`). Add **Storage Object Admin** (`roles/storage.objectAdmin`) only if `upload_task_attachment` uses the `storage` backend. Do not use owner or Firebase Admin.
5. Create a JSON key and store it outside the repository.

The Worker uses Firestore REST with that account. The account bypasses Firestore rules, so the Worker checks workspace membership and token scopes itself.

## 2. Configure the Worker

Edit `mcp-worker/wrangler.jsonc`:

```jsonc
{
  "vars": {
    "FIREBASE_PROJECT_ID": "your-project",
    "MCP_SERVER_URL": "https://mcp.example.com/mcp",
    "MCP_ALLOWED_HOSTS": "mcp.example.com"
  }
}
```

- `FIREBASE_PROJECT_ID`: Firebase project ID, not the display name.
- `MCP_SERVER_URL`: exact public endpoint URL, including `/mcp`.
- `MCP_ALLOWED_HOSTS`: allowed hosts separated by commas, without a scheme. With `workers.dev`, it looks like `openqomu-mcp.your-account.workers.dev`.

For a custom domain, configure it in Cloudflare Workers first and use that host in both variables. Keep every valid host in `MCP_ALLOWED_HOSTS`.

### File uploads

`upload_task_attachment` stores binaries using the same backend as the app. Set `FILE_STORAGE` to `firestore`, `storage`, `s3` or `supabase`; when empty it is inferred from the configured credentials. Add the credentials for that backend to the MCP Worker:

- `firestore`: no extra configuration; maximum 700 KB per file.
- `storage`: set `FIREBASE_STORAGE_BUCKET` and give the service account `roles/storage.objectAdmin`.
- `s3`: set `S3_ENDPOINT`, `S3_REGION` and `S3_BUCKET` in `wrangler.jsonc`, and the `S3_ACCESS_KEY_ID` and `S3_SECRET_ACCESS_KEY` secrets.
- `supabase`: set the `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` secrets.

Without `FILE_STORAGE`, the order is `supabase`, then `storage`, then `s3`, then `firestore`. The tool accepts base64 content up to 25 MB and appends the file ID to the task's `attachmentIds`.

## 3. Deploy the Worker

```bash
cd mcp-worker
npm ci
npx wrangler login
npx wrangler secret put FIREBASE_SERVICE_ACCOUNT
npm run deploy
```

Paste the full service account JSON when `wrangler` asks for it. `FIREBASE_PROJECT_ID` lives in `wrangler.jsonc`; it does not need to be repeated as a secret.

The Worker exposes:

- `POST /mcp`: MCP server with Streamable HTTP transport.
- `GET /skill/SKILL.md`: public skill, no authentication.
- Every other route returns `404`.

Authentication: `Authorization: Bearer openqomu_mcp_...`. There is no OAuth. Clients that require it will not work.

## 4. Connect the app

Add the URL to the build:

```dotenv
VITE_MCP_URL=https://mcp.example.com/mcp
```

In development it goes in `.env.local`; in production, in the hosting provider's environment variables or the Docker build arguments. It is a build-time variable: rebuild after changing it.

If `VITE_MCP_URL` is empty, the app hides **Settings → AI**.

## 5. Create a token

1. Sign in to openQomu as a user.
2. Open **Settings → AI**.
3. Create a token with a name and scopes:
   - `openqomu:read`: read workspaces, boards, tasks, members, comments, pages, channels and messages.
   - `openqomu:write`: create, update, move and delete tasks, boards, comments, pages, channels and messages; upload attachments; assign reviewers.
4. Copy the token and store it outside the repository.

Store it in `OPENQOMU_MCP_TOKEN` or in a file with `600` permissions:

```bash
mkdir -p ~/.config/openqomu
printf '%s' '<YOUR_TOKEN>' > ~/.config/openqomu/token
chmod 600 ~/.config/openqomu/token
```

The Worker looks the token up by its SHA-256 hash in `mcpTokens/{hash}`. Only the owner can read that document. Deleting the token in the app makes it stop working.

Do not reuse a token from another deployment: each one has its own project and its own tokens.

## 6. Install the skill

The skill teaches the agent how to use the tools, resolve names to IDs and respect authorization. It does not provide connectivity by itself.

The recommended path is **Settings → AI → Copy prompt**: the prompt detects the harness, installs the skill, configures MCP and verifies with `list_workspaces`.

The skill is also served at:

```text
https://mcp.example.com/skill/SKILL.md
```

OpenCode example:

```bash
mkdir -p .opencode/skills/openqomu
curl -fsSL https://mcp.example.com/skill/SKILL.md \
  -o .opencode/skills/openqomu/SKILL.md
```

For other clients, see the installation section in the skill itself or use the app prompt. Never write the token into the skill or a versioned file.

## 7. Verify

1. Check that `OPENQOMU_MCP_TOKEN` exists without printing its value.
2. Restart the MCP client if needed.
3. Call `list_workspaces`: it must return real workspaces.
4. Call `list_boards` for the first workspace and then `list_tasks`.
5. Test a write only if the token has `openqomu:write`.

Common errors:

| Error | Cause |
| --- | --- |
| `401` | Missing, invalid or revoked token. |
| `403` | The user is not a workspace member or `openqomu:write` is missing. |
| `404` | Unknown ID, wrong route or wrong instance. |
| `429` | Too many requests. Wait and retry. |
| `Host not allowed` | The host is not in `MCP_ALLOWED_HOSTS`. |
| `500` while verifying the token | Service account misconfigured or without Firestore access. |

## 8. Local development

```bash
cd mcp-worker
npm ci
cp .dev.vars.example .dev.vars
```

Fill `FIREBASE_SERVICE_ACCOUNT` with the JSON on one line and `FIREBASE_PROJECT_ID` with your project. Then:

```bash
npm run dev
```

Local endpoint: `http://127.0.0.1:8788/mcp`. In the app:

```dotenv
VITE_MCP_URL=http://127.0.0.1:8788/mcp
```

The local Worker uses the project's real Firestore. It does not use the app emulators: use a development project if you test writes.

## 9. Security and operations

- The service account is the most critical secret. It needs `roles/datastore.user`, plus `roles/storage.objectAdmin` only when the file backend is `storage`.
- The Worker bypasses Firestore rules; authorization is enforced in code with membership and scopes.
- Writes are recorded in `mcpAuditLogs`.
- The rate limit is 60 requests per minute per token, per isolate. It is not global.
- Tokens are managed in **Settings → AI**. To rotate one, create a new token and delete the old one.
- There is no OAuth in this version.
- The skill is public; it contains no secrets.

## Reference

- [ADR 0004: Remote MCP for AI integration](adr/0004-remote-mcp.md)
- [Worker README](../mcp-worker/README.md)
- [Self-hosting](self-hosting.md)
