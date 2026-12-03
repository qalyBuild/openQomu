import { type Env } from '../env'
import * as db from '../supabase'
import { openToken, hashBytes } from './crypto'
import {
  DriveError,
  downloadFile,
  exportFile,
  getStartPageToken,
  listChanges,
  listChildren,
  createFile,
  getFile,
  refreshAccessToken,
  replaceNativeContent,
  setContentRestriction,
  setTrashed,
  updateMedia,
  type DriveFile,
} from './google'
import {
  conflictName,
  decideSync,
  driveKindOf,
  isEditable,
  qomuName,
  trashMirror,
  type DriveKind,
} from './state'
import { applyDocxText, extractDocxText } from './docx'

export interface SyncSummary {
  pulled: number
  pushed: number
  conflicts: number
  errors: string[]
}

const DOC_MIME = 'application/vnd.google-apps.document'
const MAX_FOLDER_DEPTH = 20
/**
 * Cloudflare corta la invocación al pasar de ~50 subpeticiones (plan gratuito).
 * Cada archivo cuesta entre 6 y 8, así que se procesan pocos por ciclo y el
 * resto queda para el siguiente. El tamaño de página coincide con el límite
 * para poder avanzar el token sin perder cambios.
 */
const PULL_LIMIT = 1
const PUSH_LIMIT = 1
const EDIT_LEASE_MS = 15 * 60_000
const RELEASE_LEASE_MS = 60_000
const LOCK_REASON = 'En edición desde Qomu'
const EMPTY_EDIT_LEASE: db.DriveEditLease = {
  edit_lease_id: null,
  edit_lease_expires_at: null,
}

function bufferOf(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
}

