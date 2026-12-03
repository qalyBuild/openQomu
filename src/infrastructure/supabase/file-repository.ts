import type {
  FileRepository,
  FileUpdate,
  Subscriber,
  Unsubscribe,
  UploadFile,
  UploadOptions,
} from '@/domain/ports'
import type { FileMeta } from '@/domain/entities/chat'
import { ValidationError } from '@/domain/errors'
import { validateUpload } from '@/domain/services/file-service'
import { getFirebaseAuth } from '@/infrastructure/firebase/client'

/**
 * Archivos respaldados por Supabase (metadatos en tablas, binarios en Storage).
 * El Worker de archivos hace de intermediario: firma URLs y comprueba la
 * membresía del espacio; el navegador nunca habla con Supabase directamente.
 */
const BASE = (import.meta.env.VITE_FILES_URL ?? '').replace(/\/+$/, '')
const POLL_MS = 15_000
const URL_TTL_MARGIN_MS = 5 * 60_000

const listeners = new Map<string, Set<() => void>>()

function workerUrl(): string {
  if (!BASE) {
    throw new ValidationError(
      'Falta VITE_FILES_URL. Configura el Worker de archivos de Supabase.',
    )
  }
  return BASE
}

async function authHeader(): Promise<string> {
  const user = getFirebaseAuth().currentUser
  if (!user) throw new ValidationError('Inicia sesión para acceder a los archivos.')
  return `Bearer ${await user.getIdToken()}`
}

async function errorMessage(response: Response, fallback: string): Promise<string> {
  const detail = await response.text().catch(() => '')
  return detail.trim() || fallback
}

function emit(workspaceId: string) {
  listeners.get(workspaceId)?.forEach((listener) => listener())
}

function validateName(name: string): string {
  const trimmed = name.trim()
  if (!trimmed) throw new ValidationError('El nombre no puede estar vacío.')
  if (trimmed.length > 120) throw new ValidationError('El nombre es demasiado largo.')
  return trimmed
}

function uploadObject(
  workspaceId: string,
  file: UploadFile,
  fileId: string,
  folderId: string | null,
  token: string,
  onProgress?: (percent: number) => void,
): Promise<FileMeta> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest()
    request.open('POST', `${workerUrl()}/files/${encodeURIComponent(workspaceId)}/${fileId}`)
    request.setRequestHeader('authorization', token)
    request.setRequestHeader('content-type', file.contentType || 'application/octet-stream')
    request.setRequestHeader('x-file-name', encodeURIComponent(file.name))
    if (folderId) request.setRequestHeader('x-folder-id', folderId)
    request.upload.onprogress = (event) => {
      if (!event.lengthComputable || event.total === 0) return
      onProgress?.(Math.min(99, Math.round((event.loaded / event.total) * 100)))
    }
    request.onload = () => {
      if (request.status >= 200 && request.status < 300) {
        try {
          const payload = JSON.parse(request.responseText) as { file: FileMeta }
          onProgress?.(100)
          resolve(payload.file)
        } catch {
          reject(new ValidationError('El Worker devolvió una respuesta inválida.'))
        }
        return
      }
      reject(
        new ValidationError(
          request.responseText.trim() || 'No se pudo subir el archivo a Supabase.',
        ),
      )
    }
    request.onerror = () =>
      reject(new ValidationError('No se pudo conectar con el almacenamiento de archivos.'))
    request.onabort = () => reject(new ValidationError('La subida se canceló.'))
    request.send(file.data)
  })
}

const urlCache = new Map<string, { url: string; expiresAt: number }>()

export class SupabaseFileRepository implements FileRepository {
  async list(workspaceId: string): Promise<FileMeta[]> {
    const response = await fetch(
      `${workerUrl()}/workspaces/${encodeURIComponent(workspaceId)}/files`,
      { headers: { authorization: await authHeader() } },
    )
    if (!response.ok) {
      throw new ValidationError(
        await errorMessage(response, 'No se pudieron cargar los archivos.'),
      )
    }
    const payload = (await response.json()) as { files?: FileMeta[] }
    return payload.files ?? []
  }

  subscribe(workspaceId: string, callback: Subscriber<FileMeta[]>): Unsubscribe {
    let closed = false
    const refresh = () => {
      void this.list(workspaceId)
        .then((files) => {
          if (!closed) callback(files)
        })
        .catch(() => undefined)
    }
    const set = listeners.get(workspaceId) ?? new Set<() => void>()
    set.add(refresh)
    listeners.set(workspaceId, set)
    refresh()
    const timer = window.setInterval(refresh, POLL_MS)
    window.addEventListener('focus', refresh)
    return () => {
      closed = true
      window.clearInterval(timer)
      window.removeEventListener('focus', refresh)
      set.delete(refresh)
      if (set.size === 0) listeners.delete(workspaceId)
    }
  }

