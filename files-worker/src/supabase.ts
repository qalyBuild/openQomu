import type { Env } from './env'

export interface FileMeta {
  id: string
  workspaceId: string
  name: string
  path: string
  url: string
  size: number
  contentType: string
  uploadedBy: string
  createdAt: string
  updatedAt: string
  folderId: string | null
  trashedAt: string | null
  backend: 'supabase'
  /** Id del objeto en Google Drive, si el archivo está enlazado. */
  driveId: string | null
  /** El contenido solo se edita desde Drive (Sheets, Slides, binarios). */
  readOnly: boolean
}

export interface FileFolder {
  id: string
  workspaceId: string
  name: string
  parentId: string | null
  createdBy: string
  createdAt: string
  updatedAt: string
  driveFolderId: string | null
}

interface FileRow {
  id: string
  workspace_id: string
  name: string
  path: string
  size: number
  content_type: string
  uploaded_by: string
  created_at: string
  updated_at: string
  folder_id: string | null
  trashed_at: string | null
  drive_id?: string | null
  read_only?: boolean
}

interface FolderRow {
  id: string
  workspace_id: string
  name: string
  parent_id: string | null
  created_by: string
  created_at: string
  updated_at: string
  drive_folder_id?: string | null
}

export function mapFile(row: FileRow): FileMeta {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    name: row.name,
    path: row.path,
    url: '',
    size: Number(row.size),
    contentType: row.content_type,
    uploadedBy: row.uploaded_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    folderId: row.folder_id,
    trashedAt: row.trashed_at,
    backend: 'supabase',
    driveId: row.drive_id ?? null,
    readOnly: Boolean(row.read_only),
  }
}

export function mapFolder(row: FolderRow): FileFolder {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    name: row.name,
    parentId: row.parent_id,
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    driveFolderId: row.drive_folder_id ?? null,
  }
}

function headers(env: Env, extra: Record<string, string> = {}): Record<string, string> {
  const key = env.SUPABASE_SERVICE_ROLE_KEY ?? ''
  return {
    apikey: key,
    authorization: `Bearer ${key}`,
    ...extra,
  }
}

async function rest(env: Env, path: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`${env.SUPABASE_URL}/rest/v1${path}`, {
    ...init,
    headers: headers(env, (init.headers as Record<string, string>) ?? {}),
  })
}

function encodePath(path: string): string {
  return path
    .split('/')
    .filter(Boolean)
    .map((part) => encodeURIComponent(part))
    .join('/')
}

export function objectPath(workspaceId: string, fileId: string): string {
  return `${workspaceId}/${fileId}`
}

function storageUrl(env: Env, path: string): string {
  return `${env.SUPABASE_URL}/storage/v1/object/files/${encodePath(path)}`
}

export async function isWorkspaceMember(
  env: Env,
  workspaceId: string,
  uid: string,
): Promise<{ role: string } | null> {
  const response = await rest(
    env,
    `/workspace_members?workspace_id=eq.${encodeURIComponent(workspaceId)}&uid=eq.${encodeURIComponent(uid)}&select=role`,
  )
  if (!response.ok) {
    throw new Error(`Supabase respondió ${response.status} al comprobar el workspace.`)
  }
  const rows = (await response.json()) as Array<{ role: string }>
  return rows[0] ?? null
}

export async function listFiles(env: Env, workspaceId: string): Promise<FileMeta[]> {
  const response = await rest(
    env,
    `/files?workspace_id=eq.${encodeURIComponent(workspaceId)}&select=*&order=created_at.desc`,
  )
  if (!response.ok) throw new Error(`No se pudieron listar los archivos (${response.status}).`)
  return ((await response.json()) as FileRow[]).map(mapFile)
}

export async function getFile(
  env: Env,
  workspaceId: string,
  fileId: string,
): Promise<FileMeta | null> {
  const response = await rest(
    env,
    `/files?id=eq.${encodeURIComponent(fileId)}&workspace_id=eq.${encodeURIComponent(workspaceId)}&select=*`,
  )
  if (!response.ok) throw new Error(`No se pudo leer el archivo (${response.status}).`)
  const rows = (await response.json()) as FileRow[]
  return rows[0] ? mapFile(rows[0]) : null
}

