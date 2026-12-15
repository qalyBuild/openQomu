export const PRIORITY_VALUES = ['low', 'medium', 'high', 'urgent', 'paused'] as const
export type Priority = (typeof PRIORITY_VALUES)[number]

export const TASK_LABELS = [
  'diseño',
  'producto',
  'frontend',
  'backend',
  'bug',
  'documentación',
  'marketing',
  'equipo',
] as const

export interface Workspace {
  id: string
  name: string
  icon: string
  description: string
  ownerId: string
}

export interface Member {
  uid: string
  role: 'owner' | 'admin' | 'member'
  displayName: string
  photoURL: string | null
}

export interface BoardColumn {
  id: string
  name: string
  color: string
  isDone: boolean
}

export const DEFAULT_BOARD_COLUMNS: BoardColumn[] = [
  { id: 'dependents', name: 'Dependientes', color: '#ef4444', isDone: false },
  { id: 'todo', name: 'Por hacer', color: '#94a3b8', isDone: false },
  { id: 'doing', name: 'En curso/rechazadas', color: '#8b5cf6', isDone: false },
  { id: 'review', name: 'En revisión', color: '#f59e0b', isDone: false },
  { id: 'done', name: 'Hecho', color: '#10b981', isDone: true },
]

export const BOARD_STATUSES = ['normal', 'paused', 'deprecated'] as const
export type BoardStatus = (typeof BOARD_STATUSES)[number]

export interface Board {
  id: string
  workspaceId: string
  name: string
  description: string
  status: BoardStatus
  columns: BoardColumn[]
  hiddenLabels: string[]
  customLabels: string[]
  createdAt: string
  createdBy: string
}

export interface FileMeta {
  id: string
  workspaceId: string
  name: string
  size: number
  contentType: string
  uploadedBy: string
  createdAt: string
  url: string
  trashedAt: string | null
}

export interface Task {
  id: string
  workspaceId: string
  boardId: string
  title: string
  description: string
  columnId: string
  order: number
  assigneeIds: string[]
  reviewerId: string | null
  /** Tareas de las que depende; solo aplica en la columna Dependientes. */
  dependsOnTaskIds: string[]
  priority: Priority
  dueDate: string | null
  labels: string[]
  attachmentIds: string[]
  createdBy: string
  createdAt: string
  updatedAt: string
  completedAt: string | null
}

export interface TaskComment {
  id: string
  workspaceId: string
  boardId: string
  taskId: string
  authorId: string
  authorName: string
  authorPhotoURL: string | null
  body: string
  createdAt: string
  editedAt?: string | null
}

export interface Page {
  id: string
  workspaceId: string
  title: string
  icon: string
  content: string
  parentId: string | null
  createdBy: string
  createdAt: string
  updatedAt: string
  updatedBy: string
  archived: boolean
}

export type ChannelType = 'public' | 'private'

export interface Channel {
  id: string
  workspaceId: string
  name: string
  description: string
  type: ChannelType
  createdBy: string
  createdAt: string
  archived: boolean
  memberIds: string[]
}

export interface Message {
  id: string
  workspaceId: string
  channelId: string
  authorId: string
  authorName: string
  authorPhotoURL: string | null
  body: string
  createdAt: string
  editedAt: string | null
  deletedAt: string | null
  attachmentIds: string[]
  reactions: Record<string, string[]>
  replyToId: string | null
}

export class ValidationError extends Error {}
export class ForbiddenError extends Error {}
export class NotFoundError extends Error {}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback
}

function asNullableString(value: unknown): string | null {
  return typeof value === 'string' && value ? value : null
}

function asNumber(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
}

function asStringRecord(value: unknown): Record<string, string[]> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const output: Record<string, string[]> = {}
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    const ids = asStringArray(entry)
    if (ids.length > 0) output[key] = ids
  }
  return output
}

export const DEPENDENTS_COLUMN_ID = 'dependents'
export const MAX_TASK_DEPENDENCIES = 10

