import { productName, type Env } from '../env'
import * as db from '../supabase'
import { openToken, hashBytes } from './crypto'
import {
  DriveError,
  createFolder,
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
  updateMetadata,
  type DriveFile,
} from './google'
import {
  conflictName,
  decideSync,
  driveKindOf,
  isEditable,
  localFileName,
  trashMirror,
  type DriveKind,
} from './state'
import { applyDocxText, extractDocxText } from './docx'
import {
  FILE_ID_PROPERTY,
  isDriveDeleted,
  legacyDrivePropertyPatch,
} from './properties'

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
/** Límites del espejo de elementos que solo existen en la aplicación (por ciclo). */
const MIRROR_FOLDER_LIMIT = 4
const MIRROR_FILE_LIMIT = 3
/** Límites de la reconciliación completa del árbol (por ciclo). */
const SCAN_FOLDER_LIMIT = 30
const SCAN_UPDATE_LIMIT = 10
const RECONCILE_PULL_LIMIT = 1
/** Margen para no retirar algo recién creado mientras Drive lo indexa. */
const SWEEP_GRACE_MS = 10 * 60_000
const EDIT_LEASE_MS = 15 * 60_000
const RELEASE_LEASE_MS = 60_000
const LOCK_REASON_PREFIX = 'En edición desde '

function lockReason(env: Env): string {
  return `${LOCK_REASON_PREFIX}${productName(env)}`
}

function isOurLock(reason: string | undefined): boolean {
  return Boolean(reason?.startsWith(LOCK_REASON_PREFIX))
}

/** Reescribe en Drive las propiedades del nombre anterior. Un fallo se reintenta en el siguiente ciclo. */
async function adoptDriveProperties(token: string, file: DriveFile): Promise<void> {
  const patch = legacyDrivePropertyPatch(file.appProperties)
  if (!patch) return
  try {
    await updateMetadata(token, file.id, { appProperties: patch })
  } catch {
    // La lectura sigue aceptando el nombre anterior.
  }
}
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
 * Se mueve a la papelera de la aplicación y pierde el enlace para que pueda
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