export async function insertFile(env: Env, row: FileRow): Promise<FileMeta> {
  const response = await rest(env, '/files', {
    method: 'POST',
    headers: { 'content-type': 'application/json', prefer: 'return=representation' },
    body: JSON.stringify(row),
  })
  if (!response.ok) {
    const detail = await response.text().catch(() => '')
    throw new Error(`No se pudieron guardar los metadatos (${response.status}). ${detail}`)
  }
  const rows = (await response.json()) as FileRow[]
  return mapFile(rows[0])
}

export async function updateFile(
  env: Env,
  workspaceId: string,
  fileId: string,
  patch: Partial<
    Pick<
      FileRow,
      'name' | 'folder_id' | 'trashed_at' | 'size' | 'updated_at' | 'content_type'
    >
  >,
): Promise<FileMeta | null> {
  const response = await rest(
    env,
    `/files?id=eq.${encodeURIComponent(fileId)}&workspace_id=eq.${encodeURIComponent(workspaceId)}`,
    {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', prefer: 'return=representation' },
      body: JSON.stringify(patch),
    },
  )
  if (!response.ok) throw new Error(`No se pudo actualizar el archivo (${response.status}).`)
  const rows = (await response.json()) as FileRow[]
  return rows[0] ? mapFile(rows[0]) : null
}

export async function deleteFileRow(
  env: Env,
  workspaceId: string,
  fileId: string,
): Promise<void> {
  const response = await rest(
    env,
    `/files?id=eq.${encodeURIComponent(fileId)}&workspace_id=eq.${encodeURIComponent(workspaceId)}`,
    { method: 'DELETE' },
  )
  if (!response.ok) throw new Error(`No se pudo borrar el archivo (${response.status}).`)
}

export async function putObject(
  env: Env,
  path: string,
  body: ArrayBuffer | Uint8Array,
  contentType: string,
): Promise<void> {
  const response = await fetch(storageUrl(env, path), {
    method: 'POST',
    headers: headers(env, {
      'content-type': contentType || 'application/octet-stream',
      'x-upsert': 'true',
      'cache-control': '3600',
    }),
    body: body instanceof Uint8Array ? body.slice() : body,
  })
  if (!response.ok) {
    const detail = await response.text().catch(() => '')
    throw new Error(`No se pudo guardar el archivo (${response.status}). ${detail}`)
  }
}

export async function deleteObject(env: Env, path: string): Promise<void> {
  const response = await fetch(storageUrl(env, path), {
    method: 'DELETE',
    headers: headers(env),
  })
  if (!response.ok && response.status !== 404) {
    throw new Error(`No se pudo borrar el archivo (${response.status}).`)
  }
}

export async function signedUrl(
  env: Env,
  path: string,
): Promise<{ url: string; expiresAt: number }> {
  const response = await fetch(
    `${env.SUPABASE_URL}/storage/v1/object/sign/files/${encodePath(path)}`,
    {
      method: 'POST',
      headers: headers(env, { 'content-type': 'application/json' }),
      body: JSON.stringify({ expiresIn: 60 * 60 }),
    },
  )
  if (!response.ok) {
    const detail = await response.text().catch(() => '')
    throw new Error(`No se pudo firmar el archivo (${response.status}). ${detail}`)
  }
  const payload = (await response.json()) as { signedURL?: string }
  if (!payload.signedURL) throw new Error('Supabase no devolvió una URL firmada.')
  const url = payload.signedURL.startsWith('http')
    ? payload.signedURL
    : `${env.SUPABASE_URL}/storage/v1${payload.signedURL}`
  return { url, expiresAt: Date.now() + 60 * 60 * 1000 }
}

export async function listFolders(env: Env, workspaceId: string): Promise<FileFolder[]> {
  const response = await rest(
    env,
    `/file_folders?workspace_id=eq.${encodeURIComponent(workspaceId)}&select=*&order=name.asc`,
  )
  if (!response.ok) throw new Error(`No se pudieron listar las carpetas (${response.status}).`)
  return ((await response.json()) as FolderRow[]).map(mapFolder)
}

