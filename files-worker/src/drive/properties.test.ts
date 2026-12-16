import { describe, expect, it } from 'vitest'
import { DELETED_PROPERTY, isDriveDeleted } from './properties'

describe('propiedades de Drive', () => {
  it('reconoce un borrado guardado', () => {
    expect(isDriveDeleted({ [DELETED_PROPERTY]: '1' })).toBe(true)
  })

  it('ignora un archivo sin marcas', () => {
    expect(isDriveDeleted(undefined)).toBe(false)
    expect(isDriveDeleted({})).toBe(false)
  })
})
