import { describe, expect, it } from 'vitest'
import type { CrmRecord } from '#/types'
import type { AnalyticsInput } from '#/analytics/metrics'
import { formatDelta, formatValue } from '#/analytics/metrics'
import { ADVANCED_WIDGETS, computeAdvanced, newAdvancedWidget } from '#/analytics/registry'
import { field, mod, rec } from './engine-fixtures'

const NOW = new Date('2026-06-15T12:00:00')
const deals = mod('mod_deals', 'Deals', [
  field('name', 'shortText'),
  field('stage', 'dropdown', { label: 'Stage', options: [{ id: 'pros', label: 'Prospecting' }, { id: 'won', label: 'Won' }, { id: 'lost', label: 'Lost' }] }),
  field('amount', 'currency', { label: 'Amount', currency: 'USD' }),
  field('close', 'date', { label: 'Expected Close' }),
  field('owner', 'user', { label: 'Owner' }),
])
const contacts = mod('mod_contacts', 'Contacts', [field('name', 'shortText')])
const at = (iso: string) => ({ createdAt: iso, updatedAt: iso })
const records: CrmRecord[] = [
  rec('mod_deals', 'd1', { stage: 'won', amount: 1000, close: '2026-06-10', owner: 'u1' }, at('2026-05-01T00:00:00Z')),
  rec('mod_deals', 'd2', { stage: 'won', amount: 3000, close: '2026-06-01' }, at('2026-05-10T00:00:00Z')),
  rec('mod_deals', 'd3', { stage: 'lost', amount: 500, close: '2026-06-05' }, at('2026-05-20T00:00:00Z')),
  rec('mod_deals', 'd4', { stage: 'pros', amount: 2000 }, at('2026-06-01T00:00:00Z')),
  rec('mod_deals', 'd5', { stage: 'won', amount: 9999, close: '2026-06-02' }, { ...at('2026-05-01T00:00:00Z'), deletedAt: '2026-06-03T00:00:00Z' }),
  rec('mod_contacts', 'c1', {}, at('2026-06-14T00:00:00Z')),
]
const input = (over: Partial<AnalyticsInput> = {}): AnalyticsInput => ({ modules: [deals, contacts], records, activities: [], runs: [], workflows: [], now: NOW, userId: 'u1', ...over })

describe('advanced analytics metrics', () => {
  it('sums won deals in the period by close date and ignores trashed records', () => {
    const d = computeAdvanced(input(), { key: 'kpi_revenue', range: '30d' })
    expect(d).toMatchObject({ kind: 'accent', value: 4000 })
  })

  it('computes the win rate from closed deals', () => {
    const d = computeAdvanced(input(), { key: 'sales_win_rate', range: '90d' })
    expect(d.kind).toBe('stat')
    if (d.kind === 'stat') expect(d.value).toBeCloseTo((2 / 3) * 100)
  })

  it('totals open pipeline from deals not won or lost', () => {
    expect(computeAdvanced(input(), { key: 'kpi_pipeline' })).toMatchObject({ kind: 'ticks', value: 2000 })
  })

  it('narrows to the viewer’s records with scope "mine"', () => {
    expect(computeAdvanced(input(), { key: 'kpi_revenue', range: '30d', scope: 'mine' })).toMatchObject({ kind: 'accent', value: 1000 })
  })

  it('names the module it needs instead of inventing numbers', () => {
    expect(computeAdvanced(input({ modules: [contacts] }), { key: 'kpi_revenue' }).kind).toBe('missing')
    const t = computeAdvanced(input(), { key: 'support_tickets' })
    expect(t.kind).toBe('missing')
    if (t.kind === 'missing') expect(t.message).toMatch(/ticket/i)
    expect(computeAdvanced(input(), { key: 'fin_invoices' }).kind).toBe('missing')
  })

  it('asks for goals before showing goal progress', () => {
    expect(computeAdvanced(input(), { key: 'kpi_goals' }).kind).toBe('empty')
    expect(computeAdvanced(input(), { key: 'kpi_goals', range: '30d', goalDeals: 4 })).toMatchObject({ kind: 'goals', goals: [{ name: 'Deals won', current: 2, target: 4 }] })
  })

  it('runs every catalog widget against real-shaped data without throwing', () => {
    for (const def of ADVANCED_WIDGETS) {
      const d = computeAdvanced(input(), { key: def.key, range: def.defaultRange })
      expect(d.kind, def.key).toBeTruthy()
      expect(def.definition.length, def.key).toBeGreaterThan(20)
    }
    expect(computeAdvanced(input(), { key: 'nope' }).kind).toBe('missing')
  })

  it('creates dashboard widgets at the catalog size', () => {
    const def = ADVANCED_WIDGETS.find((w) => w.key === 'pipeline_stream')!
    expect(newAdvancedWidget(def, 'w1')).toMatchObject({ id: 'w1', type: 'advanced', layout: { w: 3, h: 2 }, advanced: { key: 'pipeline_stream', range: '12m' } })
  })

  it('formats values and changes', () => {
    expect(formatValue(1234, { kind: 'money', currency: 'USD' })).toMatch(/1,234/)
    expect(formatDelta(12.345)).toBe('↑ 12.3%')
    expect(formatDelta(-4, 'pp')).toBe('↓ 4.0 pp')
    expect(formatDelta(null)).toBeNull()
  })
})
