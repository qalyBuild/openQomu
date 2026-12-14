# Security

[Español](security.es.md)

## Trust model

The client is untrusted. Anyone can build a modified frontend against your Firebase project, so every rule is enforced server-side by `firestore.rules` and `storage.rules`.

- A user must be a member of a workspace to read or write its data.
- Roles are `owner`, `admin` and `member`; destructive operations require ownership or administration.
- A message may be edited or soft-deleted only by its author or an administrator (`owner` or `admin`). The channel creator may also hard-delete the message document.
- Field immutability is enforced: `authorId`, `createdAt`, `workspaceId` and channel identifiers cannot change.
- Rules enforce the limits a modified client must not bypass. A message body is at most 8000 characters on create and on update. File metadata `size` is at most 25 MB, and an embedded Firestore payload is at most 1,000,000 characters. The app also refuses Firestore-backend files over 700 KB so the document stays under the 1 MiB limit; that 700 KB cap is not repeated in `firestore.rules`.
- MCP tokens store a hash and scopes, never the secret.

## Known limits

- Local mode has no authentication and no multi-device sync: it is a single-browser workspace.
- Firestore rules protect data, not availability. Use quotas and App Check if you expose an instance publicly.
- Deleted messages remain readable by workspace members for one hour until `push-worker` purges them. Without the Worker they remain until you delete them manually.
- Completed tasks remain in Firestore for 15 days until `push-worker` deletes them with their comments and attachment metadata. Binaries in Firestore and Firebase Storage are deleted too. S3, Supabase and local binaries stay in their store. Without the Worker the tasks remain indefinitely.
- An administrator can read the content of a workspace. Document this in your organization's policies.

## Secrets

The repository must never contain:

- Service account JSON files.
- S3, Cloudflare or Firebase admin keys.
- Personal UIDs, emails or domains of a private deployment.

`npm run check:private` scans the tree for known values and CI runs a secret scanner on every push. Secrets belong to the deployment environment: `.env.local`, `wrangler secret put` or CI secrets.

## Reporting a vulnerability

Do not open a public issue. Follow [SECURITY.md](../SECURITY.md) at the repository root.

## Operation checklist

- [ ] Review `firestore.rules` after every data model change.
- [ ] Run `npm run test:rules` locally and in CI.
- [ ] Enable backups for Firestore.
- [ ] Rotate credentials if the repository ever leaked one.
- [ ] Keep dependencies current; Dependabot opens weekly pull requests.
