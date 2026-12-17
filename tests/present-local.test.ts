import { describe, expect, it } from 'vitest'
import { buildLocalPresentation, wantedPresentation } from '#/genius/present/localData'
import type { CrmRecord, Module } from '#/types'

const mod = (id: string, name: string, fields: Partial<Module['fields'][number]>[]): Module => ({ id, workspaceId: 'w', name, icon: 'x', color: 'x', fields: fields.map((f, i) => ({ width: 'full', order: i, name: f.id!, label: f.id!, type: 'shortText', ...f })) as Module['fields'], visible: true, archived: false, order: 0, createdAt: 'x', updatedAt: 'x' })
const rec = (moduleId: string, id: string, data: Record<string, unknown>, extra: Partial<CrmRecord> = {}): CrmRecord => ({ id, workspaceId: 'w', moduleId, data, createdAt: '2026-12-03T00:00:00Z', updatedAt: '2026-12-03T00:00:00Z', ...extra })
const fees = mod('fees', 'Fees', [{ id: 'amount', label: 'Amount', type: 'currency' }, { id: 'status', label: 'Fee Status', type: 'dropdown', options: [{ id: 'paid', label: 'Paid' }, { id: 'overdue', label: 'Overdue' }] }])
const students = mod('students', 'Students', [{ id: 'name', label: 'Name' }])
const records = [rec('fees', 'f1', { amount: 100, status: 'paid' }), rec('fees', 'f2', { amount: 50, status: 'paid' }), rec('fees', 'f3', { amount: 30, status: 'overdue' }), rec('fees', 'gone', { amount: 999, status: 'paid' }, { deletedAt: 'x' }), rec('students', 's1', { name: 'A' }), rec('students', 's2', { name: 'B' })]
const now = new Date('2026-12-12T10:00:00Z')

describe('which presentation a request asks for', () => {
  it.each([['Summarize my students and fees', 'summary'], ['Give me a detailed fees report', 'report'], ['Analyze my Students and Fees data', 'report'], ['students ka khulasa do', 'summary'], ['fees ki report banao', 'report'], ['Show me overdue fees', null], ['hey', null]])('"%s" -> %s', (q, w) => expect(wantedPresentation(q)).toBe(w))
})

describe('real-data summary and report', () => {
  it('counts and sums only live records; deleted ones are ignored', () => {
    const p = buildLocalPresentation({ request: 'Summarize fees', wanted: 'summary', answerText: 'ok', modules: [fees, students], records, now }) as any
    expect(p.type).toBe('summary')
    expect(p.metrics.find((m: any) => m.label === 'Fees').value).toBe('3')
    expect(p.metrics.find((m: any) => m.label === 'Fees: total Amount').value).toBe('180')
    expect(p.breakdown.rows.map((r: any) => [r.label, r.value])).toEqual([['Paid', '2'], ['Overdue', '1']])
    expect(p.findings[0]).toContain('Paid is the largest fee status group: 2 of 3 records (67%)')
    expect(p.takeaways).toEqual([])
  })
  it('a report has charts and tables from the same real groups, definitions, and no invented comparisons or advice', () => {
    const p = buildLocalPresentation({ request: 'Detailed report on Students and Fees', wanted: 'report', answerText: 'Overview', workspaceName: 'Academy', modules: [fees, students], records, now }) as any
    expect(p.type).toBe('report'); expect(p.workspace).toBe('Academy'); expect(p.period).toBe('All records')
    expect(p.charts).toHaveLength(1); expect(p.charts[0].data).toEqual([{ label: 'Paid', value: 2 }, { label: 'Overdue', value: 1 }])
    expect(p.tables[0].rows).toEqual([['Paid', '2', '67%'], ['Overdue', '1', '33%']])
    expect(p.kpis.every((k: any) => !k.change)).toBe(true)
    expect(p.recommendations).toEqual([])
    expect(p.limitations.join(' ')).toContain('Comparisons with earlier periods are not shown')
    expect(p.definitions.length).toBeGreaterThan(0)
  })
  it('"this month" filters by creation date and says so', () => {
    const old = [rec('fees', 'o1', { amount: 10, status: 'paid' }, { createdAt: '2026-10-01T00:00:00Z' }), ...records]
    const p = buildLocalPresentation({ request: 'Summarize fees this month', wanted: 'summary', answerText: 'ok', modules: [fees], records: old, now }) as any
    expect(p.period).toBe('This month'); expect(p.metrics.find((m: any) => m.label === 'Fees').value).toBe('3')
  })
  it('empty data: zero is shown as no records, no totals, no chart, no invented figures', () => {
    const p = buildLocalPresentation({ request: 'Summarize students', wanted: 'summary', answerText: '', modules: [students], records: [], now }) as any
    expect(p.metrics).toEqual([{ label: 'Students', value: '0', note: 'No records' }]); expect(p.observations[0]).toContain('no records'); expect(p.breakdown).toBeUndefined()
    const r = buildLocalPresentation({ request: 'report on students', wanted: 'report', answerText: '', modules: [students], records: [], now }) as any
    expect(r.charts).toEqual([]); expect(r.limitations.join(' ')).toContain('no chart is shown')
  })
  it('no modules at all: no presentation (the plain answer stays)', () => { expect(buildLocalPresentation({ request: 'Summarize', wanted: 'summary', answerText: 'x', modules: [], records: [], now })).toBeNull() })
  it('output always satisfies the typed contract', async () => {
    const { parsePresentation } = await import('#/genius/present/contract')
    for (const wanted of ['summary', 'report'] as const) {
      const p = buildLocalPresentation({ request: 'x fees', wanted, answerText: 'a', modules: [fees, students], records, now })!
      expect(parsePresentation(p, 'fallback').type).toBe(wanted)
    }
  })
})
