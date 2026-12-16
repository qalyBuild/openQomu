/** Propiedades que openQomu escribe en Google Drive. */

export const FILE_ID_PROPERTY = 'openqomuFileId'
export const DELETED_PROPERTY = 'openqomuDeleted'

export function isDriveDeleted(properties?: Record<string, string>): boolean {
  return properties?.[DELETED_PROPERTY] === '1'
}
