import type { AuthProps } from './auth'
import type { Env } from './env'
import { getDocument, listCollection, queryCollection } from './firestore'
import {
  ForbiddenError,
  NotFoundError,
  ValidationError,
  mapBoard,
  mapChannel,
  mapFile,
  mapMember,
  mapMessage,
  mapPage,
  mapTask,
  mapWorkspace,
  type Board,
  type Channel,
  type FileMeta,
  type Member,
  type Message,
  type Page,
  type Task,
  type Workspace,
} from './domain'

export function memberPath(workspaceId: string, uid: string): string {
  return `workspaces/${workspaceId}/members/${uid}`
}

export function boardPath(workspaceId: string, boardId: string): string {
  return `workspaces/${workspaceId}/boards/${boardId}`
}

export function taskPath(workspaceId: string, boardId: string, taskId: string): string {
  return `${boardPath(workspaceId, boardId)}/tasks/${taskId}`
}

export function commentPath(
  workspaceId: string,
  boardId: string,
  taskId: string,
  commentId: string,
): string {
  return `${taskPath(workspaceId, boardId, taskId)}/comments/${commentId}`
}

export async function getMembership(
  env: Env,
  workspaceId: string,
  uid: string,
): Promise<Member | null> {
  const document = await getDocument<Record<string, unknown>>(
    env,
    memberPath(workspaceId, uid),
  )
  return document ? mapMember(document.id, document.data) : null
}

export async function requireMembership(
  env: Env,
  workspaceId: string,
  uid: string,
): Promise<Member> {
  const membership = await getMembership(env, workspaceId, uid)
  if (!membership) throw new ForbiddenError('No perteneces a este espacio.')
  return membership
}

export function assertWriteScope(auth: AuthProps): void {
  if (!auth.scopes.includes('openqomu:write')) {
    throw new ForbiddenError('El token no tiene el scope openqomu:write.')
  }
}

export async function listWorkspacesForUser(
  env: Env,
  uid: string,
): Promise<Workspace[]> {
  const documents = await queryCollection<Record<string, unknown>>(
    env,
    '',
    'workspaces',
    'memberIds',
    uid,
    100,
  )
  return documents
    .map((document) => mapWorkspace(document.id, document.data))
    .sort((a, b) => a.name.localeCompare(b.name, 'es'))
}

/** Ahorra una llamada: si el token solo pertenece a un espacio, no hace falta indicarlo. */
export async function resolveWorkspaceId(
  env: Env,
  uid: string,
  workspaceId?: string,
): Promise<string> {
  if (workspaceId) return workspaceId
  const workspaces = await listWorkspacesForUser(env, uid)
  if (workspaces.length === 1) return workspaces[0].id
  if (workspaces.length === 0) throw new NotFoundError('No perteneces a ningún espacio.')
  throw new ValidationError('Indica workspaceId: perteneces a varios espacios.')
}

export function filePath(workspaceId: string, fileId: string): string {
  return `workspaces/${workspaceId}/files/${fileId}`
}

export async function listFiles(env: Env, workspaceId: string): Promise<FileMeta[]> {
  const documents = await listCollection<Record<string, unknown>>(
    env,
    `workspaces/${workspaceId}`,
    'files',
    ['name', 'size', 'contentType', 'uploadedBy', 'createdAt', 'url', 'trashedAt'],
  )
  return documents
    .map((document) => mapFile(document.id, workspaceId, document.data))
    .filter((file) => !file.trashedAt)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}

export async function requireFile(
  env: Env,
  workspaceId: string,
  fileId: string,
): Promise<FileMeta> {
  const document = await getDocument<Record<string, unknown>>(env, filePath(workspaceId, fileId))
  if (!document) throw new NotFoundError('El archivo no existe.')
  const file = mapFile(document.id, workspaceId, document.data)
  if (file.trashedAt) throw new ValidationError('El archivo está en la papelera.')
  return file
}

export async function requireWorkspace(env: Env, workspaceId: string): Promise<Workspace> {
  const document = await getDocument<Record<string, unknown>>(env, `workspaces/${workspaceId}`)
  if (!document) throw new NotFoundError('El espacio no existe.')
  return mapWorkspace(document.id, document.data)
}

export async function listMembers(env: Env, workspaceId: string): Promise<Member[]> {
  const documents = await listCollection<Record<string, unknown>>(
    env,
    `workspaces/${workspaceId}`,
    'members',
  )
  return documents
    .map((document) => mapMember(document.id, document.data))
    .sort((a, b) => a.displayName.localeCompare(b.displayName, 'es'))
}

