// Rutas del backend Supabase del Worker de archivos: metadatos en tablas,
// binarios en Supabase Storage y URLs firmadas. Incluye la integración
// opcional con Google Drive (espejo, bloqueo de edición y docx).
import { MAX_UPLOAD_BYTES, driveConfigured, productName, type Env } from './env'
import { verifyIdToken } from './firebase'
import { cors, describeError, json, text } from './http'
import {
  deleteDriveConnection,
  deleteDriveLink,
  deleteFileRow,
  deleteFolderRow,
  deleteObject,
  folderHasContent,
  getDriveConnection,
  getFile,
  getFolder,
  getObject,
  insertFile,
  insertFolder,
  isWorkspaceMember,
  listDriveLinks,
  listFiles,
  listFolders,
  objectPath,
  putObject,
  replaceMembers,
  saveDriveConnection,
  signedUrl,
  updateDriveConnection,
  updateFile,
  updateFolder,
} from './supabase'
import { openToken, readState, sealToken, signState } from './drive/crypto'
import {
  authorizeUrl,
  exchangeCode,
  getAccountEmail,
  getFile as getDriveFile,
  refreshAccessToken,
} from './drive/google'
import { DocxShapeError } from './drive/docx'
import {
  createFileInDrive,
  createFolderInDrive,
  lockDriveFile,
  readLinkedText,
  runDriveCycle,
  syncWorkspace,
  trashDriveFile,
  trashDriveFolder,
  unlockDriveFile,
  updateFileInDrive,
  updateFolderInDrive,
  writeLinkedText,
} from './drive/sync'

const ID = /^[A-Za-z0-9_-]{1,150}$/
const WORKSPACE_FILE =
  /^\/files\/([A-Za-z0-9_-]{1,150})\/([A-Za-z0-9_-]{1,150})(\/url|\/text|\/drive-lock)?$/
const WORKSPACE_DRIVE =
  /^\/workspaces\/([A-Za-z0-9_-]{1,150})\/drive\/(status|connect|sync|disconnect|root)$/
const WORKSPACE_FILES = /^\/workspaces\/([A-Za-z0-9_-]{1,150})\/files$/
const WORKSPACE_FOLDER = /^\/workspaces\/([A-Za-z0-9_-]{1,150})\/folders\/([A-Za-z0-9_-]{1,150})$/
const WORKSPACE_FOLDERS = /^\/workspaces\/([A-Za-z0-9_-]{1,150})\/folders$/

export function supabaseConfigured(env: Env): boolean {
  return Boolean(env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY)
}

const memberCache = new Map<string, { role: string | null; expiresAt: number }>()
const MEMBER_CACHE_MS = 60_000

async function authorize(
  env: Env,
  request: Request,
  workspaceId: string,
): Promise<{ uid: string; role: string } | Response> {
  const header = request.headers.get('authorization') ?? ''
  const token = header.replace(/^Bearer\s+/i, '').trim()
  if (!token) return text(env, request, 'Falta el token de Firebase.', 401)
  const uid = await verifyIdToken(env, token)
  if (!uid) return text(env, request, 'Token inválido o expirado.', 401)
  const key = `${workspaceId}:${uid}`
  const cached = memberCache.get(key)
  if (cached && cached.expiresAt > Date.now()) {
    return cached.role
      ? { uid, role: cached.role }
      : text(env, request, 'No perteneces a este workspace.', 403)
  }
  try {
    const member = await isWorkspaceMember(env, workspaceId, uid)
    memberCache.set(key, { role: member?.role ?? null, expiresAt: Date.now() + MEMBER_CACHE_MS })
    if (!member) return text(env, request, 'No perteneces a este workspace.', 403)
    return { uid, role: member.role }
  } catch (error) {
    console.error('[openqomu-files] membership', describeError(error))
    return text(env, request, 'No se pudo comprobar el workspace.', 500)
  }
}

