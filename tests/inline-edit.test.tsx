import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanLabel, commitInline, looseInlineValue, looseNumber, uniqueConflict, type CommitDeps } from '#/components/fields/inlineEdit'
import { renameField, renameOption } from '#/components/fields/inlineRename'
import { InlineField } from '#/components/fields/InlineField'
import { FieldLabel } from '#/components/fields/FieldLabel'
import { useModuleStore } from '#/stores/moduleStore'
import { useRecordStore } from '#/stores/recordStore'
import { makeCtx } from '#/utils/records'
import type { Field } from '#/types'
import { dataOf, field, mod, putModules, rec } from './engine-fixtures'
import { resetWorld, WS } from './helpers'

const asRole = vi.hoisted(() => ({ id: 'role_owner' }))
vi.mock('#/hooks/useData', async (orig) => {
  const real = await orig<typeof import('#/hooks/useData')>()
  const { defaultRoles } = await import('#/services/storage/settingsStorage')
  const keys = { view: 'viewModules', create: 'createRecords', edit: 'editRecords', delete: 'deleteRecords' } as const
  return {
    ...real,
    usePerms: () => {
      const role = defaultRoles().find((r) => r.id === asRole.id)!
      const can = (k: string) => !!(role.permissions as Record<string, boolean>)[k]
      return { role, can, canModule: (_m: unknown, a: keyof typeof keys) => can(keys[a]), fieldAccess: (f: Field) => f.permissions?.[role.id] ?? 'edit' }
    },
  }
})

const status = () => field('status', 'dropdown', { label: 'Status', options: [{ id: 'new', label: 'New' }, { id: 'won', label: 'Won' }, { id: 'lost', label: 'Lost' }] })
const contacts = () => mod('mod_c', 'Contacts', [field('name', 'shortText', { label: 'Name' }), field('email', 'email', { label: 'Email', unique: true }), field('qty', 'number', { label: 'Qty', min: 0, max: 10 }), status()], { titleFieldId: 'name' })
const rs = () => useRecordStore.getState()

beforeEach(() => {
  asRole.id = 'role_owner'
  resetWorld()
  putModules(contacts())
})

describe('looseInlineValue: coerce, hint, never a hard refusal of loose input', () => {
  it('numbers with symbols, separators and suffixes', () => {
    expect(looseNumber('$1,200.50')).toBe(1200.5)
    expect(looseNumber('12 %')).toBe(12)
    expect(looseNumber('1.5k')).toBe(1500)
    expect(looseNumber('(40)')).toBe(-40)
    expect(looseNumber('USD 99')).toBe(99)
    expect(Number.isNaN(looseNumber('abc'))).toBe(true)
    const qty = field('qty', 'number', { label: 'Qty', min: 0, max: 10 })
    expect(looseInlineValue(qty, '7')).toEqual({ ok: true, value: 7 })
    expect(looseInlineValue(qty, '50')).toMatchObject({ ok: true, value: 50, hint: expect.stringMatching(/maximum/) })
    expect(looseInlineValue(qty, 'lots')).toMatchObject({ ok: false, hint: expect.stringMatching(/not a number/) })
    expect(looseInlineValue(qty, '  ')).toEqual({ ok: true, value: '' })
  })

  it('dates, yes/no, options, lists', () => {
    expect(looseInlineValue(field('d', 'date'), '3/4/2026')).toEqual({ ok: true, value: '2026-04-03' })
    expect(looseInlineValue(field('d', 'date'), '2026-4-9')).toEqual({ ok: true, value: '2026-04-09' })
    expect(looseInlineValue(field('d', 'date'), 'someday')).toMatchObject({ ok: false })
    expect(looseInlineValue(field('y', 'yesNo'), 'Yes')).toEqual({ ok: true, value: true })
    expect(looseInlineValue(field('y', 'yesNo'), 'nahi')).toEqual({ ok: true, value: false })
    expect(looseInlineValue(status(), 'won')).toEqual({ ok: true, value: 'won' })
    expect(looseInlineValue(status(), 'Lo')).toEqual({ ok: true, value: 'lost' })
    const multi = field('m', 'multiSelect', { options: [{ id: 'a', label: 'Alpha' }, { id: 'b', label: 'Beta' }] })
    expect(looseInlineValue(multi, 'alpha, beta, gamma')).toMatchObject({ ok: true, value: ['a', 'b'], hint: expect.stringContaining('gamma') })
    expect(looseInlineValue(field('t', 'tags'), 'vip, vip, late')).toEqual({ ok: true, value: ['vip', 'late'] })
  })

  it('text kinds keep what was typed, with a soft hint when it looks off', () => {
    expect(looseInlineValue(field('e', 'email'), ' Ali@X.com ')).toEqual({ ok: true, value: 'ali@x.com' })
    expect(looseInlineValue(field('e', 'email'), 'ali at x')).toMatchObject({ ok: true, value: 'ali at x', hint: expect.any(String) })
    expect(looseInlineValue(field('p', 'phone'), '12')).toMatchObject({ ok: true, value: '12', hint: expect.any(String) })
    expect(looseInlineValue(field('w', 'website'), 'whop.com')).toEqual({ ok: true, value: 'https://whop.com' })
    expect(looseInlineValue(field('s', 'shortText', { maxLength: 3 }), 'abcdef')).toMatchObject({ ok: true, value: 'abcdef', hint: expect.any(String) })
  })
})

