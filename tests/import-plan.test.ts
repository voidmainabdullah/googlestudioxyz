import { beforeEach, describe, expect, it } from 'vitest'
import { commitPlan, problemRows, type RecordWriter } from '#/imports/commit'
import { importableFields, proposeMapping, scoreColumn, setColumn, unresolvedFields, type Mapping } from '#/imports/mapping'
import { buildPlan, indexRecords, matchKeys, parseCell, recordKeys, type PlanInput } from '#/imports/plan'
import { useModuleStore } from '#/stores/moduleStore'
import { useRecordStore } from '#/stores/recordStore'
import { makeCtx } from '#/utils/records'
import type { CrmRecord, Field, Module } from '#/types'
import { resetWorld, WS } from './helpers'

const f = (id: string, type: Field['type'], extra: Partial<Field> = {}): Field => ({ id, name: id, label: extra.label ?? id[0].toUpperCase() + id.slice(1), type, width: 'half', order: 0, ...extra }) as Field

const customers = (over: Partial<Module> = {}): Module =>
  ({
    id: 'm_cust', workspaceId: WS, name: 'Customers', color: '#5b4de0', icon: 'Users', order: 0, titleFieldId: 'name',
    fields: [
      f('name', 'shortText', { label: 'Name', required: true }),
      f('email', 'email', { label: 'Email' }),
      f('phone', 'phone', { label: 'Phone' }),
      f('company', 'shortText', { label: 'Company' }),
      f('amount', 'currency', { label: 'Deal Amount' }),
      f('since', 'date', { label: 'Customer Since' }),
      f('tier', 'dropdown', { label: 'Tier', options: [{ id: 'gold', label: 'Gold' }, { id: 'silver', label: 'Silver' }] }),
      f('site', 'website', { label: 'Website' }),
      f('code', 'shortText', { label: 'Code', unique: true }),
      f('total', 'formula', { label: 'Total' }),
    ],
    ...over,
  }) as unknown as Module

let n = 0
const rec = (data: Record<string, unknown>): CrmRecord => ({ id: `rec_${++n}`, workspaceId: WS, moduleId: 'm_cust', data, createdAt: '2026-11-10T09:00:00.000Z', updatedAt: '2026-11-10T09:00:00.000Z' }) as CrmRecord

const m = customers()
const fields = importableFields(m)
const ctx = makeCtx([m], [], [])

const map = (headers: string[], rows: string[][] = []) => proposeMapping(fields, { headers, rows })
const col = (p: ReturnType<typeof map>, id: string) => p.matches.find((x) => x.fieldId === id)!

describe('importable fields', () => {
  it('skips computed fields', () => {
    expect(fields.map((x) => x.id)).not.toContain('total')
    expect(fields).toHaveLength(9)
  })
})

describe('column scoring', () => {
  it('scores exact, synonym, partial and value-based matches', () => {
    const email = fields.find((x) => x.id === 'email')!
    expect(scoreColumn(email, 'Email', ['a@b.co']).score).toBe(1)
    expect(scoreColumn(email, 'E-mail Address', ['a@b.co']).score).toBeGreaterThanOrEqual(0.85)
    expect(scoreColumn(email, 'Contact', ['a@b.co', 'c@d.org']).score).toBeGreaterThanOrEqual(0.85) // values give it away
    expect(scoreColumn(email, 'Email', ['not an email', 'nope', 'x']).score).toBeLessThan(0.6) // name says email, values say no
    expect(scoreColumn(email, 'Favourite colour', ['red']).score).toBe(0)
  })
})

