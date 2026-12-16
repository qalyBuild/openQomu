import { env as workerEnv } from 'cloudflare:workers'
import { McpServer } from '@modelcontextprotocol/server'
import { getMcpAuthContext } from 'agents/mcp/server'
import { z } from 'zod'
import { auditWrite } from './audit'
import type { AuthProps } from './auth'
import {
  assertWriteScope,
  channelPath,
  commentPath,
  listBoards,
  listChannels,
  listFiles,
  listMembers,
  listMessages,
  listPages,
  listTasks,
  listWorkspacesForUser,
  messagePath,
  pagePath,
  requireBoard,
  requireChannel,
  requireFile,
  requireMembership,
  requireMessage,
  requirePage,
  requireTask,
  requireWorkspace,
  resolveWorkspaceId,
  taskPath,
} from './data'
import {
  DEFAULT_BOARD_COLUMNS,
  ForbiddenError,
  NotFoundError,
  ValidationError,
  assertCanMovePage,
  assertColumnRemovable,
  canAccessChannel,
  canDeleteComment,
  canDeleteMessage,
  canDeleteTask,
  canEditComment,
  canEditMessage,
  canManageBoard,
  canManageChannel,
  canManagePage,
  channelNameKey,
  isDependentsColumn,
  isReviewColumn,
  mapComment,
  moveTasks,
  nextTaskOrder,
  normalizeBoardLabels,
  normalizeChannelName,
  summarizeBoard,
  toggleMessageReaction,
  uniqueIds,
  validateBoardName,
  validateChannelDescription,
  validateChannelType,
  validateColumns,
  validateDescription,
  validateDependencies,
  validateDueDate,
  validateLabels,
  validateMessageBody,
  validatePageIcon,
  validatePageTitle,
  validatePriority,
  validateReactionEmoji,
  validateTitle,
  type Board,
  type BoardColumn,
  type Channel,
  type Member,
  type Message,
  type Page,
  type Task,
  type TaskComment,
} from './domain'
import { uploadWorkspaceFile } from './files'
import { normalizePageContent, pageExcerpt, pageText } from './rich-text'
import { productName, type Env } from './env'
import {
  commitWrites,
  createDocument,
  getDocument,
  listCollection,
  updateDocument,
} from './firestore'

const env = workerEnv as unknown as Env

function instructions(product: string): string {
  return `${product} es un espacio de trabajo con espacios, tableros, tareas, comentarios, documentos (páginas tipo Notion), canales y mensajes de chat, archivos y miembros.
- Un espacio (workspace) contiene tableros (boards), páginas (pages) y canales (channels).
- Cada tablero tiene columnas; la columna con isDone=true representa "hecho".
- Las tareas tienen assigneeIds (responsables) y reviewerId (responsable de revisión).
- Al mover una tarea a una columna isDone, reviewerId se borra.
- Las páginas tienen título, icono, contenido TipTap y jerarquía con parentId. Al crear o editar, \`content\` acepta TipTap JSON o texto/Markdown.
- Los canales pueden ser públicos o privados; los mensajes admiten hilos (replyToId), adjuntos y reacciones. Borrar un mensaje lo marca como eliminado (soft delete).
- \`upload_task_attachment\` sube un archivo en base64 y lo anexa a una tarea.
- Nunca inventes IDs. Resuelve primero espacios, tableros, tareas, páginas, canales o mensajes.
- Si el token pertenece a un solo espacio puedes omitir workspaceId.
- No borres, archives ni transfieras datos sin confirmación explícita del usuario.
- Si una herramienta devuelve un error de permisos, explícalo y no intentes saltarlo.`
}

const TASK_LIST_FIELDS = [
  'title',
  'description',
  'columnId',
  'order',
  'assigneeIds',
  'reviewerId',
  'dependsOnTaskIds',
  'priority',
  'dueDate',
  'labels',
  'createdAt',
  'updatedAt',
  'completedAt',
]

function auth(): AuthProps {
  const props = getMcpAuthContext()?.props as AuthProps | undefined
  if (!props) throw new Error('No autenticado.')
  return props
}

/** Respuesta compacta: sin duplicar el JSON en structuredContent. */
function ok(data: Record<string, unknown>) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(data) }],
  }
}

function fail(error: unknown) {
  const message =
    error instanceof ForbiddenError ||
    error instanceof NotFoundError ||
    error instanceof ValidationError
      ? error.message
      : error instanceof Error
        ? error.message
        : 'Error inesperado.'
  return {
    isError: true,
    content: [{ type: 'text' as const, text: message }],
  }
}

async function withErrors<T extends Record<string, unknown>>(
  callback: () => Promise<T>,
): Promise<ReturnType<typeof ok> | ReturnType<typeof fail>> {
  try {
    return ok(await callback())
  } catch (error) {
    return fail(error)
  }
}

function taskSummary(task: Task) {
  return {
    id: task.id,
    title: task.title,
    columnId: task.columnId,
    priority: task.priority,
    dueDate: task.dueDate,
    assigneeIds: task.assigneeIds,
    reviewerId: task.reviewerId,
    labels: task.labels,
    completedAt: task.completedAt,
    updatedAt: task.updatedAt,
  }
}

function taskFields(task: Task) {
  return {
    title: task.title,
    description: task.description,
    columnId: task.columnId,
    order: task.order,
    assigneeIds: task.assigneeIds,
    reviewerId: task.reviewerId,
    dependsOnTaskId: task.dependsOnTaskIds[0] ?? null,
    dependsOnTaskIds: task.dependsOnTaskIds,
    priority: task.priority,
    dueDate: task.dueDate,
    labels: task.labels,
    attachmentIds: task.attachmentIds,
    createdBy: task.createdBy,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
    completedAt: task.completedAt,
  }
}

const MOVED_FIELDS = [
  'columnId',
  'order',
  'reviewerId',
  'completedAt',
  'dependsOnTaskId',
  'dependsOnTaskIds',
  'updatedAt',
]

async function persistMoved(
  workspaceId: string,
  boardId: string,
  before: Task[],
  after: Task[],
): Promise<void> {
  const changed = after.filter((candidate) => {
    const previous = before.find((item) => item.id === candidate.id)
    return !previous || JSON.stringify(previous) !== JSON.stringify(candidate)
  })
  await commitWrites(
    env,
    changed.map((candidate) => ({
      path: taskPath(workspaceId, boardId, candidate.id),
      data: {
        columnId: candidate.columnId,
        order: candidate.order,
        reviewerId: candidate.reviewerId,
        completedAt: candidate.completedAt,
        dependsOnTaskId: candidate.dependsOnTaskIds[0] ?? null,
        dependsOnTaskIds: candidate.dependsOnTaskIds,
        updatedAt: candidate.updatedAt,
      },
      fieldPaths: MOVED_FIELDS,
    })),
  )
}

async function validatePeople(
  workspaceId: string,
  assigneeIds: string[] | undefined,
  reviewerId: string | null | undefined,
): Promise<{ assigneeIds?: string[]; reviewerId?: string | null }> {
  if (assigneeIds === undefined && reviewerId === undefined) return {}
  const members = await listMembers(env, workspaceId)
  const byUid = new Map(members.map((member) => [member.uid, member]))
  const result: { assigneeIds?: string[]; reviewerId?: string | null } = {}
  if (assigneeIds !== undefined) {
    const ids = uniqueIds(assigneeIds)
    const unknown = ids.find((uid) => !byUid.has(uid))
    if (unknown) throw new ValidationError(`El responsable ${unknown} no pertenece al espacio.`)
    result.assigneeIds = ids
  }
  if (reviewerId !== undefined) {
    if (reviewerId !== null && !byUid.has(reviewerId)) {
      throw new ValidationError('El responsable de revisión no pertenece al espacio.')
    }
    result.reviewerId = reviewerId
  }
  return result
}

async function validateAttachments(workspaceId: string, ids: string[] | undefined): Promise<string[]> {
  const unique = uniqueIds(ids)
  if (unique.length === 0) return unique
  await Promise.all(unique.map((id) => requireFile(env, workspaceId, id)))
  return unique
}

function pageDetail(page: Page) {
  return { ...page, text: pageText(page.content) }
}

async function deletePaths(paths: string[]): Promise<void> {
  for (let index = 0; index < paths.length; index += 400) {
    await commitWrites(
      env,
      [],
      paths.slice(index, index + 400).map((path) => ({ path })),
    )
  }
}

function taskIsDone(task: Task, board: Board): boolean {
  return Boolean(task.completedAt) || Boolean(board.columns.find((column) => column.id === task.columnId)?.isDone)
}

function boardColumns(board: Board): BoardColumn[] {
  return board.columns
}

async function requireComment(
  workspaceId: string,
  boardId: string,
  taskId: string,
  commentId: string,
): Promise<TaskComment> {
  const document = await getDocument<Record<string, unknown>>(
    env,
    commentPath(workspaceId, boardId, taskId, commentId),
  )
  if (!document) throw new NotFoundError('El comentario no existe.')
  return mapComment(document.id, workspaceId, boardId, taskId, document.data)
}