async function canModify(
  env: Env,
  workspaceId: string,
  fileId: string,
  uid: string,
  role: string,
): Promise<boolean> {
  const file = await getFile(env, workspaceId, fileId)
  if (!file) return true
  return file.uploadedBy === uid || role === 'owner' || role === 'admin'
}

function displayName(rawName: string, fallback: string): string {
  try {
    return decodeURIComponent(rawName).trim().slice(0, 200) || fallback
  } catch {
    return fallback
  }
}

async function handleListFiles(
  env: Env,
  request: Request,
  workspaceId: string,
): Promise<Response> {
  const auth = await authorize(env, request, workspaceId)
  if (auth instanceof Response) return auth
  try {
    return json(env, request, { files: await listFiles(env, workspaceId) })
  } catch (error) {
    console.error('[openqomu-files] list', describeError(error))
    return text(env, request, 'No se pudieron listar los archivos.', 502)
  }
}

async function handleUpload(
  env: Env,
  request: Request,
  workspaceId: string,
  fileId: string,
): Promise<Response> {
  const auth = await authorize(env, request, workspaceId)
  if (auth instanceof Response) return auth
  try {
    if (!(await canModify(env, workspaceId, fileId, auth.uid, auth.role))) {
      return text(env, request, 'No tienes permiso para reemplazar este archivo.', 403)
    }
  } catch (error) {
    console.error('[openqomu-files] permissions', describeError(error))
    return text(env, request, 'No se pudieron comprobar los permisos.', 500)
  }

  const declared = Number(request.headers.get('content-length') ?? '0')
  if (Number.isFinite(declared) && declared > MAX_UPLOAD_BYTES) {
    return text(env, request, 'El archivo supera el límite de 25 MB.', 413)
  }
  const body = await request.arrayBuffer()
  if (body.byteLength === 0) return text(env, request, 'El archivo está vacío.', 400)
  if (body.byteLength > MAX_UPLOAD_BYTES) {
    return text(env, request, 'El archivo supera el límite de 25 MB.', 413)
  }

  const contentType = request.headers.get('content-type') || 'application/octet-stream'
  const rawName = request.headers.get('x-file-name') ?? fileId
  const name = displayName(rawName, fileId)
  const folderHeader = request.headers.get('x-folder-id')
  const folderId = folderHeader && ID.test(folderHeader) ? folderHeader : null
  const now = new Date().toISOString()

  try {
    await putObject(env, objectPath(workspaceId, fileId), body, contentType)
    const existing = await getFile(env, workspaceId, fileId)
    const file = existing
      ? await updateFile(env, workspaceId, fileId, {
          name,
          size: body.byteLength,
          updated_at: now,
          ...(folderHeader ? { folder_id: folderId } : {}),
        })
      : await insertFile(env, {
          id: fileId,
          workspace_id: workspaceId,
          name,
          path: `supabase://${workspaceId}/${fileId}`,
          size: body.byteLength,
          content_type: contentType,
          uploaded_by: auth.uid,
          created_at: now,
          updated_at: now,
          folder_id: folderId,
          trashed_at: null,
        })
    if (file) {
      try {
        await createFileInDrive(env, workspaceId, file, new Uint8Array(body))
      } catch (error) {
        console.error('[openqomu-drive] upload', describeError(error))
      }
    }
    return json(env, request, { file }, existing ? 200 : 201)
  } catch (error) {
    console.error('[openqomu-files] put', describeError(error))
    return text(env, request, 'No se pudo guardar el archivo.', 502)
  }
}

async function handleDeleteFile(
  env: Env,
  request: Request,
  workspaceId: string,
  fileId: string,
): Promise<Response> {
  const auth = await authorize(env, request, workspaceId)
  if (auth instanceof Response) return auth
  try {
    if (!(await canModify(env, workspaceId, fileId, auth.uid, auth.role))) {
      return text(env, request, 'No tienes permiso para borrar este archivo.', 403)
    }
    try {
      await trashDriveFile(env, workspaceId, fileId, true)
    } catch (error) {
      console.error('[openqomu-drive] delete', describeError(error))
      return text(env, request, 'No se pudo mover el archivo a la papelera de Drive.', 502)
    }
    try {
      await deleteDriveLink(env, workspaceId, fileId)
    } catch (error) {
      console.error('[openqomu-drive] delete', describeError(error))
    }
    await deleteObject(env, objectPath(workspaceId, fileId))
    await deleteFileRow(env, workspaceId, fileId)
    return new Response(null, { status: 204, headers: cors(env, request) })
  } catch (error) {
    console.error('[openqomu-files] delete', describeError(error))
    return text(env, request, 'No se pudo borrar el archivo.', 502)
  }
}

