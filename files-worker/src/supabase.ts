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
      | 'name'
      | 'folder_id'
      | 'trashed_at'
      | 'size'
      | 'updated_at'
      | 'content_type'
      | 'drive_id'
      | 'read_only'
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
  patch: Partial<Pick<FolderRow, 'name' | 'parent_id' | 'updated_at' | 'drive_folder_id'>>,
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
// --- Google Drive ---

export interface DriveConnection {
  workspaceId: string
  accountEmail: string
  refreshToken: string
  rootFolderId: string
  pageToken: string | null
  lastSyncAt: string | null
  lastError: string | null
  status: 'active' | 'revoked' | 'error'
  connectedBy: string
  /** Cola del primer recorrido: `folder:<id>` | `file:<id>`. */
  bootstrap: string[] | null
}

interface DriveConnectionRow {
  workspace_id: string
  account_email: string
  refresh_token: string
  root_folder_id: string
  page_token: string | null
  last_sync_at: string | null
  last_error: string | null
  status: 'active' | 'revoked' | 'error'
  connected_by: string
  updated_at: string
  bootstrap: string[] | null
}

function mapConnection(row: DriveConnectionRow): DriveConnection {
  return {
    workspaceId: row.workspace_id,
    accountEmail: row.account_email,
    refreshToken: row.refresh_token,
    rootFolderId: row.root_folder_id,
    pageToken: row.page_token,
    lastSyncAt: row.last_sync_at,
    lastError: row.last_error,
    status: row.status,
    connectedBy: row.connected_by,
    bootstrap: row.bootstrap ?? null,
  }
}

export async function getDriveConnection(
  env: Env,
  workspaceId: string,
): Promise<DriveConnection | null> {
  const response = await rest(
    env,
    `/drive_connections?workspace_id=eq.${encodeURIComponent(workspaceId)}&select=*`,
  )
  if (!response.ok) throw new Error(`No se pudo leer la conexión de Drive (${response.status}).`)
  const rows = (await response.json()) as DriveConnectionRow[]
  return rows[0] ? mapConnection(rows[0]) : null
}

export async function listDriveConnections(env: Env): Promise<DriveConnection[]> {
  const response = await rest(
    env,
    '/drive_connections?status=eq.active&select=*&order=last_sync_at.asc.nullsfirst',
  )
  if (!response.ok) throw new Error(`No se pudieron listar las conexiones (${response.status}).`)
  return ((await response.json()) as DriveConnectionRow[]).map(mapConnection)
}

export async function saveDriveConnection(
  env: Env,
  connection: DriveConnection,
): Promise<void> {
  const response = await rest(env, '/drive_connections', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      prefer: 'resolution=merge-duplicates,return=minimal',
    },
    body: JSON.stringify({
      workspace_id: connection.workspaceId,
      account_email: connection.accountEmail,
      refresh_token: connection.refreshToken,
      root_folder_id: connection.rootFolderId,
      page_token: connection.pageToken,
      last_sync_at: connection.lastSyncAt,
      last_error: connection.lastError,
      status: connection.status,
      connected_by: connection.connectedBy,
      bootstrap: connection.bootstrap,
      updated_at: new Date().toISOString(),
    }),
  })
  if (!response.ok) {
    const detail = await response.text().catch(() => '')
    throw new Error(`No se pudo guardar la conexión (${response.status}). ${detail}`)
  }
}

export async function updateDriveConnection(
  env: Env,
  workspaceId: string,
  patch: Partial<
    Pick<
      DriveConnectionRow,
      | 'root_folder_id'
      | 'page_token'
      | 'last_sync_at'
      | 'last_error'
      | 'status'
      | 'refresh_token'
      | 'updated_at'
      | 'bootstrap'
    >
  >,
): Promise<void> {
  const response = await rest(
    env,
    `/drive_connections?workspace_id=eq.${encodeURIComponent(workspaceId)}`,
    {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', prefer: 'return=minimal' },
      body: JSON.stringify({ ...patch, updated_at: new Date().toISOString() }),
    },
  )
  if (!response.ok) throw new Error(`No se pudo actualizar la conexión (${response.status}).`)
}

export async function deleteDriveConnection(env: Env, workspaceId: string): Promise<void> {
  const response = await rest(
    env,
    `/drive_connections?workspace_id=eq.${encodeURIComponent(workspaceId)}`,
    { method: 'DELETE' },
  )
  if (!response.ok) throw new Error(`No se pudo borrar la conexión (${response.status}).`)
}

export interface DriveLink {
  fileId: string
  workspaceId: string
  driveFileId: string
  driveKind: 'doc' | 'docx' | 'sheet' | 'slides' | 'binary'
  driveVersion: number
  driveRevisionId: string | null
  baseHash: string
  baseDriveVersion: number
  lastSyncAt: string
  lastDirection: 'push' | 'pull'
  conflictOf: string | null
  editLeaseId?: string | null
}

