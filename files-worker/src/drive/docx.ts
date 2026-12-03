/**
 * Edición de docx sin dependencias: se lee y se reescribe solo
 * `word/document.xml`, párrafo a párrafo, conservando el resto del paquete
 * (estilos, imágenes, relaciones) y el formato del primer run de cada párrafo.
 *
 * shortcut: si el usuario añade o quita párrafos no se puede mapear el texto
 * al docx original; el llamante crea una copia de conflicto en vez de escribir.
 */

const DOCUMENT_ENTRY = 'word/document.xml'

export class DocxShapeError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'DocxShapeError'
  }
}

const PARAGRAPH = /<w:p(?:\s[^>]*)?>([\s\S]*?)<\/w:p>/g
const TEXT_RUN = /(<w:t(?:\s[^>]*)?>)([\s\S]*?)<\/w:t>/g

/** `<w:p/>` y `<w:p .../>` cuentan como párrafo vacío. */
function normalizeEmptyParagraphs(xml: string): string {
  return xml.replace(/<w:p(\s[^>]*)?\/>/g, '<w:p$1></w:p>')
}

function decodeXml(value: string): string {
  return value
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&amp;/g, '&')
}

function encodeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/** Texto visible de cada párrafo, en orden. */
export function docxParagraphs(xml: string): string[] {
  const paragraphs: string[] = []
  for (const match of normalizeEmptyParagraphs(xml).matchAll(PARAGRAPH)) {
    let text = ''
    for (const run of match[1].matchAll(TEXT_RUN)) text += decodeXml(run[2])
    paragraphs.push(text)
  }
  return paragraphs
}

function rewriteParagraph(inner: string, text: string): string {
  const escaped = encodeXml(text)
  let first = true
  let replaced = inner.replace(TEXT_RUN, (_whole, open: string) => {
    if (!first) return `${open}</w:t>`
    first = false
    return `${open.includes('xml:space') ? open : '<w:t xml:space="preserve">'}${escaped}</w:t>`
  })
  if (first && text) {
    // Párrafo sin runs de texto: se añade uno al final respetando `w:pPr`.
    replaced = `${replaced}<w:r><w:t xml:space="preserve">${escaped}</w:t></w:r>`
    return replaced
  }
  return replaced
}

/** Sustituye el texto de cada párrafo; exige el mismo número de párrafos. */
export function applyDocxParagraphs(xml: string, paragraphs: readonly string[]): string {
  const normalized = normalizeEmptyParagraphs(xml)
  const found = normalized.match(PARAGRAPH) ?? []
  if (found.length !== paragraphs.length) {
    throw new DocxShapeError(
      `El docx tiene ${found.length} párrafos y el texto editado ${paragraphs.length}.`,
    )
  }
  let index = 0
  return normalized.replace(PARAGRAPH, (whole, inner: string) => {
    const replacement = whole.replace(inner, () => rewriteParagraph(inner, paragraphs[index]))
    index += 1
    return replacement
  })
}

// --- ZIP (solo lo imprescindible para leer y reescribir una entrada) ---

const EOCD_SIGNATURE = 0x06054b50
const CENTRAL_SIGNATURE = 0x02014b50
const LOCAL_SIGNATURE = 0x04034b50

const crcTable = (() => {
  const table = new Uint32Array(256)
  for (let index = 0; index < 256; index += 1) {
    let value = index
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1
    }
    table[index] = value >>> 0
  }
  return table
})()

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff
  for (const byte of bytes) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

function readU16(view: DataView, offset: number): number {
  return view.getUint16(offset, true)
}

function readU32(view: DataView, offset: number): number {
  return view.getUint32(offset, true)
}

function findEocd(view: DataView): number {
  const start = Math.max(0, view.byteLength - 0xffff - 22)
  for (let offset = view.byteLength - 22; offset >= start; offset -= 1) {
    if (readU32(view, offset) === EOCD_SIGNATURE) return offset
  }
  throw new Error('El docx no tiene un ZIP válido.')
}

interface ZipEntry {
  name: string
  method: number
  flags: number
  time: number
  date: number
  crc: number
  compressedSize: number
  size: number
  dataOffset: number
}

function readEntries(bytes: Uint8Array): ZipEntry[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const eocd = findEocd(view)
  const count = readU16(view, eocd + 10)
  let offset = readU32(view, eocd + 16)
  const entries: ZipEntry[] = []
  for (let index = 0; index < count; index += 1) {
    if (readU32(view, offset) !== CENTRAL_SIGNATURE) break
    const nameLength = readU16(view, offset + 28)
    const extraLength = readU16(view, offset + 30)
    const commentLength = readU16(view, offset + 32)
    const name = new TextDecoder().decode(
      bytes.subarray(offset + 46, offset + 46 + nameLength),
    )
    const localOffset = readU32(view, offset + 42)
    const localNameLength = readU16(view, localOffset + 26)
    const localExtraLength = readU16(view, localOffset + 28)
    entries.push({
      name,
      method: readU16(view, offset + 10),
      flags: readU16(view, offset + 8),
      time: readU16(view, offset + 12),
      date: readU16(view, offset + 14),
      crc: readU32(view, offset + 16),
      compressedSize: readU32(view, offset + 20),
      size: readU32(view, offset + 24),
      dataOffset: localOffset + 30 + localNameLength + localExtraLength,
    })
    offset += 46 + nameLength + extraLength + commentLength
  }
  return entries
}

