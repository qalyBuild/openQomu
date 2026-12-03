import { describe, expect, it } from 'vitest'
import { hashBytes, openToken, readState, sealToken, signState } from './crypto'

const KEY = 'clave-de-prueba-para-el-worker'

describe('cifrado del refresh token', () => {
  it('cifra y descifra', async () => {
    const sealed = await sealToken(KEY, '1//refresh-token-de-google')
    expect(sealed).not.toContain('refresh-token')
    expect(await openToken(KEY, sealed)).toBe('1//refresh-token-de-google')
  })

  it('usa un IV distinto en cada escritura', async () => {
    expect(await sealToken(KEY, 'x')).not.toBe(await sealToken(KEY, 'x'))
  })

  it('falla con otra clave', async () => {
    const sealed = await sealToken(KEY, 'secreto')
    await expect(openToken('otra-clave', sealed)).rejects.toThrow()
  })
})

describe('state de OAuth', () => {
  it('acepta una firma propia y reciente', async () => {
    const state = await signState(KEY, `ws:uid:${Date.now()}`)
    expect(await readState(KEY, state)).toEqual({ workspaceId: 'ws', uid: 'uid' })
  })

  it('rechaza una firma manipulada', async () => {
    const state = await signState(KEY, `ws:uid:${Date.now()}`)
    expect(await readState(KEY, state.replace('ws', 'otro'))).toBeNull()
  })

  it('caduca a los 10 minutos', async () => {
    const state = await signState(KEY, `ws:uid:${Date.now() - 11 * 60_000}`)
    expect(await readState(KEY, state)).toBeNull()
  })
})

describe('hash de contenido', () => {
  it('es estable y distingue contenidos', async () => {
    const first = await hashBytes(new TextEncoder().encode('acta'))
    const again = await hashBytes(new TextEncoder().encode('acta'))
    const other = await hashBytes(new TextEncoder().encode('acta '))
    expect(first).toBe(again)
    expect(first).not.toBe(other)
  })
})
