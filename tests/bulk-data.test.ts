import { beforeEach, describe, expect, it } from 'vitest'
import { useRecordStore } from '#/stores/recordStore'
import { useModuleStore } from '#/stores/moduleStore'
import { confirmBulkDraft, decideField, draftBulk, findMention, undecided, type BulkDraft } from '#/genius/service/bulkDraft'
import { cancelBulk, confirmBulk, decideBulkField, sendToStudio, useStudioStore } from '#/stores/studioStore'
import { field, mod, putModules } from './engine-fixtures'
import { resetWorld, WS } from './helpers'

const employees = () => mod('mod_emp', 'Employees', [
  field('full_name', 'shortText', { required: true }), field('email', 'email'), field('phone', 'phone'),
  field('department', 'dropdown', { options: [{ id: 'eng', label: 'Engineering' }, { id: 'design', label: 'Design' }] }),
  field('salary', 'currency', { currency: 'USD' }), field('joined', 'date'),
], { titleFieldId: 'full_name' })
const salesLeads = () => mod('mod_leads', 'Sales Leads', [field('lead_name', 'shortText')], { titleFieldId: 'lead_name' })
const E = () => useModuleStore.getState().modules.find((m) => m.id === 'mod_emp')!
const draft = (data: string): BulkDraft => {
  const b = draftBulk(WS, E(), `/Employees ${data}`, data)
  if ('empty' in b) throw new Error('empty')
  return b
}
const count = () => useRecordStore.getState().records.filter((r) => r.moduleId === 'mod_emp').length

beforeEach(() => {
  resetWorld()
  putModules(employees(), salesLeads())
  useRecordStore.getState().setAll([])
  useStudioStore.getState().reset(WS)
})

describe('/Module mention', () => {
  const mods = () => useModuleStore.getState().modules
  it('finds the module by name ignoring case, spaces and underscores, and keeps the rest as data', () => {
    expect(findMention('/Employees add Abdullah', mods())).toMatchObject({ module: { id: 'mod_emp' }, rest: 'add Abdullah' })
    expect(findMention('please put this in /sales_leads: Ali', mods())).toMatchObject({ module: { id: 'mod_leads' } })
    expect(findMention('/module.employees Ahmed', mods())).toMatchObject({ module: { id: 'mod_emp' } })
  })
  it('reports an unknown module with the real names', () => {
    expect(findMention('/Suppliers Acme', mods())).toMatchObject({ unknown: 'Suppliers', names: ['Employees', 'Sales Leads'] })
  })
  it('no slash, no mention', () => expect(findMention('add Abdullah', mods())).toBeNull())
})

describe('loose data is placed in the right fields', () => {
  it('one record per line, values placed by type, label and the module’s own options', () => {
    const b = draft('Abdullah, abdullah@example.com, +92 300 1234567, Engineering\nSara Khan, sara@example.com, Design, 2024-03-01')
    expect(b.rows).toHaveLength(2)
    expect(b.rows[0]).toMatchObject({ full_name: 'Abdullah', email: 'abdullah@example.com', department: 'eng' })
    expect(String(b.rows[0].phone)).toContain('300')
    expect(b.rows[1]).toMatchObject({ full_name: 'Sara Khan', department: 'design', joined: '2024-03-01' })
    expect(b.newFields).toEqual([])
  })
  it('"label: value" pairs go to the field with that label', () => {
    const b = draft('Full name: Bilal Ahmed, Email: bilal@example.com, Salary: 4500, Department: Design')
    expect(b.rows[0]).toMatchObject({ full_name: 'Bilal Ahmed', email: 'bilal@example.com', salary: 4500, department: 'design' })
  })
  it('a header row maps the columns', () => {
    const b = draft('Name,Email,Department\nAda,ada@example.com,Engineering\nBen,ben@example.com,Design')
    expect(b.rows.map((r) => r.department)).toEqual(['eng', 'design'])
  })
  it('handles many records at once', () => {
    const lines = Array.from({ length: 120 }, (_, i) => `Person ${i + 1}, p${i + 1}@example.com`).join('\n')
    expect(draft(lines).rows).toHaveLength(120)
  })
})