async function handleUpdateFile(
  env: Env,
  request: Request,
  workspaceId: string,
  fileId: string,
): Promise<Response> {
  const auth = await authorize(env, request, workspaceId)
  if (auth instanceof Response) return auth
  try {
    const file = await getFile(env, workspaceId, fileId)
    if (!file) return text(env, request, 'El archivo no existe.', 404)
    if (file.uploadedBy !== auth.uid && auth.role !== 'owner' && auth.role !== 'admin') {
      return text(env, request, 'No tienes permiso para cambiar este archivo.', 403)
    }
    const body = (await request.json()) as {
      name?: unknown
      folderId?: unknown
      trashedAt?: unknown
    }
    const patch: Record<string, unknown> = { updated_at: new Date().toISOString() }
    const next = { name: file.name, folderId: file.folderId }
    if (body.name !== undefined) {
      const name = String(body.name).trim().slice(0, 120)
      if (!name) return text(env, request, 'El nombre no puede estar vacío.', 400)
      patch.name = name
      next.name = name
    }
    if (body.folderId !== undefined) {
      patch.folder_id =
        typeof body.folderId === 'string' && ID.test(body.folderId) ? body.folderId : null
      next.folderId = patch.folder_id as string | null
    }
    // Primero Drive: si falla, la aplicación no se queda desincronizada.
    await updateFileInDrive(
      env,
      workspaceId,
      fileId,
      { name: file.name, folderId: file.folderId },
      next,
    )
    if (body.trashedAt !== undefined) {
      patch.trashed_at =
        body.trashedAt === null ? null : new Date(String(body.trashedAt)).toISOString()
      try {
        await trashDriveFile(env, workspaceId, fileId, body.trashedAt !== null)
      } catch (error) {
        console.error('[openqomu-drive] trash', describeError(error))
        return text(env, request, 'No se pudo mover el archivo en Google Drive.', 502)
      }
    }
    const updated = await updateFile(env, workspaceId, fileId, patch)
    return json(env, request, { file: updated })
  } catch (error) {
    console.error('[openqomu-files] update', describeError(error))
    return text(env, request, 'No se pudo actualizar el archivo.', 502)
  }
}

async function handleUpdateText(
  env: Env,
  request: Request,
  workspaceId: string,
  fileId: string,
): Promise<Response> {
  const auth = await authorize(env, request, workspaceId)
  if (auth instanceof Response) return auth
  try {
    const file = await getFile(env, workspaceId, fileId)
    if (!file) return text(env, request, 'El archivo no existe.', 404)
    if (file.uploadedBy !== auth.uid && auth.role !== 'owner' && auth.role !== 'admin') {
      return text(env, request, 'No tienes permiso para editar este archivo.', 403)
    }
    const body = await request.arrayBuffer()
    if (body.byteLength > MAX_UPLOAD_BYTES) {
      return text(env, request, 'El archivo supera el límite de 25 MB.', 413)
    }
    let payload: ArrayBuffer | Uint8Array = body
    try {
      const docx = await writeLinkedText(
        env,
        workspaceId,
        file,
        new TextDecoder().decode(body),
      )
      if (docx) payload = docx
    } catch (error) {
      if (error instanceof DocxShapeError) return text(env, request, error.message, 409)
      throw error
    }
    await putObject(
      env,
      objectPath(workspaceId, fileId),
      payload instanceof Uint8Array
        ? (payload.buffer.slice(payload.byteOffset, payload.byteOffset + payload.byteLength) as ArrayBuffer)
        : payload,
      file.contentType || 'text/plain',
    )
    await updateFile(env, workspaceId, fileId, {
      size: payload.byteLength,
      updated_at: new Date().toISOString(),
    })
    return new Response(null, { status: 204, headers: cors(env, request) })
  } catch (error) {
    console.error('[openqomu-files] text', describeError(error))
    return text(env, request, 'No se pudo guardar el texto.', 502)
  }
}