async function inflateRaw(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

async function deflateRaw(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

export async function readZipEntry(bytes: Uint8Array, name: string): Promise<Uint8Array> {
  const entry = readEntries(bytes).find((item) => item.name === name)
  if (!entry) throw new Error(`El docx no contiene ${name}.`)
  const raw = bytes.subarray(entry.dataOffset, entry.dataOffset + entry.compressedSize)
  if (entry.method === 0) return raw.slice()
  if (entry.method === 8) return inflateRaw(raw)
  throw new Error(`Método de compresión no soportado (${entry.method}).`)
}

function writeU16(view: DataView, offset: number, value: number): void {
  view.setUint16(offset, value, true)
}

function writeU32(view: DataView, offset: number, value: number): void {
  view.setUint32(offset, value, true)
}

/** Reemplaza una entrada y reescribe el ZIP conservando el resto tal cual. */
export async function writeZipEntry(
  bytes: Uint8Array,
  name: string,
  content: Uint8Array,
): Promise<Uint8Array> {
  const entries = readEntries(bytes)
  if (!entries.some((entry) => entry.name === name)) {
    throw new Error(`El docx no contiene ${name}.`)
  }
  const deflated = await deflateRaw(content)
  const useDeflate = deflated.byteLength < content.byteLength
  const chunks: Uint8Array[] = []
  const directory: Uint8Array[] = []
  let offset = 0
  const encoder = new TextEncoder()

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name)
    const replaced = entry.name === name
    const payload = replaced
      ? useDeflate
        ? deflated
        : content
      : bytes.subarray(entry.dataOffset, entry.dataOffset + entry.compressedSize)
    const crc = replaced ? crc32(content) : entry.crc
    const compressedSize = replaced ? payload.byteLength : entry.compressedSize
    const size = replaced ? content.byteLength : entry.size
    const method = replaced ? (useDeflate ? 8 : 0) : entry.method

    // Bit 3 = tamaños en descriptor de datos. Al reescribir ponemos tamaños
    // reales en la cabecera, así que hay que limpiarlo.
    const flags = entry.flags & ~0x0008
    const local = new Uint8Array(30 + nameBytes.byteLength)
    const localView = new DataView(local.buffer)
    writeU32(localView, 0, LOCAL_SIGNATURE)
    writeU16(localView, 4, 20)
    writeU16(localView, 6, flags)
    writeU16(localView, 8, method)
    writeU16(localView, 10, entry.time)
    writeU16(localView, 12, entry.date)
    writeU32(localView, 14, crc)
    writeU32(localView, 18, compressedSize)
    writeU32(localView, 22, size)
    writeU16(localView, 26, nameBytes.byteLength)
    writeU16(localView, 28, 0)
    local.set(nameBytes, 30)

    chunks.push(local, payload)

    const central = new Uint8Array(46 + nameBytes.byteLength)
    const centralView = new DataView(central.buffer)
    writeU32(centralView, 0, CENTRAL_SIGNATURE)
    writeU16(centralView, 4, 20)
    writeU16(centralView, 6, 20)
    writeU16(centralView, 8, flags)
    writeU16(centralView, 10, method)
    writeU16(centralView, 12, entry.time)
    writeU16(centralView, 14, entry.date)
    writeU32(centralView, 16, crc)
    writeU32(centralView, 20, compressedSize)
    writeU32(centralView, 24, size)
    writeU16(centralView, 28, nameBytes.byteLength)
    writeU16(centralView, 30, 0)
    writeU16(centralView, 32, 0)
    writeU16(centralView, 34, 0)
    writeU16(centralView, 36, 0)
    writeU32(centralView, 38, 0)
    writeU32(centralView, 42, offset)
    central.set(nameBytes, 46)
    directory.push(central)

    offset += local.byteLength + payload.byteLength
  }

  const directorySize = directory.reduce((sum, part) => sum + part.byteLength, 0)
  const end = new Uint8Array(22)
  const endView = new DataView(end.buffer)
  writeU32(endView, 0, EOCD_SIGNATURE)
  writeU16(endView, 8, entries.length)
  writeU16(endView, 10, entries.length)
  writeU32(endView, 12, directorySize)
  writeU32(endView, 16, offset)

  return concat([...chunks, ...directory, end])
}

function concat(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.byteLength, 0)
  const output = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    output.set(part, offset)
    offset += part.byteLength
  }
  return output
}

export async function extractDocxText(bytes: Uint8Array): Promise<string> {
  const xml = new TextDecoder().decode(await readZipEntry(bytes, DOCUMENT_ENTRY))
  return docxParagraphs(xml).join('\n')
}

/** Aplica el texto editado al docx. Lanza `DocxShapeError` si no encaja. */
export async function applyDocxText(bytes: Uint8Array, text: string): Promise<Uint8Array> {
  const xml = new TextDecoder().decode(await readZipEntry(bytes, DOCUMENT_ENTRY))
  const updated = applyDocxParagraphs(xml, text.split(/\r?\n/))
  return writeZipEntry(bytes, DOCUMENT_ENTRY, new TextEncoder().encode(updated))
}