const EMPTY_TASK_IDS: string[] = []

export function isDependentsColumn(column: Pick<BoardColumn, 'id' | 'name'>): boolean {
  return column.id === DEPENDENTS_COLUMN_ID || /dependiente/i.test(column.name)
}

export function defaultTaskColumnId(columns: BoardColumn[]): string {
  const first =
    columns.find((column) => column.id === 'todo' && !isDependentsColumn(column)) ??
    columns.find((column) => !isDependentsColumn(column)) ??
    columns[0]
  return first?.id ?? 'todo'
}

function resolveDependencyIds(data: Record<string, unknown>): string[] {
  const list = asStringArray(data.dependsOnTaskIds).filter(Boolean)
  if (list.length > 0) return list
  // Compatibilidad con el campo único anterior.
  const legacy = asNullableString(data.dependsOnTaskId)
  return legacy ? [legacy] : []
}

/**
 * Normaliza y valida las tareas relacionadas: no pueden ser la propia tarea,
 * deben existir y no pueden estar completadas.
 */
export function validateDependencies(
  ids: string[] | undefined,
  tasks: Task[],
  columns: BoardColumn[],
  selfId?: string,
): string[] {
  const unique = [...new Set((ids ?? []).map((id) => id.trim()).filter(Boolean))]
  if (unique.length > MAX_TASK_DEPENDENCIES) {
    throw new ValidationError(`Una tarea admite máximo ${MAX_TASK_DEPENDENCIES} relacionadas.`)
  }
  if (unique.length === 0) return unique

  const byId = new Map(tasks.map((task) => [task.id, task]))
  const doneColumns = new Set(
    columns.filter((column) => column.isDone).map((column) => column.id),
  )
  for (const id of unique) {
    if (selfId && id === selfId) {
      throw new ValidationError('Una tarea no puede depender de sí misma.')
    }
    const related = byId.get(id)
    if (!related) throw new ValidationError('La tarea relacionada no existe.')
    if (related.completedAt || doneColumns.has(related.columnId)) {
      throw new ValidationError('No puedes relacionar una tarea completada.')
    }
  }
  return unique
}

function asBoolean(value: unknown): boolean {
  return value === true
}

export function mapWorkspace(id: string, data: Record<string, unknown>): Workspace {
  return {
    id,
    name: asString(data.name, 'Espacio'),
    icon: asString(data.icon, '🪐'),
    description: asString(data.description),
    ownerId: asString(data.ownerId),
  }
}

export function mapMember(id: string, data: Record<string, unknown>): Member {
  const role = data.role
  return {
    uid: asString(data.uid, id),
    role: role === 'owner' || role === 'admin' ? role : 'member',
    displayName: asString(data.displayName, 'Miembro'),
    photoURL: asNullableString(data.photoURL),
  }
}

export function mapBoard(
  id: string,
  workspaceId: string,
  data: Record<string, unknown>,
): Board {
  const rawColumns = Array.isArray(data.columns) ? data.columns : []
  const columns: BoardColumn[] = rawColumns.map((entry) => {
    const column = (entry ?? {}) as Record<string, unknown>
    return {
      id: asString(column.id, 'todo'),
      name: asString(column.name, 'Sin nombre'),
      color: asString(column.color, '#94a3b8'),
      isDone: asBoolean(column.isDone),
    }
  })
  return {
    id,
    workspaceId,
    name: asString(data.name, 'Tablero'),
    description: asString(data.description),
    status: BOARD_STATUSES.includes(data.status as BoardStatus)
      ? (data.status as BoardStatus)
      : 'normal',
    columns:
      columns.length > 0
        ? columns
        : [{ id: 'todo', name: 'Por hacer', color: '#94a3b8', isDone: false }],
    hiddenLabels: asStringArray(data.hiddenLabels),
    customLabels: asStringArray(data.customLabels),
    createdAt: asString(data.createdAt, new Date().toISOString()),
    createdBy: asString(data.createdBy),
  }
}

