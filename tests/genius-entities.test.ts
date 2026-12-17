import { beforeEach, describe, expect, it } from 'vitest'
import { aggregateRecords, canonicalPreview, comparePreview, recordFingerprint, resolveField, resolveModule, resolveRecord, searchRecords, sortedRecords, type Workspace } from '#/genius/intelligence/entities'
import { useRecordStore } from '#/stores/recordStore'
import { useModuleStore } from '#/stores/moduleStore'
import type { Transport } from '#/genius/ai/wire'
import { operateWithModel, runPlan } from '#/genius/service/operate'
import { field, mod, putModules, rec } from './engine-fixtures'
import { resetWorld, WS } from './helpers'

const STATUS = [{ id: 'new', label: 'New' }, { id: 'contacted', label: 'Contacted' }, { id: 'qualified', label: 'Qualified' }]
const leads = () => mod('mod_leads', 'Leads', [field('name', 'shortText'), field('email', 'email'), field('company', 'shortText'), field('company_size', 'number'), field('status', 'dropdown', { options: STATUS })], { titleFieldId: 'name' })
const world = (): Workspace => ({
  modules: [leads()],
  records: [
    rec('mod_leads', 'rec_sara', { name: 'Sara QA', email: 'sara.qa@example.com', company: 'Acme', status: 'contacted' }, { createdAt: '2026-02-01T00:00:00Z' }),
    rec('mod_leads', 'rec_ali', { name: 'Ali Raza', email: 'ali@example.com', company: 'Beta', status: 'new' }, { createdAt: '2026-02-02T00:00:00Z' }),
    rec('mod_leads', 'rec_ali2', { name: 'Ali Khan', email: 'ali.khan@example.com', company: 'Gamma', status: 'new' }, { createdAt: '2026-02-03T00:00:00Z' }),
    rec('mod_leads', 'rec_gone', { name: 'Sara Deleted', status: 'new' }, { deletedAt: '2026-02-04T00:00:00Z' }),
  ],
})

describe('regression A: the same record is found by every path', () => {
  const ws = world()
  it.each([
    ['rec_sara', 'id'],
    ['Sara QA', 'exact'],
    ['sara qa', 'exact'],
    ['sara.qa@example.com', 'email'],
    ['Sara', 'partial'],
  ])('"%s" resolves to Sara QA', (ref, via) => {
    const r = resolveRecord(ref, ws, { module: 'Leads' })
    expect(r.kind).toBe('resolved')
    if (r.kind === 'resolved') {
      expect(r.record.id).toBe('rec_sara')
      expect(r.via).toBe(via)
    }
  })
  it('the module resolves by singular, plural, case and id', () => {
    for (const ref of ['lead', 'Leads', 'LEADS', 'mod_leads']) expect(resolveModule(ref, ws.modules)).toMatchObject({ kind: 'resolved', value: { id: 'mod_leads' } })
    expect(resolveRecord('Sara', ws, { module: 'lead' })).toMatchObject({ kind: 'resolved' })
  })
  it('list, search, sort and aggregate agree with lookup (deleted records excluded everywhere)', () => {
    const m = ws.modules[0]
    expect(searchRecords(ws, 'sara').map((v) => v.id)).toEqual(['rec_sara'])
    expect(sortedRecords(ws, m).map((v) => v.id)).toContain('rec_sara')
    expect(sortedRecords(ws, m).map((v) => v.id)).not.toContain('rec_gone')
    expect(aggregateRecords(ws, m)).toEqual({ total: 3 })
    expect(aggregateRecords(ws, m, 'status').groups).toEqual({ Contacted: 1, New: 2 })
    expect(resolveRecord('Sara Deleted', ws).kind).not.toBe('resolved')
  })
  it('duplicate names are ambiguous, never guessed; unknown names are not found', () => {
    const r = resolveRecord('Ali', ws)
    expect(r.kind).toBe('ambiguous')
    if (r.kind === 'ambiguous') expect(r.candidates.map((c) => c.id).sort()).toEqual(['rec_ali', 'rec_ali2'])
    expect(resolveRecord('Zainab', ws).kind).toBe('not_found')
  })
  it('a remembered mention resolves "that one"', () => {
    const r = resolveRecord('that one', ws, { register: [{ mention: 'Ali Khan', recordId: 'rec_ali2', moduleId: 'mod_leads', at: '2026-02-05T00:00:00Z' }] })
    expect(r).toMatchObject({ kind: 'resolved', via: 'register', record: { id: 'rec_ali2' } })
  })
  it('fields are not silently fuzzy-mapped ("Company" is not "Company Size")', () => {
    const m = ws.modules[0]
    expect(resolveField(m, 'company')).toMatchObject({ kind: 'resolved', value: { id: 'company' } })
    expect(resolveField(m, 'size').kind).toBe('not_found')
  })
})