/** Carpeta de la aplicación equivalente a una carpeta de Drive; `undefined` si cuelga fuera. */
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
  // Si la carpeta ya existía en la aplicación sin enlace (creada antes de conectar
  // Drive), se adopta en lugar de duplicarla.
  const matched = await db.findUnlinkedFolder(
    env,
    connection.workspaceId,
    parentId ?? null,
    meta.name,
  )
  if (matched) {
    await db.setFolderDriveId(env, connection.workspaceId, matched.id, driveFolderId)
    cache.set(driveFolderId, matched.id)
    return matched.id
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

/**
 * Carpeta de la aplicación para los padres de un elemento de Drive.
 * Devuelve `undefined` si está fuera del árbol: la raíz de «Mi unidad» llega
 * sin `parents`, así que no debe confundirse con la raíz de la aplicación.
 */
async function folderForParents(
  env: Env,
  connection: db.DriveConnection,
  token: string,
  parents: string[] | undefined,
  cache: Map<string, string | null | undefined>,
): Promise<string | null | undefined> {
  if (!parents || parents.length === 0) return undefined
  for (const parent of parents) {
    const folderId = await folderFor(env, connection, token, parent, cache)
    if (folderId !== undefined) return folderId
  }
  return undefined
}

/** Guarda el contenido remoto en la aplicación y refresca el enlace. */
async function pullLocal(
  env: Env,
  file: DriveFile,
  kind: DriveKind,
  content: Uint8Array,
  options: PullOptions,
): Promise<string> {
  const { token, connection, folders } = options
  const workspaceId = connection.workspaceId
  const folderId = await folderForParents(env, connection, token, file.parents, folders)
  if (folderId === undefined) throw new Error('El archivo cuelga de una carpeta ajena a la raíz.')

  const name = localFileName(file.name, kind)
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
      ...(file.parents?.length ? { folder_id: folderId } : {}),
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

/**
 * Espeja en la aplicación la desaparición de una carpeta de Drive (borrada o movida
 * fuera del árbol): los archivos pasan a la papelera —recuperables— y se
 * eliminan las filas de la carpeta y sus subcarpetas.
 */
async function removeLocalFolder(
  env: Env,
  workspaceId: string,
  folderId: string,
): Promise<void> {
  const [folders, files] = await Promise.all([
    db.listFolders(env, workspaceId),
    db.listFiles(env, workspaceId),
  ])
  const ids = [folderId]
  for (let i = 0; i < ids.length; i += 1) {
    for (const folder of folders) {
      if (folder.parentId === ids[i] && !ids.includes(folder.id)) ids.push(folder.id)
    }
  }
  const inside = files.filter((file) => file.folderId && ids.includes(file.folderId))
  for (const file of inside) {
    if (file.trashedAt) continue
    await db.updateFile(env, workspaceId, file.id, {
      trashed_at: new Date().toISOString(),
      drive_id: null,
      read_only: false,
      folder_id: null,
    })
    await db.deleteDriveLink(env, workspaceId, file.id)
  }
  const depth = (id: string): number => {
    let level = 0
    let current = folders.find((folder) => folder.id === id)
    while (current?.parentId) {
      level += 1
      current = folders.find((folder) => folder.id === current?.parentId)
    }
    return level
  }
  const ordered = [...ids].sort((a, b) => depth(b) - depth(a))
  for (const id of ordered) await db.deleteFolderRow(env, workspaceId, id)
}

/** Sincroniza una carpeta de Drive con su equivalente en la aplicación. */
async function pullFolder(
  env: Env,
  file: DriveFile,
  options: PullOptions,
): Promise<void> {
  const workspaceId = options.connection.workspaceId
  const existing = await db.findFolderByDriveId(env, workspaceId, file.id)

  if (file.trashed) {
    if (existing) await removeLocalFolder(env, workspaceId, existing.id)
    return
  }

  const parentId = await folderForParents(
    env,
    options.connection,
    options.token,
    file.parents,
    options.folders,
  )
  if (parentId === undefined) {
    if (existing) await removeLocalFolder(env, workspaceId, existing.id)
    return
  }

  if (!existing) {
    const matched = await db.findUnlinkedFolder(env, workspaceId, parentId, file.name)
    if (matched) {
      await db.setFolderDriveId(env, workspaceId, matched.id, file.id)
      options.folders.set(file.id, matched.id)
    } else {
      const folder = await db.insertFolder(env, {
        id: crypto.randomUUID().replace(/-/g, ''),
        workspace_id: workspaceId,
        name: file.name,
        parent_id: parentId,
        created_by: options.connection.connectedBy,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        drive_folder_id: file.id,
      })
      options.folders.set(file.id, folder.id)
    }
    return
  }

  const patch: { name?: string; parent_id?: string | null; updated_at: string } = {
    updated_at: new Date().toISOString(),
  }
  if (existing.name !== file.name) patch.name = file.name
  if ((existing.parentId ?? null) !== (parentId ?? null)) patch.parent_id = parentId ?? null
  if (patch.name !== undefined || patch.parent_id !== undefined) {
    await db.updateFolder(env, workspaceId, existing.id, patch)
  }
  options.folders.set(file.id, existing.id)
}

async function pullOne(
  env: Env,
  file: DriveFile,
  options: PullOptions,
): Promise<void> {
  await adoptDriveProperties(options.token, file)
  const kind = driveKindOf(file.mimeType)
  if (isDriveDeleted(file.appProperties)) return
  if (kind === 'folder') {
    await pullFolder(env, file, options)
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
  // carpeta o vive en la raíz de Mi unidad), la copia pasa a la papelera de
  // la aplicación en lugar de quedarse como residuo. Los archivos ajenos sin enlace se
  // ignoran sin registrar error.
  const folderId = await folderForParents(
    env,
    options.connection,
    options.token,
    file.parents,
    options.folders,
  )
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
  await pullLocal(env, file, kind, content, options)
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
      for (const child of children) {
        await adoptDriveProperties(token, child)
        if (child.trashed || isDriveDeleted(child.appProperties)) continue
        if (driveKindOf(child.mimeType) === 'folder') {
          // Las carpetas vacías también deben existir en la aplicación.
          await pullFolder(env, child, options)
          queue.push(`folder:${child.id}`)
        } else {
          queue.push(`file:${child.id}`)
        }
      }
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
      const folder = await db.findFolderByDriveId(
        env,
        connection.workspaceId,
        change.fileId,
      )
      if (folder) {
        await removeLocalFolder(env, connection.workspaceId, folder.id)
        continue
      }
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

/** Conflicto: el que pierde se guarda como copia en la aplicación, nunca se sobrescribe. */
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
    remoteWins ? file.name : localFileName(remote.name, link.driveKind),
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
    await pullLocal(env, remote, link.driveKind, remoteContent, {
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

  await pushMissing(env, connection, token, files, links, summary)
}

/**
 * Crea en Drive lo que solo existe en la aplicación: carpetas (padres primero) y
 * archivos locales sin enlace (los anteriores a conectar Drive). Va por
 * ciclos para no agotar el límite de subpeticiones.
 */
async function pushMissing(
  env: Env,
  connection: db.DriveConnection,
  token: string,
  files: db.FileMeta[],
  links: db.DriveLink[],
  summary: SyncSummary,
): Promise<void> {
  const workspaceId = connection.workspaceId
  const folders = await db.listFolders(env, workspaceId)
  const byId = new Map(folders.map((folder) => [folder.id, folder]))
  const depth = (folder: db.FileFolder): number => {
    let level = 0
    let current: db.FileFolder | undefined = folder
    const seen = new Set<string>()
    while (current?.parentId && !seen.has(current.id)) {
      seen.add(current.id)
      current = byId.get(current.parentId)
      level += 1
    }
    return level
  }

  const pending = folders.filter((folder) => !folder.driveFolderId)
  pending.sort((a, b) => depth(a) - depth(b))
  let created = 0
  for (const folder of pending) {
    if (created >= MIRROR_FOLDER_LIMIT) break
    const parent = folder.parentId ? byId.get(folder.parentId) : null
    if (parent && !parent.driveFolderId) continue // su padre se crea en otro ciclo
    try {
      const driveFolder = await createFolder(
        token,
        folder.name,
        parent?.driveFolderId ?? connection.rootFolderId,
      )
      await db.setFolderDriveId(env, workspaceId, folder.id, driveFolder.id)
      if (parent) parent.driveFolderId = driveFolder.id
      folder.driveFolderId = driveFolder.id
      created += 1
    } catch (error) {
      summary.errors.push(`${folder.name}: ${describe(error)}`)
    }
  }

  const linked = new Set(links.map((link) => link.fileId))
  const missing = files.filter(
    (file) => !file.trashedAt && !file.readOnly && !file.driveId && !linked.has(file.id),
  )
  let uploaded = 0
  for (const file of missing) {
    if (uploaded >= MIRROR_FILE_LIMIT) break
    try {
      const bytes = await db.getObject(env, db.objectPath(workspaceId, file.id))
      if (!bytes) {
        summary.errors.push(`${file.name}: no hay contenido local que subir`)
        continue
      }
      await uploadFileToDrive(env, connection, token, file, bytes)
      uploaded += 1
      summary.pushed += 1
    } catch (error) {
      summary.errors.push(`${file.name}: ${describe(error)}`)
    }
  }
}

interface TreeScan {
  folders: db.FileFolder[]
  files: db.FileMeta[]
  links: db.DriveLink[]
  folderByDrive: Map<string, db.FileFolder>
  fileById: Map<string, db.FileMeta>
  linkByDrive: Map<string, db.DriveLink>
  seenFolders: Set<string>
  seenFiles: Set<string>
  imports: DriveFile[]
  pulls: DriveFile[]
  errors: string[]
  explored: number
  fixes: number
  complete: boolean
}

/** Recorre una carpeta de Drive y alinea metadatos, papelera y presencia. */
async function scanFolder(
  env: Env,
  connection: db.DriveConnection,
  token: string,
  driveFolderId: string,
  localParentId: string | null,
  state: TreeScan,
  depth = 0,
): Promise<void> {
  if (!state.complete) return
  if (depth > MAX_FOLDER_DEPTH || state.explored >= SCAN_FOLDER_LIMIT) {
    state.complete = false
    return
  }
  state.explored += 1
  let children: DriveFile[]
  try {
    children = await listChildren(token, driveFolderId)
  } catch (error) {
    state.errors.push(describe(error))
    state.complete = false
    return
  }

  const workspaceId = connection.workspaceId
  const fix = (): boolean => {
    if (state.fixes >= SCAN_UPDATE_LIMIT) {
      state.complete = false
      return false
    }
    state.fixes += 1
    return true
  }
  for (const child of children) {
    await adoptDriveProperties(token, child)
    if (child.trashed || isDriveDeleted(child.appProperties)) continue
    const kind = driveKindOf(child.mimeType)

    if (kind === 'folder') {
      let local = state.folderByDrive.get(child.id)
      if (!local) {
        const matched = await db.findUnlinkedFolder(env, workspaceId, localParentId, child.name)
        if (matched) {
          if (!fix()) return
          await db.setFolderDriveId(env, workspaceId, matched.id, child.id)
          local = { ...matched, driveFolderId: child.id }
        } else {
          if (!fix()) return
          local = await db.insertFolder(env, {
            id: crypto.randomUUID().replace(/-/g, ''),
            workspace_id: workspaceId,
            name: child.name,
            parent_id: localParentId,
            created_by: connection.connectedBy,
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
            drive_folder_id: child.id,
          })
        }
        state.folderByDrive.set(child.id, local)
        state.folders.push(local)
      } else if (
        local.name !== child.name ||
        (local.parentId ?? null) !== (localParentId ?? null)
      ) {
        if (!fix()) return
        await db.updateFolder(env, workspaceId, local.id, {
          name: child.name,
          parent_id: localParentId,
          updated_at: new Date().toISOString(),
        })
        local.name = child.name
        local.parentId = localParentId
      }
      state.seenFolders.add(child.id)
      await scanFolder(env, connection, token, child.id, local.id, state, depth + 1)
      continue
    }

    state.seenFiles.add(child.id)
    const link = state.linkByDrive.get(child.id)
    if (!link) {
      state.imports.push(child)
      continue
    }
    const local = state.fileById.get(link.fileId)
    if (!local) continue
    const name = localFileName(child.name, kind)
    const patch: Record<string, unknown> = { updated_at: new Date().toISOString() }
    if (local.trashedAt) patch.trashed_at = null
    if (local.name !== name) patch.name = name
    if ((local.folderId ?? null) !== (localParentId ?? null)) patch.folder_id = localParentId
    if (Object.keys(patch).length > 1) {
      if (!fix()) return
      await db.updateFile(env, workspaceId, local.id, patch)
      local.trashedAt = null
      local.name = name
      local.folderId = localParentId
    }
    if (Number(child.version) !== link.baseDriveVersion) state.pulls.push(child)
  }
}

/**
 * Reconciliación completa: el feed de cambios puede perderse estados
 * antiguos (papelera, archivos movidos fuera, elementos creados antes de
 * conectar Drive). Recorre el árbol entero y corrige ambos lados.
 */
async function reconcileTree(
  env: Env,
  connection: db.DriveConnection,
  token: string,
  summary: SyncSummary,
): Promise<void> {
  const workspaceId = connection.workspaceId
  const [folders, files, links] = await Promise.all([
    db.listFolders(env, workspaceId),
    db.listFiles(env, workspaceId),
    db.listDriveLinks(env, workspaceId),
  ])
  const state: TreeScan = {
    folders,
    files,
    links,
    folderByDrive: new Map(
      folders.filter((folder) => folder.driveFolderId).map((folder) => [folder.driveFolderId!, folder]),
    ),
    fileById: new Map(files.map((file) => [file.id, file])),
    linkByDrive: new Map(links.map((link) => [link.driveFileId, link])),
    seenFolders: new Set(),
    seenFiles: new Set(),
    imports: [],
    pulls: [],
    errors: [],
    explored: 0,
    fixes: 0,
    complete: true,
  }

  await scanFolder(env, connection, token, connection.rootFolderId, null, state, 0)

  // Solo se retira lo que no aparece si el recorrido terminó completo.
  if (state.complete) {
    const now = Date.now()
    for (const folder of state.folders) {
      if (!folder.driveFolderId || state.seenFolders.has(folder.driveFolderId)) continue
      if (now - Date.parse(folder.updatedAt) < SWEEP_GRACE_MS) continue
      await removeLocalFolder(env, workspaceId, folder.id)
    }
    for (const link of state.links) {
      if (state.seenFiles.has(link.driveFileId)) continue
      // Solo se protege lo que acabamos de subir (Drive puede tardar en
      // indexarlo). Un enlace creado por un pull solo existe si el archivo
      // estaba dentro del árbol, así que si no aparece es un residuo.
      if (
        link.lastDirection === 'push' &&
        now - Date.parse(link.lastSyncAt) < SWEEP_GRACE_MS
      ) continue
      const local = state.fileById.get(link.fileId)
      if (local && !local.trashedAt) await mirrorRemoval(env, workspaceId, link.fileId)
      else await db.deleteDriveLink(env, workspaceId, link.fileId)
    }
  }

  const options: PullOptions = { token, connection, folders: new Map(), budget: { used: 0 } }
  let touched = 0
  for (const list of [state.imports, state.pulls]) {
    for (const file of list) {
      if (touched >= RECONCILE_PULL_LIMIT) break
      try {
        await pullOne(env, file, options)
        summary.pulled += 1
        touched += 1
      } catch (error) {
        state.errors.push(`${file.name}: ${describe(error)}`)
      }
    }
  }
  summary.errors.push(...state.errors)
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
    // Primero lo local: así una edición en la aplicación no se queda esperando a que
    // termine el recorrido de cambios de Drive.
    await pushLocal(env, connection, token, summary)
    await pullChanges(env, connection, token, summary)
    await reconcileTree(env, connection, token, summary)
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
  if (restriction && !isOurLock(restriction.reason)) {
    await db.replaceDriveEditLease(env, workspaceId, fileId, next, EMPTY_EDIT_LEASE)
    return false
  }
  if (!restriction) await setContentRestriction(token, link.driveFileId, true, lockReason(env))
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
    if (remote.contentRestrictions?.some((item) => item.readOnly && isOurLock(item.reason))) {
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

/** Carpeta de Drive de una carpeta de la aplicación; la crea (y a sus padres) si falta. */
async function ensureDriveFolder(
  env: Env,
  connection: db.DriveConnection,
  token: string,
  folderId: string | null,
  depth = 0,
): Promise<string> {
  if (!folderId) return connection.rootFolderId
  if (depth > MAX_FOLDER_DEPTH) throw new Error('La carpeta tiene demasiados niveles.')
  const folder = await db.getFolder(env, connection.workspaceId, folderId)
  if (!folder) return connection.rootFolderId
  if (folder.driveFolderId) return folder.driveFolderId
  const parentId = await ensureDriveFolder(env, connection, token, folder.parentId, depth + 1)
  const created = await createFolder(token, folder.name, parentId)
  await db.setFolderDriveId(env, connection.workspaceId, folderId, created.id)
  return created.id
}

/** Crea en Drive la carpeta de la aplicación (incluidos sus padres) si aún no existe. */
export async function createFolderInDrive(
  env: Env,
  workspaceId: string,
  folderId: string,
): Promise<void> {
  const connection = await db.getDriveConnection(env, workspaceId)
  if (!connection || connection.status !== 'active' || !connection.rootFolderId) return
  const token = await accessToken(env, connection)
  if (!token) return
  await ensureDriveFolder(env, connection, token, folderId)
}

/** Refleja en Drive el nombre o la ubicación de una carpeta de la aplicación. */
export async function updateFolderInDrive(
  env: Env,
  workspaceId: string,
  folderId: string,
  previous: { name: string; parentId: string | null },
  next: { name: string; parentId: string | null },
): Promise<void> {
  const connection = await db.getDriveConnection(env, workspaceId)
  if (!connection || connection.status !== 'active') return
  const folder = await db.getFolder(env, workspaceId, folderId)
  if (!folder?.driveFolderId) return
  const token = await accessToken(env, connection)
  if (!token) return
  const patch: Record<string, unknown> = {}
  if (next.name !== previous.name) patch.name = next.name
  if ((next.parentId ?? null) !== (previous.parentId ?? null)) {
    patch.addParents = await ensureDriveFolder(env, connection, token, next.parentId)
    patch.removeParents = await ensureDriveFolder(env, connection, token, previous.parentId)
  }
  if (Object.keys(patch).length > 0) {
    await updateMetadata(token, folder.driveFolderId, patch)
  }
}

/** Mueve a la papelera de Drive la carpeta de la aplicación (si está enlazada). */
export async function trashDriveFolder(
  env: Env,
  workspaceId: string,
  folderId: string,
): Promise<boolean> {
  const connection = await db.getDriveConnection(env, workspaceId)
  if (!connection || connection.status !== 'active') return false
  const folder = await db.getFolder(env, workspaceId, folderId)
  if (!folder?.driveFolderId) return false
  const token = await accessToken(env, connection)
  if (!token) return false
  try {
    await setTrashed(token, folder.driveFolderId, true)
  } catch (error) {
    // Si ya no existe en Drive, el espejo ya está conseguido.
    if (error instanceof DriveError && error.status === 404) return true
    throw error
  }
  return true
}

/** Refleja en Drive el nombre o la ubicación de un archivo de la aplicación. */
export async function updateFileInDrive(
  env: Env,
  workspaceId: string,
  fileId: string,
  previous: { name: string; folderId: string | null },
  next: { name: string; folderId: string | null },
): Promise<void> {
  const connection = await db.getDriveConnection(env, workspaceId)
  if (!connection || connection.status !== 'active') return
  const link = await db.getDriveLink(env, workspaceId, fileId)
  if (!link) return
  const token = await accessToken(env, connection)
  if (!token) return
  const patch: Record<string, unknown> = {}
  if (next.name !== previous.name) patch.name = next.name
  if ((next.folderId ?? null) !== (previous.folderId ?? null)) {
    patch.addParents = await ensureDriveFolder(env, connection, token, next.folderId)
    patch.removeParents = await ensureDriveFolder(env, connection, token, previous.folderId)
  }
  if (Object.keys(patch).length > 0) {
    await updateMetadata(token, link.driveFileId, patch)
  }
}

/** Sube a Drive el contenido de un archivo de la aplicación y guarda el enlace. */
async function uploadFileToDrive(
  env: Env,
  connection: db.DriveConnection,
  token: string,
  file: db.FileMeta,
  bytes: Uint8Array,
): Promise<void> {
  const parentId = await ensureDriveFolder(env, connection, token, file.folderId)
  const created = await createFile(token, {
    name: file.name,
    parentId,
    body: bytes,
    contentType: file.contentType || 'application/octet-stream',
    appProperties: { [FILE_ID_PROPERTY]: file.id },
  })
  const version = Number(created.version ?? 0)
  const kind = driveKindOf(created.mimeType)
  await db.saveDriveLink(env, {
    fileId: file.id,
    workspaceId: connection.workspaceId,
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
  await db.updateFile(env, connection.workspaceId, file.id, {
    drive_id: created.id,
    read_only: false,
    updated_at: new Date().toISOString(),
  })
}

/** Sube a Drive un archivo creado en la aplicación (sin enlace todavía). */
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
  await uploadFileToDrive(env, connection, token, file, bytes)
}

/**
 * Refleja en Drive la papelera de la aplicación. Devuelve `false` si el archivo no está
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