export async function getFolder(
  env: Env,
  workspaceId: string,
  folderId: string,
): Promise<FileFolder | null> {
  const response = await rest(
    env,
    `/file_folders?id=eq.${encodeURIComponent(folderId)}&workspace_id=eq.${encodeURIComponent(workspaceId)}&select=*`,
  )
  if (!response.ok) throw new Error(`No se pudo leer la carpeta (${response.status}).`)
  const rows = (await response.json()) as FolderRow[]
  return rows[0] ? mapFolder(rows[0]) : null
}

export async function insertFolder(env: Env, row: FolderRow): Promise<FileFolder> {
  const response = await rest(env, '/file_folders', {
    method: 'POST',
    headers: { 'content-type': 'application/json', prefer: 'return=representation' },
    body: JSON.stringify(row),
  })
  if (!response.ok) {
    const detail = await response.text().catch(() => '')
    throw new Error(`No se pudo crear la carpeta (${response.status}). ${detail}`)
  }
  const rows = (await response.json()) as FolderRow[]
  return mapFolder(rows[0])
}

export async function updateFolder(
  env: Env,
  workspaceId: string,
  folderId: string,
  patch: Partial<Pick<FolderRow, 'name' | 'parent_id' | 'updated_at'>>,
): Promise<FileFolder | null> {
  const response = await rest(
    env,
    `/file_folders?id=eq.${encodeURIComponent(folderId)}&workspace_id=eq.${encodeURIComponent(workspaceId)}`,
    {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', prefer: 'return=representation' },
      body: JSON.stringify(patch),
    },
  )
  if (!response.ok) throw new Error(`No se pudo actualizar la carpeta (${response.status}).`)
  const rows = (await response.json()) as FolderRow[]
  return rows[0] ? mapFolder(rows[0]) : null
}

export async function deleteFolderRow(
  env: Env,
  workspaceId: string,
  folderId: string,
): Promise<void> {
  const response = await rest(
    env,
    `/file_folders?id=eq.${encodeURIComponent(folderId)}&workspace_id=eq.${encodeURIComponent(workspaceId)}`,
    { method: 'DELETE' },
  )
  if (!response.ok) throw new Error(`No se pudo borrar la carpeta (${response.status}).`)
}

export async function folderHasContent(
  env: Env,
  workspaceId: string,
  folderId: string,
): Promise<boolean> {
  const [files, folders] = await Promise.all([
    rest(
      env,
      `/files?workspace_id=eq.${encodeURIComponent(workspaceId)}&folder_id=eq.${encodeURIComponent(folderId)}&trashed_at=is.null&select=id&limit=1`,
    ),
    rest(
      env,
      `/file_folders?workspace_id=eq.${encodeURIComponent(workspaceId)}&parent_id=eq.${encodeURIComponent(folderId)}&select=id&limit=1`,
    ),
  ])
  if (!files.ok || !folders.ok) {
    throw new Error('No se pudo comprobar el contenido de la carpeta.')
  }
  const fileRows = (await files.json()) as unknown[]
  const folderRows = (await folders.json()) as unknown[]
  return fileRows.length > 0 || folderRows.length > 0
}

export async function replaceMembers(
  env: Env,
  workspaceId: string,
  members: Array<{ uid: string; role: string }>,
): Promise<void> {
  const deleteResponse = await rest(
    env,
    `/workspace_members?workspace_id=eq.${encodeURIComponent(workspaceId)}`,
    { method: 'DELETE' },
  )
  if (!deleteResponse.ok) throw new Error('No se pudieron limpiar los miembros.')
  if (members.length === 0) return
  const response = await rest(env, '/workspace_members', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(
      members.map((member) => ({
        workspace_id: workspaceId,
        uid: member.uid,
        role: member.role,
      })),
    ),
  })
  if (!response.ok) throw new Error('No se pudieron guardar los miembros.')
}

/** Descarga el contenido guardado en el bucket privado (lectura servidor). */
export async function getObject(env: Env, path: string): Promise<Uint8Array | null> {
  const response = await fetch(storageUrl(env, path), { headers: headers(env) })
  if (response.status === 404) return null
  if (!response.ok) throw new Error(`No se pudo leer el objeto (${response.status}).`)
  return new Uint8Array(await response.arrayBuffer())
}