describe('a value with no field is asked about, never created silently', () => {
  it('lists the new field with its inferred type and blocks Confirm until decided', () => {
    const b = draft('Abdullah, Blood group: O+, Shirt size: 42')
    expect(b.newFields.map((f) => [f.label, f.decision])).toEqual([['Blood Group', 'ask'], ['Shirt Size', 'ask']])
    expect(undecided(b)).toHaveLength(2)
    const r = confirmBulkDraft(b, { approvedPlanHash: b.planHash })
    expect(r.ok).toBe(false)
    expect(count()).toBe(0)
    expect(E().fields.some((f) => f.label === 'Blood Group')).toBe(false)
  })
  it('a decision changes the plan hash, so an earlier approval no longer applies', () => {
    const b = draft('Abdullah, Blood group: O+')
    const created = decideField(b, b.newFields[0].key, 'create')
    expect(created.planHash).not.toBe(b.planHash)
    expect(confirmBulkDraft(created, { approvedPlanHash: b.planHash }).ok).toBe(false)
  })
  it('skip: the record is added without that value and no field is created', () => {
    const b = decideField(draft('Abdullah, Blood group: O+'), 'bloodgroup', 'skip')
    const r = confirmBulkDraft(b, { approvedPlanHash: b.planHash })
    expect(r.ok).toBe(true)
    expect(count()).toBe(1)
    expect(E().fields.some((f) => f.label === 'Blood Group')).toBe(false)
  })
  it('create: the field is created through the validated patch path, the value is saved in it and everything is read back', () => {
    const b = decideField(draft('Abdullah, Shirt size: 42\nSara, Shirt size: 38'), 'shirtsize', 'create')
    const r = confirmBulkDraft(b, { approvedPlanHash: b.planHash })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.verification).toMatchObject({ status: 'SUCCESS', rows: 2, saved: 2, fieldsCreated: ['Shirt Size'] })
    const f = E().fields.find((x) => x.label === 'Shirt Size')
    expect(f?.type).toBe('number')
    const stored = useRecordStore.getState().records.filter((x) => x.moduleId === 'mod_emp')
    expect(stored.map((x) => x.data[f!.id])).toEqual([42, 38])
  })
  it('wrong, missing and stale hashes write nothing', () => {
    const b = draft('Abdullah, abdullah@example.com')
    for (const bad of [undefined, '', 'abc', 'f'.repeat(64)]) expect(confirmBulkDraft(b, { approvedPlanHash: bad as never }).ok).toBe(false)
    expect(confirmBulkDraft({ ...b, rows: [{ full_name: 'Other' }] }, { approvedPlanHash: b.planHash }).ok).toBe(false)
    expect(count()).toBe(0)
  })
})

describe('through the Studio chat', () => {
  it('/Employees data → draft → decide → Confirm saves; nothing is written before', async () => {
    await sendToStudio(WS, '/Employees Abdullah, abdullah@example.com, Blood group: O+')
    const s = useStudioStore.getState().sessions[WS]
    expect(s.bulkDraft?.rows).toHaveLength(1)
    expect(s.running).toBe(false)
    expect(count()).toBe(0)
    expect(confirmBulk(WS)).toBe(false) // still has to decide on the new field
    decideBulkField(WS, 'bloodgroup', 'create')
    expect(confirmBulk(WS)).toBe(true)
    expect(count()).toBe(1)
    expect(E().fields.some((f) => f.label === 'Blood Group')).toBe(true)
  })
  it('an unknown module lists the real ones; cancel saves nothing', async () => {
    await sendToStudio(WS, '/Suppliers Acme')
    expect(useStudioStore.getState().sessions[WS].chat.at(-1)).toMatchObject({ kind: 'assistant', text: expect.stringContaining('Employees') })
    await sendToStudio(WS, '/Employees Zara')
    cancelBulk(WS)
    expect(useStudioStore.getState().sessions[WS].bulkDraft).toBeNull()
    expect(count()).toBe(0)
  })
})

