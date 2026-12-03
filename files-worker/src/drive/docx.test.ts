import { describe, expect, it } from 'vitest'
import {
  DocxShapeError,
  applyDocxParagraphs,
  applyDocxText,
  docxParagraphs,
  extractDocxText,
  readZipEntry,
} from './docx'

/** docx mínimo real (ZIP deflate) con dos párrafos de texto. */
const DOCX_BASE64 =
  'UEsDBBQAAAAIAGBlcl3uR1hmHwAAAB0AAAATAAAAW0NvbnRlbnRfVHlwZXNdLnhtbLOxr8jNUShLLSrOzM+zVTLUM1Cyt7MJqSxILda3AwBQSwMEFAAAAAgAYGVyXY9GPK7iAAAAbgEAABEAAAB3b3JkL2RvY3VtZW50LnhtbG1QwW7DIAy97ysQ95V0h2mKAlUvO0da9wEUvBQJcAROs3zUvmI/NlKqTJN2ecZ+z8/G3eEzeHaFlB1Gyfe7hjOIBq2Lg+Tvp9fHF84y6Wi1xwiSL5D5QT10c2vRTAEiseIQcztLfiEaWyGyuUDQeYcjxMJ9YAqaSpoGMWOyY0IDOZcBwYunpnkWQbvIVbE8o13WON6gT7fwRosHNrdX7SU/OZo8cqE6sSkq1Pe5MveM1NGQZvu1RJWojduQu6xPLkDSzH9/RdB/5JuGLSzDMJVL/G8nVsxgqE91ifob8Xsp9QNQSwECFAMUAAAACABgZXJd7kdYZh8AAAAdAAAAEwAAAAAAAAAAAAAAgAEAAAAAW0NvbnRlbnRfVHlwZXNdLnhtbFBLAQIUAxQAAAAIAGBlcl2PRjyu4gAAAG4BAAARAAAAAAAAAAAAAACAAVAAAAB3b3JkL2RvY3VtZW50LnhtbFBLBQYAAAAAAgACAIAAAABhAQAAAAA='

function fixture(): Uint8Array {
  const binary = atob(DOCX_BASE64)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  return bytes
}

describe('texto de docx', () => {
  it('lee los párrafos y une los runs', () => {
    expect(
      docxParagraphs(
        '<w:body><w:p><w:r><w:t>Hola</w:t></w:r></w:p><w:p><w:r><w:t>A&amp;B</w:t></w:r></w:p></w:body>',
      ),
    ).toEqual(['Hola', 'A&B'])
  })

  it('escribe el texto conservando el formato del primer run', () => {
    const xml =
      '<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:rPr><w:b/></w:rPr><w:t>viejo</w:t></w:r><w:r><w:t> resto</w:t></w:r></w:p>'
    const updated = applyDocxParagraphs(xml, ['nuevo & limpio'])
    expect(updated).toContain('<w:pPr><w:jc w:val="center"/></w:pPr>')
    expect(updated).toContain('<w:rPr><w:b/></w:rPr>')
    expect(updated).toContain('nuevo &amp; limpio')
    expect(docxParagraphs(updated)).toEqual(['nuevo & limpio'])
  })

  it('rechaza un número de párrafos distinto', () => {
    expect(() => applyDocxParagraphs('<w:p><w:r><w:t>a</w:t></w:r></w:p>', ['a', 'b'])).toThrow(
      DocxShapeError,
    )
  })
})

describe('zip de docx', () => {
  it('lee word/document.xml', async () => {
    const xml = new TextDecoder().decode(await readZipEntry(fixture(), 'word/document.xml'))
    expect(xml).toContain('Acta 1')
  })

  it('extrae el texto de un docx real', async () => {
    expect(await extractDocxText(fixture())).toBe('Acta 1\nPrimera línea y segunda\n')
  })

  it('reescribe el texto y el paquete sigue siendo válido', async () => {
    const updated = await applyDocxText(fixture(), 'Acta 1\nPrimera línea y segunda\n')
    expect(await extractDocxText(updated)).toBe('Acta 1\nPrimera línea y segunda\n')
  })

  it('cambia el texto de una línea sin romper el resto', async () => {
    const updated = await applyDocxText(fixture(), 'Acta 1\nLínea corregida\n')
    expect(await extractDocxText(updated)).toBe('Acta 1\nLínea corregida\n')
    const types = await readZipEntry(updated, '[Content_Types].xml')
    expect(types.byteLength).toBeGreaterThan(0)
  })

  it('falla si el número de líneas no cuadra con el docx', async () => {
    await expect(applyDocxText(fixture(), 'solo una')).rejects.toThrow(DocxShapeError)
  })
})
