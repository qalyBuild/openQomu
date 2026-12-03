import type { DriveRepository, DriveStatus, DriveSyncResult } from '@/domain/ports'
import { ValidationError } from '@/domain/errors'

/** La demo no habla con Google: la tarjeta se muestra en modo "sin configurar". */
export class DemoDriveRepository implements DriveRepository {
  async status(): Promise<DriveStatus> {
    return {
      configured: false,
      connected: false,
      status: null,
      accountEmail: null,
      rootFolderId: null,
      lastSyncAt: null,
      lastError: null,
    }
  }

  async connectUrl(): Promise<string> {
    throw new ValidationError('Google Drive no está disponible en la demo.')
  }

  async setRoot(): Promise<void> {
    throw new ValidationError('Google Drive no está disponible en la demo.')
  }

  async sync(): Promise<DriveSyncResult> {
    return { pulled: 0, pushed: 0, conflicts: 0, errors: [] }
  }

  async disconnect(): Promise<void> {}

  async lock(): Promise<void> {}
}
