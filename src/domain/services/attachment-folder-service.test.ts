import { describe, expect, it, vi } from 'vitest'
import type { FileFolder } from '@/domain/entities/chat'
import type { FileFolderRepository } from '@/domain/ports'
import { ConflictError } from '@/domain/errors'
import { folderNameKey } from './file-folder-service'
import {
  ATTACHMENTS_FOLDER_NAME,
  ensureAttachmentsFolder,
  findAttachmentsFolder,
} from './attachment-folder-service'

function folder(id: string, name: string, parentId: string | null = null): FileFolder {
  return {
    id,
    workspaceId: 'ws',
    name,
    parentId,
    createdBy: 'u1',
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
  }
}

function repository(initial: FileFolder[] = []) {
  const folders = [...initial]
  const list = vi.fn(async () => [...folders])
  const create = vi.fn(async (input: { name: string; parentId?: string | null }) => {
    const key = folderNameKey(input.name)
    if (
      folders.some(
        (item) =>
          item.parentId === (input.parentId ?? null) && folderNameKey(item.name) === key,
      )
    ) {
      throw new ConflictError('Ya existe una carpeta con ese nombre.')
    }
    const created = folder(`new-${folders.length + 1}`, input.name, input.parentId ?? null)
    folders.push(created)
    return created
  })
  return { list, create } as unknown as FileFolderRepository & {
    list: typeof list
    create: typeof create
  }
}

describe('carpeta de adjuntos', () => {
  it('encuentra la carpeta raíz sin distinguir mayúsculas', () => {
    expect(findAttachmentsFolder([])).toBeNull()
    const folders = [
      folder('a', 'Umami'),
      folder('b', 'Adjuntos'),
      folder('c', 'adjuntos', 'a'),
    ]
    expect(findAttachmentsFolder(folders)?.id).toBe('b')
  })

  it('reutiliza la carpeta existente sin crearla', async () => {
    const folders = repository([folder('existing', ATTACHMENTS_FOLDER_NAME)])
    await expect(ensureAttachmentsFolder(folders, 'ws-reuse', 'u1')).resolves.toBe('existing')
    expect(folders.create).not.toHaveBeenCalled()
  })

  it('crea la carpeta en la raíz cuando falta', async () => {
    const folders = repository()
    const id = await ensureAttachmentsFolder(folders, 'ws-create', 'u1')
    expect(id).toBe('new-1')
    expect(folders.create).toHaveBeenCalledWith({
      workspaceId: 'ws-create',
      name: ATTACHMENTS_FOLDER_NAME,
      parentId: null,
      createdBy: 'u1',
    })
  })

  it('comparte la resolución entre subidas simultáneas', async () => {
    const folders = repository()
    const [first, second] = await Promise.all([
      ensureAttachmentsFolder(folders, 'ws-race', 'u1'),
      ensureAttachmentsFolder(folders, 'ws-race', 'u1'),
    ])
    expect(first).toBe(second)
    expect(folders.create).toHaveBeenCalledTimes(1)
  })

  it('se recupera si otra subida crea la carpeta a la vez', async () => {
    const list = vi
      .fn()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([folder('ganadora', ATTACHMENTS_FOLDER_NAME)])
    const create = vi.fn().mockRejectedValue(new ConflictError('Ya existe.'))
    const folders = { list, create } as unknown as FileFolderRepository
    await expect(ensureAttachmentsFolder(folders, 'ws-conflict', 'u1')).resolves.toBe(
      'ganadora',
    )
  })
})