interface DriveLinkRow {
  file_id: string
  workspace_id: string
  drive_file_id: string
  drive_kind: DriveLink['driveKind']
  drive_version: number | null
  drive_revision_id: string | null
  base_hash: string
  base_drive_version: number
  last_sync_at: string
  last_direction: 'push' | 'pull'
  conflict_of: string | null
  edit_lease_id?: string | null
}

function mapLink(row: DriveLinkRow): DriveLink {
  return {
    fileId: row.file_id,
    workspaceId: row.workspace_id,
    driveFileId: row.drive_file_id,
    driveKind: row.drive_kind,
    driveVersion: Number(row.drive_version ?? 0),
    driveRevisionId: row.drive_revision_id,
    baseHash: row.base_hash,
    baseDriveVersion: Number(row.base_drive_version ?? 0),
    lastSyncAt: row.last_sync_at,
    lastDirection: row.last_direction,
    conflictOf: row.conflict_of,
    editLeaseId: row.edit_lease_id,
  }
}

export async function listDriveLinks(env: Env, workspaceId: string): Promise<DriveLink[]> {
  const response = await rest(
    env,
    `/drive_links?workspace_id=eq.${encodeURIComponent(workspaceId)}&select=*`,
  )
  if (!response.ok) throw new Error(`No se pudieron listar los enlaces (${response.status}).`)
  return ((await response.json()) as DriveLinkRow[]).map(mapLink)
}

export async function getDriveLink(
  env: Env,
  workspaceId: string,
  fileId: string,
): Promise<DriveLink | null> {
  const response = await rest(
    env,
    `/drive_links?workspace_id=eq.${encodeURIComponent(workspaceId)}&file_id=eq.${encodeURIComponent(fileId)}&select=*`,
  )
  if (!response.ok) throw new Error(`No se pudo leer el enlace (${response.status}).`)
  const rows = (await response.json()) as DriveLinkRow[]
  return rows[0] ? mapLink(rows[0]) : null
}

export async function getDriveLinkByDriveId(
  env: Env,
  workspaceId: string,
  driveFileId: string,
): Promise<DriveLink | null> {
  const response = await rest(
    env,
    `/drive_links?workspace_id=eq.${encodeURIComponent(workspaceId)}&drive_file_id=eq.${encodeURIComponent(driveFileId)}&select=*`,
  )
  if (!response.ok) throw new Error(`No se pudo leer el enlace (${response.status}).`)
  const rows = (await response.json()) as DriveLinkRow[]
  return rows[0] ? mapLink(rows[0]) : null
}

export async function saveDriveLink(env: Env, link: DriveLink): Promise<void> {
  const response = await rest(env, '/drive_links', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      prefer: 'resolution=merge-duplicates,return=minimal',
    },
    body: JSON.stringify({
      file_id: link.fileId,
      workspace_id: link.workspaceId,
      drive_file_id: link.driveFileId,
      drive_kind: link.driveKind,
      drive_version: link.driveVersion,
      drive_revision_id: link.driveRevisionId,
      base_hash: link.baseHash,
      base_drive_version: link.baseDriveVersion,
      last_sync_at: link.lastSyncAt,
      last_direction: link.lastDirection,
      conflict_of: link.conflictOf,
    }),
  })
  if (!response.ok) {
    const detail = await response.text().catch(() => '')
    throw new Error(`No se pudo guardar el enlace (${response.status}). ${detail}`)
  }
}

export async function updateDriveLink(
  env: Env,
  workspaceId: string,
  fileId: string,
  patch: Partial<Pick<DriveLinkRow, 'conflict_of' | 'last_sync_at' | 'drive_revision_id'>>,
): Promise<void> {
  const response = await rest(
    env,
    `/drive_links?workspace_id=eq.${encodeURIComponent(workspaceId)}&file_id=eq.${encodeURIComponent(fileId)}`,
    {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', prefer: 'return=minimal' },
      body: JSON.stringify(patch),
    },
  )
  if (!response.ok) throw new Error(`No se pudo actualizar el enlace (${response.status}).`)
}

export interface DriveEditLease {
  edit_lease_id: string | null
  edit_lease_expires_at: string | null
}

export async function getDriveEditLease(
  env: Env,
  workspaceId: string,
  fileId: string,
): Promise<DriveEditLease | undefined> {
  const query = new URLSearchParams({
    workspace_id: `eq.${workspaceId}`,
    file_id: `eq.${fileId}`,
    select: 'edit_lease_id,edit_lease_expires_at',
  })
  const response = await rest(env, `/drive_links?${query}`)
  if (!response.ok) throw new Error(`No se pudo leer el candado (${response.status}).`)
  const rows = (await response.json()) as DriveEditLease[]
  return rows[0]
}

