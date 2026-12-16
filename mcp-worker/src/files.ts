import { AwsClient } from 'aws4fetch'
import {
  NotFoundError,
  ValidationError,
  mapFile,
  type FileMeta,
} from './domain'
import type { Env } from './env'
import {
  commitWrites,
  createDocument,
  getDocument,
  getGoogleAccessToken,
  listCollection,
} from './firestore'

export type FileBackend = 'firestore' | 'storage' | 's3' | 'supabase'

const MAX_FILE_SIZE = 25 * 1024 * 1024
const FREE_FILE_SIZE_LIMIT = 700 * 1024
const BLOCKED_EXTENSIONS = [
  'exe',
  'bat',
  'cmd',
  'com',
  'msi',
  'scr',
  'ps1',
  'vbs',
  'dll',
  'jar',
] as const

export interface UploadInput {
  name: string
  contentType?: string
  contentBase64: string
  uploadedBy: string
}

export interface UploadedFile {
  file: FileMeta
  /** Borra el archivo recién subido si después falla la tarea. */
  cleanup(): Promise<void>
}

export function resolveFileBackend(env: Env): FileBackend {
  const configured = env.FILE_STORAGE?.trim().toLowerCase()
  if (configured) {
    if (
      configured === 'firestore' ||
      configured === 'storage' ||
      configured === 's3' ||
      configured === 'supabase'
    ) {
      return configured
    }
    throw new ValidationError(
      'FILE_STORAGE debe ser firestore, storage, s3 o supabase.',
    )
  }
  if (env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY) return 'supabase'
  if (env.FIREBASE_STORAGE_BUCKET?.trim()) return 'storage'
  if (env.S3_ENDPOINT && env.S3_ACCESS_KEY_ID && env.S3_SECRET_ACCESS_KEY) return 's3'
  return 'firestore'
}

export function sanitizeFileName(name: string): string {
  const base = name.split(/[/\\]/).pop() ?? 'archivo'
  const cleaned = base
    .normalize('NFC')
    .replace(/[\u0000-\u001f<>:"|?*]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
  return (cleaned || 'archivo').slice(0, 120)
}

function extensionOf(name: string): string {
  const clean = sanitizeFileName(name)
  const dot = clean.lastIndexOf('.')
  return dot === -1 ? '' : clean.slice(dot + 1).toLowerCase()
}

function validateUpload(input: {
  name: string
  size: number
  backend: FileBackend
}): void {
  const name = input.name.trim()
  if (!name) throw new ValidationError('El archivo necesita un nombre.')
  if (name.length > 120) throw new ValidationError('El nombre es demasiado largo.')
  if (!Number.isFinite(input.size) || input.size <= 0) {
    throw new ValidationError('El archivo está vacío.')
  }
  if (input.size > MAX_FILE_SIZE) {
    throw new ValidationError('El archivo supera el límite de 25 MB.')
  }
  if ((BLOCKED_EXTENSIONS as readonly string[]).includes(extensionOf(name))) {
    throw new ValidationError('Por seguridad no se permiten archivos ejecutables.')
  }
  if (input.backend === 'firestore' && input.size > FREE_FILE_SIZE_LIMIT) {
    throw new ValidationError(
      'El modo Firestore admite archivos de hasta 700 KB. Configura otro backend de archivos en el Worker MCP.',
    )
  }
}

function decodeBase64(input: string): { bytes: Uint8Array; base64: string } {
  let raw = input.trim()
  if (raw.startsWith('data:')) {
    const comma = raw.indexOf(',')
    if (comma !== -1) raw = raw.slice(comma + 1)
  }
  raw = raw.replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/')
  if (!raw) throw new ValidationError('El archivo está vacío.')
  try {
    const binary = atob(raw)
    const bytes = new Uint8Array(binary.length)
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index)
    }
    return { bytes, base64: raw }
  } catch {
    throw new ValidationError('El contenido no es base64 válido.')
  }
}

function storagePath(workspaceId: string, fileId: string, name: string): string {
  return `workspaces/${workspaceId}/${fileId}-${sanitizeFileName(name)}`
}

