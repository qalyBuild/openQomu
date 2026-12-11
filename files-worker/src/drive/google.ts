import type { Env } from '../env'
import type { DriveKind } from './state'
import { exportMimeFor } from './state'

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth'
const TOKEN_URL = 'https://oauth2.googleapis.com/token'
const API = 'https://www.googleapis.com/drive/v3'
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3'
export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive'

export const FILE_FIELDS =
  'id,name,mimeType,version,modifiedTime,size,md5Checksum,parents,trashed,contentRestrictions,capabilities,appProperties'

export class DriveError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly reason = '',
  ) {
    super(message)
    this.name = 'DriveError'
  }
}

export interface DriveTokens {
  accessToken: string
  refreshToken: string | null
  expiresIn: number
}

export function authorizeUrl(env: Env, state: string): string {
  const url = new URL(AUTH_URL)
  url.searchParams.set('client_id', env.GOOGLE_CLIENT_ID ?? '')
  url.searchParams.set('redirect_uri', env.GOOGLE_REDIRECT_URI ?? '')
  url.searchParams.set('response_type', 'code')
  url.searchParams.set('scope', `${DRIVE_SCOPE} openid email`)
  url.searchParams.set('access_type', 'offline')
  url.searchParams.set('prompt', 'consent')
  url.searchParams.set('include_granted_scopes', 'true')
  url.searchParams.set('state', state)
  return url.toString()
}

async function tokenRequest(env: Env, body: Record<string, string>): Promise<DriveTokens> {
  const response = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: env.GOOGLE_CLIENT_ID ?? '',
      client_secret: env.GOOGLE_CLIENT_SECRET ?? '',
      ...body,
    }),
  })
  const payload = (await response.json().catch(() => ({}))) as {
    access_token?: string
    refresh_token?: string
    expires_in?: number
    error?: string
    error_description?: string
  }
  if (!response.ok || !payload.access_token) {
    const detail = payload.error_description ?? payload.error ?? `HTTP ${response.status}`
    throw new DriveError(`Google rechazó el token: ${detail}`, response.status, payload.error ?? '')
  }
  return {
    accessToken: payload.access_token,
    refreshToken: payload.refresh_token ?? null,
    expiresIn: payload.expires_in ?? 3600,
  }
}

export function exchangeCode(env: Env, code: string): Promise<DriveTokens> {
  return tokenRequest(env, {
    code,
    grant_type: 'authorization_code',
    redirect_uri: env.GOOGLE_REDIRECT_URI ?? '',
  })
}

