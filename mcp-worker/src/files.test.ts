import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  resolveFileBackend,
  sanitizeFileName,
  uploadWorkspaceFile,
} from './files'
import type { Env } from './env'

vi.mock('./firestore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./firestore')>()
  return {
    ...actual,
    getGoogleAccessToken: vi.fn(async () => 'google-token'),
  }
})

const baseEnv: Env = {
  FIREBASE_PROJECT_ID: 'demo',
  FIREBASE_SERVICE_ACCOUNT: '',
  FIREBASE_EMULATOR_HOST: 'http://127.0.0.1:8080',
}

const documents =
  'http://127.0.0.1:8080/v1/projects/demo/databases/(default)/documents'

function jsonResponse(body: unknown = {}, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('backend de archivos', () => {
  it('respeta FILE_STORAGE y si falta deduce por credenciales', () => {
    expect(resolveFileBackend(baseEnv)).toBe('firestore')
    expect(
      resolveFileBackend({
        ...baseEnv,
        SUPABASE_URL: 'https://demo.supabase.co',
        SUPABASE_SERVICE_ROLE_KEY: 'key',
      }),
    ).toBe('supabase')
    expect(
      resolveFileBackend({ ...baseEnv, FIREBASE_STORAGE_BUCKET: 'demo.appspot.com' }),
    ).toBe('storage')
    expect(
      resolveFileBackend({
        ...baseEnv,
        SUPABASE_URL: 'https://demo.supabase.co',
        SUPABASE_SERVICE_ROLE_KEY: 'key',
        FILE_STORAGE: 'firestore',
      }),
    ).toBe('firestore')
    expect(() => resolveFileBackend({ ...baseEnv, FILE_STORAGE: 'nope' })).toThrow(
      'FILE_STORAGE',
    )
  })

  it('sanea nombres y rechaza ejecutables o base64 inválido', async () => {
    expect(sanitizeFileName('../foto.png')).toBe('foto.png')
    await expect(
      uploadWorkspaceFile(baseEnv, 'ws', {
        name: 'virus.exe',
        contentBase64: 'aG9sYQ==',
        uploadedBy: 'u1',
      }),
    ).rejects.toThrow('ejecutables')
    await expect(
      uploadWorkspaceFile(baseEnv, 'ws', {
        name: 'foto.png',
        contentBase64: '%%%',
        uploadedBy: 'u1',
      }),
    ).rejects.toThrow('base64')
  })

  it('sube al modo Firestore en metadato y contenido', async () => {
    const calls: Array<{ url: string; body: Record<string, unknown> }> = []
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      calls.push({ url, body: JSON.parse(String(init.body)) })
      return jsonResponse()
    })
    const uploaded = await uploadWorkspaceFile(baseEnv, 'ws', {
      name: 'foto.png',
      contentType: 'image/png',
      contentBase64: 'aG9sYQ==',
      uploadedBy: 'u1',
    })
    expect(uploaded.file.name).toBe('foto.png')
    expect(uploaded.file.size).toBe(4)
    expect(uploaded.file.contentType).toBe('image/png')
    expect(calls[0].url).toBe(`${documents}:commit`)
    const writes = calls[0].body.writes as Array<{
      update: { name: string; fields: Record<string, { stringValue?: string }> }
      updateMask: { fieldPaths: string[] }
    }>
    expect(writes).toHaveLength(2)
    expect(writes[0].update.name).toContain(`/workspaces/ws/files/${uploaded.file.id}`)
    expect(writes[0].update.fields.backend?.stringValue).toBe('firestore')
    expect(writes[1].update.name).toContain(
      `/workspaces/ws/files/${uploaded.file.id}/data/main`,
    )
    expect(writes[1].update.fields.data?.stringValue).toBe('data:image/png;base64,aG9sYQ==')
  })

  it('sube a Supabase Storage y guarda metadatos en files', async () => {
    const env: Env = {
      ...baseEnv,
      SUPABASE_URL: 'https://demo.supabase.co',
      SUPABASE_SERVICE_ROLE_KEY: 'service-key',
    }
    const calls: Array<{ url: string; init: RequestInit }> = []
    vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
      calls.push({ url, init })
      return jsonResponse([{}])
    })
    const uploaded = await uploadWorkspaceFile(env, 'ws', {
      name: 'clip.mp4',
      contentType: 'video/mp4',
      contentBase64: 'aG9sYQ==',
      uploadedBy: 'u1',
    })
    expect(uploaded.file.name).toBe('clip.mp4')
    expect(uploaded.file.contentType).toBe('video/mp4')
    expect(calls[0].url).toBe(
      `https://demo.supabase.co/storage/v1/object/files/ws/${uploaded.file.id}`,
    )
    expect((calls[0].init.headers as Record<string, string>).authorization).toBe(
      'Bearer service-key',
    )
    expect(calls[1].url).toBe('https://demo.supabase.co/rest/v1/files')
    const row = JSON.parse(String(calls[1].init.body)) as Record<string, unknown>
    expect(row.id).toBe(uploaded.file.id)
    expect(row.path).toBe(`supabase://ws/${uploaded.file.id}`)
    expect(row.content_type).toBe('video/mp4')
  })

  it('sube a Firebase Storage y guarda el metadato con URL de descarga', async () => {
    const env: Env = {
      ...baseEnv,
      FILE_STORAGE: 'storage',
      FIREBASE_STORAGE_BUCKET: 'demo.appspot.com',
    }
    const calls: string[] = []
    vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
      calls.push(`${init.method ?? 'GET'} ${url}`)
      return jsonResponse({ name: 'ok' })
    })
    const uploaded = await uploadWorkspaceFile(env, 'ws', {
      name: 'foto.png',
      contentType: 'image/png',
      contentBase64: 'aG9sYQ==',
      uploadedBy: 'u1',
    })
    expect(calls[0]).toContain('POST https://storage.googleapis.com/upload/storage/v1/b/demo.appspot.com/o?uploadType=media')
    expect(calls[1]).toContain('PATCH https://storage.googleapis.com/storage/v1/b/demo.appspot.com/o/')
    expect(calls[2]).toContain(`POST ${documents}/workspaces/ws/files?documentId=${uploaded.file.id}`)
    expect(uploaded.file.url).toContain('firebasestorage.googleapis.com')
    expect(uploaded.file.url).toContain('token=')
  })
})
