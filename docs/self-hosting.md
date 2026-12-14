# Self-hosting

[Español](self-hosting.es.md)

openQomu never calls a server owned by the project maintainers. Every deployment uses credentials and infrastructure provided by the operator.

## 1. Local mode

No backend, no configuration.

```bash
npm ci
npm run dev
```

The app detects that `VITE_FIREBASE_*` is missing and uses the demo adapter: `localStorage` for metadata and `IndexedDB` for files. This mode is single-device and has no authentication.

To build for a static file server:

```bash
npm ci
npm run build
# serve dist/ with any HTTP server
npx serve dist
```

## 2. Firebase project

### Create the project

1. Create a project in the Firebase console.
2. Add a **Web** app and copy its configuration.
3. Enable **Authentication → Google**.
4. Add your future domain and `localhost` under **Authentication → Settings → Authorized domains**.
5. Create a Firestore database in production mode.

### Configure the build

```bash
cp .env.example .env.local
```

Fill the six values:

```
VITE_FIREBASE_API_KEY=
VITE_FIREBASE_AUTH_DOMAIN=
VITE_FIREBASE_PROJECT_ID=
VITE_FIREBASE_STORAGE_BUCKET=
VITE_FIREBASE_MESSAGING_SENDER_ID=
VITE_FIREBASE_APP_ID=
```

### Deploy rules and indexes

```bash
npx firebase login
npx firebase use --add          # choose your project; this writes .firebaserc
npx firebase deploy --only firestore:rules,firestore:indexes
```

`firestore.rules` is the authorization layer. Read it before opening the instance to other people.

### Emulators

```bash
npm run emulators        # terminal 1
VITE_USE_FIREBASE_EMULATORS=true npm run dev   # terminal 2
```

Rules tests run against the emulator suite and never touch a real project:

```bash
npm run test:rules
```

## Closed instance (optional)

By default, anyone signed in can create their workspace and join with a code. A closed instance only admits accounts invited by email.

1. Build with `VITE_ACCESS_MODE=invite_only`: the app hides onboarding and shows an access panel.
2. Create the Firestore document `config/access` with `{ mode: 'invite_only' }`. The rules read it to block workspace creation and require email-bound invites. **Without that document the instance stays open** no matter what the build says: it is the real boundary.
3. Create the initial workspace from the Firebase console (`workspaces/{id}` and its `members/{uid}` with role `owner`): the closed app cannot create workspaces.
4. Invite from the Members page: in closed mode, every invite is bound to the invitee's email (`accessInvites/{email}`). Signing in with that email enters automatically; without an invite there is no way in, and an expelled member loses their invite.

## 3. Static hosting

The build output is a static bundle with client-side routing. Any host that serves `index.html` for unknown paths works.

- **Firebase Hosting:** `npx firebase deploy --only hosting`.
- **nginx/Caddy:** see `deploy/nginx.conf` and `deploy/Caddyfile`.
- **Docker:** see below.
- **GitHub Pages, Cloudflare Pages, Netlify, Vercel:** build with `npm run build`, publish `dist/`, configure a SPA fallback.
- **GitHub Actions:** `.github/workflows/pages.yml` builds and publishes with your repository variables.

Environment variables are baked into the bundle at build time. Rebuild when they change; never expose secrets, only Firebase web configuration.

## 4. Docker

```bash
docker build \
  --build-arg VITE_FIREBASE_API_KEY=... \
  --build-arg VITE_FIREBASE_AUTH_DOMAIN=... \
  --build-arg VITE_FIREBASE_PROJECT_ID=... \
  --build-arg VITE_FIREBASE_STORAGE_BUCKET=... \
  --build-arg VITE_FIREBASE_MESSAGING_SENDER_ID=... \
  --build-arg VITE_FIREBASE_APP_ID=... \
  -t openqomu .
docker run --rm -p 8080:80 openqomu
```

Without build args the image serves the local mode. `docker-compose.yml` forwards the `VITE_*` build arguments from a `.env` file in the repository root. Compose does not read `.env.local`. Those arguments include access mode, file storage, Drive, push, MCP, the public URL, the landing, App Link hosts, the Google web client ID and `VITE_BASE_PATH`.

## 5. File Worker (optional)

Needed only with `VITE_FILE_STORAGE=s3` or `VITE_FILE_STORAGE=supabase`. In S3 mode it stores binaries in any S3-compatible service; in Supabase mode, metadata and binaries live in your Supabase project. Both return signed URLs.

### S3 backend

```bash
cd files-worker
npm ci
npx wrangler secret put FIREBASE_SERVICE_ACCOUNT   # service account JSON, datastore access
npx wrangler secret put S3_ACCESS_KEY_ID
npx wrangler secret put S3_SECRET_ACCESS_KEY
npx wrangler secret put FILE_URL_SECRET            # long random string
```

Set in `files-worker/wrangler.jsonc`: `FIREBASE_PROJECT_ID`, `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET` and `FILES_ALLOWED_ORIGINS` (your domain plus localhost for development).

```bash
npm run deploy
```

Then in the app build: `VITE_FILE_STORAGE=s3` and `VITE_FILES_URL=https://<worker-host>`.

### Supabase backend

1. Apply the `supabase/migrations` on your project (SQL editor or `supabase db push`). They create `workspace_members`, `files`, `file_folders` and the private `files` bucket.
2. Set the secrets:

```bash
npx wrangler secret put SUPABASE_URL              # https://<ref>.supabase.co
npx wrangler secret put SUPABASE_SERVICE_ROLE_KEY
npx wrangler secret put ADMIN_SYNC_SECRET         # long random string
npm run deploy
```