export async function refreshAccessToken(env: Env, refreshToken: string): Promise<string> {
  const tokens = await tokenRequest(env, {
    refresh_token: refreshToken,
    grant_type: 'refresh_token',
  })
  return tokens.accessToken
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** Llamada autenticada con un reintento en cuotas y errores de servidor. */
async function request(token: string, url: string, init: RequestInit = {}): Promise<Response> {
  const attempt = async (): Promise<Response> => {
    const response = await fetch(url, {
      ...init,
      headers: { authorization: `Bearer ${token}`, ...(init.headers as Record<string, string>) },
    })
    if (response.status === 429 || response.status >= 500) throw new DriveError('Cuota', response.status)
    if (!response.ok) {
      const detail = await response.text().catch(() => '')
      throw new DriveError(detail || `Drive respondió ${response.status}`, response.status)
    }
    return response
  }
  try {
    return await attempt()
  } catch (error) {
    if (error instanceof DriveError && (error.status === 429 || error.status >= 500)) {
      await pause(700)
      return attempt()
    }
    throw error
  }
}

export async function driveJson<T>(token: string, path: string): Promise<T> {
  const response = await request(token, `${API}${path}`)
  return (await response.json()) as T
}

export interface DriveFile {
  id: string
  name: string
  mimeType: string
  version?: string
  modifiedTime?: string
  size?: string
  md5Checksum?: string
  parents?: string[]
  trashed?: boolean
  contentRestrictions?: Array<{ readOnly?: boolean; reason?: string }>
  appProperties?: Record<string, string>
}

export function getFile(token: string, fileId: string): Promise<DriveFile> {
  return driveJson<DriveFile>(
    token,
    `/files/${encodeURIComponent(fileId)}?fields=${FILE_FIELDS}&supportsAllDrives=true`,
  )
}

export async function getAccountEmail(token: string): Promise<string> {
  const about = await driveJson<{ user?: { emailAddress?: string } }>(
    token,
    '/about?fields=user(emailAddress)',
  )
  return about.user?.emailAddress ?? ''
}

export function getStartPageToken(token: string): Promise<string> {
  return driveJson<{ startPageToken: string }>(token, '/changes/startPageToken').then(
    (payload) => payload.startPageToken,
  )
}

export interface DriveChange {
  fileId: string
  removed?: boolean
  file?: DriveFile
}

export interface ChangesPage {
  changes: DriveChange[]
  nextPageToken?: string
  newStartPageToken?: string
}

export function listChanges(token: string, pageToken: string, pageSize: number): Promise<ChangesPage> {
  return driveJson<ChangesPage>(
    token,
    `/changes?pageToken=${encodeURIComponent(pageToken)}&pageSize=${pageSize}&includeRemoved=true` +
      `&fields=nextPageToken,newStartPageToken,changes(fileId,removed,file(${FILE_FIELDS}))`,
  )
}

export async function listChildren(token: string, folderId: string): Promise<DriveFile[]> {
  const files: DriveFile[] = []
  // En las consultas de Drive, las barras invertidas y las comillas simples
  // se escapan en ese orden para no dejar el literal abierto.
  const escapedFolder = folderId.replace(/\\/g, '\\\\').replace(/'/g, "\\'")
  let pageToken: string | undefined
  do {
    const query = new URLSearchParams({
      q: `'${escapedFolder}' in parents and trashed = false`,
      fields: `nextPageToken,files(${FILE_FIELDS})`,
      pageSize: '100',
      supportsAllDrives: 'true',
      includeItemsFromAllDrives: 'true',
    })
    if (pageToken) query.set('pageToken', pageToken)
    const page = await driveJson<{ files?: DriveFile[]; nextPageToken?: string }>(
      token,
      `/files?${query.toString()}`,
    )
    files.push(...(page.files ?? []))
    pageToken = page.nextPageToken
  } while (pageToken)
  return files
}

async function blob(response: Response): Promise<Uint8Array> {
  return new Uint8Array(await response.arrayBuffer())
}

export async function downloadFile(token: string, fileId: string): Promise<Uint8Array> {
  const response = await request(
    token,
    `${API}/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`,
  )
  return blob(response)
}

/** Exporta un editor nativo. Google limita el export a 10 MB. */
export async function exportFile(
  token: string,
  fileId: string,
  kind: DriveKind,
): Promise<Uint8Array> {
  const mimeType = exportMimeFor(kind)
  if (!mimeType) throw new DriveError('Este tipo no se exporta.', 400)
  const response = await request(
    token,
    `${API}/files/${encodeURIComponent(fileId)}/export?mimeType=${encodeURIComponent(mimeType)}`,
  )
  return blob(response)
}

export async function updateMedia(
  token: string,
  fileId: string,
  body: Uint8Array,
  contentType: string,
): Promise<DriveFile> {
  const response = await request(
    token,
    `${UPLOAD}/files/${encodeURIComponent(fileId)}?uploadType=media&fields=${FILE_FIELDS}`,
    {
      method: 'PATCH',
      headers: { 'content-type': contentType },
      body,
    },
  )
  return (await response.json()) as DriveFile
}

export async function updateMetadata(
  token: string,
  fileId: string,
  patch: Record<string, unknown>,
): Promise<DriveFile> {
  const response = await request(
    token,
    `${API}/files/${encodeURIComponent(fileId)}?fields=${FILE_FIELDS}&supportsAllDrives=true`,
    {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(patch),
    },
  )
  return (await response.json()) as DriveFile
}

export async function createFolder(
  token: string,
  name: string,
  parentId: string,
): Promise<DriveFile> {
  const response = await request(token, `${API}/files?fields=${FILE_FIELDS}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      name,
      mimeType: 'application/vnd.google-apps.folder',
      parents: [parentId],
    }),
  })
  return (await response.json()) as DriveFile
}

/** Cuerpo multipart/related que usa Drive para metadatos + contenido. */
async function multipart(
  metadata: Record<string, unknown>,
  body: Uint8Array,
  contentType: string,
): Promise<{ boundary: string; payload: Uint8Array }> {
  const boundary = `openqomu${crypto.randomUUID().replace(/-/g, '')}`
  const payload = new Uint8Array(
    await new Blob([
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n`,
      JSON.stringify(metadata),
      `\r\n--${boundary}\r\nContent-Type: ${contentType}\r\n\r\n`,
      body,
      `\r\n--${boundary}--`,
    ]).arrayBuffer(),
  )
  return { boundary, payload }
}