export function mapFile(id: string, workspaceId: string, data: Record<string, unknown>): FileMeta {
  return {
    id,
    workspaceId,
    name: asString(data.name, 'archivo'),
    size: asNumber(data.size),
    contentType: asString(data.contentType, 'application/octet-stream'),
    uploadedBy: asString(data.uploadedBy),
    createdAt: asString(data.createdAt, new Date().toISOString()),
    url: asString(data.url),
    trashedAt: asNullableString(data.trashedAt),
  }
}

export function mapTask(
  id: string,
  workspaceId: string,
  boardId: string,
  data: Record<string, unknown>,
): Task {
  const priority = data.priority
  return {
    id,
    workspaceId,
    boardId,
    title: asString(data.title, 'Sin título'),
    description: asString(data.description),
    columnId: asString(data.columnId, 'todo'),
    order: asNumber(data.order),
    assigneeIds: asStringArray(data.assigneeIds),
    reviewerId: asNullableString(data.reviewerId),
    dependsOnTaskIds: resolveDependencyIds(data),
    priority: (PRIORITY_VALUES as readonly string[]).includes(String(priority))
      ? (priority as Priority)
      : 'medium',
    dueDate: asNullableString(data.dueDate),
    labels: asStringArray(data.labels),
    attachmentIds: asStringArray(data.attachmentIds),
    createdBy: asString(data.createdBy),
    createdAt: asString(data.createdAt, new Date().toISOString()),
    updatedAt: asString(data.updatedAt, new Date().toISOString()),
    completedAt: asNullableString(data.completedAt),
  }
}

export function mapComment(
  id: string,
  workspaceId: string,
  boardId: string,
  taskId: string,
  data: Record<string, unknown>,
): TaskComment {
  return {
    id,
    workspaceId,
    boardId,
    taskId,
    authorId: asString(data.authorId),
    authorName: asString(data.authorName, 'Miembro'),
    authorPhotoURL: asNullableString(data.authorPhotoURL),
    body: asString(data.body),
    createdAt: asString(data.createdAt, new Date().toISOString()),
    editedAt: asNullableString(data.editedAt),
  }
}

export function mapPage(id: string, workspaceId: string, data: Record<string, unknown>): Page {
  return {
    id,
    workspaceId,
    title: asString(data.title, 'Sin título'),
    icon: asString(data.icon, '📄'),
    content: asString(data.content),
    parentId: asNullableString(data.parentId),
    createdBy: asString(data.createdBy),
    createdAt: asString(data.createdAt, new Date().toISOString()),
    updatedAt: asString(data.updatedAt, new Date().toISOString()),
    updatedBy: asString(data.updatedBy),
    archived: asBoolean(data.archived),
  }
}

export function mapChannel(
  id: string,
  workspaceId: string,
  data: Record<string, unknown>,
): Channel {
  return {
    id,
    workspaceId,
    name: asString(data.name, 'canal'),
    description: asString(data.description),
    type: data.type === 'private' ? 'private' : 'public',
    createdBy: asString(data.createdBy),
    createdAt: asString(data.createdAt, new Date().toISOString()),
    archived: asBoolean(data.archived),
    memberIds: asStringArray(data.memberIds),
  }
}

export function mapMessage(
  id: string,
  workspaceId: string,
  channelId: string,
  data: Record<string, unknown>,
): Message {
  return {
    id,
    workspaceId,
    channelId,
    authorId: asString(data.authorId),
    authorName: asString(data.authorName, 'Usuario'),
    authorPhotoURL: asNullableString(data.authorPhotoURL),
    body: asString(data.body),
    createdAt: asString(data.createdAt, new Date().toISOString()),
    editedAt: asNullableString(data.editedAt),
    deletedAt: asNullableString(data.deletedAt),
    attachmentIds: asStringArray(data.attachmentIds),
    reactions: asStringRecord(data.reactions),
    replyToId: asNullableString(data.replyToId),
  }
}

export function uniqueIds(values: string[] | undefined): string[] {
  return [...new Set((values ?? []).map((value) => value.trim()).filter(Boolean))]
}

