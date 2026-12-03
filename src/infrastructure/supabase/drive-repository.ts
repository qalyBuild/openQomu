import type { DriveRepository, DriveStatus, DriveSyncResult } from '@/domain/ports'
import { ValidationError } from '@/domain/errors'
import { getFirebaseAuth } from '@/infrastructure/firebase/client'

const BASE = (import.meta.env.VITE_FILES_URL ?? '').replace(/\/+$/, '')

function workerUrl(): string {
  if (!BASE) {
    throw new ValidationError('Falta VITE_FILES_URL. Configura el Worker de archivos.')
  }
  return BASE
}

async function authHeader(): Promise<string> {
  const user = getFirebaseAuth().currentUser
  if (!user) throw new ValidationError('Inicia sesión para usar Google Drive.')
  return `Bearer ${await user.getIdToken()}`
}

async function call(
  workspaceId: string,
  action: string,
  init: RequestInit = {},
): Promise<Response> {
  const response = await fetch(
    `${workerUrl()}/workspaces/${encodeURIComponent(workspaceId)}/drive/${action}`,
    {
      ...init,
      headers: {
        authorization: await authHeader(),
        ...(init.body ? { 'content-type': 'application/json' } : {}),
        ...(init.headers as Record<string, string>),
      },
    },
  )
  if (!response.ok) {
    const detail = (await response.text().catch(() => '')).trim()
    throw new ValidationError(detail || 'No se pudo hablar con Google Drive.')
  }
  return response
}

export class DriveClient implements DriveRepository {
  async status(workspaceId: string): Promise<DriveStatus> {
    const response = await call(workspaceId, 'status')
    return (await response.json()) as DriveStatus
  }

  async connectUrl(workspaceId: string): Promise<string> {
    const response = await call(workspaceId, 'connect', { method: 'POST' })
    const payload = (await response.json()) as { url?: string }
    if (!payload.url) throw new ValidationError('El Worker no devolvió la URL de Google.')
    return payload.url
  }

  async setRoot(workspaceId: string, folder: string): Promise<void> {
    await call(workspaceId, 'root', { method: 'POST', body: JSON.stringify({ folder }) })
  }

  async sync(workspaceId: string): Promise<DriveSyncResult> {
    const response = await call(workspaceId, 'sync', { method: 'POST' })
    return (await response.json()) as DriveSyncResult
  }

  async disconnect(workspaceId: string): Promise<void> {
    await call(workspaceId, 'disconnect', { method: 'POST' })
  }

  async lock(workspaceId: string, fileId: string, locked: boolean, editorId: string): Promise<void> {
    const url = `${workerUrl()}/files/${encodeURIComponent(workspaceId)}/${encodeURIComponent(fileId)}/drive-lock`
    const response = await fetch(
      `${url}?editor=${encodeURIComponent(editorId)}`,
      {
        method: locked ? 'POST' : 'DELETE',
        headers: { authorization: await authHeader() },
      },
    )
    if (!response.ok) throw new ValidationError('No se pudo actualizar el candado de Drive.')
  }
}