function fileMeta(input: {
  id: string
  workspaceId: string
  name: string
  size: number
  contentType: string
  uploadedBy: string
  now: string
  url?: string
}): FileMeta {
  return {
    id: input.id,
    workspaceId: input.workspaceId,
    name: input.name,
    size: input.size,
    contentType: input.contentType,
    uploadedBy: input.uploadedBy,
    createdAt: input.now,
    url: input.url ?? '',
    trashedAt: null,
  }
}

function metadataFields(input: {
  name: string
  size: number
  contentType: string
  uploadedBy: string
  now: string
  path: string
  url: string
  backend: FileBackend
}): Record<string, unknown> {
  return {
    name: input.name,
    path: input.path,
    url: input.url,
    size: input.size,
    contentType: input.contentType,
    uploadedBy: input.uploadedBy,
    createdAt: input.now,
    updatedAt: input.now,
    folderId: null,
    trashedAt: null,
    backend: input.backend,
  }
}

async function deleteFirestoreFile(env: Env, workspaceId: string, fileId: string) {
  const path = `workspaces/${workspaceId}/files/${fileId}`
  await commitWrites(env, [], [
    { path },
    { path: `${path}/data/main` },
  ])
}

async function uploadFirestore(
  env: Env,
  workspaceId: string,
  input: {
    name: string
    size: number
    bytes: Uint8Array
    base64: string
    contentType: string
    uploadedBy: string
  },
): Promise<UploadedFile> {
  const id = crypto.randomUUID()
  const now = new Date().toISOString()
  const meta = fileMeta({
    id,
    workspaceId,
    name: input.name,
    size: input.size,
    contentType: input.contentType,
    uploadedBy: input.uploadedBy,
    now,
  })
  const metadata = metadataFields({
    ...input,
    now,
    path: `firestore://${id}`,
    url: '',
    backend: 'firestore',
  })
  const path = `workspaces/${workspaceId}/files/${id}`
  const dataPath = `${path}/data/main`
  const content = {
    data: `data:${input.contentType};base64,${input.base64}`,
    size: input.size,
  }
  await commitWrites(
    env,
    [
      { path, data: metadata, fieldPaths: Object.keys(metadata) },
      { path: dataPath, data: content, fieldPaths: Object.keys(content) },
    ],
  )
  return {
    file: meta,
    cleanup: () => deleteFirestoreFile(env, workspaceId, id),
  }
}

function storageBucket(env: Env): string {
  const bucket = env.FIREBASE_STORAGE_BUCKET?.trim()
  if (!bucket) throw new ValidationError('Falta FIREBASE_STORAGE_BUCKET para el backend storage.')
  return bucket
}

async function storageFetch(
  env: Env,
  url: string,
  init: RequestInit,
): Promise<Response> {
  const token = await getGoogleAccessToken(
    env,
    'https://www.googleapis.com/auth/devstorage.read_write',
  )
  return fetch(url, {
    ...init,
    headers: { ...(init.headers ?? {}), authorization: `Bearer ${token}` },
  })
}

async function deleteStorageFile(env: Env, path: string): Promise<void> {
  const bucket = storageBucket(env)
  const response = await storageFetch(
    env,
    `https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(bucket)}/o/${encodeURIComponent(path)}`,
    { method: 'DELETE' },
  )
  if (!response.ok && response.status !== 404) {
    throw new Error(`Storage delete falló (${response.status}).`)
  }
}