describe('regression C: previews come from the canonical record', () => {
  it('the preview shows option labels from the live record and flags any field that changed since', () => {
    const ws = world()
    const p = canonicalPreview(ws, 'rec_sara')!
    expect(p.fields.find((f) => f.fieldId === 'status')?.display).toBe('Contacted')
    expect(comparePreview(p, ws)).toEqual([])
    const later: Workspace = { ...ws, records: ws.records.map((r) => (r.id === 'rec_sara' ? { ...r, data: { ...r.data, status: 'qualified' }, updatedAt: '2026-03-01T00:00:00Z' } : r)) }
    expect(comparePreview(p, later)).toEqual([{ fieldId: 'status', label: 'status', shown: 'Contacted', actual: 'Qualified' }])
    expect(recordFingerprint(later.records[0])).not.toBe(p.fingerprint)
  })
  it('a deleted record is reported, not previewed', () => {
    const ws = world()
    const p = canonicalPreview(ws, 'rec_ali')!
    const later: Workspace = { ...ws, records: ws.records.map((r) => (r.id === 'rec_ali' ? { ...r, deletedAt: '2026-03-01T00:00:00Z' } : r)) }
    expect(comparePreview(p, later)[0]).toMatchObject({ actual: '(deleted)' })
    expect(canonicalPreview(later, 'rec_ali')).toBeNull()
  })
})

describe('regression C in the Studio operate plan: the preview is live and a record changed after it is left alone', () => {
  const answering = (operate: unknown): Transport => async () => ({ ok: true, envelope: { status: 'ok', summary: 'Plan', assumptions: [], operate }, provider: 'gemini', calls: 1, usage: { inputTokens: 1, outputTokens: 1, cachedTokens: 0 }, latencyMs: 1 }) as never
  const base = { module: '', records: [], recordIds: [], set: [], to: '', subject: '', body: '' }
  beforeEach(() => {
    resetWorld()
    putModules(leads())
    useRecordStore.getState().setAll([rec('mod_leads', 'rec_sara', { name: 'Sara QA', status: 'contacted' })])
  })
  const planFor = async () => {
    const mods = useModuleStore.getState().modules
    const o = await operateWithModel({ workspaceId: WS, correlationId: 'corr_abcd', modules: mods, target: mods[0], request: 'mark Sara qualified /Leads', instruction: 'mark Sara qualified', transport: answering({ operations: [{ ...base, type: 'update', module: 'Leads', recordIds: ['r1'], set: [{ field: 'Status', value: 'Qualified' }] }], ignored: [] }) })
    if (o.kind !== 'plan') throw new Error(`expected a plan, got ${o.kind}`)
    return o.plan
  }
  it('"before" is the canonical value (Contacted, not a stale New) and the target carries the record version', async () => {
    const p = await planFor()
    const step = p.steps[0]
    if (step.kind !== 'update') throw new Error('expected an update')
    expect(step.targets[0].changes[0]).toMatchObject({ before: 'Contacted', after: 'Qualified' })
    expect(step.targets[0].version).toBe(useRecordStore.getState().records[0].updatedAt)
  })
  it('a record edited after the preview is not overwritten, and the outcome says so', async () => {
    const p = await planFor()
    await new Promise((r) => setTimeout(r, 5))
    useRecordStore.getState().update('rec_sara', { status: 'new' }, {})
    const r = await runPlan(p, { approvedPlanHash: p.planHash }, { sendEmail: async () => ({}) })
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.status).not.toBe('SUCCESS')
      expect(r.results[0].detail).toMatch(/changed after the preview/)
    }
    expect(useRecordStore.getState().records[0].data.status).toBe('new')
  })
  it('an unchanged record is updated and read back', async () => {
    const p = await planFor()
    const r = await runPlan(p, { approvedPlanHash: p.planHash }, { sendEmail: async () => ({}) })
    expect(r).toMatchObject({ ok: true, status: 'SUCCESS' })
    expect(useRecordStore.getState().records[0].data.status).toBe('qualified')
  })
})