export function createServer(): McpServer {
  const server = new McpServer(
    { name: 'openqomu', version: '1.3.0' },
    { instructions: instructions(productName(env)) },
  )

  async function audit(current: AuthProps, tool: string, workspaceId: string | null, detail: Record<string, unknown>) {
    await auditWrite(env, current, tool, workspaceId, detail)
  }

  async function resolve(workspaceId: string | undefined, current: AuthProps): Promise<string> {
    return resolveWorkspaceId(env, current.uid, workspaceId)
  }

  server.registerTool(
    'list_workspaces',
    {
      title: 'Listar espacios',
      description: `Devuelve los espacios de ${productName(env)} a los que pertenece el usuario del token.`,
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true },
    },
    async () => {
      const current = auth()
      return withErrors(async () => ({
        items: (await listWorkspacesForUser(env, current.uid)).map((workspace) => ({
          id: workspace.id,
          name: workspace.name,
          icon: workspace.icon,
          description: workspace.description,
          ownerId: workspace.ownerId,
        })),
      }))
    },
  )

  server.registerTool(
    'get_workspace',
    {
      title: 'Obtener espacio',
      description: 'Devuelve los datos básicos de un espacio y el rol del usuario.',
      inputSchema: z.object({ workspaceId: z.string().min(1).optional() }),
      annotations: { readOnlyHint: true },
    },
    async ({ workspaceId }) => {
      const current = auth()
      return withErrors(async () => {
        const workspaceIdResolved = await resolve(workspaceId, current)
        const [membership, workspace] = await Promise.all([
          requireMembership(env, workspaceIdResolved, current.uid),
          requireWorkspace(env, workspaceIdResolved),
        ])
        return {
          workspace: {
            id: workspace.id,
            name: workspace.name,
            icon: workspace.icon,
            description: workspace.description,
            ownerId: workspace.ownerId,
          },
          role: membership.role,
        }
      })
    },
  )

  server.registerTool(
    'list_boards',
    {
      title: 'Listar tableros',
      description: 'Lista los tableros de un espacio con sus columnas.',
      inputSchema: z.object({ workspaceId: z.string().min(1).optional() }),
      annotations: { readOnlyHint: true },
    },
    async ({ workspaceId }) => {
      const current = auth()
      return withErrors(async () => {
        const workspaceIdResolved = await resolve(workspaceId, current)
        await requireMembership(env, workspaceIdResolved, current.uid)
        return {
          items: (await listBoards(env, workspaceIdResolved)).map((board) => ({
            id: board.id,
            name: board.name,
            description: board.description,
            status: board.status,
            columns: board.columns,
            labels: [...new Set([...board.customLabels])],
          })),
        }
      })
    },
  )

  server.registerTool(
    'get_board_summary',
    {
      title: 'Resumen del tablero',
      description: 'Devuelve conteos por columna, completadas, abiertas y vencidas sin listar tareas.',
      inputSchema: z.object({
        workspaceId: z.string().min(1).optional(),
        boardId: z.string().min(1),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ workspaceId, boardId }) => {
      const current = auth()
      return withErrors(async () => {
        const workspaceIdResolved = await resolve(workspaceId, current)
        await requireMembership(env, workspaceIdResolved, current.uid)
        const board = await requireBoard(env, workspaceIdResolved, boardId)
        const tasks = await listTasks(env, workspaceIdResolved, boardId, TASK_LIST_FIELDS)
        return {
          board: { id: board.id, name: board.name, columns: board.columns },
          summary: summarizeBoard(tasks, board.columns),
        }
      })
    },
  )

  server.registerTool(
    'list_tasks',
    {
      title: 'Listar tareas',
      description:
        'Lista tareas de un tablero. Filtra por columna, responsable, reviewer o texto. Usa offset para paginar.',
      inputSchema: z.object({
        workspaceId: z.string().min(1).optional(),
        boardId: z.string().min(1),
        columnId: z.string().optional(),
        assigneeId: z.string().optional(),
        reviewerId: z.string().optional(),
        query: z.string().optional(),
        limit: z.number().int().min(1).max(100).optional(),
        offset: z.number().int().min(0).optional(),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ workspaceId, boardId, columnId, assigneeId, reviewerId, query, limit, offset }) => {
      const current = auth()
      return withErrors(async () => {
        const workspaceIdResolved = await resolve(workspaceId, current)
        await requireMembership(env, workspaceIdResolved, current.uid)
        await requireBoard(env, workspaceIdResolved, boardId)
        const normalizedQuery = query?.trim().toLowerCase()
        const tasks = (await listTasks(env, workspaceIdResolved, boardId, TASK_LIST_FIELDS)).filter(
          (task) => {
            if (columnId && task.columnId !== columnId) return false
            if (assigneeId && !task.assigneeIds.includes(assigneeId)) return false
            if (reviewerId && task.reviewerId !== reviewerId) return false
            if (normalizedQuery) {
              const haystack = `${task.title} ${task.description} ${task.labels.join(' ')}`.toLowerCase()
              if (!haystack.includes(normalizedQuery)) return false
            }
            return true
          },
        )
        const start = offset ?? 0
        const page = tasks.slice(start, start + (limit ?? 50))
        const nextOffset = start + page.length < tasks.length ? start + page.length : null
        return {
          total: tasks.length,
          items: page.map(taskSummary),
          nextOffset,
        }
      })
    },
  )

  server.registerTool(
    'get_task',
    {
      title: 'Obtener tarea',
      description: 'Devuelve una tarea completa, incluyendo descripción y datos de sus adjuntos.',
      inputSchema: z.object({
        workspaceId: z.string().min(1).optional(),
        boardId: z.string().min(1),
        taskId: z.string().min(1),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ workspaceId, boardId, taskId }) => {
      const current = auth()
      return withErrors(async () => {
        const workspaceIdResolved = await resolve(workspaceId, current)
        await requireMembership(env, workspaceIdResolved, current.uid)
        await requireBoard(env, workspaceIdResolved, boardId)
        const task = await requireTask(env, workspaceIdResolved, boardId, taskId)
        const attachments = await Promise.all(
          task.attachmentIds.map(async (fileId) => {
            try {
              const file = await requireFile(env, workspaceIdResolved, fileId)
              return {
                id: file.id,
                name: file.name,
                size: file.size,
                contentType: file.contentType,
                url: file.url,
              }
            } catch {
              return { id: fileId }
            }
          }),
        )
        return { task: { ...task }, attachments }
      })
    },
  )

  server.registerTool(
    'search_tasks',
    {
      title: 'Buscar tareas',
      description: 'Busca tareas por texto en todos los tableros de un espacio. Usa offset para paginar.',
      inputSchema: z.object({
        workspaceId: z.string().min(1).optional(),
        query: z.string().min(1),
        limit: z.number().int().min(1).max(50).optional(),
        offset: z.number().int().min(0).optional(),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ workspaceId, query, limit, offset }) => {
      const current = auth()
      return withErrors(async () => {
        const workspaceIdResolved = await resolve(workspaceId, current)
        await requireMembership(env, workspaceIdResolved, current.uid)
        const normalized = query.trim().toLowerCase()
        const boards = await listBoards(env, workspaceIdResolved)
        const byBoard = await Promise.all(
          boards.map(async (board) => {
            const tasks = await listTasks(env, workspaceIdResolved, board.id, TASK_LIST_FIELDS)
            return tasks
              .filter((task) => {
                const haystack = `${task.title} ${task.description} ${task.labels.join(' ')}`.toLowerCase()
                return haystack.includes(normalized)
              })
              .map((task) => ({ board: board.name, task: taskSummary(task) }))
          }),
        )
        const matches = byBoard.flat()
        const start = offset ?? 0
        const page = matches.slice(start, start + (limit ?? 20))
        return {
          total: matches.length,
          items: page,
          nextOffset: start + page.length < matches.length ? start + page.length : null,
        }
      })
    },
  )

  server.registerTool(
    'list_members',
    {
      title: 'Listar miembros',
      description: 'Lista los miembros de un espacio y sus roles.',
      inputSchema: z.object({ workspaceId: z.string().min(1).optional() }),
      annotations: { readOnlyHint: true },
    },
    async ({ workspaceId }) => {
      const current = auth()
      return withErrors(async () => {
        const workspaceIdResolved = await resolve(workspaceId, current)
        await requireMembership(env, workspaceIdResolved, current.uid)
        return {
          items: (await listMembers(env, workspaceIdResolved)).map((member: Member) => ({
            uid: member.uid,
            displayName: member.displayName,
            photoURL: member.photoURL,
            role: member.role,
          })),
        }
      })
    },
  )

  server.registerTool(
    'list_comments',
    {
      title: 'Listar comentarios',
      description: 'Lista los comentarios de una tarea en orden cronológico.',
      inputSchema: z.object({
        workspaceId: z.string().min(1).optional(),
        boardId: z.string().min(1),
        taskId: z.string().min(1),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ workspaceId, boardId, taskId }) => {
      const current = auth()
      return withErrors(async () => {
        const workspaceIdResolved = await resolve(workspaceId, current)
        await requireMembership(env, workspaceIdResolved, current.uid)
        await requireTask(env, workspaceIdResolved, boardId, taskId)
        const documents = await listCollection<Record<string, unknown>>(
          env,
          taskPath(workspaceIdResolved, boardId, taskId),
          'comments',
        )
        const comments = documents
          .map((document) =>
            mapComment(document.id, workspaceIdResolved, boardId, taskId, document.data),
          )
          .sort((a: TaskComment, b: TaskComment) => a.createdAt.localeCompare(b.createdAt))
        return { items: comments }
      })
    },
  )

  server.registerTool(
    'list_files',
    {
      title: 'Listar archivos',
      description: 'Lista los archivos del espacio para usarlos como adjuntos o consultar sus datos.',
      inputSchema: z.object({
        workspaceId: z.string().min(1).optional(),
        query: z.string().optional(),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ workspaceId, query }) => {
      const current = auth()
      return withErrors(async () => {
        const workspaceIdResolved = await resolve(workspaceId, current)
        await requireMembership(env, workspaceIdResolved, current.uid)
        const normalized = query?.trim().toLowerCase()
        return {
          items: (await listFiles(env, workspaceIdResolved))
            .filter((file) => !normalized || file.name.toLowerCase().includes(normalized))
            .map((file) => ({
              id: file.id,
              name: file.name,
              size: file.size,
              contentType: file.contentType,
              uploadedBy: file.uploadedBy,
              createdAt: file.createdAt,
              url: file.url,
            })),
        }
      })
    },
  )

  server.registerTool(
    'upload_task_attachment',
    {
      title: 'Adjuntar archivo a tarea',
      description:
        'Sube un archivo (imagen, vídeo, PDF…) codificado en base64 y lo anexa a una tarea. Límite: 25 MB (700 KB con backend Firestore).',
      inputSchema: z.object({
        workspaceId: z.string().min(1).optional(),
        boardId: z.string().min(1),
        taskId: z.string().min(1),
        name: z.string().min(1).max(120),
        contentType: z.string().min(1).max(120).optional(),
        contentBase64: z.string().min(1).max(36_000_000),
      }),
    },
    async ({ workspaceId, boardId, taskId, name, contentType, contentBase64 }) => {
      const current = auth()
      return withErrors(async () => {
        assertWriteScope(current)
        const workspaceIdResolved = await resolve(workspaceId, current)
        await requireMembership(env, workspaceIdResolved, current.uid)
        await requireBoard(env, workspaceIdResolved, boardId)
        const task = await requireTask(env, workspaceIdResolved, boardId, taskId)
        const uploaded = await uploadWorkspaceFile(env, workspaceIdResolved, {
          name,
          contentType,
          contentBase64,
          uploadedBy: current.uid,
        })
        const now = new Date().toISOString()
        const updated: Task = {
          ...task,
          attachmentIds: uniqueIds([...task.attachmentIds, uploaded.file.id]),
          updatedAt: now,
        }
        try {
          await updateDocument(env, taskPath(workspaceIdResolved, boardId, taskId), {
            attachmentIds: updated.attachmentIds,
            updatedAt: now,
          })
        } catch (error) {
          await uploaded.cleanup().catch(() => undefined)
          throw error
        }
        await audit(current, 'upload_task_attachment', workspaceIdResolved, {
          boardId,
          taskId,
          fileId: uploaded.file.id,
          name: uploaded.file.name,
          size: uploaded.file.size,
          contentType: uploaded.file.contentType,
        })
        return {
          file: {
            id: uploaded.file.id,
            name: uploaded.file.name,
            size: uploaded.file.size,
            contentType: uploaded.file.contentType,
            uploadedBy: uploaded.file.uploadedBy,
            createdAt: uploaded.file.createdAt,
            url: uploaded.file.url,
          },
          task: { ...updated },
        }
      })
    },
  )

  server.registerTool(
    'create_task',
    {
      title: 'Crear tarea',
      description:
        'Crea una tarea en un tablero. Si no se indica columna, usa la primera del tablero. `dependsOnTaskIds` relaciona varias tareas abiertas; la tarea se moverá a Por hacer cuando todas estén hechas.',
      inputSchema: z.object({
        workspaceId: z.string().min(1).optional(),
        boardId: z.string().min(1),
        title: z.string().min(1).max(160),
        description: z.string().max(4000).optional(),
        columnId: z.string().optional(),
        priority: z.enum(['low', 'medium', 'high', 'urgent', 'paused']).optional(),
        dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
        assigneeIds: z.array(z.string()).optional(),
        reviewerId: z.string().nullable().optional(),
        dependsOnTaskIds: z.array(z.string()).max(10).optional(),
        labels: z.array(z.string()).optional(),
        attachmentIds: z.array(z.string()).optional(),
      }),
    },
    async ({
      workspaceId,
      boardId,
      title,
      description,
      columnId,
      priority,
      dueDate,
      assigneeIds,
      reviewerId,
      dependsOnTaskIds: dependencyInput,
      labels,
      attachmentIds,
    }) => {
      const current = auth()
      return withErrors(async () => {
        assertWriteScope(current)
        const workspaceIdResolved = await resolve(workspaceId, current)
        await requireMembership(env, workspaceIdResolved, current.uid)
        const board = await requireBoard(env, workspaceIdResolved, boardId)
        const targetColumnId = columnId ?? board.columns[0]?.id
        const column = board.columns.find((item) => item.id === targetColumnId)
        if (!column) throw new ValidationError('La columna no existe.')
        const people = await validatePeople(workspaceIdResolved, assigneeIds, reviewerId)
        const tasks = await listTasks(env, workspaceIdResolved, boardId)
        const dependencies = validateDependencies(dependencyInput, tasks, board.columns)
        const attachments = await validateAttachments(workspaceIdResolved, attachmentIds)
        const now = new Date().toISOString()
        const id = crypto.randomUUID()
        const task: Task = {
          id,
          workspaceId: workspaceIdResolved,
          boardId,
          title: validateTitle(title),
          description: validateDescription(description),
          columnId: column.id,
          order: nextTaskOrder(tasks, column.id),
          assigneeIds: people.assigneeIds ?? [],
          reviewerId: column.isDone ? null : (people.reviewerId ?? null),
          dependsOnTaskIds: dependencies,
          priority: validatePriority(priority),
          dueDate: validateDueDate(dueDate),
          labels: validateLabels(labels),
          attachmentIds: attachments,
          createdBy: current.uid,
          createdAt: now,
          updatedAt: now,
          completedAt: column.isDone ? now : null,
        }
        await createDocument(
          env,
          `workspaces/${workspaceIdResolved}/boards/${boardId}`,
          'tasks',
          id,
          taskFields(task),
        )
        await audit(current, 'create_task', workspaceIdResolved, {
          boardId,
          taskId: id,
          title: task.title,
          columnId: task.columnId,
        })
        return { task: { ...task } }
      })
    },
  )

  server.registerTool(
    'update_task',
    {
      title: 'Actualizar tarea',
      description:
        'Actualiza título, descripción, prioridad, fecha, responsables, reviewer, etiquetas, adjuntos o dependencias (`dependsOnTaskIds`, solo tareas abiertas).',
      inputSchema: z.object({
        workspaceId: z.string().min(1).optional(),
        boardId: z.string().min(1),
        taskId: z.string().min(1),
        title: z.string().min(1).max(160).optional(),
        description: z.string().max(4000).optional(),
        priority: z.enum(['low', 'medium', 'high', 'urgent', 'paused']).optional(),
        dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
        assigneeIds: z.array(z.string()).optional(),
        reviewerId: z.string().nullable().optional(),
        dependsOnTaskIds: z.array(z.string()).max(10).optional(),
        labels: z.array(z.string()).optional(),
        attachmentIds: z.array(z.string()).optional(),
      }),
    },
    async ({ workspaceId, boardId, taskId, ...patch }) => {
      const current = auth()
      return withErrors(async () => {
        assertWriteScope(current)
        const workspaceIdResolved = await resolve(workspaceId, current)
        await requireMembership(env, workspaceIdResolved, current.uid)
        const board = await requireBoard(env, workspaceIdResolved, boardId)
        const task = await requireTask(env, workspaceIdResolved, boardId, taskId)
        const tasks = await listTasks(env, workspaceIdResolved, boardId)
        if (patch.reviewerId && taskIsDone(task, board)) {
          throw new ValidationError('La tarea ya está completada; no admite reviewer.')
        }
        const people = await validatePeople(workspaceIdResolved, patch.assigneeIds, patch.reviewerId)
        const dependsOnTaskIds =
          patch.dependsOnTaskIds === undefined
            ? task.dependsOnTaskIds
            : validateDependencies(patch.dependsOnTaskIds, tasks, board.columns, taskId)
        const attachments =
          patch.attachmentIds === undefined
            ? task.attachmentIds
            : await validateAttachments(workspaceIdResolved, patch.attachmentIds)
        const updated: Task = {
          ...task,
          title: patch.title === undefined ? task.title : validateTitle(patch.title),
          description:
            patch.description === undefined
              ? task.description
              : validateDescription(patch.description),
          priority:
            patch.priority === undefined ? task.priority : validatePriority(patch.priority),
          dueDate:
            patch.dueDate === undefined ? task.dueDate : validateDueDate(patch.dueDate),
          assigneeIds: people.assigneeIds ?? task.assigneeIds,
          reviewerId: people.reviewerId !== undefined ? people.reviewerId : task.reviewerId,
          dependsOnTaskIds,
          labels: patch.labels === undefined ? task.labels : validateLabels(patch.labels),
          attachmentIds: attachments,
          updatedAt: new Date().toISOString(),
        }
        if (taskIsDone(updated, board)) updated.reviewerId = null
        await updateDocument(
          env,
          taskPath(workspaceIdResolved, boardId, taskId),
          taskFields(updated),
        )
        await audit(current, 'update_task', workspaceIdResolved, {
          boardId,
          taskId,
          fields: Object.keys(patch),
        })
        return { task: { ...updated } }
      })
    },
  )

  server.registerTool(
    'assign_reviewer',
    {
      title: 'Asignar responsable de revisión',
      description:
        'Asigna o quita el responsable de revisión. En tareas completadas no se permite asignarlo.',
      inputSchema: z.object({
        workspaceId: z.string().min(1).optional(),
        boardId: z.string().min(1),
        taskId: z.string().min(1),
        reviewerId: z.string().nullable(),
      }),
    },
    async ({ workspaceId, boardId, taskId, reviewerId }) => {
      const current = auth()
      return withErrors(async () => {
        assertWriteScope(current)
        const workspaceIdResolved = await resolve(workspaceId, current)
        await requireMembership(env, workspaceIdResolved, current.uid)
        const board = await requireBoard(env, workspaceIdResolved, boardId)
        const task = await requireTask(env, workspaceIdResolved, boardId, taskId)
        if (reviewerId !== null && taskIsDone(task, board)) {
          throw new ValidationError('La tarea ya está completada; no admite reviewer.')
        }
        const people = await validatePeople(workspaceIdResolved, undefined, reviewerId)
        const updated = {
          ...task,
          reviewerId: people.reviewerId ?? null,
          updatedAt: new Date().toISOString(),
        }
        await updateDocument(env, taskPath(workspaceIdResolved, boardId, taskId), {
          reviewerId: updated.reviewerId,
          updatedAt: updated.updatedAt,
        })
        await audit(current, 'assign_reviewer', workspaceIdResolved, {
          boardId,
          taskId,
          reviewerId: updated.reviewerId,
        })
        return { task: { ...updated } }
      })
    },
  )

  server.registerTool(
    'move_task',
    {
      title: 'Mover tarea',
      description:
        'Mueve una tarea a una columna. Si la columna es isDone, se limpia el reviewer. El índice es opcional.',
      inputSchema: z.object({
        workspaceId: z.string().min(1).optional(),
        boardId: z.string().min(1),
        taskId: z.string().min(1),
        columnId: z.string().min(1),
        index: z.number().int().min(0).optional(),
      }),
    },
    async ({ workspaceId, boardId, taskId, columnId, index }) => {
      const current = auth()
      return withErrors(async () => {
        assertWriteScope(current)
        const workspaceIdResolved = await resolve(workspaceId, current)
        await requireMembership(env, workspaceIdResolved, current.uid)
        const board = await requireBoard(env, workspaceIdResolved, boardId)
        const tasks = await listTasks(env, workspaceIdResolved, boardId)
        const task = tasks.find((candidate) => candidate.id === taskId)
        if (!task) throw new NotFoundError('La tarea no existe.')
        const targetColumn = board.columns.find((column) => column.id === columnId)
        if (!targetColumn) throw new ValidationError('La columna no existe.')
        const targetCount = tasks.filter(
          (item) => item.columnId === columnId && item.id !== taskId,
        ).length
        const moved = moveTasks(tasks, taskId, columnId, index ?? targetCount, board.columns)
        await persistMoved(workspaceIdResolved, boardId, tasks, moved)
        const result = moved.find((candidate) => candidate.id === taskId) ?? task
        await audit(current, 'move_task', workspaceIdResolved, {
          boardId,
          taskId,
          from: task.columnId,
          to: columnId,
        })
        return { task: { ...result } }
      })
    },
  )

  server.registerTool(
    'reject_review',
    {
      title: 'Rechazar revisión',
      description:
        'Devuelve una tarea en revisión a una columna abierta y añade un comentario con el motivo.',
      inputSchema: z.object({
        workspaceId: z.string().min(1).optional(),
        boardId: z.string().min(1),
        taskId: z.string().min(1),
        reason: z.string().min(1).max(2000),
        columnId: z.string().min(1).optional(),
      }),
    },
    async ({ workspaceId, boardId, taskId, reason, columnId }) => {
      const current = auth()
      return withErrors(async () => {
        assertWriteScope(current)
        const workspaceIdResolved = await resolve(workspaceId, current)
        const membership = await requireMembership(env, workspaceIdResolved, current.uid)
        const board = await requireBoard(env, workspaceIdResolved, boardId)
        const tasks = await listTasks(env, workspaceIdResolved, boardId)
        const task = tasks.find((candidate) => candidate.id === taskId)
        if (!task) throw new NotFoundError('La tarea no existe.')
        const currentColumn = board.columns.find((column) => column.id === task.columnId)
        if (!currentColumn || !isReviewColumn(currentColumn)) {
          throw new ValidationError('La tarea no está en una columna de revisión.')
        }
        const targetColumn = columnId
          ? board.columns.find((column) => column.id === columnId)
          : (board.columns.find((column) => column.id === 'doing') ??
            board.columns.find(
              (column) =>
                !column.isDone && !isReviewColumn(column) && !isDependentsColumn(column),
            ))
        if (!targetColumn || targetColumn.id === currentColumn.id) {
          throw new ValidationError('No hay una columna de destino válida.')
        }
        const body = `Rechazo de revisión: ${reason.trim()}`
        if (body.length > 2000) {
          throw new ValidationError('El motivo no puede superar 2000 caracteres.')
        }
        const now = new Date().toISOString()
        const commentId = crypto.randomUUID()
        await createDocument(
          env,
          taskPath(workspaceIdResolved, boardId, taskId),
          'comments',
          commentId,
          {
            authorId: current.uid,
            authorName: membership.displayName,
            authorPhotoURL: membership.photoURL,
            body,
            createdAt: now,
          },
        )
        const moved = moveTasks(
          tasks,
          taskId,
          targetColumn.id,
          tasks.filter((item) => item.columnId === targetColumn.id && item.id !== taskId).length,
          board.columns,
          now,
        )
        await persistMoved(workspaceIdResolved, boardId, tasks, moved)
        const result = moved.find((candidate) => candidate.id === taskId) ?? task
        await audit(current, 'reject_review', workspaceIdResolved, {
          boardId,
          taskId,
          from: currentColumn.id,
          to: targetColumn.id,
        })
        return {
          task: { ...result },
          comment: { id: commentId, authorId: current.uid, body, createdAt: now },
        }
      })
    },
  )

  server.registerTool(
    'delete_task',
    {
      title: 'Eliminar tarea',
      description:
        'Elimina una tarea y sus comentarios de forma permanente. Úsala solo con confirmación explícita del usuario.',
      inputSchema: z.object({
        workspaceId: z.string().min(1).optional(),
        boardId: z.string().min(1),
        taskId: z.string().min(1),
      }),
      annotations: { destructiveHint: true, idempotentHint: true },
    },
    async ({ workspaceId, boardId, taskId }) => {
      const current = auth()
      return withErrors(async () => {
        assertWriteScope(current)
        const workspaceIdResolved = await resolve(workspaceId, current)
        const membership = await requireMembership(env, workspaceIdResolved, current.uid)
        await requireBoard(env, workspaceIdResolved, boardId)
        const task = await requireTask(env, workspaceIdResolved, boardId, taskId)
        if (!canDeleteTask(membership.role, task, current.uid)) {
          throw new ForbiddenError('Solo el autor, un admin o el owner pueden eliminar esta tarea.')
        }
        const comments = await listCollection<Record<string, unknown>>(
          env,
          taskPath(workspaceIdResolved, boardId, taskId),
          'comments',
        )
        await commitWrites(
          env,
          [],
          [
            ...comments.map((comment) => ({
              path: commentPath(workspaceIdResolved, boardId, taskId, comment.id),
            })),
            { path: taskPath(workspaceIdResolved, boardId, taskId) },
          ],
        )
        await audit(current, 'delete_task', workspaceIdResolved, {
          boardId,
          taskId,
          title: task.title,
          comments: comments.length,
        })
        return {
          deleted: true,
          taskId,
          title: task.title,
          commentsDeleted: comments.length,
        }
      })
    },
  )

  server.registerTool(
    'add_comment',
    {
      title: 'Añadir comentario',
      description: 'Añade un comentario a una tarea en nombre del usuario del token.',
      inputSchema: z.object({
        workspaceId: z.string().min(1).optional(),
        boardId: z.string().min(1),
        taskId: z.string().min(1),
        body: z.string().min(1).max(2000),
      }),
    },
    async ({ workspaceId, boardId, taskId, body }) => {
      const current = auth()
      return withErrors(async () => {
        assertWriteScope(current)
        const workspaceIdResolved = await resolve(workspaceId, current)
        const membership = await requireMembership(env, workspaceIdResolved, current.uid)
        await requireBoard(env, workspaceIdResolved, boardId)
        await requireTask(env, workspaceIdResolved, boardId, taskId)
        const trimmed = body.trim()
        if (!trimmed) throw new ValidationError('El comentario no puede estar vacío.')
        if (trimmed.length > 2000) {
          throw new ValidationError('El comentario no puede superar 2000 caracteres.')
        }
        const id = crypto.randomUUID()
        const now = new Date().toISOString()
        const comment: TaskComment = {
          id,
          workspaceId: workspaceIdResolved,
          boardId,
          taskId,
          authorId: current.uid,
          authorName: membership.displayName,
          authorPhotoURL: membership.photoURL,
          body: trimmed,
          createdAt: now,
        }
        await createDocument(
          env,
          taskPath(workspaceIdResolved, boardId, taskId),
          'comments',
          id,
          {
            authorId: comment.authorId,
            authorName: comment.authorName,
            authorPhotoURL: comment.authorPhotoURL,
            body: comment.body,
            createdAt: comment.createdAt,
          },
        )
        await audit(current, 'add_comment', workspaceIdResolved, {
          boardId,
          taskId,
          commentId: id,
          length: trimmed.length,
        })
        return { comment }
      })
    },
  )

  server.registerTool(
    'update_comment',
    {
      title: 'Editar comentario',
      description: 'Edita el texto de un comentario propio.',
      inputSchema: z.object({
        workspaceId: z.string().min(1).optional(),
        boardId: z.string().min(1),
        taskId: z.string().min(1),
        commentId: z.string().min(1),
        body: z.string().min(1).max(2000),
      }),
    },
    async ({ workspaceId, boardId, taskId, commentId, body }) => {
      const current = auth()
      return withErrors(async () => {
        assertWriteScope(current)
        const workspaceIdResolved = await resolve(workspaceId, current)
        await requireMembership(env, workspaceIdResolved, current.uid)
        await requireTask(env, workspaceIdResolved, boardId, taskId)
        const comment = await requireComment(workspaceIdResolved, boardId, taskId, commentId)
        if (!canEditComment(comment, current.uid)) {
          throw new ForbiddenError('Solo el autor puede editar su comentario.')
        }
        const trimmed = body.trim()
        if (!trimmed) throw new ValidationError('El comentario no puede estar vacío.')
        const editedAt = new Date().toISOString()
        await updateDocument(env, commentPath(workspaceIdResolved, boardId, taskId, commentId), {
          body: trimmed,
          editedAt,
        })
        await audit(current, 'update_comment', workspaceIdResolved, {
          boardId,
          taskId,
          commentId,
        })
        return { comment: { ...comment, body: trimmed, editedAt } }
      })
    },
  )

  server.registerTool(
    'delete_comment',
    {
      title: 'Eliminar comentario',
      description:
        'Elimina un comentario. Puede hacerlo su autor, el creador de la tarea o un admin.',
      inputSchema: z.object({
        workspaceId: z.string().min(1).optional(),
        boardId: z.string().min(1),
        taskId: z.string().min(1),
        commentId: z.string().min(1),
      }),
      annotations: { destructiveHint: true, idempotentHint: true },
    },
    async ({ workspaceId, boardId, taskId, commentId }) => {
      const current = auth()
      return withErrors(async () => {
        assertWriteScope(current)
        const workspaceIdResolved = await resolve(workspaceId, current)
        const membership = await requireMembership(env, workspaceIdResolved, current.uid)
        const task = await requireTask(env, workspaceIdResolved, boardId, taskId)
        const comment = await requireComment(workspaceIdResolved, boardId, taskId, commentId)
        if (!canDeleteComment(membership.role, task, comment, current.uid)) {
          throw new ForbiddenError('No puedes eliminar este comentario.')
        }
        await commitWrites(env, [], [{ path: commentPath(workspaceIdResolved, boardId, taskId, commentId) }])
        await audit(current, 'delete_comment', workspaceIdResolved, {
          boardId,
          taskId,
          commentId,
        })
        return { deleted: true, commentId }
      })
    },
  )

  server.registerTool(
    'create_board',
    {
      title: 'Crear tablero',
      description: 'Crea un tablero con las columnas por defecto del equipo.',
      inputSchema: z.object({
        workspaceId: z.string().min(1).optional(),
        name: z.string().min(2).max(60),
        description: z.string().max(500).optional(),
      }),
    },
    async ({ workspaceId, name, description }) => {
      const current = auth()
      return withErrors(async () => {
        assertWriteScope(current)
        const workspaceIdResolved = await resolve(workspaceId, current)
        await requireMembership(env, workspaceIdResolved, current.uid)
        const boardName = validateBoardName(name)
        const existing = await listBoards(env, workspaceIdResolved)
        if (existing.some((board) => board.name.toLowerCase() === boardName.toLowerCase())) {
          throw new ValidationError(`El tablero "${boardName}" ya existe.`)
        }
        const id = crypto.randomUUID()
        const now = new Date().toISOString()
        const board = {
          name: boardName,
          description: description?.trim() ?? '',
          columns: DEFAULT_BOARD_COLUMNS.map((column) => ({ ...column })),
          createdAt: now,
          createdBy: current.uid,
        }
        await createDocument(env, `workspaces/${workspaceIdResolved}`, 'boards', id, board)
        await audit(current, 'create_board', workspaceIdResolved, { boardId: id, name: boardName })
        return { board: { id, workspaceId: workspaceIdResolved, ...board } }
      })
    },
  )

  server.registerTool(
    'update_board',
    {
      title: 'Actualizar tablero',
      description:
        'Cambia nombre, descripción, estado o etiquetas del tablero. Requiere rol admin/owner o ser su creador.',
      inputSchema: z.object({
        workspaceId: z.string().min(1).optional(),
        boardId: z.string().min(1),
        name: z.string().min(2).max(60).optional(),
        description: z.string().max(500).optional(),
        status: z.enum(['normal', 'paused', 'deprecated']).optional(),
        customLabels: z.array(z.string()).max(50).optional(),
        hiddenLabels: z.array(z.string()).optional(),
      }),
    },
    async ({ workspaceId, boardId, name, description, status, customLabels, hiddenLabels }) => {
      const current = auth()
      return withErrors(async () => {
        assertWriteScope(current)
        const workspaceIdResolved = await resolve(workspaceId, current)
        const membership = await requireMembership(env, workspaceIdResolved, current.uid)
        const board = await requireBoard(env, workspaceIdResolved, boardId)
        if (!canManageBoard(membership.role, board, current.uid)) {
          throw new ForbiddenError('No puedes editar este tablero.')
        }
        const patch: Record<string, unknown> = {}
        if (name !== undefined) {
          const boardName = validateBoardName(name)
          const existing = await listBoards(env, workspaceIdResolved)
          if (
            existing.some(
              (item) => item.id !== boardId && item.name.toLowerCase() === boardName.toLowerCase(),
            )
          ) {
            throw new ValidationError(`El tablero "${boardName}" ya existe.`)
          }
          patch.name = boardName
        }
        if (description !== undefined) patch.description = description.trim()
        if (status !== undefined) patch.status = status
        if (customLabels !== undefined) patch.customLabels = normalizeBoardLabels(customLabels)
        if (hiddenLabels !== undefined) patch.hiddenLabels = uniqueIds(hiddenLabels)
        if (Object.keys(patch).length === 0) return { board: { ...board } }
        await updateDocument(env, `workspaces/${workspaceIdResolved}/boards/${boardId}`, patch)
        await audit(current, 'update_board', workspaceIdResolved, {
          boardId,
          fields: Object.keys(patch),
        })
        return { board: { ...board, ...patch } }
      })
    },
  )

  server.registerTool(
    'create_column',
    {
      title: 'Crear columna',
      description: 'Añade una columna al final del tablero y devuelve su id.',
      inputSchema: z.object({
        workspaceId: z.string().min(1).optional(),
        boardId: z.string().min(1),
        name: z.string().min(1).max(60),
        color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
        isDone: z.boolean().optional(),
      }),
    },
    async ({ workspaceId, boardId, name, color, isDone }) => {
      const current = auth()
      return withErrors(async () => {
        assertWriteScope(current)
        const workspaceIdResolved = await resolve(workspaceId, current)
        const membership = await requireMembership(env, workspaceIdResolved, current.uid)
        const board = await requireBoard(env, workspaceIdResolved, boardId)
        if (!canManageBoard(membership.role, board, current.uid)) {
          throw new ForbiddenError('No puedes editar este tablero.')
        }
        const column: BoardColumn = {
          id: `col-${crypto.randomUUID().slice(0, 8)}`,
          name: name.trim(),
          color: color ?? '#94a3b8',
          isDone: Boolean(isDone),
        }
        const columns = validateColumns([...boardColumns(board), column])
        await updateDocument(env, `workspaces/${workspaceIdResolved}/boards/${boardId}`, { columns })
        await audit(current, 'create_column', workspaceIdResolved, { boardId, columnId: column.id })
        return { column, columns }
      })
    },
  )

  server.registerTool(
    'update_column',
    {
      title: 'Actualizar columna',
      description: 'Cambia nombre, color o marca de final de una columna.',
      inputSchema: z.object({
        workspaceId: z.string().min(1).optional(),
        boardId: z.string().min(1),
        columnId: z.string().min(1),
        name: z.string().min(1).max(60).optional(),
        color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
        isDone: z.boolean().optional(),
      }),
    },
    async ({ workspaceId, boardId, columnId, name, color, isDone }) => {
      const current = auth()
      return withErrors(async () => {
        assertWriteScope(current)
        const workspaceIdResolved = await resolve(workspaceId, current)
        const membership = await requireMembership(env, workspaceIdResolved, current.uid)
        const board = await requireBoard(env, workspaceIdResolved, boardId)
        if (!canManageBoard(membership.role, board, current.uid)) {
          throw new ForbiddenError('No puedes editar este tablero.')
        }
        const columns = boardColumns(board).map((column) =>
          column.id === columnId
            ? {
                ...column,
                name: name === undefined ? column.name : name.trim(),
                color: color ?? column.color,
                isDone: isDone === undefined ? column.isDone : isDone,
              }
            : column,
        )
        if (!columns.some((column) => column.id === columnId)) {
          throw new NotFoundError('La columna no existe.')
        }
        const validated = validateColumns(columns)
        await updateDocument(env, `workspaces/${workspaceIdResolved}/boards/${boardId}`, {
          columns: validated,
        })
        await audit(current, 'update_column', workspaceIdResolved, { boardId, columnId })
        return { column: validated.find((column) => column.id === columnId), columns: validated }
      })
    },
  )

  server.registerTool(
    'delete_column',
    {
      title: 'Eliminar columna',
      description: 'Elimina una columna vacía. No permite borrar Dependientes ni columnas con tareas.',
      inputSchema: z.object({
        workspaceId: z.string().min(1).optional(),
        boardId: z.string().min(1),
        columnId: z.string().min(1),
      }),
      annotations: { destructiveHint: true, idempotentHint: true },
    },
    async ({ workspaceId, boardId, columnId }) => {
      const current = auth()
      return withErrors(async () => {
        assertWriteScope(current)
        const workspaceIdResolved = await resolve(workspaceId, current)
        const membership = await requireMembership(env, workspaceIdResolved, current.uid)
        const board = await requireBoard(env, workspaceIdResolved, boardId)
        if (!canManageBoard(membership.role, board, current.uid)) {
          throw new ForbiddenError('No puedes editar este tablero.')
        }
        const column = boardColumns(board).find((item) => item.id === columnId)
        if (!column) throw new NotFoundError('La columna no existe.')
        const tasks = await listTasks(env, workspaceIdResolved, boardId, TASK_LIST_FIELDS)
        assertColumnRemovable(column, boardColumns(board), tasks)
        const columns = boardColumns(board).filter((item) => item.id !== columnId)
        await updateDocument(env, `workspaces/${workspaceIdResolved}/boards/${boardId}`, { columns })
        await audit(current, 'delete_column', workspaceIdResolved, { boardId, columnId })
        return { deleted: true, columnId, columns }
      })
    },
  )

  server.registerTool(
    'transfer_task',
    {
      title: 'Transferir tarea',
      description:
        'Mueve una tarea a otro tablero del mismo espacio, con sus comentarios. No copia adjuntos entre espacios.',
      inputSchema: z.object({
        workspaceId: z.string().min(1).optional(),
        boardId: z.string().min(1),
        taskId: z.string().min(1),
        targetBoardId: z.string().min(1),
        targetColumnId: z.string().min(1).optional(),
        targetWorkspaceId: z.string().min(1).optional(),
      }),
    },
    async ({ workspaceId, boardId, taskId, targetBoardId, targetColumnId, targetWorkspaceId }) => {
      const current = auth()
      return withErrors(async () => {
        assertWriteScope(current)
        const workspaceIdResolved = await resolve(workspaceId, current)
        await requireMembership(env, workspaceIdResolved, current.uid)
        if (targetWorkspaceId && targetWorkspaceId !== workspaceIdResolved) {
          throw new ValidationError(
            'Mover a otro espacio requiere copiar archivos; hazlo desde la app.',
          )
        }
        const task = await requireTask(env, workspaceIdResolved, boardId, taskId)
        if (targetBoardId === boardId) {
          throw new ValidationError('La tarea ya está en ese tablero.')
        }
        const targetBoard = await requireBoard(env, workspaceIdResolved, targetBoardId)
        const column = targetColumnId
          ? targetBoard.columns.find((item) => item.id === targetColumnId)
          : (targetBoard.columns.find((item) => item.id === 'todo') ??
            targetBoard.columns.find((item) => !item.isDone && !isDependentsColumn(item)))
        if (!column) throw new ValidationError('La columna de destino no existe.')
        const [targetTasks, members, sourceComments] = await Promise.all([
          listTasks(env, workspaceIdResolved, targetBoardId),
          listMembers(env, workspaceIdResolved),
          listCollection<Record<string, unknown>>(
            env,
            taskPath(workspaceIdResolved, boardId, taskId),
            'comments',
          ),
        ])
        const memberIds = new Set(members.map((member) => member.uid))
        const now = new Date().toISOString()
        const id = crypto.randomUUID()
        const moved: Task = {
          ...task,
          id,
          boardId: targetBoardId,
          columnId: column.id,
          order: nextTaskOrder(targetTasks, column.id),
          assigneeIds: task.assigneeIds.filter((uid) => memberIds.has(uid)),
          reviewerId:
            !column.isDone && task.reviewerId && memberIds.has(task.reviewerId)
              ? task.reviewerId
              : null,
          dependsOnTaskIds: [],
          attachmentIds: task.attachmentIds,
          createdBy: current.uid,
          createdAt: now,
          updatedAt: now,
          completedAt: column.isDone ? now : null,
        }
        await commitWrites(
          env,
          [
            {
              path: taskPath(workspaceIdResolved, targetBoardId, id),
              data: taskFields(moved),
              fieldPaths: Object.keys(taskFields(moved)),
            },
            ...sourceComments.map((comment) => ({
              path: commentPath(workspaceIdResolved, targetBoardId, id, comment.id),
              data: { ...comment.data, migratedFrom: { workspaceId: workspaceIdResolved, boardId, taskId, commentId: comment.id } },
              fieldPaths: ['authorId', 'authorName', 'authorPhotoURL', 'body', 'createdAt', 'migratedFrom'],
            })),
          ],
          [
            ...sourceComments.map((comment) => ({
              path: commentPath(workspaceIdResolved, boardId, taskId, comment.id),
            })),
            { path: taskPath(workspaceIdResolved, boardId, taskId) },
          ],
        )
        await audit(current, 'transfer_task', workspaceIdResolved, {
          boardId,
          taskId,
          targetBoardId,
          targetTaskId: id,
        })
        return { task: { ...moved }, commentsMoved: sourceComments.length }
      })
    },
  )

  server.registerTool(
    'list_pages',
    {
      title: 'Listar páginas',
      description:
        'Lista los documentos (páginas tipo Notion) de un espacio con su jerarquía. Filtra por texto o por página padre. Por defecto oculta las archivadas.',
      inputSchema: z.object({
        workspaceId: z.string().min(1).optional(),
        query: z.string().optional(),
        parentId: z.string().min(1).nullable().optional(),
        includeArchived: z.boolean().optional(),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ workspaceId, query, parentId, includeArchived }) => {
      const current = auth()
      return withErrors(async () => {
        const workspaceIdResolved = await resolve(workspaceId, current)
        await requireMembership(env, workspaceIdResolved, current.uid)
        const normalized = query?.trim().toLowerCase()
        const items = (await listPages(env, workspaceIdResolved))
          .filter((page) => (includeArchived ? true : !page.archived))
          .filter((page) => {
            if (parentId === null) return page.parentId === null
            if (parentId !== undefined) return page.parentId === parentId
            return true
          })
          .filter((page) => {
            if (!normalized) return true
            const haystack = `${page.title} ${pageText(page.content)}`.toLowerCase()
            return haystack.includes(normalized)
          })
          .map((page) => ({
            id: page.id,
            title: page.title,
            icon: page.icon,
            parentId: page.parentId,
            excerpt: pageExcerpt(page.content),
            archived: page.archived,
            createdBy: page.createdBy,
            createdAt: page.createdAt,
            updatedAt: page.updatedAt,
            updatedBy: page.updatedBy,
          }))
        return { total: items.length, items }
      })
    },
  )

  server.registerTool(
    'get_page',
    {
      title: 'Obtener página',
      description:
        'Devuelve una página completa: metadatos, contenido TipTap (`content`) y texto plano legible (`text`).',
      inputSchema: z.object({
        workspaceId: z.string().min(1).optional(),
        pageId: z.string().min(1),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ workspaceId, pageId }) => {
      const current = auth()
      return withErrors(async () => {
        const workspaceIdResolved = await resolve(workspaceId, current)
        await requireMembership(env, workspaceIdResolved, current.uid)
        const page = await requirePage(env, workspaceIdResolved, pageId)
        return { page: pageDetail(page) }
      })
    },
  )

  server.registerTool(
    'create_page',
    {
      title: 'Crear página',
      description:
        'Crea un documento (página tipo Notion). `content` acepta TipTap JSON o texto/Markdown y se normaliza a TipTap. `parentId` permite anidarla.',
      inputSchema: z.object({
        workspaceId: z.string().min(1).optional(),
        title: z.string().min(1).max(160),
        icon: z.string().max(32).optional(),
        content: z.string().optional(),
        parentId: z.string().min(1).nullable().optional(),
      }),
    },
    async ({ workspaceId, title, icon, content, parentId: parentIdInput }) => {
      const current = auth()
      return withErrors(async () => {
        assertWriteScope(current)
        const workspaceIdResolved = await resolve(workspaceId, current)
        await requireMembership(env, workspaceIdResolved, current.uid)
        const id = crypto.randomUUID()
        const parentId = parentIdInput ?? null
        if (parentId !== null) {
          const pages = await listPages(env, workspaceIdResolved)
          assertCanMovePage(pages, id, parentId)
        }
        const now = new Date().toISOString()
        const page: Page = {
          id,
          workspaceId: workspaceIdResolved,
          title: validatePageTitle(title),
          icon: validatePageIcon(icon),
          content: normalizePageContent(content),
          parentId,
          createdBy: current.uid,
          createdAt: now,
          updatedAt: now,
          updatedBy: current.uid,
          archived: false,
        }
        await createDocument(env, `workspaces/${workspaceIdResolved}`, 'pages', id, {
          title: page.title,
          icon: page.icon,
          content: page.content,
          parentId: page.parentId,
          createdBy: page.createdBy,
          createdAt: page.createdAt,
          updatedAt: page.updatedAt,
          updatedBy: page.updatedBy,
          archived: page.archived,
        })
        await audit(current, 'create_page', workspaceIdResolved, {
          pageId: id,
          title: page.title,
          parentId,
        })
        return { page: pageDetail(page) }
      })
    },
  )

  server.registerTool(
    'update_page',
    {
      title: 'Actualizar página',
      description:
        'Edita título, icono, contenido, página padre o estado archivado de un documento. `content` reemplaza el contenido y acepta TipTap JSON o texto/Markdown. Archivar/restaurar requiere ser el creador, admin u owner.',
      inputSchema: z.object({
        workspaceId: z.string().min(1).optional(),
        pageId: z.string().min(1),
        title: z.string().min(1).max(160).optional(),
        icon: z.string().max(32).optional(),
        content: z.string().optional(),
        parentId: z.string().min(1).nullable().optional(),
        archived: z.boolean().optional(),
      }),
    },
    async ({ workspaceId, pageId, title, icon, content, parentId, archived }) => {
      const current = auth()
      return withErrors(async () => {
        assertWriteScope(current)
        const workspaceIdResolved = await resolve(workspaceId, current)
        const membership = await requireMembership(env, workspaceIdResolved, current.uid)
        const page = await requirePage(env, workspaceIdResolved, pageId)
        const patch: Record<string, unknown> = {}
        if (title !== undefined) patch.title = validatePageTitle(title)
        if (icon !== undefined) patch.icon = validatePageIcon(icon)
        if (content !== undefined) patch.content = normalizePageContent(content)
        if (parentId !== undefined) {
          const pages = await listPages(env, workspaceIdResolved)
          assertCanMovePage(pages, pageId, parentId)
          patch.parentId = parentId
        }
        if (archived !== undefined) {
          if (archived !== page.archived && !canManagePage(membership.role, page, current.uid)) {
            throw new ForbiddenError(
              'Solo el creador, un admin o el owner pueden archivar o restaurar esta página.',
            )
          }
          patch.archived = archived
        }
        if (Object.keys(patch).length === 0) return { page: pageDetail(page) }
        const now = new Date().toISOString()
        patch.updatedAt = now
        patch.updatedBy = current.uid
        await updateDocument(env, pagePath(workspaceIdResolved, pageId), patch)
        await audit(current, 'update_page', workspaceIdResolved, {
          pageId,
          fields: Object.keys(patch).filter((field) => field !== 'updatedAt' && field !== 'updatedBy'),
        })
        return { page: pageDetail({ ...page, ...patch } as Page) }
      })
    },
  )

  server.registerTool(
    'delete_page',
    {
      title: 'Eliminar página',
      description:
        'Archiva una página (eliminación lógica, como en la app). Sus subpáginas pasan a nivel raíz. Requiere ser su creador, admin u owner. Úsala solo con confirmación explícita.',
      inputSchema: z.object({
        workspaceId: z.string().min(1).optional(),
        pageId: z.string().min(1),
      }),
      annotations: { destructiveHint: true, idempotentHint: true },
    },
    async ({ workspaceId, pageId }) => {
      const current = auth()
      return withErrors(async () => {
        assertWriteScope(current)
        const workspaceIdResolved = await resolve(workspaceId, current)
        const membership = await requireMembership(env, workspaceIdResolved, current.uid)
        const page = await requirePage(env, workspaceIdResolved, pageId)
        if (!canManagePage(membership.role, page, current.uid)) {
          throw new ForbiddenError(
            'Solo el creador, un admin o el owner pueden eliminar esta página.',
          )
        }
        if (!page.archived) {
          await updateDocument(env, pagePath(workspaceIdResolved, pageId), {
            archived: true,
            updatedAt: new Date().toISOString(),
            updatedBy: current.uid,
          })
        }
        await audit(current, 'delete_page', workspaceIdResolved, {
          pageId,
          title: page.title,
        })
        return { deleted: true, archived: true, pageId, title: page.title }
      })
    },
  )

  server.registerTool(
    'list_channels',
    {
      title: 'Listar canales',
      description: 'Lista los canales de chat a los que tiene acceso el usuario del token.',
      inputSchema: z.object({
        workspaceId: z.string().min(1).optional(),
        includeArchived: z.boolean().optional(),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ workspaceId, includeArchived }) => {
      const current = auth()
      return withErrors(async () => {
        const workspaceIdResolved = await resolve(workspaceId, current)
        const membership = await requireMembership(env, workspaceIdResolved, current.uid)
        const items = (await listChannels(env, workspaceIdResolved))
          .filter((channel) => canAccessChannel(membership.role, channel, current.uid))
          .filter((channel) => (includeArchived ? true : !channel.archived))
        return { total: items.length, items }
      })
    },
  )

  server.registerTool(
    'get_channel',
    {
      title: 'Obtener canal',
      description: 'Devuelve los datos de un canal de chat y sus miembros si es privado.',
      inputSchema: z.object({
        workspaceId: z.string().min(1).optional(),
        channelId: z.string().min(1),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ workspaceId, channelId }) => {
      const current = auth()
      return withErrors(async () => {
        const workspaceIdResolved = await resolve(workspaceId, current)
        const membership = await requireMembership(env, workspaceIdResolved, current.uid)
        const channel = await requireChannel(env, workspaceIdResolved, channelId)
        if (!canAccessChannel(membership.role, channel, current.uid)) {
          throw new ForbiddenError('No tienes acceso a este canal.')
        }
        return { channel }
      })
    },
  )

  server.registerTool(
    'create_channel',
    {
      title: 'Crear canal',
      description:
        'Crea un canal de chat público o privado. El nombre se normaliza a minúsculas y guiones. En canales privados, `memberIds` indica quién tiene acceso.',
      inputSchema: z.object({
        workspaceId: z.string().min(1).optional(),
        name: z.string().min(2).max(40),
        description: z.string().max(300).optional(),
        type: z.enum(['public', 'private']).optional(),
        memberIds: z.array(z.string()).optional(),
      }),
    },
    async ({ workspaceId, name, description, type: typeInput, memberIds: memberIdsInput }) => {
      const current = auth()
      return withErrors(async () => {
        assertWriteScope(current)
        const workspaceIdResolved = await resolve(workspaceId, current)
        await requireMembership(env, workspaceIdResolved, current.uid)
        const channelName = normalizeChannelName(name)
        const descriptionValue = validateChannelDescription(description)
        const type = validateChannelType(typeInput)
        const existing = await listChannels(env, workspaceIdResolved)
        if (
          existing.some(
            (channel) =>
              !channel.archived && channelNameKey(channel.name) === channelNameKey(channelName),
          )
        ) {
          throw new ValidationError(`El canal #${channelName} ya existe.`)
        }
        let memberIds: string[] = []
        if (type === 'private') {
          const requested = uniqueIds(memberIdsInput)
          if (requested.length > 0) {
            const members = await listMembers(env, workspaceIdResolved)
            const valid = new Set(members.map((member) => member.uid))
            const unknown = requested.find((uid) => !valid.has(uid))
            if (unknown) throw new ValidationError(`El miembro ${unknown} no pertenece al espacio.`)
          }
          memberIds = uniqueIds([current.uid, ...requested])
        }
        const id = crypto.randomUUID()
        const now = new Date().toISOString()
        const channel: Channel = {
          id,
          workspaceId: workspaceIdResolved,
          name: channelName,
          description: descriptionValue,
          type,
          createdBy: current.uid,
          createdAt: now,
          archived: false,
          memberIds,
        }
        await createDocument(env, `workspaces/${workspaceIdResolved}`, 'channels', id, {
          name: channel.name,
          description: channel.description,
          type: channel.type,
          createdBy: channel.createdBy,
          createdAt: channel.createdAt,
          archived: channel.archived,
          memberIds: channel.memberIds,
        })
        await audit(current, 'create_channel', workspaceIdResolved, {
          channelId: id,
          name: channelName,
          type,
        })
        return { channel }
      })
    },
  )

  server.registerTool(
    'update_channel',
    {
      title: 'Actualizar canal',
      description:
        'Cambia nombre, descripción, miembros (solo privados) o estado archivado. Requiere ser admin/owner o el creador del canal.',
      inputSchema: z.object({
        workspaceId: z.string().min(1).optional(),
        channelId: z.string().min(1),
        name: z.string().min(2).max(40).optional(),
        description: z.string().max(300).optional(),
        archived: z.boolean().optional(),
        memberIds: z.array(z.string()).optional(),
      }),
    },
    async ({ workspaceId, channelId, name, description, archived, memberIds: memberIdsInput }) => {
      const current = auth()
      return withErrors(async () => {
        assertWriteScope(current)
        const workspaceIdResolved = await resolve(workspaceId, current)
        const membership = await requireMembership(env, workspaceIdResolved, current.uid)
        const channel = await requireChannel(env, workspaceIdResolved, channelId)
        if (!canManageChannel(membership.role, channel, current.uid)) {
          throw new ForbiddenError('No puedes editar este canal.')
        }
        const patch: Record<string, unknown> = {}
        if (name !== undefined) {
          const channelName = normalizeChannelName(name)
          const existing = await listChannels(env, workspaceIdResolved)
          if (
            existing.some(
              (item) =>
                item.id !== channelId &&
                !item.archived &&
                channelNameKey(item.name) === channelNameKey(channelName),
            )
          ) {
            throw new ValidationError(`El canal #${channelName} ya existe.`)
          }
          patch.name = channelName
        }
        if (description !== undefined) patch.description = validateChannelDescription(description)
        if (archived !== undefined) patch.archived = archived
        if (memberIdsInput !== undefined) {
          if (channel.type !== 'private') {
            throw new ValidationError('Los canales públicos no admiten memberIds.')
          }
          const requested = uniqueIds(memberIdsInput)
          const members = await listMembers(env, workspaceIdResolved)
          const valid = new Set(members.map((member) => member.uid))
          const unknown = requested.find((uid) => !valid.has(uid))
          if (unknown) throw new ValidationError(`El miembro ${unknown} no pertenece al espacio.`)
          patch.memberIds = uniqueIds([channel.createdBy, ...requested])
        }
        if (Object.keys(patch).length === 0) return { channel }
        await updateDocument(env, channelPath(workspaceIdResolved, channelId), patch)
        await audit(current, 'update_channel', workspaceIdResolved, {
          channelId,
          fields: Object.keys(patch),
        })
        return { channel: { ...channel, ...patch } as Channel }
      })
    },
  )

  server.registerTool(
    'delete_channel',
    {
      title: 'Eliminar canal',
      description:
        'Elimina definitivamente un canal y todos sus mensajes. Requiere ser admin/owner o el creador del canal. Úsalo solo con confirmación explícita; para ocultarlo conservando mensajes usa update_channel con archived=true.',
      inputSchema: z.object({
        workspaceId: z.string().min(1).optional(),
        channelId: z.string().min(1),
      }),
      annotations: { destructiveHint: true, idempotentHint: true },
    },
    async ({ workspaceId, channelId }) => {
      const current = auth()
      return withErrors(async () => {
        assertWriteScope(current)
        const workspaceIdResolved = await resolve(workspaceId, current)
        const membership = await requireMembership(env, workspaceIdResolved, current.uid)
        const channel = await requireChannel(env, workspaceIdResolved, channelId)
        if (!canManageChannel(membership.role, channel, current.uid)) {
          throw new ForbiddenError('No puedes eliminar este canal.')
        }
        const base = channelPath(workspaceIdResolved, channelId)
        const [messages, typing, reads] = await Promise.all([
          listCollection<Record<string, unknown>>(env, base, 'messages'),
          listCollection<Record<string, unknown>>(env, base, 'typing'),
          listCollection<Record<string, unknown>>(env, base, 'reads'),
        ])
        await deletePaths([
          ...messages.map((item) => `${base}/messages/${item.id}`),
          ...typing.map((item) => `${base}/typing/${item.id}`),
          ...reads.map((item) => `${base}/reads/${item.id}`),
          base,
        ])
        await audit(current, 'delete_channel', workspaceIdResolved, {
          channelId,
          name: channel.name,
          messagesDeleted: messages.length,
        })
        return {
          deleted: true,
          channelId,
          name: channel.name,
          messagesDeleted: messages.length,
        }
      })
    },
  )

  server.registerTool(
    'list_messages',
    {
      title: 'Listar mensajes',
      description:
        'Lista los mensajes de un canal en orden cronológico (devuelve los más recientes con `limit`). Filtra por texto, autor, hilo o fecha `before` (ISO). Usa `nextBefore` para paginar hacia atrás.',
      inputSchema: z.object({
        workspaceId: z.string().min(1).optional(),
        channelId: z.string().min(1),
        query: z.string().optional(),
        authorId: z.string().optional(),
        replyToId: z.string().optional(),
        before: z.string().optional(),
        includeDeleted: z.boolean().optional(),
        limit: z.number().int().min(1).max(200).optional(),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({
      workspaceId,
      channelId,
      query,
      authorId,
      replyToId,
      before,
      includeDeleted,
      limit: limitInput,
    }) => {
      const current = auth()
      return withErrors(async () => {
        const workspaceIdResolved = await resolve(workspaceId, current)
        const membership = await requireMembership(env, workspaceIdResolved, current.uid)
        const channel = await requireChannel(env, workspaceIdResolved, channelId)
        if (!canAccessChannel(membership.role, channel, current.uid)) {
          throw new ForbiddenError('No tienes acceso a este canal.')
        }
        let beforeTime: number | null = null
        if (before !== undefined) {
          const parsed = Date.parse(before)
          if (Number.isNaN(parsed)) {
            throw new ValidationError('`before` debe ser una fecha ISO válida.')
          }
          beforeTime = parsed
        }
        const normalized = query?.trim().toLowerCase()
        const limit = limitInput ?? 50
        let messages = await listMessages(env, workspaceIdResolved, channelId)
        if (!includeDeleted) messages = messages.filter((message) => !message.deletedAt)
        if (normalized) {
          messages = messages.filter((message) =>
            `${message.body} ${message.authorName}`.toLowerCase().includes(normalized),
          )
        }
        if (authorId) messages = messages.filter((message) => message.authorId === authorId)
        if (replyToId) messages = messages.filter((message) => message.replyToId === replyToId)
        if (beforeTime !== null) {
          const threshold = beforeTime
          messages = messages.filter((message) => Date.parse(message.createdAt) < threshold)
        }
        const total = messages.length
        const page = messages.slice(Math.max(0, total - limit))
        const hasMore = page.length < total
        return {
          total,
          hasMore,
          nextBefore: hasMore && page.length > 0 ? page[0].createdAt : null,
          items: page,
        }
      })
    },
  )

  server.registerTool(
    'get_message',
    {
      title: 'Obtener mensaje',
      description: 'Devuelve un mensaje de chat completo, con sus reacciones y adjuntos.',
      inputSchema: z.object({
        workspaceId: z.string().min(1).optional(),
        channelId: z.string().min(1),
        messageId: z.string().min(1),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ workspaceId, channelId, messageId }) => {
      const current = auth()
      return withErrors(async () => {
        const workspaceIdResolved = await resolve(workspaceId, current)
        const membership = await requireMembership(env, workspaceIdResolved, current.uid)
        const channel = await requireChannel(env, workspaceIdResolved, channelId)
        if (!canAccessChannel(membership.role, channel, current.uid)) {
          throw new ForbiddenError('No tienes acceso a este canal.')
        }
        const message = await requireMessage(env, workspaceIdResolved, channelId, messageId)
        const attachments = await Promise.all(
          message.attachmentIds.map(async (fileId) => {
            try {
              const file = await requireFile(env, workspaceIdResolved, fileId)
              return {
                id: file.id,
                name: file.name,
                size: file.size,
                contentType: file.contentType,
                url: file.url,
              }
            } catch {
              return { id: fileId }
            }
          }),
        )
        return { message, attachments }
      })
    },
  )

  server.registerTool(
    'send_message',
    {
      title: 'Enviar mensaje',
      description:
        'Envía un mensaje a un canal en nombre del usuario del token. Admite adjuntos por id y respuesta a otro mensaje (`replyToId`).',
      inputSchema: z.object({
        workspaceId: z.string().min(1).optional(),
        channelId: z.string().min(1),
        body: z.string().max(8000).optional(),
        attachmentIds: z.array(z.string()).optional(),
        replyToId: z.string().nullable().optional(),
      }),
    },
    async ({ workspaceId, channelId, body, attachmentIds: attachmentInput, replyToId }) => {
      const current = auth()
      return withErrors(async () => {
        assertWriteScope(current)
        const workspaceIdResolved = await resolve(workspaceId, current)
        const membership = await requireMembership(env, workspaceIdResolved, current.uid)
        const channel = await requireChannel(env, workspaceIdResolved, channelId)
        if (!canAccessChannel(membership.role, channel, current.uid)) {
          throw new ForbiddenError('No tienes acceso a este canal.')
        }
        const attachmentIds = await validateAttachments(workspaceIdResolved, attachmentInput ?? [])
        const messageBody = validateMessageBody(body, attachmentIds.length > 0)
        const targetReplyId = replyToId?.trim() || null
        if (targetReplyId) {
          const parent = await requireMessage(env, workspaceIdResolved, channelId, targetReplyId)
          if (parent.deletedAt) {
            throw new ValidationError('No puedes responder a un mensaje eliminado.')
          }
        }
        const id = crypto.randomUUID()
        const now = new Date().toISOString()
        const message: Message = {
          id,
          workspaceId: workspaceIdResolved,
          channelId,
          authorId: current.uid,
          authorName: membership.displayName,
          authorPhotoURL: membership.photoURL,
          body: messageBody,
          createdAt: now,
          editedAt: null,
          deletedAt: null,
          attachmentIds,
          reactions: {},
          replyToId: targetReplyId,
        }
        await createDocument(env, channelPath(workspaceIdResolved, channelId), 'messages', id, {
          authorId: message.authorId,
          authorName: message.authorName,
          authorPhotoURL: message.authorPhotoURL,
          body: message.body,
          createdAt: message.createdAt,
          editedAt: message.editedAt,
          deletedAt: message.deletedAt,
          attachmentIds: message.attachmentIds,
          reactions: message.reactions,
          replyToId: message.replyToId,
        })
        await audit(current, 'send_message', workspaceIdResolved, {
          channelId,
          messageId: id,
          length: message.body.length,
          replyToId: targetReplyId,
        })
        return { message }
      })
    },
  )

  server.registerTool(
    'update_message',
    {
      title: 'Editar mensaje',
      description: 'Edita el texto de un mensaje propio en un canal.',
      inputSchema: z.object({
        workspaceId: z.string().min(1).optional(),
        channelId: z.string().min(1),
        messageId: z.string().min(1),
        body: z.string().max(8000),
      }),
    },
    async ({ workspaceId, channelId, messageId, body }) => {
      const current = auth()
      return withErrors(async () => {
        assertWriteScope(current)
        const workspaceIdResolved = await resolve(workspaceId, current)
        const membership = await requireMembership(env, workspaceIdResolved, current.uid)
        const channel = await requireChannel(env, workspaceIdResolved, channelId)
        if (!canAccessChannel(membership.role, channel, current.uid)) {
          throw new ForbiddenError('No tienes acceso a este canal.')
        }
        const message = await requireMessage(env, workspaceIdResolved, channelId, messageId)
        if (message.deletedAt) throw new ValidationError('El mensaje está eliminado.')
        if (!canEditMessage(message, current.uid)) {
          throw new ForbiddenError('Solo el autor puede editar su mensaje.')
        }
        const messageBody = validateMessageBody(body)
        if (!messageBody) throw new ValidationError('Escribe un mensaje o adjunta un archivo.')
        const editedAt = new Date().toISOString()
        await updateDocument(env, messagePath(workspaceIdResolved, channelId, messageId), {
          body: messageBody,
          editedAt,
        })
        await audit(current, 'update_message', workspaceIdResolved, {
          channelId,
          messageId,
        })
        return { message: { ...message, body: messageBody, editedAt } }
      })
    },
  )

  server.registerTool(
    'delete_message',
    {
      title: 'Eliminar mensaje',
      description:
        'Marca un mensaje como eliminado (soft delete, como en la app). Puede hacerlo su autor, el creador del canal, un admin o el owner. Úsalo solo con confirmación explícita.',
      inputSchema: z.object({
        workspaceId: z.string().min(1).optional(),
        channelId: z.string().min(1),
        messageId: z.string().min(1),
      }),
      annotations: { destructiveHint: true, idempotentHint: true },
    },
    async ({ workspaceId, channelId, messageId }) => {
      const current = auth()
      return withErrors(async () => {
        assertWriteScope(current)
        const workspaceIdResolved = await resolve(workspaceId, current)
        const membership = await requireMembership(env, workspaceIdResolved, current.uid)
        const channel = await requireChannel(env, workspaceIdResolved, channelId)
        if (!canAccessChannel(membership.role, channel, current.uid)) {
          throw new ForbiddenError('No tienes acceso a este canal.')
        }
        const message = await requireMessage(env, workspaceIdResolved, channelId, messageId)
        if (!canDeleteMessage(membership.role, channel, message, current.uid)) {
          throw new ForbiddenError('No puedes eliminar este mensaje.')
        }
        const deletedAt = message.deletedAt ?? new Date().toISOString()
        if (!message.deletedAt) {
          await updateDocument(env, messagePath(workspaceIdResolved, channelId, messageId), {
            reactions: {},
            deletedAt,
          })
        }
        await audit(current, 'delete_message', workspaceIdResolved, {
          channelId,
          messageId,
        })
        return { deleted: true, messageId, deletedAt }
      })
    },
  )

  server.registerTool(
    'toggle_reaction',
    {
      title: 'Reaccionar a mensaje',
      description: 'Añade o quita una reacción (emoji) del usuario del token en un mensaje.',
      inputSchema: z.object({
        workspaceId: z.string().min(1).optional(),
        channelId: z.string().min(1),
        messageId: z.string().min(1),
        emoji: z.string().min(1).max(32),
      }),
    },
    async ({ workspaceId, channelId, messageId, emoji }) => {
      const current = auth()
      return withErrors(async () => {
        assertWriteScope(current)
        const workspaceIdResolved = await resolve(workspaceId, current)
        const membership = await requireMembership(env, workspaceIdResolved, current.uid)
        const channel = await requireChannel(env, workspaceIdResolved, channelId)
        if (!canAccessChannel(membership.role, channel, current.uid)) {
          throw new ForbiddenError('No tienes acceso a este canal.')
        }
        const message = await requireMessage(env, workspaceIdResolved, channelId, messageId)
        if (message.deletedAt) throw new ValidationError('El mensaje está eliminado.')
        const reaction = validateReactionEmoji(emoji)
        const reactions = toggleMessageReaction(message.reactions, reaction, current.uid)
        await updateDocument(env, messagePath(workspaceIdResolved, channelId, messageId), {
          reactions,
        })
        await audit(current, 'toggle_reaction', workspaceIdResolved, {
          channelId,
          messageId,
          emoji: reaction,
        })
        return { messageId, reactions }
      })
    },
  )

  return server
}
