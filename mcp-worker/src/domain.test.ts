import { describe, expect, it } from 'vitest'
import {
  assertCanMovePage,
  assertColumnRemovable,
  canAccessChannel,
  canDeleteComment,
  canDeleteMessage,
  canDeleteTask,
  canEditMessage,
  canManageBoard,
  canManageChannel,
  canManagePage,
  moveTasks,
  normalizeChannelName,
  summarizeBoard,
  toggleMessageReaction,
  validateChannelDescription,
  validateColumns,
  validateDependencies,
  validateMessageBody,
  validatePageTitle,
  type Board,
  type Channel,
  type Message,
  type Page,
} from './domain'
import { DEFAULT_COLUMNS, makeTask } from './test-helpers'

function makeBoard(overrides: Partial<Board> = {}): Board {
  return {
    id: 'board',
    workspaceId: 'ws',
    name: 'Tablero',
    description: '',
    status: 'normal',
    columns: DEFAULT_COLUMNS,
    hiddenLabels: [],
    customLabels: [],
    createdAt: '2026-11-01T10:00:00.000Z',
    createdBy: 'u1',
    ...overrides,
  }
}

describe('moveTasks', () => {
  it('mueve entre columnas y limpia el reviewer al entrar en hecho', () => {
    const tasks = [
      makeTask({ id: 'a', columnId: 'todo', order: 0, reviewerId: 'u2' }),
      makeTask({ id: 'b', columnId: 'todo', order: 1 }),
    ]
    const moved = moveTasks(tasks, 'a', 'done', 0, DEFAULT_COLUMNS, '2026-11-12T10:00:00.000Z')
    const task = moved.find((candidate) => candidate.id === 'a')!
    expect(task.columnId).toBe('done')
    expect(task.reviewerId).toBeNull()
    expect(task.completedAt).toBe('2026-11-12T10:00:00.000Z')
    expect(moved.find((candidate) => candidate.id === 'b')?.order).toBe(1)
  })

  it('inserta con orden fraccional sin reindexar la columna', () => {
    const tasks = [
      makeTask({ id: 'a', columnId: 'todo', order: 0 }),
      makeTask({ id: 'b', columnId: 'todo', order: 1 }),
      makeTask({ id: 'c', columnId: 'todo', order: 2 }),
    ]
    const moved = moveTasks(tasks, 'c', 'todo', 1, DEFAULT_COLUMNS, '2026-11-12T10:00:00.000Z')
    expect(moved.find((task) => task.id === 'c')?.order).toBe(0.5)
    expect(moved.find((task) => task.id === 'a')?.order).toBe(0)
    expect(moved.find((task) => task.id === 'b')?.order).toBe(1)
  })

  it('no restaura el reviewer al volver a una columna abierta', () => {
    const tasks = [makeTask({ id: 'a', columnId: 'done', order: 0, reviewerId: null })]
    const moved = moveTasks(tasks, 'a', 'todo', 0, DEFAULT_COLUMNS, '2026-11-12T10:00:00.000Z')
    expect(moved[0].reviewerId).toBeNull()
    expect(moved[0].completedAt).toBeNull()
  })

  it('rechaza columnas desconocidas', () => {
    const tasks = [makeTask({ id: 'a' })]
    expect(() => moveTasks(tasks, 'a', 'nope', 0, DEFAULT_COLUMNS)).toThrow('columna')
  })

  it('libera la tarea dependiente cuando todas sus relacionadas están hechas', () => {
    const tasks = [
      makeTask({ id: 'rel-a', columnId: 'doing', order: 0 }),
      makeTask({ id: 'rel-b', columnId: 'doing', order: 1 }),
      makeTask({ id: 'dep', columnId: 'dependents', order: 0, dependsOnTaskIds: ['rel-a', 'rel-b'] }),
    ]

    const afterFirst = moveTasks(tasks, 'rel-a', 'done', 0, DEFAULT_COLUMNS, '2026-11-12T10:00:00.000Z')
    expect(afterFirst.find((task) => task.id === 'dep')?.columnId).toBe('dependents')

    const afterSecond = moveTasks(
      afterFirst,
      'rel-b',
      'done',
      0,
      DEFAULT_COLUMNS,
      '2026-11-12T10:05:00.000Z',
    )
    const released = afterSecond.find((task) => task.id === 'dep')!
    expect(released.columnId).toBe('todo')
    expect(released.dependsOnTaskIds).toEqual([])
  })

  it('limpia la relación al salir de Dependientes', () => {
    const tasks = [makeTask({ id: 'dep', columnId: 'dependents', dependsOnTaskIds: ['rel'] })]
    const moved = moveTasks(tasks, 'dep', 'doing', 0, DEFAULT_COLUMNS)
    expect(moved[0].dependsOnTaskIds).toEqual([])
  })

  it('no permite relacionar tareas completadas', () => {
    const done = makeTask({ id: 'done', columnId: 'done', completedAt: '2026-11-12T10:00:00.000Z' })
    const open = makeTask({ id: 'open', columnId: 'todo' })

    expect(() => validateDependencies(['done'], [done, open], DEFAULT_COLUMNS)).toThrow('completada')
    expect(validateDependencies(['open'], [done, open], DEFAULT_COLUMNS)).toEqual(['open'])
  })
})