async function uploadStorage(
  env: Env,
  workspaceId: string,
  input: {
    name: string
    size: number
    bytes: Uint8Array
    contentType: string
    uploadedBy: string
  },
): Promise<UploadedFile> {
  const bucket = storageBucket(env)
  const id = crypto.randomUUID()
  const now = new Date().toISOString()
  const path = storagePath(workspaceId, id, input.name)
  const upload = await storageFetch(
    env,
    `https://storage.googleapis.com/upload/storage/v1/b/${encodeURIComponent(bucket)}/o?uploadType=media&name=${encodeURIComponent(path)}`,
    {
      method: 'POST',
      headers: { 'content-type': input.contentType },
      body: input.bytes,
    },
  )
  if (!upload.ok) {
    const detail = await upload.text().catch(() => '')
    throw new Error(`Storage upload falló (${upload.status}): ${detail.slice(0, 300)}`)
  }
  const downloadToken = crypto.randomUUID()
  const metadata = await storageFetch(
    env,
    `https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(bucket)}/o/${encodeURIComponent(path)}?updateMask=metadata`,
    {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ metadata: { firebaseStorageDownloadTokens: downloadToken } }),
    },
  )
  if (!metadata.ok) {
    await deleteStorageFile(env, path).catch(() => undefined)
    const detail = await metadata.text().catch(() => '')
    throw new Error(`Storage metadata falló (${metadata.status}): ${detail.slice(0, 300)}`)
  }
  const url = `https://firebasestorage.googleapis.com/v0/b/${encodeURIComponent(bucket)}/o/${encodeURIComponent(path)}?alt=media&token=${downloadToken}`
  const meta = fileMeta({
    id,
    workspaceId,
    name: input.name,
    size: input.size,
    contentType: input.contentType,
    uploadedBy: input.uploadedBy,
    now,
    url,
  })
  const fields = metadataFields({
    ...input,
    now,
    path,
    url,
    backend: 'storage',
  })
  try {
    await createDocument(env, `workspaces/${workspaceId}`, 'files', id, fields)
  } catch (error) {
    await deleteStorageFile(env, path).catch(() => undefined)
    throw error
  }
  return {
    file: meta,
    cleanup: async () => {
      await deleteStorageFile(env, path).catch(() => undefined)
      await deleteFirestoreFile(env, workspaceId, id).catch(() => undefined)
    },
  }
}

function s3Config(env: Env) {
  const endpoint = env.S3_ENDPOINT?.trim()
  const region = env.S3_REGION?.trim()
  const bucket = env.S3_BUCKET?.trim()
  const accessKeyId = env.S3_ACCESS_KEY_ID?.trim()
  const secretAccessKey = env.S3_SECRET_ACCESS_KEY?.trim()
  if (!endpoint || !region || !accessKeyId || !secretAccessKey) {
    throw new ValidationError(
      'Falta configurar S3_ENDPOINT, S3_REGION, S3_ACCESS_KEY_ID y S3_SECRET_ACCESS_KEY.',
    )
  }
  return { endpoint: endpoint.replace(/\/+$/, ''), region, bucket, accessKeyId, secretAccessKey }
}

function s3Url(env: Env, key: string): string {
  const config = s3Config(env)
  const encodedKey = key
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/')
  return config.bucket
    ? `${config.endpoint}/${encodeURIComponent(config.bucket)}/${encodedKey}`
    : `${config.endpoint}/${encodedKey}`
}

function s3Client(env: Env): AwsClient {
  const config = s3Config(env)
  return new AwsClient({
    accessKeyId: config.accessKeyId,
    secretAccessKey: config.secretAccessKey,
    service: 's3',
    region: config.region,
  })
}

async function deleteS3File(env: Env, key: string): Promise<void> {
  const response = await s3Client(env).fetch(s3Url(env, key), { method: 'DELETE' })
  if (!response.ok && response.status !== 404) {
    throw new Error(`S3 delete falló (${response.status}).`)
  }
}

async function uploadS3(
  env: Env,
  workspaceId: string,
  input: {
    name: string
    size: number
    bytes: Uint8Array
    contentType: string
    uploadedBy: string
  },
): Promise<UploadedFile> {
  s3Config(env)
  const id = crypto.randomUUID()
  const now = new Date().toISOString()
  const key = `workspaces/${workspaceId}/${id}`
  const response = await s3Client(env).fetch(s3Url(env, key), {
    method: 'PUT',
    body: input.bytes,
    headers: {
      'content-type': input.contentType,
      'content-disposition': `inline; filename*=UTF-8''${encodeURIComponent(input.name)}`,
    },
  })
  if (!response.ok) {
    const detail = await response.text().catch(() => '')
    throw new Error(`S3 upload falló (${response.status}): ${detail.slice(0, 300)}`)
  }
  const meta = fileMeta({
    id,
    workspaceId,
    name: input.name,
    size: input.size,
    contentType: input.contentType,
    uploadedBy: input.uploadedBy,
    now,
  })
  const fields = metadataFields({
    ...input,
    now,
    path: `s3://${workspaceId}/${id}`,
    url: '',
    backend: 's3',
  })
  try {
    await createDocument(env, `workspaces/${workspaceId}`, 'files', id, fields)
  } catch (error) {
    await deleteS3File(env, key).catch(() => undefined)
    throw error
  }
  return {
    file: meta,
    cleanup: async () => {
      await deleteS3File(env, key).catch(() => undefined)
      await deleteFirestoreFile(env, workspaceId, id).catch(() => undefined)
    },
  }
}