async function handleUrl(
  env: Env,
  request: Request,
  workspaceId: string,
  fileId: string,
): Promise<Response> {
  const auth = await authorize(env, request, workspaceId)
  if (auth instanceof Response) return auth
  try {
    const file = await getFile(env, workspaceId, fileId)
    if (!file) return text(env, request, 'El archivo no existe.', 404)
    const signed = await signedUrl(env, objectPath(workspaceId, fileId))
    return json(env, request, signed)
  } catch (error) {
    console.error('[openqomu-files] url', describeError(error))
    return text(env, request, 'No se pudo preparar la descarga.', 502)
  }
}

async function handleReadText(
  env: Env,
  request: Request,
  workspaceId: string,
  fileId: string,
): Promise<Response> {
  const auth = await authorize(env, request, workspaceId)
  if (auth instanceof Response) return auth
  try {
    const file = await getFile(env, workspaceId, fileId)
    if (!file) return text(env, request, 'El archivo no existe.', 404)
    const linked = await readLinkedText(env, workspaceId, file)
    const bytes = linked !== null ? new TextEncoder().encode(linked) : await getObject(env, objectPath(workspaceId, fileId))
    if (!bytes) return text(env, request, 'El archivo no tiene contenido.', 404)
    return new Response(bytes, {
      headers: cors(env, request, {
        'content-type': linked !== null ? 'text/plain; charset=utf-8' : file.contentType,
      }),
    })
  } catch (error) {
    console.error('[openqomu-drive] text read', describeError(error))
    return text(env, request, 'No se pudo leer el texto.', 502)
  }
}

async function handleListFolders(
  env: Env,
  request: Request,
  workspaceId: string,
): Promise<Response> {
  const auth = await authorize(env, request, workspaceId)
  if (auth instanceof Response) return auth
  try {
    return json(env, request, { folders: await listFolders(env, workspaceId) })
  } catch (error) {
    console.error('[openqomu-files] folders', describeError(error))
    return text(env, request, 'No se pudieron listar las carpetas.', 502)
  }
}

function folderName(value: unknown): string | null {
  const name = String(value ?? '').trim().slice(0, 80)
  return name || null
}

async function handleCreateFolder(
  env: Env,
  request: Request,
  workspaceId: string,
): Promise<Response> {
  const auth = await authorize(env, request, workspaceId)
  if (auth instanceof Response) return auth
  try {
    const body = (await request.json()) as { name?: unknown; parentId?: unknown }
    const name = folderName(body.name)
    if (!name) return text(env, request, 'El nombre no puede estar vacío.', 400)
    const parentId =
      typeof body.parentId === 'string' && ID.test(body.parentId) ? body.parentId : null
    if (parentId && !(await getFolder(env, workspaceId, parentId))) {
      return text(env, request, 'La carpeta de destino no existe.', 404)
    }
    const now = new Date().toISOString()
    const folder = await insertFolder(env, {
      id: crypto.randomUUID().replace(/-/g, ''),
      workspace_id: workspaceId,
      name,
      parent_id: parentId,
      created_by: auth.uid,
      created_at: now,
      updated_at: now,
    })
    try {
      await createFolderInDrive(env, workspaceId, folder.id)
    } catch (error) {
      // La carpeta ya existe en la aplicación; el sync la creará en Drive en otro ciclo.
      console.error('[openqomu-drive] folder create', describeError(error))
    }
    return json(env, request, { folder }, 201)
  } catch (error) {
    console.error('[openqomu-files] folder create', describeError(error))
    return text(env, request, 'No se pudo crear la carpeta.', 502)
  }
}

