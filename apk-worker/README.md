# APK Worker

Serves the openQomu Android APK and its `latest.json` from a Cloudflare KV namespace, so binary artifacts never live in the app repo or in Firebase Hosting.

## Endpoints

| Method | Path | Purpose |
|---|---|---|
| `GET`/`HEAD` | `/app.apk` | Current APK (`application/vnd.android.package-archive`) |
| `GET` | `/latest.json` | Version manifest written by the operator |
| `GET` | `/health` | Health check |

## Setup

1. Create the KV namespace and paste its id into `wrangler.jsonc`:

```bash
cd apk-worker
npm ci
npx wrangler kv namespace create APK_BUCKET
```

2. Publish an APK and the manifest:

```bash
npx wrangler kv key put app.apk --path ./app-release.apk --remote
npx wrangler kv key put latest.json --path ./latest.json --remote
npm run deploy
```

3. Build the app with `VITE_APK_URL=https://<worker-host>/app.apk`; the Android section of Settings shows the download and update checks.

`latest.json` is a free-form manifest the app reads to compare versions, for example `{ "version": "1.0.0", "notes": "..." }`.
