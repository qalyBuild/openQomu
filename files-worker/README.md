# File Worker

Stores openQomu binaries and serves downloads through temporary signed URLs. It supports two backends, chosen by the Worker environment:

- **S3** (`VITE_FILE_STORAGE=s3`): metadata stays in Firestore under `workspaces/{workspaceId}/files/{fileId}` and the binary lives in the S3-compatible bucket under `workspaces/{workspaceId}/{fileId}`.
- **Supabase** (`VITE_FILE_STORAGE=supabase`): metadata lives in the Supabase tables from `supabase/migrations` (`files`, `file_folders`, `workspace_members`) and binaries in the private `files` Storage bucket. When `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are set, the Supabase backend takes priority.

The Firestore backend limits each file to 700 KB because it uses a 1 MiB document; both Worker backends raise that ceiling to 25 MB per file. Supported S3 storage: Backblaze B2, Cloudflare R2, MinIO, Wasabi, AWS S3 and any service that implements the S3 API.

## Endpoints

### S3 backend

| Method | Path | Auth | Purpose |
|---|---|---|---|
| `POST` | `/files/:workspaceId/:fileId` | Firebase ID token | Upload or replace |
| `GET`/`HEAD` | `/files/:workspaceId/:fileId` | `?exp=&sig=` or token | Download |
| `GET` | `/files/:workspaceId/:fileId/url` | Firebase ID token | Signed URL, 1 hour |
| `DELETE` | `/files/:workspaceId/:fileId` | Firebase ID token | Delete |

### Supabase backend

| Method | Path | Auth | Purpose |
|---|---|---|---|
| `GET` | `/workspaces/:workspaceId/files` | Firebase ID token | List metadata |
| `POST` | `/files/:workspaceId/:fileId` | Firebase ID token | Upload or replace (`x-file-name`, optional `x-folder-id`) |
| `PATCH`/`DELETE` | `/files/:workspaceId/:fileId` | Firebase ID token | Rename, move, trash or delete |
| `GET` | `/files/:workspaceId/:fileId/url` | Firebase ID token | Signed Supabase URL, 1 hour |
| `GET`/`PUT` | `/files/:workspaceId/:fileId/text` | Firebase ID token | Read or save text content |
| `GET`/`POST` | `/workspaces/:workspaceId/folders` | Firebase ID token | List or create folders |
| `PATCH`/`DELETE` | `/workspaces/:workspaceId/folders/:folderId` | Firebase ID token | Update or delete folders |
| `POST` | `/admin/members` | `x-admin-secret` | Replace `workspace_members` from Firestore |

`GET /health` reports which backend is active. The Worker verifies the Firebase ID token against Google's public keys and checks workspace membership (Firestore `memberIds` for S3, `workspace_members` for Supabase).

## Configuration

1. Create a private bucket and an access key with read and write permission. Note the endpoint, region and bucket name.
2. Set `FIREBASE_PROJECT_ID`, `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET` and `FILES_ALLOWED_ORIGINS` in `wrangler.jsonc`.
3. Set the secrets:

```bash
cd files-worker
npm ci
npx wrangler secret put S3_ACCESS_KEY_ID
npx wrangler secret put S3_SECRET_ACCESS_KEY
npx wrangler secret put FIREBASE_SERVICE_ACCOUNT   # service account JSON
npx wrangler secret put FILE_URL_SECRET            # long random string
```

4. Deploy:

```bash
npm run deploy
```

5. Build the app with:

```env
VITE_FILE_STORAGE=s3
VITE_FILES_URL=https://<your-worker-host>
```

Example endpoint values:

- Backblaze B2: `https://s3.<region>.backblazeb2.com`
- Cloudflare R2: `https://<account-id>.r2.cloudflarestorage.com`
- MinIO: `https://minio.example.com`

## Supabase backend (optional)

1. Apply `supabase/migrations` to your Supabase project (SQL editor or `supabase db push`). It creates `workspace_members`, `files`, `file_folders` and the private `files` bucket.
2. Set the variables and secrets:

```bash
cd files-worker
npx wrangler secret put SUPABASE_URL              # https://<project-ref>.supabase.co
npx wrangler secret put SUPABASE_SERVICE_ROLE_KEY
npx wrangler secret put ADMIN_SYNC_SECRET         # long random string
npm run deploy
```

3. Build the app with `VITE_FILE_STORAGE=supabase` and `VITE_FILES_URL=https://<your-worker-host>`.
4. Sync workspace membership from Firestore to `workspace_members` with `POST /admin/members` (`x-admin-secret`) whenever members change; the Worker checks membership against that table.

## Google Drive sync (optional)

Drive sync extends the Supabase backend; it is disabled until every secret exists.

1. Create a **web** OAuth client in Google Cloud with redirect `https://<worker-host>/drive/callback` and the `https://www.googleapis.com/auth/drive` scope.
2. Set the secrets:

```bash
npx wrangler secret put GOOGLE_CLIENT_ID
npx wrangler secret put GOOGLE_CLIENT_SECRET
npx wrangler secret put GOOGLE_REDIRECT_URI     # https://<worker-host>/drive/callback
npx wrangler secret put DRIVE_TOKEN_KEY         # 32 random bytes, base64
npx wrangler secret put DRIVE_APP_URL           # app origin, e.g. https://app.example.com
npm run deploy
```

3. Enable the per-minute cron in `wrangler.jsonc` (`"triggers": { "crons": ["* * * * *"] }`) so the sync cycle runs, or call `POST /admin/drive/tick` with `x-admin-secret`.
4. Build the app with `VITE_DRIVE_ENABLED=true`, connect Drive in Settings → Storage and set the root folder.

Files mirror to Drive; Sheets, Slides and binaries stay read-only and Google Docs/docx are edited from openQomu.

## Local development

Copy `.dev.vars.example` to `.dev.vars`, fill the values and run:

```bash
npm run dev   # http://localhost:8791
```

Add `http://localhost:5173` to `FILES_ALLOWED_ORIGINS` so the browser can upload from the Vite server.

## Notes

- The bucket can stay private: the Worker is the only component that talks to it.
- The service account only needs read access to Firestore to check `memberIds`.
- The per-file limit is 25 MB, enforced by the Worker and the app. To raise it, change `MAX_UPLOAD_BYTES` and the Firestore rules.
- `FILE_URL_SECRET` must be stable. If it changes, signed URLs in flight stop working and are regenerated when the file is opened again.