async function handleUpdateFolder(
  env: Env,
  request: Request,
  workspaceId: string,
  folderId: string,
): Promise<Response> {
  const auth = await authorize(env, request, workspaceId)
  if (auth instanceof Response) return auth
  try {
    const current = await getFolder(env, workspaceId, folderId)
    if (!current) {
      return text(env, request, 'La carpeta no existe.', 404)
    }
    const body = (await request.json()) as { name?: unknown; parentId?: unknown }
    const patch: Record<string, unknown> = { updated_at: new Date().toISOString() }
    const next = { name: current.name, parentId: current.parentId }
    if (body.name !== undefined) {
      const name = folderName(body.name)
      if (!name) return text(env, request, 'El nombre no puede estar vacío.', 400)
      patch.name = name
      next.name = name
    }
    if (body.parentId !== undefined) {
      patch.parent_id =
        typeof body.parentId === 'string' && ID.test(body.parentId) ? body.parentId : null
      next.parentId = patch.parent_id as string | null
    }
    // Primero Drive: si falla, la aplicación no se queda desincronizada.
    await updateFolderInDrive(
      env,
      workspaceId,
      folderId,
      { name: current.name, parentId: current.parentId },
      next,
    )
    const folder = await updateFolder(env, workspaceId, folderId, patch)
    return json(env, request, { folder })
  } catch (error) {
    console.error('[openqomu-files] folder update', describeError(error))
    return text(env, request, 'No se pudo actualizar la carpeta.', 502)
  }
}

async function handleDeleteFolder(
  env: Env,
  request: Request,
  workspaceId: string,
  folderId: string,
): Promise<Response> {
  const auth = await authorize(env, request, workspaceId)
  if (auth instanceof Response) return auth
  try {
    if (!(await getFolder(env, workspaceId, folderId))) {
      return text(env, request, 'La carpeta no existe.', 404)
    }
    if (await folderHasContent(env, workspaceId, folderId)) {
      return text(env, request, 'Mueve o elimina el contenido antes de borrar la carpeta.', 409)
    }
    await trashDriveFolder(env, workspaceId, folderId)
    await deleteFolderRow(env, workspaceId, folderId)
    return new Response(null, { status: 204, headers: cors(env, request) })
  } catch (error) {
    console.error('[openqomu-files] folder delete', describeError(error))
    return text(env, request, 'No se pudo borrar la carpeta.', 502)
  }
}

async function handleSyncMembers(env: Env, request: Request): Promise<Response> {
  const secret = request.headers.get('x-admin-secret') ?? ''
  if (!env.ADMIN_SYNC_SECRET || secret !== env.ADMIN_SYNC_SECRET) {
    return text(env, request, 'No autorizado.', 401)
  }
  const body = (await request.json()) as {
    workspaceId?: unknown
    members?: Array<{ uid?: unknown; role?: unknown }>
  }
  const workspaceId = String(body.workspaceId ?? '')
  if (!ID.test(workspaceId) || !Array.isArray(body.members)) {
    return text(env, request, 'Petición inválida.', 400)
  }
  const members = body.members
    .filter((member) => typeof member.uid === 'string' && ID.test(member.uid))
    .map((member) => ({
      uid: String(member.uid),
      role: ['owner', 'admin', 'member'].includes(String(member.role))
        ? String(member.role)
        : 'member',
    }))
  try {
    await replaceMembers(env, workspaceId, members)
    return json(env, request, { ok: true, members: members.length })
  } catch (error) {
    console.error('[openqomu-files] sync', describeError(error))
    return text(env, request, 'No se pudieron sincronizar los miembros.', 502)
  }
}

// --- Google Drive (opcional) ---

function driveFolderIdOf(value: string): string | null {
  const match =
    value.match(/folders\/([A-Za-z0-9_-]{10,})/) ?? value.match(/^\s*([A-Za-z0-9_-]{10,})\s*$/)
  return match ? match[1] : null
}

