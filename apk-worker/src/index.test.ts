import { describe, expect, it } from 'vitest'
import worker from './index'

const fakeKv = (entries: Record<string, ArrayBuffer>) =>
  ({
    get: async (key: string, options?: { type?: string }) => {
      const data = entries[key]
      if (!data) return null
      return options?.type === 'arrayBuffer' ? data : new TextDecoder().decode(data)
    },
  }) as unknown as KVNamespace

const envWith = (entries: Record<string, ArrayBuffer>) => ({ APK_BUCKET: fakeKv(entries) })
const apk = new TextEncoder().encode('apk-bytes').buffer as ArrayBuffer

describe('apk worker', () => {
  it('sirve la APK con cabeceras de descarga', async () => {
    const response = await worker.fetch(new Request('https://apk.example/app.apk'), envWith({ 'app.apk': apk }))
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('application/vnd.android.package-archive')
    expect(response.headers.get('content-disposition')).toContain('app.apk')
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array(apk))
  })

  it('responde a HEAD y a latest.json', async () => {
    const head = await worker.fetch(new Request('https://apk.example/app.apk', { method: 'HEAD' }), envWith({ 'app.apk': apk }))
    expect(head.status).toBe(200)
    expect(await head.text()).toBe('')
    const latest = await worker.fetch(new Request('https://apk.example/latest.json'), envWith({ 'latest.json': new TextEncoder().encode('{"version":"1.0.0"}').buffer as ArrayBuffer }))
    expect(latest.status).toBe(200)
    await expect(latest.json()).resolves.toEqual({ version: '1.0.0' })
  })

  it('devuelve 404 sin APK y /health fuera de rutas', async () => {
    const empty = await worker.fetch(new Request('https://apk.example/app.apk'), envWith({}))
    expect(empty.status).toBe(404)
    const health = await worker.fetch(new Request('https://apk.example/health'), envWith({}))
    expect(health.status).toBe(200)
    const missing = await worker.fetch(new Request('https://apk.example/otra'), envWith({}))
    expect(missing.status).toBe(404)
  })
})
