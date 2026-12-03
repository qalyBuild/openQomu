-- Backend de archivos de openQomu sobre Supabase:
-- metadatos en tablas y binarios en el bucket privado `files`.
-- El Worker de archivos accede con la service role; RLS queda cerrada y
-- ningún cliente habla con Supabase directamente.

create table if not exists public.workspace_members (
  workspace_id text not null,
  uid text not null,
  role text not null default 'member',
  created_at timestamptz not null default now(),
  primary key (workspace_id, uid)
);

alter table public.workspace_members enable row level security;

create table if not exists public.files (
  id text primary key,
  workspace_id text not null,
  name text not null,
  path text not null,
  size bigint not null,
  content_type text not null,
  uploaded_by text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  folder_id text,
  trashed_at timestamptz,
  backend text not null default 'supabase'
);

create index if not exists files_workspace_created_idx
  on public.files (workspace_id, created_at desc);
create index if not exists files_folder_idx on public.files (folder_id);

alter table public.files enable row level security;

create table if not exists public.file_folders (
  id text primary key,
  workspace_id text not null,
  name text not null,
  parent_id text,
  created_by text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists file_folders_workspace_idx
  on public.file_folders (workspace_id);

alter table public.file_folders enable row level security;

insert into storage.buckets (id, name, public)
values ('files', 'files', false)
on conflict (id) do nothing;

-- Los miembros se sincronizan desde Firestore con POST /admin/members del
-- Worker (cabecera x-admin-secret). La app no escribe estas tablas.
