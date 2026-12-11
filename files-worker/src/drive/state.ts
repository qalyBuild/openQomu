/**
 * Lógica pura del sync: sin red, sin Supabase. Se prueba con vitest.
 */

export type SyncDirection = 'push' | 'pull' | 'conflict' | 'none'

export interface SyncSignals {
  localChanged: boolean
  remoteChanged: boolean
}

/**
 * Decisión de tres bandas. Si cambiaron los dos lados nunca se sobrescribe:
 * se genera una copia de conflicto.
 */
export function decideSync({ localChanged, remoteChanged }: SyncSignals): SyncDirection {
  if (localChanged && remoteChanged) return 'conflict'
  if (localChanged) return 'push'
  if (remoteChanged) return 'pull'
  return 'none'
}

/** `acta.docx` → `acta (conflicto Drive 2026-11-18 09.14).docx` */
export function conflictName(name: string, at: Date): string {
  const stamp = at.toISOString().slice(0, 16).replace('T', ' ').replace(':', '.')
  const dot = name.lastIndexOf('.')
  const base = dot > 0 ? name.slice(0, dot) : name
  const extension = dot > 0 ? name.slice(dot) : ''
  return `${base} (conflicto Drive ${stamp})${extension}`
}

/** Recorre los padres hasta la raíz; `null` si no cuelga de ella. */
export function isUnderRoot(
  parents: readonly string[],
  folderParents: ReadonlyMap<string, string | null>,
  rootId: string,
): boolean {
  const queue = [...parents]
  const seen = new Set<string>()
  while (queue.length > 0) {
    const id = queue.shift() as string
    if (id === rootId) return true
    if (seen.has(id)) continue
    seen.add(id)
    const parent = folderParents.get(id)
    if (parent) queue.push(parent)
  }
  return false
}

export type DriveKind = 'doc' | 'docx' | 'sheet' | 'slides' | 'folder' | 'binary'

const GOOGLE_APPS = 'application/vnd.google-apps.'

/** Traduce el MIME de Drive a lo que la aplicación sabe hacer con él. */
export function driveKindOf(mimeType: string): DriveKind {
  if (mimeType === `${GOOGLE_APPS}folder`) return 'folder'
  if (mimeType === `${GOOGLE_APPS}document`) return 'doc'
  if (mimeType === `${GOOGLE_APPS}spreadsheet`) return 'sheet'
  if (mimeType === `${GOOGLE_APPS}presentation`) return 'slides'
  if (mimeType === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') {
    return 'docx'
  }
  return 'binary'
}

/** Solo Docs, docx y texto plano se editan desde la aplicación. */
export function isEditable(kind: DriveKind, contentType: string): boolean {
  if (kind === 'sheet' || kind === 'slides' || kind === 'folder') return false
  if (kind === 'doc' || kind === 'docx') return true
  return contentType.startsWith('text/')
}

/** Nombre con el que se guarda en la aplicación el contenido editable de cada tipo. */
export function localFileName(name: string, kind: DriveKind): string {
  if (kind === 'doc' && !name.toLowerCase().endsWith('.md')) return `${name}.md`
  if (kind === 'sheet' && !name.toLowerCase().endsWith('.csv')) return `${name}.csv`
  if (kind === 'slides' && !name.toLowerCase().endsWith('.pdf')) return `${name}.pdf`
  return name
}

export function exportMimeFor(kind: DriveKind): string | null {
  if (kind === 'doc') return 'text/markdown'
  if (kind === 'sheet') return 'text/csv'
  if (kind === 'slides') return 'application/pdf'
  return null
}

/** Estado de papelera que debe reflejar la aplicación cuando llega un cambio de Drive. */
export function trashMirror(
  remoteTrashed: boolean,
  localTrashed: boolean,
): 'trash' | 'restore' | 'none' {
  if (remoteTrashed && !localTrashed) return 'trash'
  if (!remoteTrashed && localTrashed) return 'restore'
  return 'none'
}