function supabaseConfig(env: Env): { url: string; key: string } {
  const url = env.SUPABASE_URL?.trim().replace(/\/+$/, '')
  const key = env.SUPABASE_SERVICE_ROLE_KEY?.trim()
  if (!url || !key) {
    throw new ValidationError(
      'Falta configurar SUPABASE_URL y SUPABASE_SERVICE_ROLE_KEY.',
    )
  }
  return { url, key }
}

function supabaseHeaders(key: string, extra: Record<string, string> = {}) {
  return {
    apikey: key,
    authorization: `Bearer ${key}`,
    ...extra,
  }
}

function supabaseObjectPath(workspaceId: string, fileId: string): string {
  return `${encodeURIComponent(workspaceId)}/${encodeURIComponent(fileId)}`
}

async function deleteSupabaseFile(
  env: Env,
  workspaceId: string,
  fileId: string,
): Promise<void> {
  const { url, key } = supabaseConfig(env)
  await fetch(
    `${url}/rest/v1/files?id=eq.${encodeURIComponent(fileId)}&workspace_id=eq.${encodeURIComponent(workspaceId)}`,
    { method: 'DELETE', headers: supabaseHeaders(key) },
  ).catch(() => undefined)
  await fetch(
    `${url}/storage/v1/object/files/${supabaseObjectPath(workspaceId, fileId)}`,
    { method: 'DELETE', headers: supabaseHeaders(key) },
  ).catch(() => undefined)
}

async function uploadSupabase(
  env: Env,
  workspaceId: string,
  input: {
    name: string
    size: number
    bytes: Uint8Array
    contentType: string
    uploadedBy: string
  },
): Promise<UploadedFile> {
  const { url, key } = supabaseConfig(env)
  const id = crypto.randomUUID().replace(/-/g, '')
  const now = new Date().toISOString()
  const object = await fetch(
    `${url}/storage/v1/object/files/${supabaseObjectPath(workspaceId, id)}`,
    {
      method: 'POST',
      headers: supabaseHeaders(key, {
        'content-type': input.contentType,
        'x-upsert': 'true',
        'cache-control': '3600',
      }),
      body: input.bytes,
    },
  )
  if (!object.ok) {
    const detail = await object.text().catch(() => '')
    throw new Error(`Supabase Storage falló (${object.status}): ${detail.slice(0, 300)}`)
  }
  const row = {
    id,
    workspace_id: workspaceId,
    name: input.name,
    path: `supabase://${workspaceId}/${id}`,
    size: input.size,
    content_type: input.contentType,
    uploaded_by: input.uploadedBy,
    created_at: now,
    updated_at: now,
    folder_id: null,
    trashed_at: null,
    backend: 'supabase',
  }
  const insert = await fetch(`${url}/rest/v1/files`, {
    method: 'POST',
    headers: supabaseHeaders(key, {
      'content-type': 'application/json',
      prefer: 'return=representation',
    }),
    body: JSON.stringify(row),
  })
  if (!insert.ok) {
    await deleteSupabaseFile(env, workspaceId, id)
    const detail = await insert.text().catch(() => '')
    throw new Error(`Supabase files falló (${insert.status}): ${detail.slice(0, 300)}`)
  }
  const meta = fileMeta({
    id,
    workspaceId,
    name: input.name,
    size: input.size,
    contentType: input.contentType,
    uploadedBy: input.uploadedBy,
    now,
  })
  return {
    file: meta,
    cleanup: () => deleteSupabaseFile(env, workspaceId, id),
  }
}