function emptySummary(): SyncSummary {
  return { pulled: 0, pushed: 0, conflicts: 0, errors: [] }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Access token vigente; si Google revoca el refresh token, la conexión queda marcada. */
async function accessToken(env: Env, connection: db.DriveConnection): Promise<string | null> {
  if (!env.DRIVE_TOKEN_KEY) return null
  try {
    const refreshToken = await openToken(env.DRIVE_TOKEN_KEY, connection.refreshToken)
    return await refreshAccessToken(env, refreshToken)
  } catch (error) {
    if (error instanceof DriveError && error.reason === 'invalid_grant') {
      await db.updateDriveConnection(env, connection.workspaceId, {
        status: 'revoked',
        last_error: 'Google revocó el acceso. Vuelve a conectar Drive.',
      })
      return null
    }
    throw error
  }
}

/**
 * Copia espejo de un archivo que deja de pertenecer al árbol sincronizado
 * (movido fuera de la carpeta o eliminado de forma permanente en Drive).
 * Se mueve a la papelera de Qomu y pierde el enlace para que pueda
 * recuperarse como archivo local sin volver a sincronizarse.
 */
async function mirrorRemoval(env: Env, workspaceId: string, fileId: string): Promise<void> {
  await db.updateFile(env, workspaceId, fileId, {
    trashed_at: new Date().toISOString(),
    drive_id: null,
    read_only: false,
  })
  await db.deleteDriveLink(env, workspaceId, fileId)
}

function contentTypeFor(kind: DriveKind, mimeType: string): string {
  if (kind === 'doc') return 'text/markdown'
  if (kind === 'sheet') return 'text/csv'
  if (kind === 'slides') return 'application/pdf'
  return mimeType || 'application/octet-stream'
}

async function remoteContent(
  token: string,
  file: DriveFile,
  kind: DriveKind,
): Promise<Uint8Array> {
  if (kind === 'doc' || kind === 'sheet' || kind === 'slides') {
    return exportFile(token, file.id, kind)
  }
  return downloadFile(token, file.id)
}

/** Carpeta de Qomu equivalente a una carpeta de Drive; `undefined` si cuelga fuera. */
async function folderFor(
  env: Env,
  connection: db.DriveConnection,
  token: string,
  driveFolderId: string,
  cache: Map<string, string | null | undefined>,
  depth = 0,
): Promise<string | null | undefined> {
  if (driveFolderId === connection.rootFolderId) return null
  if (cache.has(driveFolderId)) return cache.get(driveFolderId)
  if (depth > MAX_FOLDER_DEPTH) return undefined

  const existing = await db.findFolderByDriveId(env, connection.workspaceId, driveFolderId)
  if (existing) {
    cache.set(driveFolderId, existing.id)
    return existing.id
  }

  const meta = await getFile(token, driveFolderId)
  const parentDriveId = meta.parents?.[0]
  if (!parentDriveId) {
    cache.set(driveFolderId, undefined)
    return undefined
  }
  const parentId = await folderFor(env, connection, token, parentDriveId, cache, depth + 1)
  if (parentId === undefined) {
    cache.set(driveFolderId, undefined)
    return undefined
  }
  const folder = await db.insertFolder(env, {
    id: crypto.randomUUID().replace(/-/g, ''),
    workspace_id: connection.workspaceId,
    name: meta.name,
    parent_id: parentId,
    created_by: connection.connectedBy,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    drive_folder_id: driveFolderId,
  })
  cache.set(driveFolderId, folder.id)
  return folder.id
}

interface PullOptions {
  token: string
  connection: db.DriveConnection
  folders: Map<string, string | null | undefined>
  budget: { used: number }
}

/** Guarda el contenido remoto en Qomu y refresca el enlace. */
async function pullIntoQomu(
  env: Env,
  file: DriveFile,
  kind: DriveKind,
  content: Uint8Array,
  options: PullOptions,
): Promise<string> {
  const { token, connection, folders } = options
  const workspaceId = connection.workspaceId
  const parentDriveId = file.parents?.[0]
  const folderId = parentDriveId
    ? await folderFor(env, connection, token, parentDriveId, folders)
    : null
  if (folderId === undefined) throw new Error('El archivo cuelga de una carpeta ajena a la raíz.')

  const name = qomuName(file.name, kind)
  const contentType = contentTypeFor(kind, file.mimeType)
  const link = await db.getDriveLinkByDriveId(env, workspaceId, file.id)
  const fileId = link?.fileId ?? crypto.randomUUID().replace(/-/g, '')
  const hash = await hashBytes(content)
  await db.putObject(env, db.objectPath(workspaceId, fileId), bufferOf(content), contentType)

  if (link) {
    await db.updateFile(env, workspaceId, fileId, {
      name,
      size: content.byteLength,
      updated_at: file.modifiedTime ?? new Date().toISOString(),
      ...(parentDriveId ? { folder_id: folderId } : {}),
    })
  } else {
    const now = new Date().toISOString()
    await db.insertFile(env, {
      id: fileId,
      workspace_id: workspaceId,
      name,
      path: `supabase://${workspaceId}/${fileId}`,
      size: content.byteLength,
      content_type: contentType,
      uploaded_by: connection.connectedBy,
      created_at: file.modifiedTime ?? now,
      updated_at: file.modifiedTime ?? now,
      folder_id: folderId,
      trashed_at: null,
      drive_id: file.id,
      read_only: !isEditable(kind, contentType),
    })
  }

  await db.saveDriveLink(env, {
    fileId,
    workspaceId,
    driveFileId: file.id,
    driveKind: kind === 'folder' ? 'binary' : kind,
    driveVersion: Number(file.version ?? 0),
    driveRevisionId: null,
    baseHash: hash,
    baseDriveVersion: Number(file.version ?? 0),
    lastSyncAt: new Date().toISOString(),
    lastDirection: 'pull',
    conflictOf: null,
  })
  return fileId
}

async function pullOne(
  env: Env,
  file: DriveFile,
  options: PullOptions,
): Promise<void> {
  const kind = driveKindOf(file.mimeType)
  if (file.appProperties?.qomuDeleted === '1') return
  if (kind === 'folder') {
    await folderFor(env, options.connection, options.token, file.id, options.folders)
    return
  }

  const workspaceId = options.connection.workspaceId
  const link = await db.getDriveLinkByDriveId(env, workspaceId, file.id)
  const local = link ? await db.getFile(env, workspaceId, link.fileId) : null
  const mirror = trashMirror(Boolean(file.trashed), Boolean(local?.trashedAt))
  if (mirror !== 'none' && link) {
    await db.updateFile(env, workspaceId, link.fileId, {
      trashed_at: mirror === 'trash' ? new Date().toISOString() : null,
    })
  }
  if (file.trashed) return

  // Si el archivo ya no cuelga del árbol sincronizado (lo movieron fuera de la
  // carpeta), la copia pasa a la papelera de Qomu en lugar de quedarse como
  // residuo. Los archivos ajenos sin enlace se ignoran sin registrar error.
  const parentDriveId = file.parents?.[0]
  const folderId = parentDriveId
    ? await folderFor(env, options.connection, options.token, parentDriveId, options.folders)
    : null
  if (folderId === undefined) {
    if (link) await mirrorRemoval(env, workspaceId, link.fileId)
    return
  }

  // Nunca pisar una edición local: de eso se encarga pushLocal con las tres bandas.
  if (link) {
    const bytes = await db.getObject(env, db.objectPath(workspaceId, link.fileId))
    if (bytes && (await hashBytes(bytes)) !== link.baseHash) return
  }
  const content = await remoteContent(options.token, file, kind)
  await pullIntoQomu(env, file, kind, content, options)
}

/**
 * Primer recorrido del árbol por pasos: cada invocación gasta pocas
 * subpeticiones. La cola vive en `drive_connections.bootstrap` para poder
 * retomarla en el siguiente ciclo del cron.
 */
const BOOTSTRAP_STEPS = 3

async function bootstrapStep(
  env: Env,
  connection: db.DriveConnection,
  token: string,
  summary: SyncSummary,
): Promise<void> {
  const workspaceId = connection.workspaceId
  let queue: string[] = connection.bootstrap ?? [`folder:${connection.rootFolderId}`]
  const options: PullOptions = { token, connection, folders: new Map(), budget: { used: 0 } }
  let steps = 0

  while (queue.length > 0 && steps < BOOTSTRAP_STEPS) {
    const head = queue[0]
    queue = queue.slice(1)
    steps += 1
    const separator = head.indexOf(':')
    const kind = head.slice(0, separator)
    const id = head.slice(separator + 1)

    if (kind === 'folder') {
      const children = await listChildren(token, id)
      const next = children
        .filter((child) => !child.trashed && child.appProperties?.qomuDeleted !== '1')
        .map((child) =>
          driveKindOf(child.mimeType) === 'folder' ? `folder:${child.id}` : `file:${child.id}`,
        )
      queue = [...next, ...queue]
      await db.updateDriveConnection(env, workspaceId, { bootstrap: queue })
      continue
    }

    try {
      const file = await getFile(token, id)
      if (!file.trashed) {
        await pullOne(env, file, options)
        summary.pulled += 1
      }
    } catch (error) {
      summary.errors.push(`${id}: ${describe(error)}`)
    }
    await db.updateDriveConnection(env, workspaceId, { bootstrap: queue })
  }

  if (queue.length === 0) {
    await db.updateDriveConnection(env, workspaceId, { bootstrap: null })
  }
}

async function pullChanges(
  env: Env,
  connection: db.DriveConnection,
  token: string,
  summary: SyncSummary,
): Promise<void> {
  const folders = new Map<string, string | null | undefined>()
  const budget = { used: 0 }
  const options: PullOptions = { token, connection, folders, budget }

  if (!connection.pageToken) {
    const startToken = await getStartPageToken(token)
    await db.updateDriveConnection(env, connection.workspaceId, {
      page_token: startToken,
      bootstrap: [`folder:${connection.rootFolderId}`],
    })
    return
  }

  if (connection.bootstrap && connection.bootstrap.length > 0) {
    await bootstrapStep(env, connection, token, summary)
    return
  }

  const result = await listChanges(token, connection.pageToken, PULL_LIMIT)
  for (const change of result.changes) {
    if (change.removed) {
      const link = await db.getDriveLinkByDriveId(env, connection.workspaceId, change.fileId)
      if (link) await mirrorRemoval(env, connection.workspaceId, link.fileId)
      continue
    }
    if (!change.file) continue
    try {
      await pullOne(env, change.file, options)
      summary.pulled += 1
    } catch (error) {
      summary.errors.push(`${change.file.name}: ${describe(error)}`)
    }
  }
  const nextToken = result.nextPageToken ?? result.newStartPageToken
  if (nextToken) {
    await db.updateDriveConnection(env, connection.workspaceId, { page_token: nextToken })
  }
}

interface PushOptions {
  token: string
  connection: db.DriveConnection
}

async function pushToDrive(
  env: Env,
  file: db.FileMeta,
  link: db.DriveLink,
  local: Uint8Array,
  localHash: string,
  options: PushOptions,
): Promise<void> {
  const kind = link.driveKind
  const contentType =
    kind === 'doc' ? 'text/markdown' : file.contentType || 'application/octet-stream'
  const updated =
    kind === 'doc'
      ? await replaceNativeContent(options.token, link.driveFileId, local, contentType, DOC_MIME)
      : await updateMedia(options.token, link.driveFileId, local, contentType)
  await db.saveDriveLink(env, {
    ...link,
    driveVersion: Number(updated.version ?? link.driveVersion),
    baseDriveVersion: Number(updated.version ?? link.driveVersion),
    baseHash: localHash,
    lastSyncAt: new Date().toISOString(),
    lastDirection: 'push',
  })
  await db.updateFile(env, link.workspaceId, link.fileId, {
    updated_at: new Date().toISOString(),
  })
}

/** Conflicto: el que pierde se guarda como copia en Qomu, nunca se sobrescribe. */
async function resolveConflict(
  env: Env,
  file: db.FileMeta,
  link: db.DriveLink,
  remote: DriveFile,
  remoteContent: Uint8Array,
  localContent: Uint8Array,
  options: PushOptions,
  summary: SyncSummary,
): Promise<void> {
  const remoteModified = Date.parse(remote.modifiedTime ?? '') || 0
  const localModified = Date.parse(file.updatedAt) || 0
  const remoteWins = remoteModified > localModified
  const loser = remoteWins ? localContent : remoteContent
  const loserName = conflictName(
    remoteWins ? file.name : qomuName(remote.name, link.driveKind),
    new Date(),
  )
  const loserType = remoteWins ? file.contentType : contentTypeFor(link.driveKind, remote.mimeType)

  const conflictFileId = crypto.randomUUID().replace(/-/g, '')
  const workspaceId = link.workspaceId
  await db.putObject(
    env,
    db.objectPath(workspaceId, conflictFileId),
    bufferOf(loser),
    loserType,
  )
  const now = new Date().toISOString()
  await db.insertFile(env, {
    id: conflictFileId,
    workspace_id: workspaceId,
    name: loserName,
    path: `supabase://${workspaceId}/${conflictFileId}`,
    size: loser.byteLength,
    content_type: loserType,
    uploaded_by: file.uploadedBy,
    created_at: now,
    updated_at: now,
    folder_id: file.folderId,
    trashed_at: null,
    drive_id: null,
    read_only: true,
  })

  if (remoteWins) {
    await pullIntoQomu(env, remote, link.driveKind, remoteContent, {
      token: options.token,
      connection: options.connection,
      folders: new Map(),
      budget: { used: 0 },
    })
    await markConflictLink(env, link, conflictFileId)
  } else {
    await pushToDrive(env, file, link, localContent, await hashBytes(localContent), options)
    await markConflictLink(env, link, conflictFileId)
  }
  summary.conflicts += 1
}

/**
 * Marca la copia de conflicto sin tocar la base del enlace: reescribirla con el
 * objeto antiguo devolvía el ancestro al estado previo y el conflicto se
 * repetía en cada ciclo.
 */
async function markConflictLink(
  env: Env,
  link: db.DriveLink,
  conflictFileId: string,
): Promise<void> {
  await db.updateDriveLink(env, link.workspaceId, link.fileId, {
    conflict_of: conflictFileId,
    last_sync_at: new Date().toISOString(),
  })
}

async function pushOne(
  env: Env,
  file: db.FileMeta,
  link: db.DriveLink,
  options: PushOptions,
  summary: SyncSummary,
): Promise<void> {
  if (!isEditable(link.driveKind, file.contentType) || file.readOnly) return
  if (file.trashedAt) return
  const local = await db.getObject(env, db.objectPath(link.workspaceId, link.fileId))
  if (!local) {
    summary.errors.push(`${file.name}: no hay contenido local que subir`)
    return
  }
  const localHash = await hashBytes(local)
  if (localHash === link.baseHash) return
  const remote = await getFile(options.token, link.driveFileId)
  const remoteChanged = Number(remote.version ?? 0) !== link.baseDriveVersion
  // Los cambios de metadatos, como el candado, también incrementan la versión.
  const content = remoteChanged
    ? await remoteContent(options.token, remote, driveKindOf(remote.mimeType))
    : null
  const direction = decideSync({
    localChanged: true,
    remoteChanged: content !== null && (await hashBytes(content)) !== link.baseHash,
  })

  if (direction === 'none') return
  if (direction === 'push') {
    await pushToDrive(env, file, link, local, localHash, options)
    summary.pushed += 1
    return
  }
  if (content !== null) await resolveConflict(env, file, link, remote, content, local, options, summary)
}

async function pushLocal(
  env: Env,
  connection: db.DriveConnection,
  token: string,
  summary: SyncSummary,
): Promise<void> {
  const [links, files] = await Promise.all([
    db.listDriveLinks(env, connection.workspaceId),
    db.listFiles(env, connection.workspaceId),
  ])
  const byId = new Map(files.map((file) => [file.id, file]))
  // Solo los archivos tocados después del último sync: recorrer 100+ enlaces
  // con dos peticiones cada uno agota el límite del plan gratuito.
  const candidates = links.filter((link) => {
    if (link.editLeaseId) return false
    const file = byId.get(link.fileId)
    if (!file || file.trashedAt || file.readOnly) return false
    if (!isEditable(link.driveKind, file.contentType)) return false
    return Date.parse(file.updatedAt) + 1500 >= Date.parse(link.lastSyncAt)
  })

  let pushed = 0
  for (const link of candidates) {
    if (pushed >= PUSH_LIMIT) break
    const file = byId.get(link.fileId)
    if (!file) continue
    try {
      const before = summary.pushed
      await pushOne(env, file, link, { token, connection }, summary)
      if (summary.pushed > before) pushed += 1
    } catch (error) {
      summary.errors.push(`${file.name}: ${describe(error)}`)
    }
  }
}

export async function syncWorkspace(env: Env, workspaceId: string): Promise<SyncSummary> {
  const summary = emptySummary()
  const connection = await db.getDriveConnection(env, workspaceId)
  if (!connection || connection.status !== 'active') return summary
  try {
    const token = await accessToken(env, connection)
    if (!token) return summary
    const expired = await db.listExpiredDriveEditLeases(env, workspaceId, new Date().toISOString())
    for (const lease of expired) {
      try {
        await releaseDriveEditLease(env, token, workspaceId, lease.file_id, lease.drive_file_id, lease)
      } catch (error) {
        summary.errors.push(describe(error))
      }
    }
    // Primero lo local: así una edición en Qomu no se queda esperando a que
    // termine el recorrido de cambios de Drive.
    await pushLocal(env, connection, token, summary)
    await pullChanges(env, connection, token, summary)
    await db.updateDriveConnection(env, workspaceId, {
      last_sync_at: new Date().toISOString(),
      last_error: summary.errors[0] ?? null,
    })
  } catch (error) {
    summary.errors.push(describe(error))
    await db.updateDriveConnection(env, workspaceId, {
      last_error: describe(error).slice(0, 500),
      last_sync_at: new Date().toISOString(),
    })
  }
  return summary
}

/** Cron: una conexión detrás de otra para no disparar las cuotas. */
export async function runDriveCycle(env: Env): Promise<SyncSummary> {
  const summary = emptySummary()
  if (!env.DRIVE_TOKEN_KEY) return summary
  const connections = await db.listDriveConnections(env)
  for (const connection of connections) {
    const partial = await syncWorkspace(env, connection.workspaceId)
    summary.pulled += partial.pulled
    summary.pushed += partial.pushed
    summary.conflicts += partial.conflicts
    summary.errors.push(...partial.errors)
  }
  return summary
}

export async function lockDriveFile(
  env: Env,
  workspaceId: string,
  fileId: string,
  leaseId: string,
): Promise<boolean> {
  const connection = await db.getDriveConnection(env, workspaceId)
  if (!connection || connection.status !== 'active') return false
  const link = await db.getDriveLink(env, workspaceId, fileId)
  if (!link || (link.driveKind !== 'doc' && link.driveKind !== 'docx')) return false
  const token = await accessToken(env, connection)
  if (!token) return false
  const current = await db.getDriveEditLease(env, workspaceId, fileId)
  if (!current) return false
  const now = Date.now()
  if (current.edit_lease_id !== leaseId && Date.parse(current.edit_lease_expires_at ?? '') > now) {
    return false
  }
  const next = {
    edit_lease_id: leaseId,
    edit_lease_expires_at: new Date(now + EDIT_LEASE_MS).toISOString(),
  }
  if (!await db.replaceDriveEditLease(env, workspaceId, fileId, current, next)) return false
  const remote = await getFile(token, link.driveFileId)
  const restriction = remote.contentRestrictions?.find((item) => item.readOnly)
  if (restriction && !restriction.reason?.startsWith(LOCK_REASON)) {
    await db.replaceDriveEditLease(env, workspaceId, fileId, next, EMPTY_EDIT_LEASE)
    return false
  }
  if (!restriction) await setContentRestriction(token, link.driveFileId, true, LOCK_REASON)
  return true
}

async function releaseDriveEditLease(
  env: Env,
  token: string,
  workspaceId: string,
  fileId: string,
  driveFileId: string,
  current: db.DriveEditLease,
): Promise<boolean> {
  // Mientras se quita el candado de Drive, ningún editor puede renovarlo.
  // Si la llamada falla, el cron puede recuperar la operación al caducar esta marca.
  const releasing = {
    edit_lease_id: `release:${crypto.randomUUID()}`,
    edit_lease_expires_at: new Date(Date.now() + RELEASE_LEASE_MS).toISOString(),
  }
  if (!await db.replaceDriveEditLease(env, workspaceId, fileId, current, releasing)) return false
  try {
    const remote = await getFile(token, driveFileId)
    if (remote.contentRestrictions?.some((item) => item.readOnly && item.reason?.startsWith(LOCK_REASON))) {
      await setContentRestriction(token, driveFileId, false, '')
    }
  } catch (error) {
    if (!(error instanceof DriveError) || error.status !== 404) throw error
  }
  return db.replaceDriveEditLease(env, workspaceId, fileId, releasing, EMPTY_EDIT_LEASE)
}

export async function unlockDriveFile(
  env: Env,
  workspaceId: string,
  fileId: string,
  leaseId: string,
): Promise<boolean> {
  const connection = await db.getDriveConnection(env, workspaceId)
  if (!connection || connection.status !== 'active') return false
  const link = await db.getDriveLink(env, workspaceId, fileId)
  if (!link) return false
  const current = await db.getDriveEditLease(env, workspaceId, fileId)
  if (!current || current.edit_lease_id !== leaseId) return false
  const token = await accessToken(env, connection)
  if (!token) return false
  if (!await releaseDriveEditLease(env, token, workspaceId, fileId, link.driveFileId, current)) {
    return false
  }
  const file = await db.getFile(env, workspaceId, fileId)
  if (file) await pushOne(env, file, link, { token, connection }, emptySummary())
  return true
}

/** Texto editable de un docx enlazado; para el resto se usa el contenido normal. */
export async function readLinkedText(
  env: Env,
  workspaceId: string,
  file: db.FileMeta,
): Promise<string | null> {
  const link = await db.getDriveLink(env, workspaceId, file.id)
  if (!link || link.driveKind !== 'docx') return null
  const bytes = await db.getObject(env, db.objectPath(workspaceId, file.id))
  if (!bytes) return null
  return extractDocxText(bytes)
}

/** Aplica el texto editado al docx guardado. Lanza `DocxShapeError` si no encaja. */
export async function writeLinkedText(
  env: Env,
  workspaceId: string,
  file: db.FileMeta,
  text: string,
): Promise<Uint8Array | null> {
  const link = await db.getDriveLink(env, workspaceId, file.id)
  if (!link || link.driveKind !== 'docx') return null
  const bytes = await db.getObject(env, db.objectPath(workspaceId, file.id))
  if (!bytes) return null
  return applyDocxText(bytes, text)
}

/** Sube a Drive un archivo creado en Qomu (sin enlace todavía). */
export async function createFileInDrive(
  env: Env,
  workspaceId: string,
  file: db.FileMeta,
  bytes: Uint8Array,
): Promise<void> {
  const connection = await db.getDriveConnection(env, workspaceId)
  if (!connection || connection.status !== 'active' || !connection.rootFolderId) return
  if (await db.getDriveLink(env, workspaceId, file.id)) return
  const token = await accessToken(env, connection)
  if (!token) return
  const folder = file.folderId ? await db.getFolder(env, workspaceId, file.folderId) : null
  const parentId = folder?.driveFolderId || connection.rootFolderId
  const created = await createFile(token, {
    name: file.name,
    parentId,
    body: bytes,
    contentType: file.contentType || 'application/octet-stream',
    appProperties: { qomuFileId: file.id },
  })
  const version = Number(created.version ?? 0)
  const kind = driveKindOf(created.mimeType)
  await db.saveDriveLink(env, {
    fileId: file.id,
    workspaceId,
    driveFileId: created.id,
    driveKind: kind === 'folder' ? 'binary' : kind,
    driveVersion: version,
    driveRevisionId: null,
    baseHash: await hashBytes(bytes),
    baseDriveVersion: version,
    lastSyncAt: new Date().toISOString(),
    lastDirection: 'push',
    conflictOf: null,
  })
  await db.updateFile(env, workspaceId, file.id, {
    drive_id: created.id,
    read_only: false,
    updated_at: new Date().toISOString(),
  })
}

/**
 * Refleja en Drive la papelera de Qomu. Devuelve `false` si el archivo no está
 * enlazado (copia de conflicto) o no hay conexión: entonces no hay nada que mover.
 */
export async function trashDriveFile(
  env: Env,
  workspaceId: string,
  fileId: string,
  trashed: boolean,
): Promise<boolean> {
  const connection = await db.getDriveConnection(env, workspaceId)
  if (!connection || connection.status !== 'active') return false
  const link = await db.getDriveLink(env, workspaceId, fileId)
  if (!link) return false
  const token = await accessToken(env, connection)
  if (!token) return false
  await setTrashed(token, link.driveFileId, trashed)
  return true
}
