import { describe, expect, it } from 'vitest'
import {
  assertColumnRemovable,
  canDeleteComment,
  canDeleteTask,
  canManageBoard,
  moveTasks,
  summarizeBoard,
  validateColumns,
  validateDependencies,
  type Board,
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
