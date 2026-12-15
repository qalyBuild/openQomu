import { describe, expect, it } from 'vitest'
import { EMPTY_PAGE_CONTENT, normalizePageContent, pageExcerpt, pageText } from './rich-text'

describe('contenido de páginas', () => {
  it('convierte Markdown en documento TipTap y extrae texto legible', () => {
    const content = normalizePageContent(
      [
        '# Roadmap Q4',
        '',
        'Primer párrafo con **negrita**, *cursiva*, `código` y [un enlace](https://example.com).',
        '',
        '- Uno',
        '- Dos',
        '',
        '1. Paso uno',
        '2. Paso dos',
        '',
        '- [ ] Pendiente',
        '- [x] Hecho',
        '',
        '> Cita',
        '',
        '```ts',
        'const x = 1',
        '```',
        '',
        '---',
      ].join('\n'),
    )
    const doc = JSON.parse(content) as { type: string; content: Array<{ type: string }> }
    expect(doc.type).toBe('doc')
    expect(doc.content.map((block) => block.type)).toEqual([
      'heading',
      'paragraph',
      'bulletList',
      'orderedList',
      'taskList',
      'blockquote',
      'codeBlock',
      'horizontalRule',
    ])

    const text = pageText(content)
    expect(text).toContain('Roadmap Q4')
    expect(text).toContain('Primer párrafo con negrita, cursiva, código y un enlace.')
    expect(text).toContain('- Uno')
    expect(text).toContain('1. Paso uno')
    expect(text).toContain('- [ ] Pendiente')
    expect(text).toContain('- [x] Hecho')
    expect(text).toContain('> Cita')
    expect(text).toContain('const x = 1')
  })

  it('conserva el TipTap JSON válido sin reinterpretarlo', () => {
    const original = JSON.stringify({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [{ type: 'text', text: 'Hola', marks: [{ type: 'bold' }] }],
        },
      ],
    })
    expect(normalizePageContent(original)).toBe(original)
    expect(pageText(original)).toBe('Hola')
  })

  it('trata JSON inválido o vacío como texto o documento vacío', () => {
    expect(normalizePageContent('')).toBe(EMPTY_PAGE_CONTENT)
    expect(normalizePageContent(null)).toBe(EMPTY_PAGE_CONTENT)
    expect(pageText(normalizePageContent('{"no":"es tip tap"}'))).toBe('{"no":"es tip tap"}')
    expect(pageText(EMPTY_PAGE_CONTENT)).toBe('')
  })

  it('genera extractos recortados', () => {
    const content = normalizePageContent('Una frase bastante larga para recortar en el extracto.')
    expect(pageExcerpt(content, 12)).toBe('Una frase b…')
    expect(pageExcerpt(EMPTY_PAGE_CONTENT)).toBe('')
  })
})
