-- Sincronización con Google Drive: conexión OAuth por workspace, enlaces
-- archivo↔objeto de Drive y campos de presentación en `files`.

alter table public.files add column if not exists drive_id text;
alter table public.files add column if not exists read_only boolean not null default false;

create index if not exists files_drive_idx on public.files (workspace_id, drive_id);

alter table public.file_folders add column if not exists drive_folder_id text;

create index if not exists file_folders_drive_idx
  on public.file_folders (workspace_id, drive_folder_id);

-- Una conexión por workspace. El refresh token va cifrado con AES-GCM: la clave
-- vive solo en el Worker (DRIVE_TOKEN_KEY).
create table if not exists public.drive_connections (
  workspace_id text primary key,
  account_email text not null,
  refresh_token text not null,
  root_folder_id text not null,
  page_token text,
  last_sync_at timestamptz,
  last_error text,
  status text not null default 'active',
  -- Usuario de openQomu que autorizó la conexión: firma los archivos que trae.
  connected_by text not null default 'drive-sync',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.drive_connections enable row level security;

-- Estado de sincronización por archivo: el ancestro común permite distinguir
-- "cambió uno" de "cambiaron los dos".
create table if not exists public.drive_links (
  file_id text primary key references public.files(id) on delete cascade,
  workspace_id text not null,
  drive_file_id text not null,
  drive_kind text not null,
  drive_version bigint,
  drive_revision_id text,
  base_hash text not null,
  base_drive_version bigint not null default 0,
  last_sync_at timestamptz not null default now(),
  last_direction text not null,
  conflict_of text,
  unique (workspace_id, drive_file_id)
);

create index if not exists drive_links_workspace_idx
  on public.drive_links (workspace_id);

alter table public.drive_links enable row level security;
