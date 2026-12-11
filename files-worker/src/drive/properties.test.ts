import { describe, expect, it } from 'vitest'
import {
  DELETED_PROPERTY,
  FILE_ID_PROPERTY,
  isDriveDeleted,
  legacyDrivePropertyPatch,
} from './properties'

describe('propiedades de Drive', () => {
  it('reconoce un borrado guardado con el nombre anterior y prepara la reescritura', () => {
    const properties = { qomuDeleted: '1', qomuFileId: 'file-1' }
    expect(isDriveDeleted(properties)).toBe(true)
    expect(legacyDrivePropertyPatch(properties)).toEqual({
      [DELETED_PROPERTY]: '1',
      qomuDeleted: null,
      [FILE_ID_PROPERTY]: 'file-1',
      qomuFileId: null,
    })
  })

  it('no reescribe lo que ya está en el nombre nuevo', () => {
    const properties = { [DELETED_PROPERTY]: '1', [FILE_ID_PROPERTY]: 'file-1' }
    expect(isDriveDeleted(properties)).toBe(true)
    expect(legacyDrivePropertyPatch(properties)).toBeNull()
  })

  it('ignora un archivo sin marcas', () => {
    expect(isDriveDeleted(undefined)).toBe(false)
    expect(legacyDrivePropertyPatch({})).toBeNull()
  })
})