describe('mapping proposal', () => {
  it('maps clear headers confidently', () => {
    const p = map(['Name', 'Email', 'Phone', 'Company'], [['Ann', 'ann@x.com', '415-555-0100', 'Acme']])
    for (const id of ['name', 'email', 'phone', 'company']) expect(col(p, id).status).toBe('confident')
    expect(p.mapping).toMatchObject({ name: [0], email: [1], phone: [2], company: [3] })
    expect(p.unusedColumns).toEqual([])
  })
  it('understands synonyms and reports unused columns', () => {
    const p = map(['Full Name', 'E-mail', 'Mobile', 'Organisation', 'Internal ID'], [['Ann Lee', 'ann@x.com', '415-555-0100', 'Acme', '77']])
    expect(p.mapping).toMatchObject({ name: [0], email: [1], phone: [2], company: [3] })
    expect(p.unusedColumns).toEqual([4])
    expect(col(p, 'amount').status).toBe('unmapped')
  })
  it('uses what the values look like when the header says nothing', () => {
    const p = map(['A', 'B'], [['ann@x.com', '+1 415 555 0100'], ['bob@x.com', '(212) 555-0199']])
    expect(p.mapping.email).toEqual([0])
    expect(p.mapping.phone).toEqual([1])
  })
  it('flags two columns that both fit one field as ambiguous, and asks', () => {
    const p = map(['Name', 'Email', 'Work Email'], [['Ann', 'ann@x.com', 'ann@acme.com']])
    expect(col(p, 'email').status).toBe('ambiguous')
    expect(col(p, 'email').reason).toMatch(/fits too/)
    expect(col(p, 'email').candidates.map((c) => c.column).sort()).toEqual([1, 2])
  })
  it('flags a vague header as ambiguous and a column no field claims as unused', () => {
    const p = map(['Contact', 'Notes'], [['Ann', 'vip']])
    expect(col(p, 'name').status).toBe('ambiguous') // "Contact" could be the name
    expect(p.unusedColumns).toContain(1)
  })
  it('never maps one column to two fields', () => {
    const p = map(['Email'], [['a@b.co']])
    expect(Object.values(p.mapping).flat().filter((c) => c === 0)).toHaveLength(1)
  })
  it('proposes First + Last name joined into the Name field, flagged for confirmation', () => {
    const p = map(['First Name', 'Last Name', 'Email'], [['Ann', 'Lee', 'ann@x.com']])
    expect(p.mapping.name).toEqual([0, 1])
    expect(col(p, 'name').status).toBe('ambiguous')
    expect(col(p, 'name').reason).toMatch(/Joined/)
  })
  it('leaves nothing mapped when no header or value fits', () => {
    const p = map(['Foo', 'Bar'], [['x', 'y']])
    expect(Object.values(p.mapping).every((c) => c.length === 0)).toBe(true)
  })
})

describe('confirmation gate', () => {
  it('blocks until ambiguous guesses are confirmed or changed, and required fields are mapped', () => {
    const p = map(['Name', 'Email', 'Work Email'], [['Ann', 'ann@x.com', 'ann@acme.com']])
    let r = unresolvedFields(fields, p, p.mapping, new Set())
    expect(r.needsConfirmation.map((x) => x.id)).toEqual(['email'])
    expect(r.missingRequired).toEqual([])
    r = unresolvedFields(fields, p, p.mapping, new Set(['email']))
    expect(r.needsConfirmation).toEqual([])
    // choosing a different column counts as a decision
    r = unresolvedFields(fields, p, setColumn(p.mapping, 'email', [2]), new Set())
    expect(r.needsConfirmation).toEqual([])
    // a required field with no column blocks
    const none = map(['Email'], [['a@b.co']])
    expect(unresolvedFields(fields, none, none.mapping, new Set()).missingRequired.map((x) => x.id)).toEqual(['name'])
  })
  it('setColumn frees a column that another field was using', () => {
    const p = map(['Name', 'Email'], [['Ann', 'ann@x.com']])
    const next = setColumn(p.mapping, 'company', [1])
    expect(next.company).toEqual([1])
    expect(next.email).toEqual([])
  })
})