async function driveAccessToken(env: Env, workspaceId: string): Promise<string | null> {
  if (!env.DRIVE_TOKEN_KEY) return null
  const connection = await getDriveConnection(env, workspaceId)
  if (!connection || connection.status !== 'active') return null
  try {
    return await refreshAccessToken(
      env,
      await openToken(env.DRIVE_TOKEN_KEY, connection.refreshToken),
    )
  } catch (error) {
    console.error('[openqomu-drive] token', describeError(error))
    return null
  }
}

async function handleDriveStatus(env: Env, request: Request, workspaceId: string): Promise<Response> {
  const auth = await authorize(env, request, workspaceId)
  if (auth instanceof Response) return auth
  try {
    const connection = await getDriveConnection(env, workspaceId)
    return json(env, request, {
      configured: driveConfigured(env),
      connected: Boolean(connection),
      status: connection?.status ?? null,
      accountEmail: connection?.accountEmail ?? null,
      rootFolderId: connection?.rootFolderId || null,
      lastSyncAt: connection?.lastSyncAt ?? null,
      lastError: connection?.lastError ?? null,
    })
  } catch (error) {
    console.error('[openqomu-drive] status', describeError(error))
    return text(env, request, 'No se pudo leer el estado de Drive.', 502)
  }
}

async function handleDriveConnect(
  env: Env,
  request: Request,
  workspaceId: string,
): Promise<Response> {
  const auth = await authorize(env, request, workspaceId)
  if (auth instanceof Response) return auth
  if (!driveConfigured(env)) {
    return text(env, request, 'Google Drive no está configurado en el Worker.', 503)
  }
  const state = await signState(env.ADMIN_SYNC_SECRET ?? '', `${workspaceId}:${auth.uid}:${Date.now()}`)
  return json(env, request, { url: authorizeUrl(env, state) })
}

async function handleDriveCallback(env: Env, request: Request): Promise<Response> {
  const url = new URL(request.url)
  const code = url.searchParams.get('code') ?? ''
  const state = url.searchParams.get('state') ?? ''
  if (!code || !state) return text(env, request, 'Faltan parámetros de OAuth.', 400)
  const parsed = await readState(env.ADMIN_SYNC_SECRET ?? '', state)
  if (!parsed) return text(env, request, 'Estado de OAuth inválido o caducado.', 400)
  if (!driveConfigured(env)) {
    return text(env, request, 'Google Drive no está configurado en el Worker.', 503)
  }
  try {
    const tokens = await exchangeCode(env, code)
    if (!tokens.refreshToken) {
      return text(
        env,
        request,
        `Google no devolvió refresh token. Revoca el acceso de ${productName(env)} y vuelve a conectar.`,
        400,
      )
    }
    const existing = await getDriveConnection(env, parsed.workspaceId)
    const email = await getAccountEmail(tokens.accessToken).catch(() => '')
    await saveDriveConnection(env, {
      workspaceId: parsed.workspaceId,
      accountEmail: email,
      refreshToken: await sealToken(env.DRIVE_TOKEN_KEY ?? '', tokens.refreshToken),
      rootFolderId: existing?.rootFolderId ?? '',
      pageToken: null,
      lastSyncAt: null,
      lastError: null,
      status: 'active',
      connectedBy: parsed.uid,
      bootstrap: null,
    })
    const target =
      env.DRIVE_APP_URL || (env.FILES_ALLOWED_ORIGINS ?? '').split(',')[0]?.trim() || ''
    if (!target) {
      return text(
        env,
        request,
        'Define DRIVE_APP_URL o FILES_ALLOWED_ORIGINS para volver a la app.',
        500,
      )
    }
    const redirect = new URL(`/w/${parsed.workspaceId}/settings`, target)
    redirect.searchParams.set('drive', 'connected')
    return Response.redirect(redirect.toString(), 302)
  } catch (error) {
    console.error('[openqomu-drive] callback', describeError(error))
    return text(env, request, 'No se pudo completar la conexión con Drive.', 502)
  }
}

