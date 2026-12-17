import { describe, expect, it } from 'vitest'
import { parsePresentation, presentationFromData } from '#/genius/present/contract'

describe('presentation contract', () => {
  it('accepts each valid type and rejects unknown shapes to a markdown answer', () => {
    expect(parsePresentation({ type: 'conversation', markdown: 'Haan, bolo.' }).type).toBe('conversation')
    expect(parsePresentation({ type: 'summary', title: 'T', overview: 'o' }).type).toBe('summary')
    expect(parsePresentation({ type: 'html', html: '<script>alert(1)</script>' }, 'fallback')).toEqual({ type: 'answer', markdown: 'fallback' })
    expect(parsePresentation({ type: 'conversation', markdown: 'x', extra: '<b>' }, 'fb')).toEqual({ type: 'answer', markdown: 'fb' })
    expect(parsePresentation(null, 'fb').type).toBe('answer')
  })
  it('refuses unsafe source URLs and drops one-point charts', () => {
    expect(parsePresentation({ type: 'conversation', markdown: 'x', sources: [{ label: 'a', url: 'javascript:alert(1)' }] }, 'fb').type).toBe('answer')
    const r = parsePresentation({ type: 'report', title: 'R', generatedAt: '2026-01-01', summary: 's', charts: [{ id: 'c', kind: 'bar', title: 't', data: [{ label: 'a', value: 1 }] }] }, 'fb')
    expect(r.type).toBe('answer') // a chart needs at least two points: the whole payload is invalid
  })
  it('never shows a success state without verification', () => {
    const a = { id: 'a', type: 'module.create', dependsOn: [], status: 'done' as const }
    expect((parsePresentation({ type: 'execution_result', lifecycle: 'applied', summary: 's', verified: false, published: false, actions: [a] }) as any).lifecycle).toBe('applying')
    expect((parsePresentation({ type: 'execution_result', lifecycle: 'applied', summary: 's', verified: true, published: true, actions: [a] }) as any).published).toBe(false)
  })
  it('data builder: metrics and charts come only from real tool output', () => {
    const steps = [
      { tool: 'aggregate_records', args: { module: 'Fees', metric: 'sum', field: 'Amount' }, result: [{ group: null, value: 1250, count: 5 }], status: 'succeeded' },
      { tool: 'aggregate_records', args: { module: 'Fees', metric: 'count', groupBy: 'Status' }, result: [{ group: 'Paid', value: 0, count: 3 }, { group: 'Overdue', value: 0, count: 2 }], status: 'succeeded' },
    ]
    const r = presentationFromData({ request: 'Analyze my Fees data', answer: 'Fees overview', steps, wantReport: true }) as any
    expect(r.type).toBe('report')
    expect(r.kpis[0]).toMatchObject({ label: 'sum of Amount in Fees', value: '1,250' })
    expect(r.charts).toHaveLength(1)
    expect(r.charts[0].data).toEqual([{ label: 'Paid', value: 3 }, { label: 'Overdue', value: 2 }])
    expect(r.sources[0].label).toBe('Fees')
  })
  it('no numeric data: no presentation, no invented figures, no chart from a single group', () => {
    expect(presentationFromData({ request: 'x', answer: 'a', steps: [], wantReport: true })).toBeNull()
    const one = [{ tool: 'aggregate_records', args: { module: 'Fees', metric: 'count', groupBy: 'Status' }, result: [{ group: 'Paid', value: 0, count: 3 }], status: 'succeeded' }]
    expect(presentationFromData({ request: 'x', answer: 'a', steps: one, wantReport: true })).toBeNull()
  })
  it('failed reads are reported as limitations, not hidden', () => {
    const steps = [{ tool: 'summarize_module', args: { module: 'Students' }, result: { module: 'Students', records: 12, totals: {} }, status: 'succeeded' }, { tool: 'aggregate_records', args: { module: 'Fees' }, status: 'failed', summary: 'module not found' }]
    const r = presentationFromData({ request: 'report on students and fees', answer: 'a', steps, wantReport: true }) as any
    expect(r.limitations.join(' ')).toContain('module not found')
    expect(r.kpis[0].value).toBe('12')
  })
})