export function isReviewColumn(column: Pick<BoardColumn, 'id' | 'name'>): boolean {
  return column.id === 'review' || /revis|review/i.test(column.name)
}

export function isTaskCompleted(task: Task, columns: BoardColumn[]): boolean {
  return Boolean(task.completedAt) || Boolean(columns.find((column) => column.id === task.columnId)?.isDone)
}

export interface BoardSummary {
  total: number
  completed: number
  open: number
  overdue: number
  byColumn: Record<string, number>
  completionRate: number
}

function isOverdue(dueDate: string | null, now: Date): boolean {
  if (!dueDate) return false
  return dueDate < now.toISOString().slice(0, 10)
}

export function summarizeBoard(
  tasks: Task[],
  columns: BoardColumn[],
  now: Date = new Date(),
): BoardSummary {
  const total = tasks.length
  const completed = tasks.filter((task) => isTaskCompleted(task, columns)).length
  const open = tasks.filter(
    (task) => !isTaskCompleted(task, columns) && task.priority !== 'paused',
  ).length
  const overdue = tasks.filter(
    (task) =>
      !isTaskCompleted(task, columns) && task.priority !== 'paused' && isOverdue(task.dueDate, now),
  ).length
  const byColumn: Record<string, number> = {}
  for (const column of columns) byColumn[column.id] = 0
  for (const task of tasks) byColumn[task.columnId] = (byColumn[task.columnId] ?? 0) + 1
  return {
    total,
    completed,
    open,
    overdue,
    byColumn,
    completionRate: total === 0 ? 0 : Math.round((completed / total) * 100),
  }
}

/** Mismas reglas que la app: un miembro solo borra sus tareas; admin y owner, cualquiera. */
export function canDeleteTask(role: Member['role'], task: Task, uid: string): boolean {
  return task.createdBy === uid || role === 'owner' || role === 'admin'
}

export function canManageBoard(role: Member['role'], board: Board, uid: string): boolean {
  return role === 'owner' || role === 'admin' || board.createdBy === uid
}

export function canEditComment(comment: TaskComment, uid: string): boolean {
  return comment.authorId === uid
}

export function canDeleteComment(
  role: Member['role'],
  task: Task,
  comment: TaskComment,
  uid: string,
): boolean {
  return (
    comment.authorId === uid ||
    task.createdBy === uid ||
    role === 'owner' ||
    role === 'admin'
  )
}

export function canManagePage(role: Member['role'], page: Page, uid: string): boolean {
  return page.createdBy === uid || role === 'owner' || role === 'admin'
}

export function validatePageTitle(value: unknown): string {
  if (typeof value !== 'string') throw new ValidationError('El título de la página es obligatorio.')
  const title = value.trim()
  if (title.length > 160) {
    throw new ValidationError('El título de la página no puede superar 160 caracteres.')
  }
  return title || 'Sin título'
}

export function validatePageIcon(value: unknown): string {
  if (value === undefined || value === null) return '📄'
  if (typeof value !== 'string') throw new ValidationError('El icono no es válido.')
  const icon = value.trim()
  if (icon.length > 32) throw new ValidationError('El icono es demasiado largo.')
  return icon || '📄'
}

export function descendantPageIds(pages: Page[], pageId: string): string[] {
  const children = pages.filter((page) => page.parentId === pageId && page.id !== pageId)
  return children.flatMap((child) => [child.id, ...descendantPageIds(pages, child.id)])
}

export function assertCanMovePage(pages: Page[], pageId: string, nextParentId: string | null): void {
  if (nextParentId === null) return
  if (nextParentId === pageId) {
    throw new ValidationError('Una página no puede ser su propio padre.')
  }
  const parent = pages.find((page) => page.id === nextParentId && !page.archived)
  if (!parent) throw new ValidationError('La página de destino no existe.')
  if (descendantPageIds(pages, pageId).includes(nextParentId)) {
    throw new ValidationError('No puedes mover una página dentro de una de sus subpáginas.')
  }
}

