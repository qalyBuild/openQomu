import type { FileFolder } from '@/domain/entities/chat'
import type { FileFolderRepository } from '@/domain/ports'
import { folderNameKey } from './file-folder-service'

/** Nombre de la carpeta raíz donde se guardan los adjuntos de chat y tareas. */
export const ATTACHMENTS_FOLDER_NAME = 'adjuntos'

/** Carpeta raíz «adjuntos» del espacio, si ya existe (sin distinguir mayúsculas). */
export function findAttachmentsFolder(folders: FileFolder[]): FileFolder | null {
  const key = folderNameKey(ATTACHMENTS_FOLDER_NAME)
  return (
    folders.find(
      (folder) => folder.parentId === null && folderNameKey(folder.name) === key,
    ) ?? null
  )
}

async function resolveAttachmentsFolder(
  folders: FileFolderRepository,
  workspaceId: string,
  createdBy: string,
): Promise<string> {
  const existing = findAttachmentsFolder(await folders.list(workspaceId))
  if (existing) return existing.id
  try {
    const created = await folders.create({
      workspaceId,
      name: ATTACHMENTS_FOLDER_NAME,
      parentId: null,
      createdBy,
    })
    return created.id
  } catch (error) {
    // Otra subida simultánea pudo crearla entre la lista y el alta.
    const retry = findAttachmentsFolder(await folders.list(workspaceId))
    if (retry) return retry.id
    throw error
  }
}

const pending = new Map<string, Promise<string>>()

/**
 * Devuelve la carpeta raíz «adjuntos» y la crea si no existe. Las subidas
 * simultáneas del mismo espacio comparten la misma resolución.
 */
export function ensureAttachmentsFolder(
  folders: FileFolderRepository,
  workspaceId: string,
  createdBy: string,
): Promise<string> {
  const running = pending.get(workspaceId)
  if (running) return running
  const task = resolveAttachmentsFolder(folders, workspaceId, createdBy).finally(() => {
    pending.delete(workspaceId)
  })
  pending.set(workspaceId, task)
  return task
}
