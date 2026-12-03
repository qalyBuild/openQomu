import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Env } from '../env'
import * as db from '../supabase'
import { openToken } from './crypto'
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

  it('deja intacta una restricción de Drive creada fuera de Qomu', async () => {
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
})
