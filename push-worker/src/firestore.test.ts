import { describe, expect, it } from 'vitest'
import type { Env } from './env'
import { pathFromName } from './firestore'

const env = { FIREBASE_PROJECT_ID: 'openqomu-app' } as Env

describe('pathFromName', () => {
  it('quita el prefijo REST y devuelve la ruta relativa', () => {
    expect(
      pathFromName(
        env,
        'projects/openqomu-app/databases/(default)/documents/workspaces/w/boards/b/tasks/t',
      ),
    ).toBe('workspaces/w/boards/b/tasks/t')
  })
})