describe('cell validation', () => {
  const field = (id: string) => fields.find((x) => x.id === id)!
  const cell = (id: string, raw: string) => parseCell(field(id), raw, ctx, [], 'unknown')
  const errors = (id: string, raw: string) => cell(id, raw).issues.filter((i) => i.level === 'error').map((i) => i.message)
  it('accepts good emails, phones, numbers, dates, urls and options', () => {
    expect(cell('email', ' ann@x.com ').value).toBe('ann@x.com')
    expect(cell('phone', '+1 (415) 555-0100').value).toBe('+1 (415) 555-0100')
    expect(cell('amount', '$1,200.50').value).toBe(1200.5)
    expect(cell('since', '2024-03-05').value).toBe('2024-03-05')
    expect(cell('site', 'acme.com').value).toBe('acme.com')
    expect(cell('tier', 'gold').value).toBe('gold')
    expect(cell('name', '   ').value).toBeUndefined()
  })
  it('rejects bad values with a message that names the value', () => {
    expect(errors('email', 'ann@')[0]).toMatch(/“ann@” is not a valid email/)
    expect(errors('phone', '12345')[0]).toMatch(/not a valid phone/)
    expect(errors('amount', 'lots')[0]).toMatch(/not a number/)
    expect(errors('since', '2024-02-30')[0]).toMatch(/not a valid date/)
    expect(errors('since', 'tomorrow-ish')[0]).toMatch(/not a valid date/)
    expect(errors('site', 'not a url')[0]).toMatch(/not a valid web address/)
    expect(errors('tier', 'platinum')[0]).toMatch(/not an option/)
  })
  it('warns (not errors) on an ambiguous date and honours a detected day-first order', () => {
    const r = cell('since', '03/05/2024')
    expect(r.value).toBe('2024-03-05')
    expect(r.issues).toEqual([expect.objectContaining({ level: 'warning' })])
    expect(parseCell(field('since'), '03/05/2024', ctx, [], 'dmy').value).toBe('2024-05-03')
  })
})

describe('duplicate keys and matching', () => {
  it('builds keys from email, phone and name fields', () => {
    const k = recordKeys(m, { name: 'Ann  LEE', email: 'Ann@X.com', phone: '+1 (415) 555-0100' })
    expect(k).toEqual({ emails: ['ann@x.com'], phones: ['4155550100'], name: 'ann lee' })
    expect(recordKeys(m, { email: 'not-an-email', phone: '123' })).toMatchObject({ emails: [], phones: [] })
  })
  const pool = indexRecords(m, [rec({ name: 'Ann Lee', email: 'ann@x.com', phone: '415-555-0100' }), rec({ name: 'John Smith', email: 'john@a.com' })], ctx)
  it('matches by email (case-insensitive), then phone (any formatting), strongly', () => {
    expect(matchKeys(recordKeys(m, { email: 'ANN@x.com' }), pool)).toMatchObject({ by: 'email', strength: 'strong' })
    expect(matchKeys(recordKeys(m, { phone: '+1 415 555 0100' }), pool)).toMatchObject({ by: 'phone', strength: 'strong' })
  })
  it('matches by name alone only weakly, and not when the emails differ', () => {
    expect(matchKeys(recordKeys(m, { name: 'ann lee' }), pool)).toMatchObject({ by: 'name', strength: 'weak' })
    expect(matchKeys(recordKeys(m, { name: 'John Smith', email: 'other@b.com' }), pool)).toBeNull()
    expect(matchKeys(recordKeys(m, { name: 'Nobody' }), pool)).toBeNull()
  })
})