  async upload(
    workspaceId: string,
    file: UploadFile,
    uploadedBy: string,
    options: UploadOptions = {},
  ): Promise<FileMeta> {
    void uploadedBy
    validateUpload({ name: file.name, size: file.size, contentType: file.contentType })
    const fileId = crypto.randomUUID().replace(/-/g, '')
    const meta = await uploadObject(
      workspaceId,
      file,
      fileId,
      options.folderId ?? null,
      await authHeader(),
      options.onProgress,
    )
    emit(workspaceId)
    return meta
  }

  async update(workspaceId: string, fileId: string, patch: FileUpdate): Promise<void> {
    const body: Record<string, unknown> = {}
    if (patch.name !== undefined) body.name = validateName(patch.name)
    if (patch.folderId !== undefined) body.folderId = patch.folderId
    if (patch.trashedAt !== undefined) body.trashedAt = patch.trashedAt
    const response = await fetch(
      `${workerUrl()}/files/${encodeURIComponent(workspaceId)}/${encodeURIComponent(fileId)}`,
      {
        method: 'PATCH',
        headers: { authorization: await authHeader(), 'content-type': 'application/json' },
        body: JSON.stringify(body),
      },
    )
    if (!response.ok) {
      throw new ValidationError(
        await errorMessage(response, 'No se pudo actualizar el archivo.'),
      )
    }
    urlCache.delete(`${workspaceId}:${fileId}`)
    emit(workspaceId)
  }

  async getDownloadUrl(workspaceId: string, file: FileMeta): Promise<string> {
    const key = `${workspaceId}:${file.id}`
    const cached = urlCache.get(key)
    if (cached && cached.expiresAt - URL_TTL_MARGIN_MS > Date.now()) return cached.url
    const response = await fetch(
      `${workerUrl()}/files/${encodeURIComponent(workspaceId)}/${encodeURIComponent(file.id)}/url`,
      { headers: { authorization: await authHeader() } },
    )
    if (!response.ok) {
      throw new ValidationError(
        await errorMessage(response, 'No se pudo preparar la descarga del archivo.'),
      )
    }
    const payload = (await response.json()) as { url?: string; expiresAt?: number }
    if (!payload.url) throw new ValidationError('El almacenamiento no devolvió una URL válida.')
    urlCache.set(key, {
      url: payload.url,
      expiresAt:
        typeof payload.expiresAt === 'number' ? payload.expiresAt : Date.now() + 60 * 60_000,
    })
    return payload.url
  }

  async downloadBlob(workspaceId: string, file: FileMeta): Promise<Blob> {
    const response = await fetch(await this.getDownloadUrl(workspaceId, file))
    if (!response.ok) throw new ValidationError('No se pudo leer el archivo.')
    return response.blob()
  }

  async readText(workspaceId: string, file: FileMeta): Promise<string> {
    const response = await fetch(
      `${workerUrl()}/files/${encodeURIComponent(workspaceId)}/${encodeURIComponent(file.id)}/text`,
      { headers: { authorization: await authHeader() } },
    )
    if (!response.ok) {
      throw new ValidationError(await errorMessage(response, 'No se pudo leer el documento.'))
    }
    return response.text()
  }

  async updateText(workspaceId: string, file: FileMeta, text: string): Promise<void> {
    const blob = new Blob([text], { type: file.contentType || 'text/plain' })
    validateUpload({
      name: file.name,
      size: blob.size,
      contentType: file.contentType || 'text/plain',
    })
    const response = await fetch(
      `${workerUrl()}/files/${encodeURIComponent(workspaceId)}/${encodeURIComponent(file.id)}/text`,
      {
        method: 'PUT',
        headers: {
          authorization: await authHeader(),
          'content-type': file.contentType || 'text/plain',
        },
        body: blob,
      },
    )
    if (!response.ok) {
      throw new ValidationError(await errorMessage(response, 'No se pudo guardar el texto.'))
    }
    urlCache.delete(`${workspaceId}:${file.id}`)
    emit(workspaceId)
  }

  async remove(workspaceId: string, fileId: string): Promise<void> {
    const response = await fetch(
      `${workerUrl()}/files/${encodeURIComponent(workspaceId)}/${encodeURIComponent(fileId)}`,
      { method: 'DELETE', headers: { authorization: await authHeader() } },
    )
    if (!response.ok && response.status !== 404) {
      throw new ValidationError(await errorMessage(response, 'No se pudo borrar el archivo.'))
    }
    urlCache.delete(`${workspaceId}:${fileId}`)
    emit(workspaceId)
  }
}