/**
 * Crea un archivo en Drive. Con `convertTo` se convierte a editor nativo:
 * es la vía de la aplicación → Doc y reemplaza el contenido completo.
 */
export async function createFile(
  token: string,
  input: {
    name: string
    parentId: string
    body: Uint8Array
    contentType: string
    convertTo?: string
    appProperties?: Record<string, string>
  },
): Promise<DriveFile> {
  const metadata: Record<string, unknown> = { name: input.name, parents: [input.parentId] }
  if (input.convertTo) metadata.mimeType = input.convertTo
  if (input.appProperties) metadata.appProperties = input.appProperties
  const { boundary, payload } = await multipart(metadata, input.body, input.contentType)
  const response = await request(
    token,
    `${UPLOAD}/files?uploadType=multipart&fields=${FILE_FIELDS}`,
    {
      method: 'POST',
      headers: { 'content-type': `multipart/related; boundary=${boundary}` },
      body: payload,
    },
  )
  return (await response.json()) as DriveFile
}

/**
 * Reemplaza el contenido de un Doc nativo subiendo markdown y convirtiendo.
 * Google documenta que en un `update` con conversión se sustituye todo el
 * documento; por eso el llamante comprueba antes `version`/`revisionId`.
 */
export async function replaceNativeContent(
  token: string,
  fileId: string,
  body: Uint8Array,
  contentType: string,
  convertTo: string,
): Promise<DriveFile> {
  const { boundary, payload } = await multipart({ mimeType: convertTo }, body, contentType)
  const response = await request(
    token,
    `${UPLOAD}/files/${encodeURIComponent(fileId)}?uploadType=multipart&fields=${FILE_FIELDS}`,
    {
      method: 'PATCH',
      headers: { 'content-type': `multipart/related; boundary=${boundary}` },
      body: payload,
    },
  )
  return (await response.json()) as DriveFile
}

export async function copyFile(
  token: string,
  fileId: string,
  name: string,
  parentId: string,
): Promise<DriveFile> {
  const response = await request(token, `${API}/files/${encodeURIComponent(fileId)}/copy?fields=${FILE_FIELDS}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name, parents: [parentId] }),
  })
  return (await response.json()) as DriveFile
}

/** Candado visible en Drive mientras alguien edita en la aplicación. */
export async function setContentRestriction(
  token: string,
  fileId: string,
  readOnly: boolean,
  reason: string,
): Promise<void> {
  await updateMetadata(token, fileId, {
    contentRestrictions: [{ readOnly, reason: readOnly ? reason : undefined }],
  })
}

export function driveKindOfMime(mimeType: string): DriveKind {
  if (mimeType === 'application/vnd.google-apps.folder') return 'folder'
  if (mimeType === 'application/vnd.google-apps.document') return 'doc'
  if (mimeType === 'application/vnd.google-apps.spreadsheet') return 'sheet'
  if (mimeType === 'application/vnd.google-apps.presentation') return 'slides'
  if (
    mimeType ===
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  ) {
    return 'docx'
  }
  return 'binary'
}

/**
 * Mueve a la papelera o la restaura. `trashed` solo vale en My Drive: un
 * Shared Drive exige `files.delete` y no se puede deshacer por API.
 */
export function setTrashed(token: string, fileId: string, trashed: boolean): Promise<DriveFile> {
  return updateMetadata(token, fileId, { trashed })
}
