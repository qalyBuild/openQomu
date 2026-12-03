import { describe, expect, it } from 'vitest'
import { mapFile, objectPath } from './supabase'

describe('supabase files', () => {
  it('mapea la fila al FileMeta del worker', () => {
    expect(
      mapFile({
        id: 'f1',
        workspace_id: 'ws',
        name: 'nota.txt',
        path: 'supabase://ws/f1',
        size: 12,
        content_type: 'text/plain',
        uploaded_by: 'u1',
        created_at: '2026-11-16T00:00:00.000Z',
        updated_at: '2026-11-16T00:00:00.000Z',
        folder_id: null,
        trashed_at: null,
      }),
    ).toEqual({
      id: 'f1',
      workspaceId: 'ws',
      name: 'nota.txt',
      path: 'supabase://ws/f1',
      url: '',
      size: 12,
      contentType: 'text/plain',
      uploadedBy: 'u1',
      createdAt: '2026-11-16T00:00:00.000Z',
      updatedAt: '2026-11-16T00:00:00.000Z',
      folderId: null,
      trashedAt: null,
      backend: 'supabase',
      driveId: null,
      readOnly: false,
    })
  })

  it('marca los archivos enlazados a Drive cuando la columna existe', () => {
    const file = mapFile({
      id: 'f2',
      workspace_id: 'ws',
      name: 'acta.md',
      path: 'supabase://ws/f2',
      size: 10,
      content_type: 'text/markdown',
      uploaded_by: 'u1',
      created_at: '2026-11-16T00:00:00.000Z',
      updated_at: '2026-11-16T00:00:00.000Z',
      folder_id: null,
      trashed_at: null,
      drive_id: 'drive-1',
      read_only: true,
    })
    expect(file.driveId).toBe('drive-1')
    expect(file.readOnly).toBe(true)
  })

  it('construye la ruta del objeto en el bucket', () => {
    expect(objectPath('ws', 'f1')).toBe('ws/f1')
  })
})