export function slugifyChannelName(value: string): string {
  return value
    .normalize('NFC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
}

export function normalizeChannelName(value: unknown): string {
  if (typeof value !== 'string') throw new ValidationError('El nombre del canal es obligatorio.')
  const normalized = slugifyChannelName(value.trim().replace(/^#/, ''))
  if (normalized.length < 2) {
    throw new ValidationError('El nombre del canal debe tener al menos 2 caracteres.')
  }
  if (normalized.length > 40) {
    throw new ValidationError('El nombre del canal no puede superar los 40 caracteres.')
  }
  return normalized
}

export function channelNameKey(name: string): string {
  return slugifyChannelName(name)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
}

export function validateChannelDescription(value: unknown): string {
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string') throw new ValidationError('La descripción no es válida.')
  const description = value.trim()
  if (description.length > 300) {
    throw new ValidationError('La descripción del canal no puede superar 300 caracteres.')
  }
  return description
}

export function validateChannelType(value: unknown): ChannelType {
  if (value === undefined) return 'public'
  if (value !== 'public' && value !== 'private') {
    throw new ValidationError('El tipo de canal no es válido.')
  }
  return value
}

export function canManageChannel(role: Member['role'], channel: Channel, uid: string): boolean {
  return role === 'owner' || role === 'admin' || channel.createdBy === uid
}

export function canAccessChannel(role: Member['role'], channel: Channel, uid: string): boolean {
  return (
    channel.type === 'public' ||
    role === 'owner' ||
    role === 'admin' ||
    channel.memberIds.includes(uid)
  )
}

export const MAX_MESSAGE_LENGTH = 8000

export function validateMessageBody(value: unknown, hasAttachments = false): string {
  const raw = typeof value === 'string' ? value : ''
  if (value !== undefined && value !== null && typeof value !== 'string') {
    throw new ValidationError('El mensaje no es válido.')
  }
  const body = raw.trim()
  if (!body && !hasAttachments) {
    throw new ValidationError('Escribe un mensaje o adjunta un archivo.')
  }
  if (body.length > MAX_MESSAGE_LENGTH) {
    throw new ValidationError(`El mensaje no puede superar los ${MAX_MESSAGE_LENGTH} caracteres.`)
  }
  return body
}

export function canEditMessage(message: Message, uid: string): boolean {
  return message.authorId === uid
}

export function canDeleteMessage(
  role: Member['role'],
  channel: Channel,
  message: Message,
  uid: string,
): boolean {
  return (
    message.authorId === uid ||
    channel.createdBy === uid ||
    role === 'owner' ||
    role === 'admin'
  )
}

export function validateReactionEmoji(value: unknown): string {
  if (typeof value !== 'string') throw new ValidationError('La reacción no es válida.')
  const emoji = value.trim()
  if (!emoji) throw new ValidationError('La reacción no puede estar vacía.')
  if (emoji.length > 32) throw new ValidationError('La reacción es demasiado larga.')
  return emoji
}

export function toggleMessageReaction(
  reactions: Record<string, string[]>,
  emoji: string,
  uid: string,
): Record<string, string[]> {
  const next: Record<string, string[]> = {}
  for (const [key, uids] of Object.entries(reactions ?? {})) {
    next[key] = [...uids]
  }
  const current = next[emoji] ?? []
  if (current.includes(uid)) {
    const filtered = current.filter((candidate) => candidate !== uid)
    if (filtered.length > 0) next[emoji] = filtered
    else delete next[emoji]
  } else {
    next[emoji] = [...current, uid]
  }
  return next
}

export function validateBoardName(value: unknown): string {
  if (typeof value !== 'string') throw new ValidationError('El nombre del tablero es obligatorio.')
  const name = value.trim()
  if (name.length < 2 || name.length > 60) {
    throw new ValidationError('El nombre del tablero debe tener entre 2 y 60 caracteres.')
  }
  return name
}

export function validateColumns(columns: BoardColumn[]): BoardColumn[] {
  if (columns.length === 0) throw new ValidationError('El tablero necesita al menos una columna.')
  const ids = new Set<string>()
  return columns.map((column) => {
    const id = column.id.trim()
    const name = column.name.trim()
    if (!id || !name) throw new ValidationError('Cada columna necesita id y nombre.')
    if (ids.has(id)) throw new ValidationError('Las columnas no pueden repetir identificador.')
    ids.add(id)
    return { id, name, color: column.color || '#94a3b8', isDone: Boolean(column.isDone) }
  })
}

export function assertColumnRemovable(
  column: BoardColumn,
  columns: BoardColumn[],
  tasks: Task[],
): void {
  if (columns.length <= 1) throw new ValidationError('El tablero necesita al menos una columna.')
  if (isDependentsColumn(column)) {
    throw new ValidationError('La columna Dependientes no se puede eliminar.')
  }
  if (tasks.some((task) => task.columnId === column.id)) {
    throw new ValidationError('Mueve las tareas antes de eliminar esta columna.')
  }
}

export function normalizeBoardLabels(value: unknown): string[] {
  if (!Array.isArray(value)) throw new ValidationError('Las etiquetas del tablero no son válidas.')
  const labels = uniqueIds(value.map((item) => String(item).trim().toLowerCase()))
  for (const label of labels) {
    if (label.length > 24) throw new ValidationError('Cada etiqueta admite máximo 24 caracteres.')
  }
  if (labels.length > 50) throw new ValidationError('El tablero admite máximo 50 etiquetas.')
  return labels
}

export function validateTitle(value: unknown): string {
  if (typeof value !== 'string') throw new ValidationError('El título es obligatorio.')
  const title = value.trim()
  if (!title) throw new ValidationError('El título es obligatorio.')
  if (title.length > 160) throw new ValidationError('El título no puede superar 160 caracteres.')
  return title
}

export function validateDescription(value: unknown): string {
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string') throw new ValidationError('La descripción no es válida.')
  const description = value.trim()
  if (description.length > 4000) {
    throw new ValidationError('La descripción no puede superar 4000 caracteres.')
  }
  return description
}

export function validatePriority(value: unknown): Priority {
  if (value === undefined) return 'medium'
  if (!(PRIORITY_VALUES as readonly string[]).includes(String(value))) {
    throw new ValidationError('La prioridad no es válida.')
  }
  return value as Priority
}

export function validateDueDate(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new ValidationError('La fecha límite debe tener formato AAAA-MM-DD.')
  }
  const [year, month, day] = value.split('-').map(Number)
  const date = new Date(year, month - 1, day)
  if (
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day
  ) {
    throw new ValidationError('La fecha límite no es válida.')
  }
  return value
}

export function validateLabels(value: unknown): string[] {
  if (value === undefined) return []
  if (!Array.isArray(value)) throw new ValidationError('Las etiquetas no son válidas.')
  const labels = uniqueIds(value.map((item) => String(item).trim().toLowerCase()))
  if (labels.length > 8) throw new ValidationError('Puedes usar como máximo 8 etiquetas.')
  for (const label of labels) {
    if (label.length > 24) throw new ValidationError('Cada etiqueta admite máximo 24 caracteres.')
  }
  return labels
}

export function nextTaskOrder(tasks: Task[], columnId: string): number {
  const columnTasks = tasks.filter((task) => task.columnId === columnId)
  if (columnTasks.length === 0) return 0
  return Math.max(...columnTasks.map((task) => task.order)) + 1
}

function sortByOrder(tasks: Task[]): Task[] {
  return [...tasks].sort((a, b) => a.order - b.order || a.createdAt.localeCompare(b.createdAt))
}

export function moveTasks(
  tasks: Task[],
  taskId: string,
  toColumnId: string,
  toIndex: number,
  columns: BoardColumn[],
  now: string = new Date().toISOString(),
): Task[] {
  const task = tasks.find((candidate) => candidate.id === taskId)
  if (!task) throw new NotFoundError('La tarea no existe.')
  const targetColumn = columns.find((column) => column.id === toColumnId)
  if (!targetColumn) throw new ValidationError('La columna de destino no existe.')

  const fromColumnId = task.columnId
  const sourceTasks = sortByOrder(tasks.filter((candidate) => candidate.columnId === fromColumnId))
  const targetTasks =
    fromColumnId === toColumnId
      ? sourceTasks
      : sortByOrder(tasks.filter((candidate) => candidate.columnId === toColumnId))

  const movingIndex = sourceTasks.findIndex((candidate) => candidate.id === taskId)
  if (movingIndex === -1) throw new NotFoundError('La tarea no existe.')
  const [moving] = sourceTasks.splice(movingIndex, 1)

  const safeIndex = Math.max(0, Math.min(toIndex, targetTasks.length))
  const previous = targetTasks[safeIndex - 1]
  const next = targetTasks[safeIndex]
  // Orden fraccional: solo se reescribe la tarea movida, no toda la columna.
  const order =
    previous && next
      ? (previous.order + next.order) / 2
      : next
        ? next.order - 1
        : previous
          ? previous.order + 1
          : 0
  const completedAt = targetColumn.isDone ? (moving.completedAt ?? now) : null
  const reviewerId = targetColumn.isDone ? null : moving.reviewerId
  const dependsOnTaskIds = isDependentsColumn(targetColumn) ? moving.dependsOnTaskIds : EMPTY_TASK_IDS

  const updated = new Map<string, Task>([
    [
      taskId,
      {
        ...moving,
        columnId: targetColumn.id,
        order,
        completedAt,
        reviewerId,
        dependsOnTaskIds,
        updatedAt: now,
      },
    ],
  ])

  // Al completar una tarea, sus dependientes salen de Dependientes cuando todas están hechas.
  if (targetColumn.isDone && !task.completedAt) {
    releaseDependents(tasks, updated, taskId, columns, now)
  }

  return tasks.map((candidate) => updated.get(candidate.id) ?? candidate)
}

function releaseDependents(
  tasks: Task[],
  updated: Map<string, Task>,
  completedTaskId: string,
  columns: BoardColumn[],
  now: string,
): void {
  const columnById = new Map(columns.map((column) => [column.id, column]))
  const dependentColumn = columns.find(isDependentsColumn)
  if (!dependentColumn) return

  const byId = new Map(tasks.map((task) => [task.id, task]))
  const resolve = (taskId: string): Task | null => updated.get(taskId) ?? byId.get(taskId) ?? null
  const doneColumns = new Set(columns.filter((column) => column.isDone).map((column) => column.id))

  const dependents = tasks
    .filter(
      (candidate) =>
        candidate.columnId === dependentColumn.id &&
        candidate.dependsOnTaskIds.includes(completedTaskId) &&
        candidate.id !== completedTaskId,
    )
    .sort((a, b) => a.order - b.order)
  if (dependents.length === 0) return

  const targetColumnId = defaultTaskColumnId(columns)
  if (targetColumnId === dependentColumn.id || !columnById.has(targetColumnId)) return

  const currentOrders = tasks
    .map((candidate) => updated.get(candidate.id) ?? candidate)
    .filter((candidate) => candidate.columnId === targetColumnId)
    .map((candidate) => candidate.order)
  let nextOrder = currentOrders.length > 0 ? Math.max(...currentOrders) + 1 : 0

  for (const dependent of dependents) {
    const allDone = dependent.dependsOnTaskIds.every((taskId) => {
      const related = resolve(taskId)
      return !related || Boolean(related.completedAt) || doneColumns.has(related.columnId)
    })
    if (!allDone) continue

    updated.set(dependent.id, {
      ...dependent,
      columnId: targetColumnId,
      order: nextOrder,
      completedAt: null,
      dependsOnTaskIds: [],
      updatedAt: now,
    })
    nextOrder += 1
  }
}
