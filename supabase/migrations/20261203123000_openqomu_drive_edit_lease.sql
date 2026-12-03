alter table public.drive_links
  add column if not exists edit_lease_id text,
  add column if not exists edit_lease_expires_at timestamptz;

alter table public.drive_links
  drop constraint if exists drive_links_edit_lease_pair;

alter table public.drive_links
  add constraint drive_links_edit_lease_pair check (
    (edit_lease_id is null) = (edit_lease_expires_at is null)
  );

create index if not exists drive_links_expiring_edit_leases
  on public.drive_links (workspace_id, edit_lease_expires_at)
  where edit_lease_expires_at is not null;
