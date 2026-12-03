import type {
  FileFolderRepository,
  FolderInput,
  Subscriber,
  Unsubscribe,
} from '@/domain/ports'
import type { FileFolder } from '@/domain/entities/chat'
import { ConflictError, ValidationError } from '@/domain/errors'
import {
  assertCanMoveFolder,
  assertFolderNameAvailable,
  validateFolderName,
} from '@/domain/services/file-folder-service'
import { getFirebaseAuth } from '@/infrastructure/firebase/client'

/** Carpetas del backend Supabase, servidas por el Worker de archivos. */
const BASE = (import.meta.env.VITE_FILES_URL ?? '').replace(/\/+$/, '')
const POLL_MS = 15_000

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

function sorted(folders: FileFolder[]): FileFolder[] {
  return [...folders].sort((a, b) => a.name.localeCompare(b.name, 'es'))
}

export class SupabaseFileFolderRepository implements FileFolderRepository {
  async list(workspaceId: string): Promise<FileFolder[]> {
    const response = await fetch(
      `${workerUrl()}/workspaces/${encodeURIComponent(workspaceId)}/folders`,
      { headers: { authorization: await authHeader() } },
    )
    if (!response.ok) {
      throw new ValidationError(
        await errorMessage(response, 'No se pudieron cargar las carpetas.'),
      )
    }
    const payload = (await response.json()) as { folders?: FileFolder[] }
    return sorted(payload.folders ?? [])
  }

  subscribe(workspaceId: string, callback: Subscriber<FileFolder[]>): Unsubscribe {
    let closed = false
    const refresh = () => {
      void this.list(workspaceId)
        .then((folders) => {
          if (!closed) callback(folders)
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

  async create(input: FolderInput): Promise<FileFolder> {
    const name = validateFolderName(input.name)
    const parentId = input.parentId ?? null
    const folders = await this.list(input.workspaceId)
    assertFolderNameAvailable(folders, name, parentId)
    const response = await fetch(
      `${workerUrl()}/workspaces/${encodeURIComponent(input.workspaceId)}/folders`,
      {
        method: 'POST',
        headers: { authorization: await authHeader(), 'content-type': 'application/json' },
        body: JSON.stringify({ name, parentId }),
      },
    )
    if (!response.ok) {
      throw new ValidationError(await errorMessage(response, 'No se pudo crear la carpeta.'))
    }
    const payload = (await response.json()) as { folder: FileFolder }
    emit(input.workspaceId)
    return payload.folder
  }

  async update(
    workspaceId: string,
    folderId: string,
    patch: Pick<FileFolder, 'name'> & { parentId?: string | null },
  ): Promise<void> {
    const folders = await this.list(workspaceId)
    const current = folders.find((folder) => folder.id === folderId)
    if (!current) throw new ConflictError('La carpeta no existe.')
    const name = validateFolderName(patch.name)
    const nextParentId = patch.parentId !== undefined ? patch.parentId : current.parentId
    assertFolderNameAvailable(folders, name, nextParentId, folderId)
    if (patch.parentId !== undefined) {
      assertCanMoveFolder(folders, folderId, patch.parentId)
    }
    const response = await fetch(
      `${workerUrl()}/workspaces/${encodeURIComponent(workspaceId)}/folders/${encodeURIComponent(folderId)}`,
      {
        method: 'PATCH',
        headers: { authorization: await authHeader(), 'content-type': 'application/json' },
        body: JSON.stringify({ name, parentId: nextParentId }),
      },
    )
    if (!response.ok) {
      throw new ValidationError(
        await errorMessage(response, 'No se pudo actualizar la carpeta.'),
      )
    }
    emit(workspaceId)
  }

  async remove(workspaceId: string, folderId: string): Promise<void> {
    const response = await fetch(
      `${workerUrl()}/workspaces/${encodeURIComponent(workspaceId)}/folders/${encodeURIComponent(folderId)}`,
      { method: 'DELETE', headers: { authorization: await authHeader() } },
    )
    if (!response.ok) {
      throw new ValidationError(await errorMessage(response, 'No se pudo borrar la carpeta.'))
    }
    emit(workspaceId)
  }
}
