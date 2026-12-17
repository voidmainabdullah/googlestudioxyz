import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { spacesTree } from '#/services/spaces'
import { THEME_INIT_SCRIPT, THEME_KEY } from '#/stores/themeStore'
import { VIEW_TYPES } from '#/components/records/RecordsView'
import { priorityTone, statusTone } from '#/components/records/boardStatus'
import type { CrmRecord, Module, Workspace } from '#/types'

const ws = (id: string, name = id) => ({ id, name }) as unknown as Workspace
const mod = (id: string, workspaceId: string, extra: Partial<Module> = {}) => ({ id, workspaceId, name: id, order: 0, ...extra }) as unknown as Module
const rec = (id: string, moduleId: string, extra: Partial<CrmRecord> = {}) => ({ id, moduleId, data: {}, ...extra }) as unknown as CrmRecord

describe('spacesTree (sidebar Spaces)', () => {
  const workspaces = [ws('a'), ws('b')]
  it('groups modules under their own workspace and marks the current one', () => {
    const tree = spacesTree(workspaces, [mod('m1', 'a'), mod('m2', 'b')], [], 'b')
    expect(tree.map((s) => [s.workspace.id, s.current, s.modules.map((m) => m.module.id)])).toEqual([['a', false, ['m1']], ['b', true, ['m2']]])
  })
  it('counts only live records and nests submodules under their parent', () => {
    const tree = spacesTree(
      workspaces,
      [mod('p', 'a', { order: 1 }), mod('c', 'a', { parentId: 'p', order: 0 }), mod('q', 'a', { order: 2 })],
      [rec('r1', 'p'), rec('r2', 'p'), rec('r3', 'p', { deletedAt: 'x' }), rec('r4', 'p', { archived: true }), rec('r5', 'c')],
      'a',
    )
    expect(tree[0].modules.map((m) => [m.module.id, m.count, m.depth])).toEqual([['p', 2, 0], ['c', 1, 1], ['q', 0, 0]])
  })
  it('hides system and archived modules, and shows a new module immediately', () => {
    const base = [mod('sys', 'a', { system: 'tasks' }), mod('old', 'a', { archived: true })]
    expect(spacesTree(workspaces, base, [], 'a')[0].modules).toEqual([])
    expect(spacesTree(workspaces, [...base, mod('fresh', 'a')], [], 'a')[0].modules.map((m) => m.module.id)).toEqual(['fresh'])
  })
})

describe('theme loading', () => {
  it('sets the theme before first paint from the persisted preference, with a safe fallback', () => {
    expect(THEME_INIT_SCRIPT).toContain(THEME_KEY)
    expect(THEME_INIT_SCRIPT).toContain("classList.add(t)")
    expect(THEME_INIT_SCRIPT).toContain("setAttribute('data-theme',t)")
    expect(THEME_INIT_SCRIPT).toContain('prefers-color-scheme: dark')
    expect(THEME_INIT_SCRIPT).toContain("catch(e){}")
  })
  const css = readFileSync('src/styles.css', 'utf8')
  const tokens = ['--app', '--side', '--surface', '--subtle', '--line', '--fg', '--muted', '--primary', '--st-todo', '--st-progress', '--st-done']
  it('defines every design token for both the dark (default) and the light theme', () => {
    const light = css.slice(css.indexOf('html.light'))
    for (const t of tokens) {
      expect(css, `${t} dark`).toMatch(new RegExp(`${t}:`))
      expect(light, `${t} light`).toMatch(new RegExp(`${t}:`))
    }
    const dark = css.slice(css.indexOf(':root {'), css.indexOf('html.light,\n'))
    expect(dark).toMatch(/--app: #222224;/)
    expect(dark).toMatch(/--side: #29292c;/)
    expect(dark).toMatch(/--surface: #29292c;/)
    expect(dark).toMatch(/--line: #38383d;/)
    for (const old of ['#0f0f10', '#161617', '#1f1f21', '#2a2a2c', '#1b1b1b', '#212121', '#000;', '#000000']) expect(dark).not.toContain(old)
  })
})

describe('board columns', () => {
  it('colours status columns gray / blue / green and leaves unknown names to the option colour', () => {
    expect(statusTone('To Do')).toBe('todo')
    expect(statusTone('Not started')).toBe('todo')
    expect(statusTone('In Progress')).toBe('progress')
    expect(statusTone('Complete')).toBe('done')
    expect(statusTone('Done')).toBe('done')
    expect(statusTone('Quarterly planning')).toBeUndefined()
  })
  it('maps priorities to tones', () => {
    expect(priorityTone('Urgent')).toBe('urgent')
    expect(priorityTone('High')).toBe('high')
    expect(priorityTone('Medium')).toBe('medium')
    expect(priorityTone('Low')).toBe('low')
    expect(priorityTone('Someday')).toBeUndefined()
  })
  it('names the view types List / Board / Calendar / Gantt / Table', () => {
    const labels = VIEW_TYPES.map((v) => v.label)
    for (const l of ['List', 'Board', 'Calendar', 'Gantt', 'Table']) expect(labels).toContain(l)
  })
})