export async function listBoards(env: Env, workspaceId: string): Promise<Board[]> {
  const documents = await listCollection<Record<string, unknown>>(
    env,
    `workspaces/${workspaceId}`,
    'boards',
  )
  return documents
    .map((document) => mapBoard(document.id, workspaceId, document.data))
    .sort((a, b) => a.name.localeCompare(b.name, 'es'))
}

export async function requireBoard(
  env: Env,
  workspaceId: string,
  boardId: string,
): Promise<Board> {
  const document = await getDocument<Record<string, unknown>>(
    env,
    boardPath(workspaceId, boardId),
  )
  if (!document) throw new NotFoundError('El tablero no existe.')
  return mapBoard(document.id, workspaceId, document.data)
}

export async function listTasks(
  env: Env,
  workspaceId: string,
  boardId: string,
  fieldPaths?: string[],
): Promise<Task[]> {
  const documents = await listCollection<Record<string, unknown>>(
    env,
    boardPath(workspaceId, boardId),
    'tasks',
    fieldPaths,
  )
  return documents
    .map((document) => mapTask(document.id, workspaceId, boardId, document.data))
    .sort((a, b) => a.order - b.order || a.createdAt.localeCompare(b.createdAt))
}

export async function requireTask(
  env: Env,
  workspaceId: string,
  boardId: string,
  taskId: string,
): Promise<Task> {
  const document = await getDocument<Record<string, unknown>>(
    env,
    taskPath(workspaceId, boardId, taskId),
  )
  if (!document) throw new NotFoundError('La tarea no existe.')
  return mapTask(document.id, workspaceId, boardId, document.data)
}

export function pagePath(workspaceId: string, pageId: string): string {
  return `workspaces/${workspaceId}/pages/${pageId}`
}

export async function listPages(env: Env, workspaceId: string): Promise<Page[]> {
  const documents = await listCollection<Record<string, unknown>>(
    env,
    `workspaces/${workspaceId}`,
    'pages',
  )
  return documents
    .map((document) => mapPage(document.id, workspaceId, document.data))
    .sort(
      (a, b) => a.createdAt.localeCompare(b.createdAt) || a.title.localeCompare(b.title, 'es'),
    )
}

export async function requirePage(
  env: Env,
  workspaceId: string,
  pageId: string,
): Promise<Page> {
  const document = await getDocument<Record<string, unknown>>(env, pagePath(workspaceId, pageId))
  if (!document) throw new NotFoundError('La página no existe.')
  return mapPage(document.id, workspaceId, document.data)
}

export function channelPath(workspaceId: string, channelId: string): string {
  return `workspaces/${workspaceId}/channels/${channelId}`
}

export function messagePath(workspaceId: string, channelId: string, messageId: string): string {
  return `${channelPath(workspaceId, channelId)}/messages/${messageId}`
}

export async function listChannels(env: Env, workspaceId: string): Promise<Channel[]> {
  const documents = await listCollection<Record<string, unknown>>(
    env,
    `workspaces/${workspaceId}`,
    'channels',
  )
  return documents
    .map((document) => mapChannel(document.id, workspaceId, document.data))
    .sort((a, b) => a.name.localeCompare(b.name, 'es'))
}

export async function requireChannel(
  env: Env,
  workspaceId: string,
  channelId: string,
): Promise<Channel> {
  const document = await getDocument<Record<string, unknown>>(
    env,
    channelPath(workspaceId, channelId),
  )
  if (!document) throw new NotFoundError('El canal no existe.')
  return mapChannel(document.id, workspaceId, document.data)
}

export async function listMessages(
  env: Env,
  workspaceId: string,
  channelId: string,
): Promise<Message[]> {
  const documents = await listCollection<Record<string, unknown>>(
    env,
    channelPath(workspaceId, channelId),
    'messages',
  )
  return documents
    .map((document) => mapMessage(document.id, workspaceId, channelId, document.data))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
}

export async function requireMessage(
  env: Env,
  workspaceId: string,
  channelId: string,
  messageId: string,
): Promise<Message> {
  const document = await getDocument<Record<string, unknown>>(
    env,
    messagePath(workspaceId, channelId, messageId),
  )
  if (!document) throw new NotFoundError('El mensaje no existe.')
  return mapMessage(document.id, workspaceId, channelId, document.data)
}