async function handleDriveRoot(
  env: Env,
  request: Request,
  workspaceId: string,
): Promise<Response> {
  const auth = await authorize(env, request, workspaceId)
  if (auth instanceof Response) return auth
  const body = (await request.json().catch(() => ({}))) as { folder?: unknown }
  const folderId = driveFolderIdOf(String(body.folder ?? ''))
  if (!folderId) return text(env, request, 'Pega el enlace de una carpeta de Drive.', 400)
  try {
    const token = await driveAccessToken(env, workspaceId)
    if (!token) return text(env, request, 'Conecta Drive antes de elegir la carpeta.', 409)
    const folder = await getDriveFile(token, folderId)
    if (folder.mimeType !== 'application/vnd.google-apps.folder') {
      return text(env, request, 'El enlace no apunta a una carpeta.', 400)
    }
    await updateDriveConnection(env, workspaceId, {
      root_folder_id: folderId,
      page_token: null,
      bootstrap: null,
      last_error: null,
    })
    return json(env, request, { rootFolderId: folderId, name: folder.name })
  } catch (error) {
    console.error('[openqomu-drive] root', describeError(error))
    return text(env, request, 'No se pudo leer esa carpeta de Drive.', 502)
  }
}

async function handleDriveSync(
  env: Env,
  request: Request,
  workspaceId: string,
): Promise<Response> {
  const auth = await authorize(env, request, workspaceId)
  if (auth instanceof Response) return auth
  try {
    const connection = await getDriveConnection(env, workspaceId)
    if (!connection) return text(env, request, 'Drive no está conectado.', 409)
    if (!connection.rootFolderId) {
      return text(env, request, 'Elige primero la carpeta raíz de Drive.', 409)
    }
    const summary = await syncWorkspace(env, workspaceId)
    return json(env, request, summary)
  } catch (error) {
    console.error('[openqomu-drive] sync', describeError(error))
    return text(env, request, `No se pudo sincronizar con Drive: ${describeError(error)}`, 502)
  }
}

async function handleDriveDisconnect(
  env: Env,
  request: Request,
  workspaceId: string,
): Promise<Response> {
  const auth = await authorize(env, request, workspaceId)
  if (auth instanceof Response) return auth
  try {
    for (const link of await listDriveLinks(env, workspaceId)) {
      await deleteDriveLink(env, workspaceId, link.fileId)
      await updateFile(env, workspaceId, link.fileId, { drive_id: null, read_only: false })
    }
    await deleteDriveConnection(env, workspaceId)
    return new Response(null, { status: 204, headers: cors(env, request) })
  } catch (error) {
    console.error('[openqomu-drive] disconnect', describeError(error))
    return text(env, request, 'No se pudo desconectar Drive.', 502)
  }
}

async function handleDriveLock(
  env: Env,
  request: Request,
  workspaceId: string,
  fileId: string,
): Promise<Response> {
  const auth = await authorize(env, request, workspaceId)
  if (auth instanceof Response) return auth
  const editorId = new URL(request.url).searchParams.get('editor')
  if (editorId !== null && !/^[0-9a-f-]{36}$/i.test(editorId)) {
    return text(env, request, 'Identificador de editor no válido.', 400)
  }
  const leaseId = `${auth.uid}:${editorId ?? 'legacy'}`
  try {
    if (request.method === 'DELETE') {
      await unlockDriveFile(env, workspaceId, fileId, leaseId)
      return new Response(null, { status: 204, headers: cors(env, request) })
    }
    const locked = await lockDriveFile(env, workspaceId, fileId, leaseId)
    return json(env, request, { locked })
  } catch (error) {
    console.error('[openqomu-drive] lock', describeError(error))
    return text(env, request, 'No se pudo bloquear el documento en Drive.', 502)
  }
}

async function handleDriveTick(env: Env, request: Request): Promise<Response> {
  const secret = request.headers.get('x-admin-secret') ?? ''
  if (!env.ADMIN_SYNC_SECRET || secret !== env.ADMIN_SYNC_SECRET) {
    return text(env, request, 'No autorizado.', 401)
  }
  const summary = await runDriveCycle(env)
  return json(env, request, summary)
}

