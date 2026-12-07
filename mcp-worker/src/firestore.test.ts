import { afterEach, describe, expect, it, vi } from 'vitest'
import { commitWrites, queryCollection } from './firestore'
import type { Env } from './env'

const env: Env = {
  FIREBASE_PROJECT_ID: 'demo',
  FIREBASE_SERVICE_ACCOUNT: '',
  FIREBASE_EMULATOR_HOST: 'http://127.0.0.1:8080',
}

const base = 'http://127.0.0.1:8080/v1/projects/demo/databases/(default)/documents'

function mockFetch() {
  const calls: Array<{ url: string; body: Record<string, unknown> }> = []
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    calls.push({ url, body: JSON.parse(String(init.body)) })
    return new Response('[]', { status: 200 })
  })
  return calls
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('rutas REST de Firestore', () => {
  it('runQuery usa documents:runQuery y un parent de recurso', async () => {
    const calls = mockFetch()
    await queryCollection(env, '', 'workspaces', 'memberIds', 'u1', 10)
    expect(calls[0].url).toBe(`${base}:runQuery`)
    expect(calls[0].body.parent).toBe('projects/demo/databases/(default)/documents')
  })

  it('runQuery anidado usa el parent sin URL', async () => {
    const calls = mockFetch()
    await queryCollection(env, 'workspaces/ws1', 'boards', 'memberIds', 'u1', 10)
    expect(calls[0].body.parent).toBe('projects/demo/databases/(default)/documents/workspaces/ws1')
  })

  it('commit usa documents:commit y nombres de recurso', async () => {
    const calls = mockFetch()
    await commitWrites(env, [
      { path: 'workspaces/ws1', data: { name: 'x' }, fieldPaths: ['name'] },
    ])
    expect(calls[0].url).toBe(`${base}:commit`)
    expect(calls[0].body.writes).toEqual([
      {
        update: {
          name: 'projects/demo/databases/(default)/documents/workspaces/ws1',
          fields: { name: { stringValue: 'x' } },
        },
        updateMask: { fieldPaths: ['name'] },
      },
    ])
  })
})