3. Build the app with `VITE_FILE_STORAGE=supabase` and `VITE_FILES_URL=https://<worker-host>`.
4. Sync workspace membership to `workspace_members` with `POST /admin/members` (`x-admin-secret`) whenever members change; the Worker validates against that table.

### Google Drive (optional)

With `VITE_DRIVE_ENABLED=true` and the Supabase backend, a workspace can sync with a Drive folder:

1. Create a **web** OAuth client in Google Cloud with redirect `https://<worker-host>/drive/callback` and the `https://www.googleapis.com/auth/drive` scope.
2. Set the Worker secrets: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`, `DRIVE_TOKEN_KEY` (32 bytes, base64) and `DRIVE_APP_URL` (app origin to return to after authorizing).
3. Enable the Worker cron (every minute) for the sync cycle in `files-worker/wrangler.jsonc` (`triggers.crons`), or call `POST /admin/drive/tick` with `x-admin-secret`.
4. In Settings → Storage, connect Drive and set the root folder.

Only content inside the chosen root folder is synced; files in the "My Drive" root are ignored even if they change. The sync never overwrites blindly: if both sides changed, it keeps a copy with a conflict suffix. Docs and docx are edited from openQomu; Sheets, Slides and binaries are read-only. If a file leaves the synced folder or is deleted in Drive, its copy moves to the openQomu trash and stops being linked (it can be restored as a local file). Folders are mirrored both ways too: creating, renaming or moving a folder in openQomu is reflected in Drive and vice versa; if a folder disappears on one side, it is removed from the tree on the other (its content moves to the trash). Every cycle also walks the whole tree to correct differences that produce no events (old trash state, items moved out or missing): it restores what is still in Drive and removes what is no longer there. You can also force a pass from **Files → Sync Drive**.

Alternatives without a Worker: `VITE_FILE_STORAGE=firestore` (small files, ≤700 KB) or `VITE_FILE_STORAGE=storage` with Firebase Storage (Blaze plan).

## 6. Push Worker (optional)

Sends FCM notifications, purges expired deleted messages and deletes completed tasks after 15 days. Without it the app works, but there are no push notifications, tombstones stay in Firestore and completed tasks are never purged.

1. Create a service account with `roles/datastore.user`, `roles/firebasecloudmessaging.admin` and `roles/storage.objectAdmin` (only if you use Firebase Storage for attachments).
2. Set the service account secret. `FIREBASE_PROJECT_ID` and `FCM_PROJECT_ID` are plain variables in `wrangler.jsonc`, not secrets:

```bash
cd push-worker
npm ci
npx wrangler secret put FIREBASE_SERVICE_ACCOUNT
npm run deploy
```

3. Set `FIREBASE_PROJECT_ID`, `FCM_PROJECT_ID` and `PUSH_ALLOWED_ORIGINS` in `wrangler.jsonc` and deploy. If you use Firebase Storage, set `FIREBASE_STORAGE_BUCKET`; otherwise it is inferred from each file URL.
4. In the app build: `VITE_PUSH_URL=https://<worker-host>/notify`.

The Worker exposes `/health` and `/notify` and runs a one-minute cron that processes the outbox. Every 15 minutes it deletes messages whose `deletedAt` is older than one hour and purges tasks completed more than 15 days ago. The purge removes comments, attachment metadata and dependency references, including tasks on paused or deprecated boards. It also deletes binaries stored in Firestore or Firebase Storage. S3, Supabase and local binaries stay in their store, because this Worker does not hold those credentials.

## 7. MCP Worker (optional)

Every deployment hosts its own MCP server. There is no public openQomu MCP: a token from one instance does not work on another.

Full guide: [mcp.md](mcp.md).

Summary:

```bash
cd mcp-worker
npm ci
npx wrangler secret put FIREBASE_SERVICE_ACCOUNT
npm run deploy
```

Set `FIREBASE_PROJECT_ID`, `MCP_SERVER_URL` to the deployed URL with `/mcp`, and `MCP_ALLOWED_HOSTS` to your host. In the app: `VITE_MCP_URL=https://<worker-host>/mcp`. The skill is served at `/skill/SKILL.md`.

## 8. Android app (optional)

1. Create an Android app in Firebase with your own package name and download `google-services.json` into `android/app/`.
2. Build with your identifiers:

```bash
CAPACITOR_APP_ID=app.example.openqomu \
VITE_PUBLIC_APP_URL=https://app.example.com \
npm run build
npx cap sync android
cd android
./gradlew assembleRelease -PopenqomuApplicationId=app.example.openqomu -PopenqomuAppLinkHost=app.example.com
```

3. Signing: copy `android/keystore.properties.example` to `android/keystore.properties` and fill it, or provide the values as `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS` and `ANDROID_KEY_PASSWORD` secrets in CI.
   App Links verification needs `public/.well-known/assetlinks.json` with your own package name and signing certificate fingerprints. Start from `public/.well-known/assetlinks.json.example`; the real file is git-ignored because it identifies your release certificate.
4. Publish the APK and set `VITE_APK_URL` so the app can offer updates. Without that variable the Android section is hidden. The optional `apk-worker/` serves it from a Cloudflare KV namespace (see its README).

Changing the application ID means a new installation; it cannot upgrade an app published under another ID.

## 9. Checklist before going live

- [ ] `npm run build` succeeds with production variables.
- [ ] Firestore rules deployed and reviewed.
- [ ] Authorized domains include your real domain.
- [ ] `npm run check:private` passes.
- [ ] Backups of Firestore configured.
- [ ] Optional Workers deployed and their URLs in the build.