describe('commitInline with a loose second write', () => {
  const f = field('qty', 'number', { label: 'Qty' })
  it('a refused validated write is retried loosely: saved, with the refusal as a soft hint and no error toast', async () => {
    const deps: CommitDeps = { write: vi.fn(() => ({ errors: { qty: 'Qty must be at most 10' } })), writeLoose: vi.fn(() => ({ record: {} })), confirm: async () => true, onError: vi.fn() }
    expect(await commitInline({ recordId: 'r1', field: f, prev: 1, next: 50, deps })).toEqual({ status: 'saved', hint: 'Qty must be at most 10' })
    expect(deps.writeLoose).toHaveBeenCalledWith('r1', { qty: 50 })
    expect(deps.onError).not.toHaveBeenCalled()
  })

  it('a hard rule (unique, stage) still refuses through the loose write', async () => {
    const deps: CommitDeps = { write: () => ({ errors: { qty: 'x' } }), writeLoose: () => ({ errors: { qty: 'Qty must be unique' } }), confirm: async () => true, onError: vi.fn() }
    expect(await commitInline({ recordId: 'r1', field: f, prev: 1, next: 2, deps })).toEqual({ status: 'error', message: 'Qty must be unique' })
  })

  it('uniqueConflict finds another live record with the same value, ignoring itself and the trash', () => {
    const m = contacts()
    const recs = [rec('mod_c', 'a', { email: 'x@y.com' }), rec('mod_c', 'b', { email: 'z@y.com' }), rec('mod_c', 'c', { email: 'old@y.com' }, { deletedAt: '2026-01-01' })]
    expect(uniqueConflict(m, 'b', { email: 'X@y.com' }, recs)).toMatchObject({ email: expect.stringMatching(/unique/) })
    expect(uniqueConflict(m, 'a', { email: 'x@y.com' }, recs)).toBeNull()
    expect(uniqueConflict(m, 'b', { email: 'old@y.com' }, recs)).toBeNull()
    expect(uniqueConflict(m, 'b', { name: 'x@y.com' }, recs)).toBeNull()
  })

  it('against the real store: an out-of-range number is saved loosely and recorded in history', async () => {
    const id = rs().create('mod_c', { name: 'Ali', qty: 1 }).record!.id
    const qty = useModuleStore.getState().modules[0].fields.find((x) => x.id === 'qty')!
    const live: CommitDeps = { write: (rid, p) => rs().update(rid, p, { validate: true }), writeLoose: (rid, p) => rs().update(rid, p, { validate: false }), confirm: async () => true, onError: vi.fn() }
    const r = await commitInline({ recordId: id, field: qty, prev: 1, next: 42, deps: live })
    expect(r).toMatchObject({ status: 'saved', hint: expect.stringMatching(/at most 10/) })
    expect(dataOf(id).qty).toBe(42)
  })
})