/** Ciclo de sincronización para el cron del Worker (no-op sin conexiones). */
export async function runScheduledDriveCycle(env: Env): Promise<void> {
  if (!supabaseConfigured(env)) return
  await runDriveCycle(env)
}

/** Punto de entrada del backend Supabase; el Worker ya filtró OPTIONS y /health. */
export async function handleSupabaseFetch(env: Env, request: Request): Promise<Response> {
  const url = new URL(request.url)

  if (url.pathname === '/admin/members' && request.method === 'POST') {
    return handleSyncMembers(env, request)
  }

  if (url.pathname === '/admin/drive/tick' && request.method === 'POST') {
    return handleDriveTick(env, request)
  }

  if (url.pathname === '/drive/callback' && request.method === 'GET') {
    return handleDriveCallback(env, request)
  }

  const filesMatch = url.pathname.match(WORKSPACE_FILES)
  if (filesMatch) {
    if (request.method !== 'GET') return text(env, request, 'Method not allowed', 405)
    return handleListFiles(env, request, filesMatch[1])
  }

  const foldersMatch = url.pathname.match(WORKSPACE_FOLDERS)
  if (foldersMatch) {
    if (request.method === 'GET') return handleListFolders(env, request, foldersMatch[1])
    if (request.method === 'POST') return handleCreateFolder(env, request, foldersMatch[1])
    return text(env, request, 'Method not allowed', 405)
  }

  const folderMatch = url.pathname.match(WORKSPACE_FOLDER)
  if (folderMatch) {
    if (request.method === 'PATCH') {
      return handleUpdateFolder(env, request, folderMatch[1], folderMatch[2])
    }
    if (request.method === 'DELETE') {
      return handleDeleteFolder(env, request, folderMatch[1], folderMatch[2])
    }
    return text(env, request, 'Method not allowed', 405)
  }

  const driveMatch = url.pathname.match(WORKSPACE_DRIVE)
  if (driveMatch) {
    const [, driveWorkspace, action] = driveMatch
    if (action === 'status' && request.method === 'GET') {
      return handleDriveStatus(env, request, driveWorkspace)
    }
    if (action === 'connect' && request.method === 'POST') {
      return handleDriveConnect(env, request, driveWorkspace)
    }
    if (action === 'root' && request.method === 'POST') {
      return handleDriveRoot(env, request, driveWorkspace)
    }
    if (action === 'sync' && request.method === 'POST') {
      return handleDriveSync(env, request, driveWorkspace)
    }
    if (action === 'disconnect' && request.method === 'POST') {
      return handleDriveDisconnect(env, request, driveWorkspace)
    }
    return text(env, request, 'Method not allowed', 405)
  }

  const match = url.pathname.match(WORKSPACE_FILE)
  if (!match) return text(env, request, 'Not found', 404)
  const [, workspaceId, fileId, suffix] = match
  if (suffix === '/drive-lock') {
    if (request.method !== 'POST' && request.method !== 'DELETE') {
      return text(env, request, 'Method not allowed', 405)
    }
    return handleDriveLock(env, request, workspaceId, fileId)
  }
  if (suffix === '/text') {
    if (request.method === 'GET') return handleReadText(env, request, workspaceId, fileId)
    if (request.method !== 'PUT') return text(env, request, 'Method not allowed', 405)
    return handleUpdateText(env, request, workspaceId, fileId)
  }
  if (suffix === '/url') {
    if (request.method !== 'GET') return text(env, request, 'Method not allowed', 405)
    return handleUrl(env, request, workspaceId, fileId)
  }
  switch (request.method) {
    case 'POST':
      return handleUpload(env, request, workspaceId, fileId)
    case 'PATCH':
      return handleUpdateFile(env, request, workspaceId, fileId)
    case 'DELETE':
      return handleDeleteFile(env, request, workspaceId, fileId)
    default:
      return text(env, request, 'Method not allowed', 405)
  }
}
