import { describe, expect, it } from 'vitest'
import { PRODUCT_NAME } from '@/config/product'
import { BUILTIN_THEMES, DEFAULT_THEME_ID, findTheme } from './builtin'

describe('temas incluidos', () => {
  it('ofrece claro, oscuro y ambos liquid glass', () => {
    expect(BUILTIN_THEMES.map(({ id }) => id)).toEqual([
      'openqomu-light',
      'openqomu-dark',
      'liquid-glass-light',
      'liquid-glass-dark',
    ])
    expect(findTheme(DEFAULT_THEME_ID)?.name).toBe(`${PRODUCT_NAME} Oscuro`)
    expect(findTheme(DEFAULT_THEME_ID)?.scheme).toBe('dark')
  })

  it('resuelve el vidrio y el fondo de las variantes liquid glass', () => {
    for (const id of ['liquid-glass-light', 'liquid-glass-dark']) {
      const theme = findTheme(id)
      expect(theme?.options.glass).toMatchObject({
        material: 'clear', renderer: 'auto', svg: true, lensing: 1.15, opacity: 0.44,
      })
      expect(typeof theme?.wallpaper).toBe('string')
    }
  })

  it('resuelve los tokens parciales sobre la base del esquema', () => {
    const light = findTheme('openqomu-light')!
    expect(light.tokens.background).toBe('oklch(0.988 0.003 286)')
    expect(light.tokens.card).toBe(BUILTIN_THEMES[0].tokens.card)
    expect(light.options).toEqual({ font: 'geist', effects: [] })
  })
})