describe('renaming in place keeps ids', () => {
  it('renameField changes the label only; empty names are kept as they were', () => {
    expect(renameField('mod_c', 'email', '  Work   email ')).toEqual({ ok: true, changed: true })
    const f = useModuleStore.getState().modules[0].fields.find((x) => x.id === 'email')!
    expect(f).toMatchObject({ id: 'email', name: 'email', label: 'Work email', unique: true })
    expect(renameField('mod_c', 'email', '   ')).toMatchObject({ ok: false })
    expect(renameField('mod_c', 'email', 'Work email')).toEqual({ ok: true, changed: false })
    expect(renameField('mod_c', 'nope', 'X')).toMatchObject({ ok: false })
    expect(cleanLabel('x'.repeat(200))).toHaveLength(120)
  })

  it('renameOption changes an option label; records keep the option id', () => {
    const id = rs().create('mod_c', { name: 'Ali', status: 'won' }).record!.id
    expect(renameOption('mod_c', 'status', 'won', 'Closed won')).toEqual({ ok: true, changed: true })
    const f = useModuleStore.getState().modules[0].fields.find((x) => x.id === 'status')!
    expect(f.options!.map((o) => [o.id, o.label])).toEqual([['new', 'New'], ['won', 'Closed won'], ['lost', 'Lost']])
    expect(dataOf(id).status).toBe('won')
    expect(renameOption('mod_c', 'status', 'nope', 'X')).toMatchObject({ ok: false })
    expect(renameOption('mod_c', 'status', 'lost', '')).toMatchObject({ ok: false })
  })
})

describe('every field type renders an in-place editor, and only for roles that may edit', () => {
  const render = (f: Field, value: unknown, roleId = 'role_owner') => {
    asRole.id = roleId
    resetWorld({ roleId })
    const m = mod('mod_x', 'Things', [f])
    putModules(m)
    const record = { id: 'rec1', workspaceId: WS, moduleId: 'mod_x', data: { [f.id]: value }, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' }
    return renderToStaticMarkup(<InlineField module={m} record={record} field={f} ctx={makeCtx([m], [record], [])} />)
  }

  it('text, email, phone, long text, tags and pickers open in place; a viewer gets the plain value', () => {
    for (const t of ['shortText', 'email', 'phone', 'website', 'longText', 'tags', 'multiSelect', 'user', 'rating'] as const) {
      expect(render(field('x', t, { label: 'X' }), t === 'tags' || t === 'multiSelect' ? [] : 'a')).toContain('data-inline-edit')
      expect(render(field('x', t, { label: 'X' }), 'a', 'role_viewer')).toContain('data-readonly="true"')
    }
  })

  it('a choice offers renaming its current option to roles that manage fields', () => {
    expect(render(status(), 'won')).toContain('Rename option Won')
    expect(render(status(), 'won', 'role_viewer')).not.toContain('Rename option')
  })

  it('a field label is renameable for roles that manage fields, plain text for others', () => {
    const m = contacts()
    const f = m.fields[0]
    asRole.id = 'role_owner'
    expect(renderToStaticMarkup(<FieldLabel module={m} field={f} />)).toContain('Rename field Name')
    asRole.id = 'role_viewer'
    const plain = renderToStaticMarkup(<FieldLabel module={m} field={f} />)
    expect(plain).not.toContain('Rename field')
    expect(plain).toContain('Name')
  })
})
