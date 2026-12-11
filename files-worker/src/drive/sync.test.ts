import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Env } from '../env'
import * as db from '../supabase'
import { hashBytes, openToken } from './crypto'
import * as google from './google'
import { lockDriveFile, syncWorkspace, unlockDriveFile } from './sync'

vi.mock('../supabase')
vi.mock('./crypto')
vi.mock('./google', { spy: true })

const env = { DRIVE_TOKEN_KEY: 'test' } as Env
const workspaceId = 'workspace'
const fileId = 'file'
const driveFileId = 'drive-file'
const editor = 'user:editor-a'
const otherEditor = 'user:editor-b'
const noLease = { edit_lease_id: null, edit_lease_expires_at: null }
const driveDoc = {
  id: driveFileId,
  name: 'Documento',
  mimeType: 'application/vnd.google-apps.document',
}

describe('candado de edición de Drive', () => {
  let lease: db.DriveEditLease

  beforeEach(() => {
    vi.resetAllMocks()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-11-19T12:00:00Z'))
    lease = noLease

    vi.mocked(db.getDriveConnection).mockResolvedValue({
      workspaceId,
      refreshToken: 'encrypted',
      accountEmail: 'test@example.com',
      rootFolderId: 'root',
      pageToken: 'old',
      lastSyncAt: null,
      lastError: null,
      status: 'active',
      connectedBy: 'user',
      bootstrap: null,
    })
    vi.mocked(db.getDriveLink).mockResolvedValue({
      workspaceId,
      fileId,
      driveFileId,
      driveKind: 'doc',
      driveVersion: 1,
      driveRevisionId: null,
      baseHash: '',
      baseDriveVersion: 1,
      lastSyncAt: '',
      lastDirection: 'pull',
      conflictOf: null,
    })
    vi.mocked(db.getDriveEditLease).mockImplementation(async () => lease)
    vi.mocked(db.replaceDriveEditLease).mockImplementation(async (_, __, ___, previous, next) => {
      if (
        lease.edit_lease_id !== previous.edit_lease_id ||
        lease.edit_lease_expires_at !== previous.edit_lease_expires_at
      ) return false
      lease = next
      return true
    })
    vi.mocked(db.listExpiredDriveEditLeases).mockImplementation(async (_, __, now) =>
      lease.edit_lease_expires_at && lease.edit_lease_expires_at <= now
        ? [{ file_id: fileId, drive_file_id: driveFileId, ...lease }]
        : [],
    )
    vi.mocked(db.listDriveLinks).mockResolvedValue([])
    vi.mocked(db.listFiles).mockResolvedValue([])
    vi.mocked(db.listFolders).mockResolvedValue([])
    vi.mocked(openToken).mockResolvedValue('refresh')
    vi.mocked(google.refreshAccessToken).mockResolvedValue('access')
    vi.mocked(google.getFile).mockResolvedValue(driveDoc)
    vi.mocked(google.setContentRestriction).mockImplementation(async (_, __, readOnly, reason) => {
      vi.mocked(google.getFile).mockResolvedValue({
        ...driveDoc,
        contentRestrictions: readOnly ? [{ readOnly: true, reason }] : [],
      })
    })
    vi.mocked(google.listChanges).mockResolvedValue({ changes: [], nextPageToken: 'next' })
    vi.mocked(google.listChildren).mockResolvedValue([])
  })

  afterEach(() => vi.useRealTimers())

  it('renueva sin volver a escribir en Drive y protege el candado de otro editor', async () => {
    expect(await lockDriveFile(env, workspaceId, fileId, editor)).toBe(true)
    expect(lease.edit_lease_expires_at).toBe('2026-11-19T12:15:00.000Z')

    vi.setSystemTime(new Date('2026-11-19T12:05:00Z'))
    expect(await lockDriveFile(env, workspaceId, fileId, otherEditor)).toBe(false)
    expect(await unlockDriveFile(env, workspaceId, fileId, otherEditor)).toBe(false)
    expect(await lockDriveFile(env, workspaceId, fileId, editor)).toBe(true)
    expect(lease.edit_lease_expires_at).toBe('2026-11-19T12:20:00.000Z')
    expect(google.setContentRestriction).toHaveBeenCalledTimes(1)

    expect(await unlockDriveFile(env, workspaceId, fileId, editor)).toBe(true)
    expect(lease).toEqual(noLease)
    expect(google.setContentRestriction).toHaveBeenLastCalledWith('access', driveFileId, false, '')
  })

  it('libera un candado vencido y avanza el cursor de cambios durante el cron', async () => {
    await lockDriveFile(env, workspaceId, fileId, editor)
    vi.setSystemTime(new Date('2026-11-19T12:15:00Z'))

    const summary = await syncWorkspace(env, workspaceId)

    expect(summary.errors).toEqual([])
    expect(lease).toEqual(noLease)
    expect(google.setContentRestriction).toHaveBeenLastCalledWith('access', driveFileId, false, '')
    expect(google.listChanges).toHaveBeenCalledWith('access', 'old', 1)
    expect(db.updateDriveConnection).toHaveBeenCalledWith(env, workspaceId, { page_token: 'next' })
  })

  it('deja intacta una restricción de Drive creada fuera de la aplicación', async () => {
    vi.mocked(google.getFile).mockResolvedValue({
      ...driveDoc,
      contentRestrictions: [{ readOnly: true, reason: 'Cerrado por auditoría' }],
    })
    expect(await lockDriveFile(env, workspaceId, fileId, editor)).toBe(false)
    expect(lease).toEqual(noLease)
    expect(google.setContentRestriction).not.toHaveBeenCalled()
  })

  it('manda a la papelera la copia de un archivo eliminado en Drive', async () => {
    vi.mocked(db.getDriveLinkByDriveId).mockResolvedValue({
      workspaceId,
      fileId,
      driveFileId,
      driveKind: 'doc',
      driveVersion: 1,
      driveRevisionId: null,
      baseHash: '',
      baseDriveVersion: 1,
      lastSyncAt: '',
      lastDirection: 'pull',
      conflictOf: null,
    })
    vi.mocked(google.listChanges).mockResolvedValue({
      changes: [{ fileId: driveFileId, removed: true }],
      nextPageToken: 'next',
    })

    const summary = await syncWorkspace(env, workspaceId)

    expect(summary.errors).toEqual([])
    expect(db.updateFile).toHaveBeenCalledWith(env, workspaceId, fileId, {
      trashed_at: '2026-11-19T12:00:00.000Z',
      drive_id: null,
      read_only: false,
    })
    expect(db.deleteDriveLink).toHaveBeenCalledWith(env, workspaceId, fileId)
  })

  it('manda a la papelera la copia cuando el archivo sale de la carpeta', async () => {
    const link = {
      workspaceId,
      fileId,
      driveFileId,
      driveKind: 'binary' as const,
      driveVersion: 3,
      driveRevisionId: null,
      baseHash: '',
      baseDriveVersion: 3,
      lastSyncAt: '',
      lastDirection: 'pull' as const,
      conflictOf: null,
    }
    vi.mocked(db.getDriveLinkByDriveId).mockResolvedValue(link)
    vi.mocked(db.findFolderByDriveId).mockResolvedValue(null)
    vi.mocked(google.getFile).mockResolvedValue({
      id: 'fuera',
      name: 'Fuera de Qaly',
      mimeType: 'application/vnd.google-apps.folder',
      parents: undefined,
    })
    vi.mocked(google.listChanges).mockResolvedValue({
      changes: [
        {
          fileId: driveFileId,
          file: {
            id: driveFileId,
            name: 'poster.pdf',
            mimeType: 'application/pdf',
            parents: ['fuera'],
            trashed: false,
            version: '4',
          },
        },
      ],
      nextPageToken: 'next',
    })

    const summary = await syncWorkspace(env, workspaceId)

    expect(summary.errors).toEqual([])
    expect(db.updateFile).toHaveBeenCalledWith(env, workspaceId, fileId, {
      trashed_at: '2026-11-19T12:00:00.000Z',
      drive_id: null,
      read_only: false,
    })
    expect(db.deleteDriveLink).toHaveBeenCalledWith(env, workspaceId, fileId)
    expect(db.putObject).not.toHaveBeenCalled()
  })

  it('crea en Drive las carpetas que solo existen en la aplicación', async () => {
    vi.mocked(hashBytes).mockResolvedValue('hash')
    vi.mocked(db.listFolders).mockResolvedValue([
      {
        id: 'local-folder',
        workspaceId,
        name: 'marca_local',
        parentId: null,
        createdBy: 'user',
        createdAt: '',
        updatedAt: '',
        driveFolderId: null,
      },
    ])
    vi.mocked(google.createFolder).mockResolvedValue({
      id: 'drive-folder',
      name: 'marca_local',
      mimeType: 'application/vnd.google-apps.folder',
    })

    const summary = await syncWorkspace(env, workspaceId)

    expect(summary.errors).toEqual([])
    expect(google.createFolder).toHaveBeenCalledWith('access', 'marca_local', 'root')
    expect(db.setFolderDriveId).toHaveBeenCalledWith(
      env,
      workspaceId,
      'local-folder',
      'drive-folder',
    )
  })

  it('sube a Drive los archivos de la aplicación que aún no tienen enlace', async () => {
    vi.mocked(hashBytes).mockResolvedValue('hash')
    vi.mocked(db.getObject).mockResolvedValue(new Uint8Array([1, 2, 3]))
    vi.mocked(db.listFiles).mockResolvedValue([
      {
        id: 'local-file',
        workspaceId,
        name: 'LEEME.md',
        path: 'supabase://workspace/local-file',
        url: '',
        size: 3,
        contentType: 'text/markdown',
        uploadedBy: 'user',
        createdAt: '',
        updatedAt: '',
        folderId: null,
        trashedAt: null,
        backend: 'supabase',
        driveId: null,
        readOnly: false,
      },
    ])
    vi.mocked(google.createFile).mockResolvedValue({
      id: 'drive-file-2',
      name: 'LEEME.md',
      mimeType: 'text/markdown',
      version: '1',
    })

    const summary = await syncWorkspace(env, workspaceId)

    expect(summary.errors).toEqual([])
    expect(summary.pushed).toBe(1)
    expect(google.createFile).toHaveBeenCalledWith(
      'access',
      expect.objectContaining({ name: 'LEEME.md', parentId: 'root' }),
    )
    expect(db.saveDriveLink).toHaveBeenCalledWith(
      env,
      expect.objectContaining({ fileId: 'local-file', driveFileId: 'drive-file-2' }),
    )
    expect(db.updateFile).toHaveBeenCalledWith(
      env,
      workspaceId,
      'local-file',
      expect.objectContaining({ drive_id: 'drive-file-2' }),
    )
  })

  it('elimina en la aplicación una carpeta borrada en Drive con su contenido', async () => {
    const folderA = {
      id: 'folder-a',
      workspaceId,
      name: 'Proyecto',
      parentId: null,
      createdBy: 'user',
      createdAt: '',
      updatedAt: '',
      driveFolderId: 'drive-folder-a',
    }
    const folderB = {
      id: 'folder-b',
      workspaceId,
      name: 'Sub',
      parentId: 'folder-a',
      createdBy: 'user',
      createdAt: '',
      updatedAt: '',
      driveFolderId: 'drive-folder-b',
    }
    vi.mocked(db.listFolders).mockResolvedValue([folderA, folderB])
    vi.mocked(db.findFolderByDriveId).mockResolvedValue(folderA)
    vi.mocked(db.listFiles).mockResolvedValue([
      {
        id: 'inside',
        workspaceId,
        name: 'nota.md',
        path: 'supabase://workspace/inside',
        url: '',
        size: 1,
        contentType: 'text/markdown',
        uploadedBy: 'user',
        createdAt: '',
        updatedAt: '',
        folderId: 'folder-b',
        trashedAt: null,
        backend: 'supabase',
        driveId: 'drive-inside',
        readOnly: false,
      },
    ])
    vi.mocked(google.listChanges).mockResolvedValue({
      changes: [
        {
          fileId: 'drive-folder-a',
          file: {
            id: 'drive-folder-a',
            name: 'Proyecto',
            mimeType: 'application/vnd.google-apps.folder',
            trashed: true,
          },
        },
      ],
      nextPageToken: 'next',
    })

    const summary = await syncWorkspace(env, workspaceId)

    expect(summary.errors).toEqual([])
    expect(db.updateFile).toHaveBeenCalledWith(env, workspaceId, 'inside', {
      trashed_at: '2026-11-19T12:00:00.000Z',
      drive_id: null,
      read_only: false,
      folder_id: null,
    })
    expect(db.deleteDriveLink).toHaveBeenCalledWith(env, workspaceId, 'inside')
    expect(db.deleteFolderRow).toHaveBeenCalledWith(env, workspaceId, 'folder-b')
    expect(db.deleteFolderRow).toHaveBeenCalledWith(env, workspaceId, 'folder-a')
  })

  it('adopta una carpeta local sin enlace en lugar de duplicarla', async () => {
    const local = {
      id: 'local-folder',
      workspaceId,
      name: 'Proyecto',
      parentId: null,
      createdBy: 'user',
      createdAt: '',
      updatedAt: '',
      driveFolderId: null,
    }
    vi.mocked(db.listFolders).mockResolvedValue([local])
    vi.mocked(db.findFolderByDriveId).mockResolvedValue(null)
    vi.mocked(db.findUnlinkedFolder).mockResolvedValue(local)
    vi.mocked(google.createFolder).mockResolvedValue({
      id: 'drive-created',
      name: 'Proyecto',
      mimeType: 'application/vnd.google-apps.folder',
    })
    vi.mocked(google.listChanges).mockResolvedValue({
      changes: [
        {
          fileId: 'drive-folder-a',
          file: {
            id: 'drive-folder-a',
            name: 'Proyecto',
            mimeType: 'application/vnd.google-apps.folder',
            parents: ['root'],
            trashed: false,
          },
        },
      ],
      nextPageToken: 'next',
    })

    const summary = await syncWorkspace(env, workspaceId)

    expect(summary.errors).toEqual([])
    expect(db.setFolderDriveId).toHaveBeenCalledWith(
      env,
      workspaceId,
      'local-folder',
      'drive-folder-a',
    )
    expect(db.insertFolder).not.toHaveBeenCalled()
  })

  it('renombra en la aplicación una carpeta que cambia de nombre en Drive', async () => {
    const folderA = {
      id: 'folder-a',
      workspaceId,
      name: 'Viejo',
      parentId: null,
      createdBy: 'user',
      createdAt: '',
      updatedAt: '',
      driveFolderId: 'drive-folder-a',
    }
    vi.mocked(db.listFolders).mockResolvedValue([folderA])
    vi.mocked(db.findFolderByDriveId).mockResolvedValue(folderA)
    vi.mocked(google.listChanges).mockResolvedValue({
      changes: [
        {
          fileId: 'drive-folder-a',
          file: {
            id: 'drive-folder-a',
            name: 'Nuevo',
            mimeType: 'application/vnd.google-apps.folder',
            parents: ['root'],
            trashed: false,
          },
        },
      ],
      nextPageToken: 'next',
    })

    const summary = await syncWorkspace(env, workspaceId)

    expect(summary.errors).toEqual([])
    expect(db.updateFolder).toHaveBeenCalledWith(
      env,
      workspaceId,
      'folder-a',
      expect.objectContaining({ name: 'Nuevo' }),
    )
  })

  it('restaura en la aplicación un archivo que sigue activo en Drive', async () => {
    vi.mocked(db.listFiles).mockResolvedValue([
      {
        id: 'file',
        workspaceId,
        name: 'doc.md',
        path: 'supabase://workspace/file',
        url: '',
        size: 10,
        contentType: 'text/markdown',
        uploadedBy: 'user',
        createdAt: '',
        updatedAt: '',
        folderId: null,
        trashedAt: '2026-11-25T17:15:55.000Z',
        backend: 'supabase',
        driveId: 'drive-file',
        readOnly: false,
      },
    ])
    vi.mocked(db.listDriveLinks).mockResolvedValue([
      {
        workspaceId,
        fileId: 'file',
        driveFileId: 'drive-file',
        driveKind: 'binary',
        driveVersion: 1,
        driveRevisionId: null,
        baseHash: 'hash',
        baseDriveVersion: 1,
        lastSyncAt: '',
        lastDirection: 'pull',
        conflictOf: null,
      },
    ])
    vi.mocked(google.listChildren).mockResolvedValue([
      {
        id: 'drive-file',
        name: 'doc.md',
        mimeType: 'text/markdown',
        parents: ['root'],
        version: '1',
      },
    ])

    const summary = await syncWorkspace(env, workspaceId)

    expect(summary.errors).toEqual([])
    expect(db.updateFile).toHaveBeenCalledWith(
      env,
      workspaceId,
      'file',
      expect.objectContaining({ trashed_at: null }),
    )
  })

  it('retira de la aplicación un archivo enlazado que ya no está en Drive', async () => {
    vi.mocked(db.listFiles).mockResolvedValue([
      {
        id: 'file',
        workspaceId,
        name: 'fuera.md',
        path: 'supabase://workspace/file',
        url: '',
        size: 10,
        contentType: 'text/markdown',
        uploadedBy: 'user',
        createdAt: '',
        updatedAt: '',
        folderId: null,
        trashedAt: null,
        backend: 'supabase',
        driveId: 'drive-file',
        readOnly: false,
      },
    ])
    vi.mocked(db.listDriveLinks).mockResolvedValue([
      {
        workspaceId,
        fileId: 'file',
        driveFileId: 'drive-file',
        driveKind: 'binary',
        driveVersion: 1,
        driveRevisionId: null,
        baseHash: 'hash',
        baseDriveVersion: 1,
        lastSyncAt: '',
        lastDirection: 'pull',
        conflictOf: null,
      },
    ])

    const summary = await syncWorkspace(env, workspaceId)

    expect(summary.errors).toEqual([])
    expect(db.updateFile).toHaveBeenCalledWith(env, workspaceId, 'file', {
      trashed_at: '2026-11-19T12:00:00.000Z',
      drive_id: null,
      read_only: false,
    })
    expect(db.deleteDriveLink).toHaveBeenCalledWith(env, workspaceId, 'file')
  })

  it('importa un archivo de Drive que falta en la aplicación', async () => {
    vi.mocked(hashBytes).mockResolvedValue('hash')
    vi.mocked(google.downloadFile).mockResolvedValue(new Uint8Array([1, 2, 3]))
    vi.mocked(google.listChildren).mockResolvedValue([
      {
        id: 'drive-new',
        name: 'nota.txt',
        mimeType: 'text/plain',
        parents: ['root'],
        version: '1',
        size: '3',
      },
    ])

    const summary = await syncWorkspace(env, workspaceId)

    expect(summary.errors).toEqual([])
    expect(summary.pulled).toBe(1)
    expect(db.insertFile).toHaveBeenCalledWith(
      env,
      expect.objectContaining({ name: 'nota.txt', folder_id: null, drive_id: 'drive-new' }),
    )
  })

  it('ignora los cambios de archivos de la raíz de Mi unidad', async () => {
    vi.mocked(google.listChanges).mockResolvedValue({
      changes: [
        {
          fileId: 'drive-outside',
          file: {
            id: 'drive-outside',
            name: 'Bug Tracker.csv',
            mimeType: 'text/csv',
            version: '9',
            trashed: false,
          },
        },
      ],
      nextPageToken: 'next',
    })

    const summary = await syncWorkspace(env, workspaceId)

    expect(summary.errors).toEqual([])
    expect(db.insertFile).not.toHaveBeenCalled()
    expect(google.downloadFile).not.toHaveBeenCalled()
    expect(google.exportFile).not.toHaveBeenCalled()
  })

  it('manda a la papelera un enlace cuyo archivo vive en la raíz de Mi unidad', async () => {
    vi.mocked(db.listFiles).mockResolvedValue([
      {
        id: 'file',
        workspaceId,
        name: 'Bug Tracker.csv',
        path: 'supabase://workspace/file',
        url: '',
        size: 10,
        contentType: 'text/csv',
        uploadedBy: 'user',
        createdAt: '',
        updatedAt: '',
        folderId: null,
        trashedAt: null,
        backend: 'supabase',
        driveId: 'drive-outside',
        readOnly: false,
      },
    ])
    vi.mocked(db.listDriveLinks).mockResolvedValue([
      {
        workspaceId,
        fileId: 'file',
        driveFileId: 'drive-outside',
        driveKind: 'sheet',
        driveVersion: 9,
        driveRevisionId: null,
        baseHash: 'hash',
        baseDriveVersion: 9,
        lastSyncAt: '2026-11-01T00:00:00.000Z',
        lastDirection: 'pull',
        conflictOf: null,
      },
    ])
    vi.mocked(google.listChanges).mockResolvedValue({
      changes: [
        {
          fileId: 'drive-outside',
          file: {
            id: 'drive-outside',
            name: 'Bug Tracker',
            mimeType: 'application/vnd.google-apps.spreadsheet',
            version: '10',
            trashed: false,
          },
        },
      ],
      nextPageToken: 'next',
    })

    const summary = await syncWorkspace(env, workspaceId)

    expect(summary.errors).toEqual([])
    expect(db.updateFile).toHaveBeenCalledWith(env, workspaceId, 'file', {
      trashed_at: '2026-11-19T12:00:00.000Z',
      drive_id: null,
      read_only: false,
    })
    expect(db.deleteDriveLink).toHaveBeenCalledWith(env, workspaceId, 'file')
    expect(google.exportFile).not.toHaveBeenCalled()
  })

  it('elimina en la aplicación una carpeta de la raíz de Mi unidad', async () => {
    const local = {
      id: 'folder-outside',
      workspaceId,
      name: 'Carpeta',
      parentId: null,
      createdBy: 'user',
      createdAt: '',
      updatedAt: '',
      driveFolderId: 'drive-outside-folder',
    }
    vi.mocked(db.listFolders).mockResolvedValue([local])
    vi.mocked(db.findFolderByDriveId).mockResolvedValue(local)
    vi.mocked(google.listChanges).mockResolvedValue({
      changes: [
        {
          fileId: 'drive-outside-folder',
          file: {
            id: 'drive-outside-folder',
            name: 'Carpeta',
            mimeType: 'application/vnd.google-apps.folder',
            trashed: false,
          },
        },
      ],
      nextPageToken: 'next',
    })

    const summary = await syncWorkspace(env, workspaceId)

    expect(summary.errors).toEqual([])
    expect(db.deleteFolderRow).toHaveBeenCalledWith(env, workspaceId, 'folder-outside')
    expect(db.insertFolder).not.toHaveBeenCalled()
  })

  it('importa si alguno de los padres está dentro del árbol', async () => {
    vi.mocked(hashBytes).mockResolvedValue('hash')
    vi.mocked(google.downloadFile).mockResolvedValue(new Uint8Array([1]))
    vi.mocked(google.getFile).mockResolvedValue({
      id: 'fuera',
      name: 'Fuera',
      mimeType: 'application/vnd.google-apps.folder',
      parents: undefined,
    })
    vi.mocked(google.listChanges).mockResolvedValue({
      changes: [
        {
          fileId: 'drive-new',
          file: {
            id: 'drive-new',
            name: 'nota.txt',
            mimeType: 'text/plain',
            parents: ['fuera', 'root'],
            version: '1',
            trashed: false,
          },
        },
      ],
      nextPageToken: 'next',
    })

    const summary = await syncWorkspace(env, workspaceId)

    expect(summary.errors).toEqual([])
    expect(db.insertFile).toHaveBeenCalledWith(
      env,
      expect.objectContaining({ name: 'nota.txt', folder_id: null, drive_id: 'drive-new' }),
    )
  })
})