export async function listExpiredDriveEditLeases(
  env: Env,
  workspaceId: string,
  now: string,
): Promise<Array<DriveEditLease & { file_id: string; drive_file_id: string }>> {
  const query = new URLSearchParams({
    workspace_id: `eq.${workspaceId}`,
    edit_lease_expires_at: `lte.${now}`,
    order: 'edit_lease_expires_at.asc',
    // Deja presupuesto para la sincronización normal en esta ejecución.
    limit: '2',
    select: 'file_id,drive_file_id,edit_lease_id,edit_lease_expires_at',
  })
  const response = await rest(env, `/drive_links?${query}`)
  if (!response.ok) throw new Error(`No se pudieron listar los candados (${response.status}).`)
  return (await response.json()) as Array<DriveEditLease & { file_id: string; drive_file_id: string }>
}

export async function replaceDriveEditLease(
  env: Env,
  workspaceId: string,
  fileId: string,
  previous: DriveEditLease,
  next: DriveEditLease,
): Promise<boolean> {
  const query = new URLSearchParams({
    workspace_id: `eq.${workspaceId}`,
    file_id: `eq.${fileId}`,
    edit_lease_id: previous.edit_lease_id === null ? 'is.null' : `eq.${previous.edit_lease_id}`,
    edit_lease_expires_at: previous.edit_lease_expires_at === null
      ? 'is.null'
      : `eq.${previous.edit_lease_expires_at}`,
    select: 'file_id',
  })
  const response = await rest(env, `/drive_links?${query}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', prefer: 'return=representation' },
    body: JSON.stringify(next),
  })
  if (!response.ok) throw new Error(`No se pudo actualizar el candado (${response.status}).`)
  return ((await response.json()) as unknown[]).length > 0
}

export async function deleteDriveLink(
  env: Env,
  workspaceId: string,
  fileId: string,
): Promise<void> {
  const response = await rest(
    env,
    `/drive_links?workspace_id=eq.${encodeURIComponent(workspaceId)}&file_id=eq.${encodeURIComponent(fileId)}`,
    { method: 'DELETE' },
  )
  if (!response.ok) throw new Error(`No se pudo borrar el enlace (${response.status}).`)
}

export async function findFolderByDriveId(
  env: Env,
  workspaceId: string,
  driveFolderId: string,
): Promise<FileFolder | null> {
  const response = await rest(
    env,
    `/file_folders?workspace_id=eq.${encodeURIComponent(workspaceId)}&drive_folder_id=eq.${encodeURIComponent(driveFolderId)}&select=*`,
  )
  if (!response.ok) throw new Error(`No se pudo leer la carpeta (${response.status}).`)
  const rows = (await response.json()) as FolderRow[]
  return rows[0] ? mapFolder(rows[0]) : null
}

/**
 * Carpeta local equivalente a una de Drive cuando todavía no tiene enlace:
 * mismo padre y mismo nombre. Permite adoptar carpetas creadas antes de
 * conectar Drive en lugar de duplicarlas.
 */
export async function findUnlinkedFolder(
  env: Env,
  workspaceId: string,
  parentId: string | null,
  name: string,
): Promise<FileFolder | null> {
  const parent = parentId
    ? `parent_id=eq.${encodeURIComponent(parentId)}`
    : 'parent_id=is.null'
  // Sin distinguir mayúsculas, como la unicidad de nombres en la aplicación.
  const pattern = name.replace(/\\/g, '\\\\').replace(/\*/g, '\\*')
  const response = await rest(
    env,
    `/file_folders?workspace_id=eq.${encodeURIComponent(workspaceId)}&${parent}&name=ilike.${encodeURIComponent(pattern)}&drive_folder_id=is.null&select=*&limit=1`,
  )
  if (!response.ok) throw new Error(`No se pudo leer la carpeta (${response.status}).`)
  const rows = (await response.json()) as FolderRow[]
  return rows[0] ? mapFolder(rows[0]) : null
}

export async function setFolderDriveId(
  env: Env,
  workspaceId: string,
  folderId: string,
  driveFolderId: string,
): Promise<void> {
  const response = await rest(
    env,
    `/file_folders?id=eq.${encodeURIComponent(folderId)}&workspace_id=eq.${encodeURIComponent(workspaceId)}`,
    {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', prefer: 'return=minimal' },
      body: JSON.stringify({ drive_folder_id: driveFolderId }),
    },
  )
  if (!response.ok) throw new Error(`No se pudo enlazar la carpeta (${response.status}).`)
}
