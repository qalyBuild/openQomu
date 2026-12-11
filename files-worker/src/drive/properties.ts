/**
 * Propiedades que openQomu escribe en Google Drive.
 * Los nombres anteriores se leen una vez y se reescriben: si se ignoran,
 * un archivo ya borrado vuelve a importarse.
 */

export const FILE_ID_PROPERTY = 'openqomuFileId'
export const DELETED_PROPERTY = 'openqomuDeleted'

const LEGACY_FILE_ID_PROPERTY = 'qomuFileId'
const LEGACY_DELETED_PROPERTY = 'qomuDeleted'

export function isDriveDeleted(properties?: Record<string, string>): boolean {
  return properties?.[DELETED_PROPERTY] === '1' || properties?.[LEGACY_DELETED_PROPERTY] === '1'
}

/** Parche de appProperties que sustituye las claves antiguas. `null` borra la clave en Drive. */
export function legacyDrivePropertyPatch(
  properties?: Record<string, string>,
): Record<string, string | null> | null {
  if (!properties) return null
  const patch: Record<string, string | null> = {}
  if (properties[LEGACY_DELETED_PROPERTY] === '1' && properties[DELETED_PROPERTY] !== '1') {
    patch[DELETED_PROPERTY] = '1'
    patch[LEGACY_DELETED_PROPERTY] = null
  }
  const legacyFileId = properties[LEGACY_FILE_ID_PROPERTY]
  if (legacyFileId && !properties[FILE_ID_PROPERTY]) {
    patch[FILE_ID_PROPERTY] = legacyFileId
    patch[LEGACY_FILE_ID_PROPERTY] = null
  }
  return Object.keys(patch).length > 0 ? patch : null
}