describe('a pasted numbered list with | separators and instruction lines (the real failure)', () => {
  const only = () => mod('mod_emp', 'Employees', [field('full_name', 'shortText', { required: true })], { titleFieldId: 'full_name' })
  const PASTE = `Add these
1.
Ali Raza | Email: ali.raza@testcompany.com | Department: Engineering | Joining Date: 2025-01-15
2.
Sara Khan | Email: sara.khan@testcompany.com | Department: Marketing | Joining Date: 2025-02-20
3. Usman Tariq | Email: usman.tariq@testcompany.com | Department: Sales | Joining Date: 2025-03-10
Confirm once all 3 employees have been added and summarize how many employees are now in each department.`
  it('one record per person: the name in Full name, never the list number or the instructions', () => {
    putModules(only())
    const b = draftBulk(WS, E(), PASTE, PASTE)
    if ('empty' in b) throw new Error('empty')
    expect(b.rows.map((r) => r.full_name)).toEqual(['Ali Raza', 'Sara Khan', 'Usman Tariq'])
    expect(b.notes.join(' ')).toMatch(/instruction/)
  })
  it('email, department and date are separate values, each asked about as its own new field with the right type', () => {
    putModules(only())
    const b = draftBulk(WS, E(), PASTE, PASTE)
    if ('empty' in b) throw new Error('empty')
    expect(b.newFields.map((f) => [f.label, f.type])).toEqual([['Email', 'email'], ['Department', 'shortText'], ['Joining Date', 'date']])
    expect(b.pending[0]).toEqual({ email: 'ali.raza@testcompany.com', department: 'Engineering', joiningdate: '2025-01-15' })
  })
  it('after the person agrees, each value lands in its own field', () => {
    putModules(only())
    let b = draftBulk(WS, E(), PASTE, PASTE)
    if ('empty' in b) throw new Error('empty')
    for (const f of b.newFields) b = decideField(b, f.key, 'create')
    const r = confirmBulkDraft(b, { approvedPlanHash: b.planHash })
    expect(r.ok).toBe(true)
    const m = E()
    const id = (label: string) => m.fields.find((f) => f.label === label)!.id
    const recs = useRecordStore.getState().records.filter((x) => x.moduleId === 'mod_emp')
    expect(recs.map((x) => x.data['full_name'] ?? x.data.full_name)).toEqual(['Ali Raza', 'Sara Khan', 'Usman Tariq'])
    expect(recs.map((x) => x.data[id('Email')])).toEqual(['ali.raza@testcompany.com', 'sara.khan@testcompany.com', 'usman.tariq@testcompany.com'])
    expect(recs.map((x) => x.data[id('Department')])).toEqual(['Engineering', 'Marketing', 'Sales'])
    expect(recs.map((x) => x.data[id('Joining Date')])).toEqual(['2025-01-15', '2025-02-20', '2025-03-10'])
  })
})

describe('"summarize how many in each department" after the data is added', () => {
  it('counts from the saved records and says it in the chat', async () => {
    putModules(mod('mod_emp', 'Employees', [field('full_name', 'shortText', { required: true })], { titleFieldId: 'full_name' }))
    await sendToStudio(WS, '/Employees\n1. Ali | Department: Sales\n2. Sara | Department: Sales\n3. Bilal | Department: Design\nConfirm and summarize how many employees are in each department.')
    decideBulkField(WS, 'department', 'create')
    expect(confirmBulk(WS)).toBe(true)
    await new Promise((r) => setTimeout(r, 20))
    const last = useStudioStore.getState().sessions[WS].chat.at(-1)
    expect(last).toMatchObject({ kind: 'assistant', text: 'Employees by Department: Sales 2, Design 1.' })
  })
})

describe('"Name:" means the title field, and the real paste with Name: labels saves every record', () => {
  const only = () => mod('mod_emp', 'Employees', [field('full_name', 'shortText', { required: true })], { titleFieldId: 'full_name' })
  const DATA = `Add data in
1.
Name: Ali Raza | Email: ali.raza@testcompany.com | Department: Engineering | Joining Date: 2025-01-15
2.
Name: Sara Khan | Email: sara.khan@testcompany.com | Department: Marketing | Joining Date: 2025-02-20
Confirm once all 2 employees have been added and summarize how many employees are now in each department.`
  it('Name goes to Full Name, there is no extra "Name" field, and nothing is reported missing', () => {
    putModules(only())
    const b = draftBulk(WS, E(), DATA, DATA)
    if ('empty' in b) throw new Error('empty')
    expect(b.rows.map((r) => r.full_name)).toEqual(['Ali Raza', 'Sara Khan'])
    expect(b.newFields.map((f) => f.label)).toEqual(['Email', 'Department', 'Joining Date'])
    expect(b.problems).toEqual([])
  })
  it('saves all rows once the new fields are approved', () => {
    putModules(only())
    let b = draftBulk(WS, E(), DATA, DATA)
    if ('empty' in b) throw new Error('empty')
    for (const f of b.newFields) b = decideField(b, f.key, 'create')
    const r = confirmBulkDraft(b, { approvedPlanHash: b.planHash })
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.verification).toMatchObject({ status: 'SUCCESS', saved: 2 })
  })
  it('"Name" still maps when the title field has another name, and "date" is not guessed between two date fields', () => {
    putModules(mod('mod_emp', 'Employees', [field('staff_member', 'shortText', { required: true }), field('start_date', 'date'), field('end_date', 'date')], { titleFieldId: 'staff_member' }))
    const b = draftBulk(WS, E(), 'x', 'Name: Ali | Date: 2025-01-01')
    if ('empty' in b) throw new Error('empty')
    expect(b.rows[0]).toMatchObject({ staff_member: 'Ali' })
    expect(b.newFields.map((f) => f.label)).toEqual(['Date'])
  })
})