describe('permisos y resumen', () => {
  it('un miembro solo borra sus tareas; admin y owner, cualquiera', () => {
    const own = makeTask({ id: 'own', createdBy: 'u1' })
    const other = makeTask({ id: 'other', createdBy: 'u2' })
    expect(canDeleteTask('member', own, 'u1')).toBe(true)
    expect(canDeleteTask('member', other, 'u1')).toBe(false)
    expect(canDeleteTask('admin', other, 'u1')).toBe(true)
    expect(canDeleteTask('owner', other, 'u1')).toBe(true)
  })

  it('el creador del tablero puede gestionarlo aunque sea miembro', () => {
    const board = makeBoard({ createdBy: 'u1' })
    expect(canManageBoard('member', board, 'u1')).toBe(true)
    expect(canManageBoard('member', board, 'u2')).toBe(false)
    expect(canManageBoard('admin', board, 'u2')).toBe(true)
  })

  it('el autor edita su comentario; el creador de la tarea o un admin lo borran', () => {
    const task = makeTask({ id: 't', createdBy: 'u1' })
    const comment = {
      id: 'c',
      workspaceId: 'ws',
      boardId: 'board',
      taskId: 't',
      authorId: 'u2',
      authorName: 'Otro',
      authorPhotoURL: null,
      body: 'hola',
      createdAt: '2026-11-01T10:00:00.000Z',
    }
    expect(canDeleteComment('member', task, comment, 'u2')).toBe(true)
    expect(canDeleteComment('member', task, comment, 'u1')).toBe(true)
    expect(canDeleteComment('member', task, comment, 'u3')).toBe(false)
    expect(canDeleteComment('admin', task, comment, 'u3')).toBe(true)
  })

  it('resume completadas, abiertas y vencidas', () => {
    const tasks = [
      makeTask({ id: 'done', columnId: 'done', completedAt: '2026-11-10T10:00:00.000Z' }),
      makeTask({ id: 'late', columnId: 'todo', dueDate: '2020-01-01' }),
      makeTask({ id: 'paused', columnId: 'todo', priority: 'paused', dueDate: '2020-01-01' }),
    ]
    const summary = summarizeBoard(tasks, DEFAULT_COLUMNS, new Date('2026-11-12T10:00:00.000Z'))
    expect(summary.total).toBe(3)
    expect(summary.completed).toBe(1)
    expect(summary.open).toBe(1)
    expect(summary.overdue).toBe(1)
    expect(summary.byColumn.done).toBe(1)
    expect(summary.completionRate).toBe(33)
  })

  it('valida jerarquía y permisos de páginas', () => {
    const page = (id: string, overrides: Partial<Page> = {}): Page => ({
      id,
      workspaceId: 'ws',
      title: `Página ${id}`,
      icon: '📄',
      content: '',
      parentId: null,
      createdBy: 'u1',
      createdAt: '2026-11-01T10:00:00.000Z',
      updatedAt: '2026-11-01T10:00:00.000Z',
      updatedBy: 'u1',
      archived: false,
      ...overrides,
    })
    const pages = [page('a'), page('b', { parentId: 'a' }), page('archived', { archived: true })]

    expect(() => assertCanMovePage(pages, 'a', 'a')).toThrow('propio padre')
    expect(() => assertCanMovePage(pages, 'a', 'b')).toThrow('subpáginas')
    expect(() => assertCanMovePage(pages, 'b', 'archived')).toThrow('no existe')
    expect(() => assertCanMovePage(pages, 'b', null)).not.toThrow()

    expect(validatePageTitle('  Hola  ')).toBe('Hola')
    expect(validatePageTitle('   ')).toBe('Sin título')
    expect(() => validatePageTitle('x'.repeat(161))).toThrow('160')

    expect(canManagePage('member', page('a'), 'u1')).toBe(true)
    expect(canManagePage('member', page('a'), 'u2')).toBe(false)
    expect(canManagePage('admin', page('a'), 'u2')).toBe(true)
  })

  it('normaliza nombres de canal y controla acceso y gestión', () => {
    expect(normalizeChannelName('#Producto Q4')).toBe('producto-q4')
    expect(normalizeChannelName('Diseño')).toBe('diseño')
    expect(() => normalizeChannelName(' ')).toThrow('al menos 2')
    expect(validateChannelDescription('  hola  ')).toBe('hola')
    expect(() => validateChannelDescription('x'.repeat(301))).toThrow('300')

    const channel: Channel = {
      id: 'c1',
      workspaceId: 'ws',
      name: 'general',
      description: '',
      type: 'public',
      createdBy: 'u1',
      createdAt: '2026-11-01T10:00:00.000Z',
      archived: false,
      memberIds: [],
    }
    const secret: Channel = { ...channel, id: 'c2', type: 'private', memberIds: ['u2'] }

    expect(canAccessChannel('member', channel, 'u3')).toBe(true)
    expect(canAccessChannel('member', secret, 'u3')).toBe(false)
    expect(canAccessChannel('member', secret, 'u2')).toBe(true)
    expect(canAccessChannel('admin', secret, 'u3')).toBe(true)
    expect(canManageChannel('member', channel, 'u1')).toBe(true)
    expect(canManageChannel('member', channel, 'u2')).toBe(false)
  })

  it('valida mensajes, permisos y reacciones', () => {
    expect(validateMessageBody('  Hola  ')).toBe('Hola')
    expect(validateMessageBody(undefined, true)).toBe('')
    expect(() => validateMessageBody('  ')).toThrow('adjunta')
    expect(() => validateMessageBody('x'.repeat(8001))).toThrow('8000')

    const message: Message = {
      id: 'm1',
      workspaceId: 'ws',
      channelId: 'c1',
      authorId: 'u1',
      authorName: 'Ana',
      authorPhotoURL: null,
      body: 'Hola',
      createdAt: '2026-11-01T10:00:00.000Z',
      editedAt: null,
      deletedAt: null,
      attachmentIds: [],
      reactions: { '👍': ['u1'] },
      replyToId: null,
    }
    const channel: Channel = {
      id: 'c1',
      workspaceId: 'ws',
      name: 'general',
      description: '',
      type: 'public',
      createdBy: 'u2',
      createdAt: '2026-11-01T10:00:00.000Z',
      archived: false,
      memberIds: [],
    }

    expect(canEditMessage(message, 'u1')).toBe(true)
    expect(canEditMessage(message, 'u2')).toBe(false)
    expect(canDeleteMessage('member', channel, message, 'u1')).toBe(true)
    expect(canDeleteMessage('member', channel, message, 'u2')).toBe(true)
    expect(canDeleteMessage('member', channel, message, 'u3')).toBe(false)
    expect(canDeleteMessage('admin', channel, message, 'u3')).toBe(true)

    expect(toggleMessageReaction({ '👍': ['u1'] }, '👍', 'u1')).toEqual({})
    expect(toggleMessageReaction({ '👍': ['u1'] }, '🔥', 'u2')).toEqual({
      '👍': ['u1'],
      '🔥': ['u2'],
    })
  })

  it('valida columnas y evita borrar una columna con tareas o Dependientes', () => {
    expect(() => validateColumns([])).toThrow('al menos una columna')
    expect(() =>
      validateColumns([
        { id: 'todo', name: 'Por hacer', color: '', isDone: false },
        { id: 'todo', name: 'Otra', color: '', isDone: false },
      ]),
    ).toThrow('repetir')

    const columns = DEFAULT_COLUMNS
    const todo = columns.find((column) => column.id === 'todo')!
    expect(() =>
      assertColumnRemovable(todo, columns, [makeTask({ id: 'a', columnId: 'todo' })]),
    ).toThrow('Mueve las tareas')
    const dependents = columns.find((column) => column.id === 'dependents')!
    expect(() => assertColumnRemovable(dependents, columns, [])).toThrow('Dependientes')
  })
})