describe('import plan', () => {
  const existing = [rec({ name: 'Ann Lee', email: 'ann@x.com', company: '', phone: '' }), rec({ name: 'Bob Ray', email: 'bob@x.com', company: 'Old Co' })]
  const headers = ['Name', 'Email', 'Phone', 'Company', 'Deal Amount', 'Customer Since']
  const mapping: Mapping = { name: [0], email: [1], phone: [2], company: [3], amount: [4], since: [5] }
  const run = (rows: string[][], over: Partial<PlanInput> = {}) => buildPlan({ module: m, source: { headers, rows }, mapping, existing, ctx, ...over })

  it('creates clean new rows and counts them', () => {
    const p = run([['Cy Dee', 'cy@x.com', '415-555-0111', 'Acme', '100', '2024-01-02'], ['Di Fox', 'di@x.com', '', '', '', '']])
    expect(p.counts).toMatchObject({ total: 2, create: 2, update: 0, skip: 0, invalid: 0 })
    expect(p.rows[0].data).toEqual({ name: 'Cy Dee', email: 'cy@x.com', phone: '415-555-0111', company: 'Acme', amount: 100, since: '2024-01-02' })
  })
  it('marks invalid rows with every reason and never plans to write them', () => {
    const p = run([['', 'bad-email', '12', '', 'abc', '2024-13-45']])
    const r = p.rows[0]
    expect(r.outcome).toBe('invalid')
    expect(r.reason).toMatch(/Email.*not a valid email/)
    expect(r.reason).toMatch(/Phone.*not a valid phone/)
    expect(r.reason).toMatch(/Deal Amount.*not a number/)
    expect(r.reason).toMatch(/Customer Since.*not a valid date/)
    expect(r.reason).toMatch(/Name/) // required
    expect(p.counts.invalid).toBe(1)
  })
  it('skips duplicates of existing records by default and never touches them', () => {
    const p = run([['Ann Lee', 'ANN@x.com', '', 'NewCo', '', ''], ['Zed', 'zed@x.com', '', '', '', '']])
    expect(p.rows[0]).toMatchObject({ outcome: 'skip', match: { by: 'email', strength: 'strong', title: 'Ann Lee' } })
    expect(p.rows[0].reason).toMatch(/Already exists/)
    expect(p.rows[0].patch).toBeUndefined()
    expect(p.counts).toMatchObject({ create: 1, skip: 1, duplicates: 1 })
  })
  it('merge fills blanks only: differing values are kept, never overwritten', () => {
    const p = run([['Bob Ray', 'bob@x.com', '415-555-0123', 'New Co', '', '']], { policy: 'merge' })
    const r = p.rows[0]
    expect(r.outcome).toBe('update')
    expect(r.patch).toEqual({ phone: '415-555-0123' })
    expect(r.changes).toEqual([expect.objectContaining({ fieldId: 'phone', kind: 'fill' })])
    expect(r.kept).toEqual([{ label: 'Company', existing: 'Old Co', incoming: 'New Co' }])
    expect(p.counts).toMatchObject({ update: 1, filled: 1, overwritten: 0 })
  })
  it('overwrite replaces differing values only when explicitly chosen, and says so', () => {
    const p = run([['Bob Ray', 'bob@x.com', '', 'New Co', '', '']], { policy: 'overwrite' })
    expect(p.rows[0].patch).toEqual({ company: 'New Co' })
    expect(p.rows[0].changes?.[0]).toMatchObject({ kind: 'overwrite', from: 'Old Co', to: 'New Co' })
    expect(p.counts.overwritten).toBe(1)
  })
  it('a merge with nothing new is skipped as up to date', () => {
    const p = run([['Bob Ray', 'bob@x.com', '', 'old co', '', '']], { policy: 'merge' })
    expect(p.rows[0].outcome).toBe('skip')
    expect(p.rows[0].reason).toMatch(/up to date/)
  })
  it('per-row choices beat the policy (create anyway, merge one row)', () => {
    const rows = [['Ann Lee', 'ann@x.com', '', 'NewCo', '', ''], ['Bob Ray', 'bob@x.com', '415-555-0123', '', '', '']]
    expect(run(rows, { rowActions: { 3: 'merge' } }).rows.map((r) => r.outcome)).toEqual(['skip', 'update'])
    const forced = run([rows[0]], { rowActions: { 2: 'create' } })
    expect(forced.rows[0].outcome).toBe('create')
  })
  it('detects duplicates inside the file and skips the later row', () => {
    const p = run([['Cy Dee', 'cy@x.com', '', '', '', ''], ['Cyrus D', 'CY@x.com', '', '', '', ''], ['Dee Cy', '', '415-555-0188', '', '', ''], ['D C', '', '(415) 555 0188', '', '', '']])
    expect(p.rows.map((r) => r.outcome)).toEqual(['create', 'skip', 'create', 'skip'])
    expect(p.rows[1]).toMatchObject({ sameAsRow: 2, reason: expect.stringMatching(/Same email as row 2/) })
    expect(p.rows[3].sameAsRow).toBe(4)
  })
  it('two people with the same name but different emails are both created', () => {
    const p = run([['Sam Poe', 'sam1@x.com', '', '', '', ''], ['Sam Poe', 'sam2@x.com', '', '', '', '']])
    expect(p.rows.map((r) => r.outcome)).toEqual(['create', 'create'])
  })
  it('rejects a repeated value of a unique field inside the file', () => {
    const p = buildPlan({ module: m, source: { headers: ['Name', 'Code'], rows: [['A', 'X1'], ['B', 'x1']] }, mapping: { name: [0], code: [1] }, existing, ctx })
    expect(p.rows.map((r) => r.outcome)).toEqual(['create', 'invalid'])
    expect(p.rows[1].reason).toMatch(/more than once/)
  })
  it('rejects a unique value that already exists on another record', () => {
    const p = buildPlan({ module: m, source: { headers: ['Name', 'Code'], rows: [['A', 'TAKEN']] }, mapping: { name: [0], code: [1] }, existing: [rec({ name: 'Z', code: 'TAKEN' })], ctx })
    expect(p.rows[0].outcome).toBe('invalid')
    expect(p.rows[0].reason).toMatch(/unique/)
  })
  it('skips empty rows and joins first + last name columns', () => {
    const p = buildPlan({ module: m, source: { headers: ['First', 'Last', 'Email'], rows: [['Ann', 'Lee', 'al@x.com'], ['', '', '']] }, mapping: { name: [0, 1], email: [2] }, existing: [], ctx })
    expect(p.rows[0].data.name).toBe('Ann Lee')
    expect(p.rows[1]).toMatchObject({ outcome: 'skip', reason: expect.stringMatching(/no values/) })
  })
  it('refuses to join several columns into a non-text field', () => {
    const p = buildPlan({ module: m, source: { headers: ['A', 'B', 'N'], rows: [['1', '2', 'x']] }, mapping: { amount: [0, 1], name: [2] }, existing: [], ctx })
    expect(p.rows[0].outcome).toBe('invalid')
  })
  it('warns when nothing is mapped', () => {
    expect(buildPlan({ module: m, source: { headers, rows: [['a']] }, mapping: {}, existing, ctx }).warnings[0]).toMatch(/No column is mapped/)
  })
  it('invalid merges (a patch the module would reject) write nothing', () => {
    const strict = customers({ fields: customers().fields.map((x) => (x.id === 'amount' ? { ...x, max: 10 } : x)) })
    const p = buildPlan({ module: strict, source: { headers: ['Email', 'Deal Amount'], rows: [['bob@x.com', '999']] }, mapping: { email: [0], amount: [1] }, existing, ctx, policy: 'merge' })
    expect(p.rows[0].outcome).toBe('invalid')
  })
})