export async function uploadWorkspaceFile(
  env: Env,
  workspaceId: string,
  rawInput: UploadInput,
): Promise<UploadedFile> {
  const backend = resolveFileBackend(env)
  const name = sanitizeFileName(rawInput.name.trim())
  const { bytes, base64 } = decodeBase64(rawInput.contentBase64)
  validateUpload({ name, size: bytes.byteLength, backend })
  const contentType = rawInput.contentType?.trim() || 'application/octet-stream'
  if (contentType.length > 120) throw new ValidationError('El tipo MIME es demasiado largo.')
  const input = {
    name,
    size: bytes.byteLength,
    bytes,
    base64,
    contentType,
    uploadedBy: rawInput.uploadedBy,
  }
  if (backend === 'supabase') return uploadSupabase(env, workspaceId, input)
  if (backend === 'storage') return uploadStorage(env, workspaceId, input)
  if (backend === 's3') return uploadS3(env, workspaceId, input)
  return uploadFirestore(env, workspaceId, input)
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback
}

function mapSupabaseFile(
  workspaceId: string,
  row: Record<string, unknown>,
): FileMeta {
  const trashedAt = row.trashed_at
  return {
    id: asString(row.id),
    workspaceId,
    name: asString(row.name, 'archivo'),
    size: Number(row.size) || 0,
    contentType: asString(row.content_type, 'application/octet-stream'),
    uploadedBy: asString(row.uploaded_by),
    createdAt: asString(row.created_at, new Date().toISOString()),
    url: '',
    trashedAt: typeof trashedAt === 'string' && trashedAt ? trashedAt : null,
  }
}

function supabaseReadable(env: Env): boolean {
  return Boolean(env.SUPABASE_URL?.trim() && env.SUPABASE_SERVICE_ROLE_KEY?.trim())
}

export async function listWorkspaceFiles(
  env: Env,
  workspaceId: string,
): Promise<FileMeta[]> {
  if (resolveFileBackend(env) === 'supabase' && supabaseReadable(env)) {
    const { url, key } = supabaseConfig(env)
    const response = await fetch(
      `${url}/rest/v1/files?workspace_id=eq.${encodeURIComponent(workspaceId)}&select=*&order=created_at.desc`,
      { headers: supabaseHeaders(key) },
    )
    if (!response.ok) {
      throw new Error(`No se pudieron listar los archivos (${response.status}).`)
    }
    return ((await response.json()) as Array<Record<string, unknown>>)
      .map((row) => mapSupabaseFile(workspaceId, row))
      .filter((file) => !file.trashedAt)
  }
  const documents = await listCollection<Record<string, unknown>>(
    env,
    `workspaces/${workspaceId}`,
    'files',
    ['name', 'size', 'contentType', 'uploadedBy', 'createdAt', 'url', 'trashedAt'],
  )
  return documents
    .map((document) => mapFile(document.id, workspaceId, document.data))
    .filter((file) => !file.trashedAt)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}

export async function getWorkspaceFile(
  env: Env,
  workspaceId: string,
  fileId: string,
): Promise<FileMeta | null> {
  if (resolveFileBackend(env) === 'supabase' && supabaseReadable(env)) {
    const { url, key } = supabaseConfig(env)
    const response = await fetch(
      `${url}/rest/v1/files?id=eq.${encodeURIComponent(fileId)}&workspace_id=eq.${encodeURIComponent(workspaceId)}&select=*`,
      { headers: supabaseHeaders(key) },
    )
    if (!response.ok) {
      throw new Error(`No se pudo leer el archivo (${response.status}).`)
    }
    const rows = (await response.json()) as Array<Record<string, unknown>>
    return rows[0] ? mapSupabaseFile(workspaceId, rows[0]) : null
  }
  const path = `workspaces/${workspaceId}/files/${fileId}`
  const document = await getDocument<Record<string, unknown>>(env, path)
  return document ? mapFile(document.id, workspaceId, document.data) : null
}

export async function requireWorkspaceFile(
  env: Env,
  workspaceId: string,
  fileId: string,
): Promise<FileMeta> {
  const file = await getWorkspaceFile(env, workspaceId, fileId)
  if (!file) throw new NotFoundError('El archivo no existe.')
  if (file.trashedAt) throw new ValidationError('El archivo está en la papelera.')
  return file
}
