import { describe, expect, it } from 'vitest'
import {
  conflictName,
  decideSync,
  driveKindOf,
  exportMimeFor,
  isEditable,
  isUnderRoot,
  localFileName,
  trashMirror,
} from './state'

describe('decideSync', () => {
  it('empuja cuando solo cambia la aplicación', () => {
    expect(decideSync({ localChanged: true, remoteChanged: false })).toBe('push')
  })

  it('trae cuando solo cambia Drive', () => {
    expect(decideSync({ localChanged: false, remoteChanged: true })).toBe('pull')
  })

  it('no toca nada si no hubo cambios', () => {
    expect(decideSync({ localChanged: false, remoteChanged: false })).toBe('none')
  })

  it('nunca sobrescribe: dos cambios a la vez son conflicto', () => {
    expect(decideSync({ localChanged: true, remoteChanged: true })).toBe('conflict')
  })
})

describe('conflictName', () => {
  it('conserva la extensión y marca la fecha', () => {
    expect(conflictName('acta.docx', new Date('2026-11-18T09:14:00Z'))).toBe(
      'acta (conflicto Drive 2026-11-18 09.14).docx',
    )
  })

  it('funciona sin extensión', () => {
    expect(conflictName('notas', new Date('2026-11-18T09:14:00Z'))).toBe(
      'notas (conflicto Drive 2026-11-18 09.14)',
    )
  })
})

describe('isUnderRoot', () => {
  const folders = new Map<string, string | null>([
    ['sub', 'root'],
    ['nieto', 'sub'],
    ['otro', 'ajeno'],
  ])

  it('acepta descendientes', () => {
    expect(isUnderRoot(['nieto'], folders, 'root')).toBe(true)
  })

  it('acepta la propia raíz', () => {
    expect(isUnderRoot(['root'], folders, 'root')).toBe(true)
  })

  it('rechaza lo que cuelga de fuera', () => {
    expect(isUnderRoot(['otro'], folders, 'root')).toBe(false)
  })

  it('no se cuelga con ciclos', () => {
    const cycle = new Map<string, string | null>([
      ['a', 'b'],
      ['b', 'a'],
    ])
    expect(isUnderRoot(['a'], cycle, 'root')).toBe(false)
  })
})

describe('tipos de Drive', () => {
  it('clasifica los editores nativos y el docx', () => {
    expect(driveKindOf('application/vnd.google-apps.document')).toBe('doc')
    expect(driveKindOf('application/vnd.google-apps.spreadsheet')).toBe('sheet')
    expect(driveKindOf('application/vnd.google-apps.folder')).toBe('folder')
    expect(
      driveKindOf(
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      ),
    ).toBe('docx')
    expect(driveKindOf('application/pdf')).toBe('binary')
  })

  it('solo edita Docs, docx y texto', () => {
    expect(isEditable('doc', 'text/markdown')).toBe(true)
    expect(isEditable('docx', 'application/octet-stream')).toBe(true)
    expect(isEditable('binary', 'text/plain')).toBe(true)
    expect(isEditable('sheet', 'text/csv')).toBe(false)
    expect(isEditable('binary', 'application/pdf')).toBe(false)
  })

  it('renombra el contenido exportado de los editores nativos', () => {
    expect(localFileName('Plan', 'doc')).toBe('Plan.md')
    expect(localFileName('Plan.md', 'doc')).toBe('Plan.md')
    expect(localFileName('Hoja', 'sheet')).toBe('Hoja.csv')
    expect(localFileName('Acta.docx', 'docx')).toBe('Acta.docx')
  })

  it('sabe qué export pide a Drive', () => {
    expect(exportMimeFor('doc')).toBe('text/markdown')
    expect(exportMimeFor('binary')).toBeNull()
  })
})

describe('papelera', () => {
  it('lleva a la papelera de la aplicación lo que se borra en Drive', () => {
    expect(trashMirror(true, false)).toBe('trash')
  })

  it('restaura en la aplicación lo que se saca de la papelera de Drive', () => {
    expect(trashMirror(false, true)).toBe('restore')
  })

  it('no hace nada cuando ya coinciden', () => {
    expect(trashMirror(true, true)).toBe('none')
    expect(trashMirror(false, false)).toBe('none')
  })
})