describe('commit', () => {
  beforeEach(() => {
    resetWorld()
    useModuleStore.getState().setAll([m])
  })
  const headers = ['Name', 'Email', 'Company']
  const mapping: Mapping = { name: [0], email: [1], company: [2] }
  const planFor = (rows: string[][], policy: 'skip' | 'merge' = 'skip') => buildPlan({ module: m, source: { headers, rows }, mapping, existing: useRecordStore.getState().records, ctx, policy })

  it('writes creates and merges through the real store, in the right workspace, and logs it', async () => {
    useRecordStore.getState().create(m.id, { name: 'Bob Ray', email: 'bob@x.com' }, { validate: true })
    const plan = planFor([['Ann Lee', 'ann@x.com', 'Acme'], ['Bob Ray', 'bob@x.com', 'BobCo'], ['Bad', 'nope', '']], 'merge')
    expect(plan.counts).toMatchObject({ create: 1, update: 1, invalid: 1 })
    const progress: number[] = []
    const out = await commitPlan(m, plan, { source: 'customers.xlsx', onProgress: (d) => progress.push(d), batchSize: 1 })
    expect(out).toMatchObject({ created: 1, updated: 1, skipped: 0, invalid: 1, failed: [], cancelled: false })
    expect(progress).toEqual([0, 1, 2])
    const recs = useRecordStore.getState().records
    expect(recs).toHaveLength(2)
    expect(recs.every((r) => r.workspaceId === WS && r.moduleId === m.id)).toBe(true)
    expect(recs.find((r) => r.data.email === 'bob@x.com')?.data.company).toBe('BobCo')
    expect(recs.find((r) => r.data.email === 'ann@x.com')?.source).toBe('import')
  })
  it('does nothing for skipped and invalid rows', async () => {
    useRecordStore.getState().create(m.id, { name: 'Bob Ray', email: 'bob@x.com', company: 'Keep' }, { validate: true })
    const plan = planFor([['Bob Ray', 'bob@x.com', 'Changed'], ['', 'x@y.co', '']])
    const out = await commitPlan(m, plan, { source: 'f.csv' })
    expect(out).toMatchObject({ created: 0, updated: 0, skipped: 1, invalid: 1 })
    expect(useRecordStore.getState().records).toHaveLength(1)
    expect(useRecordStore.getState().records[0].data.company).toBe('Keep')
  })
  it('reports a row the store refuses instead of losing it', async () => {
    const plan = planFor([['Ann', 'ann@x.com', ''], ['Cy', 'cy@x.com', '']])
    const writer: RecordWriter = { create: (_id, data) => (data.name === 'Cy' ? { errors: { name: 'Store says no' } } : { record: { id: 'x' } }), update: () => null }
    const out = await commitPlan(m, plan, { source: 'f.csv', writer })
    expect(out.created).toBe(1)
    expect(out.failed).toEqual([{ n: 3, error: 'Store says no' }])
    expect(problemRows(plan, out)).toEqual([{ n: 3, reason: 'Store says no' }])
  })
  it('refuses the whole import when the role cannot write, or the module is in another workspace', async () => {
    const plan = planFor([['Ann', 'ann@x.com', '']])
    expect(await commitPlan(m, plan, { source: 'f', allowed: { create: false, edit: true } })).toMatchObject({ created: 0, blocked: expect.stringMatching(/cannot create/) })
    const merge = planFor([['Ann', 'ann@x.com', '']], 'merge')
    useRecordStore.getState().create(m.id, { name: 'Ann', email: 'ann@x.com' }, { validate: true })
    const upd = buildPlan({ module: m, source: { headers, rows: [['Ann', 'ann@x.com', 'Co']] }, mapping, existing: useRecordStore.getState().records, ctx, policy: 'merge' })
    expect(merge.counts.create).toBe(1)
    expect(await commitPlan(m, upd, { source: 'f', allowed: { create: true, edit: false } })).toMatchObject({ updated: 0, blocked: expect.stringMatching(/cannot edit/) })
    expect(await commitPlan(m, plan, { source: 'f', workspaceId: 'ws_other' })).toMatchObject({ created: 0, blocked: expect.stringMatching(/workspace/) })
    expect(await commitPlan(m, plan, { source: 'f', allowed: { create: true, edit: true, fieldEditable: (id) => id !== 'email' } })).toMatchObject({ blocked: expect.stringMatching(/“Email”/) })
    expect(useRecordStore.getState().records).toHaveLength(1)
  })
  it('stops between batches when cancelled', async () => {
    const plan = planFor(Array.from({ length: 5 }, (_, i) => [`P${i}`, `p${i}@x.com`, '']))
    let calls = 0
    const out = await commitPlan(m, plan, { source: 'f', batchSize: 2, isCancelled: () => calls++ >= 1 })
    expect(out.cancelled).toBe(true)
    expect(out.created).toBe(2)
    expect(useRecordStore.getState().records).toHaveLength(2)
  })
})
