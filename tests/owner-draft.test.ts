import { describe, expect, it } from 'vitest'
import { reorder } from '#/lib/pricingConfig'
import { cellKey, countBySection, discardSection, diffDraft, draftFromConfig, planBody, planProblems, previewSnapshot, rebaseDraft, type OwnerDraft } from '#/pages/owner/draft'
import type { OwnerConfig, PlanRow } from '#/pages/owner/shared'

const GIB = 1024 ** 3
const plan = (id: string, over: Partial<PlanRow> = {}): PlanRow => ({ id, slug: id, display_name: id.toUpperCase(), description: '', is_active: true, is_free: false, is_enterprise: false, show_on_pricing: true, subscribable: true, monthly_price_cents: 700, annual_price_cents: 5988, currency: 'usd', monthly_credits: 1000, credits_roll_over: false, storage_bytes: 10 * GIB, provider_plan_id_monthly: null, provider_plan_id_yearly: null, enterprise_info: '', sort_order: 10, ...over })

const cfg = (): OwnerConfig => ({
  plans: [plan('free', { is_free: true, subscribable: false, monthly_price_cents: 0, annual_price_cents: 0, monthly_credits: 0, storage_bytes: GIB, sort_order: 5 }), plan('plus', { provider_plan_id_monthly: 'plan_m' })],
  features: [{ key: 'studio_ai', label: 'Studio AI', description: '', category: 'ai', supports_limit: true, sort_order: 1 }],
  planFeatures: [{ plan_id: 'plus', feature_key: 'studio_ai', mode: 'free', limit_value: null }],
  planLimits: [{ plan_id: 'free', limit_key: 'daily_ai_operations', value: 20 }, { plan_id: 'plus', limit_key: 'daily_ai_operations', value: 300 }],
  costs: [{ action_key: 'generation', label: 'AI generation', description: '', feature_key: 'studio_ai', credits: 3, is_active: true }],
  freeSettings: { enabled: true, recurring_enabled: true, credits_per_grant: 5, interval_hours: 24, duration_days: 3, expire_unused: false, expiry_hours: 72 },
  pricingPage: { headline: 'Pricing', subheadline: '', monthly_label: 'Monthly', yearly_label: 'Yearly', yearly_note: 'Billed yearly', footer_note: '', recommended_plan_id: 'plus', published_at: null },
  planDisplay: [{ plan_id: 'plus', subtitle: 'Daily', description: 'More', price_display_text: null, billing_note: '', badge_text: '', cta_text: 'Choose', visible: true, highlighted: false, custom_info: '', features: [{ icon: 'Sparkles', label: '{credits} credits', highlight: true }, { icon: 'Check', label: 'Geni', highlight: false }] }],
})

const edit = (d: OwnerDraft, fn: (d: OwnerDraft) => Partial<OwnerDraft>): OwnerDraft => ({ ...d, ...fn(d) })

describe('owner draft: dirty tracking', () => {
  it('a freshly loaded config has nothing to save', () => {
    const base = draftFromConfig(cfg())
    expect(diffDraft(base, draftFromConfig(cfg()))).toEqual([])
  })

  it('changing a plan\'s credits is one plans change carrying the new amount', () => {
    const base = draftFromConfig(cfg())
    const draft = edit(base, (d) => ({ plans: { ...d.plans, plus: { ...d.plans.plus!, credits: 2000 } } }))
    const changes = diffDraft(base, draft)
    expect(changes).toHaveLength(1)
    expect(changes[0]).toMatchObject({ section: 'plans', resource: 'plans', problems: [], body: { id: 'plus', monthlyCredits: 2000 } })
  })

  it('changing a limit / cell / cost / free setting / page text each count once, in their own section', () => {
    const base = draftFromConfig(cfg())
    const draft = edit(base, (d) => ({
      limits: { ...d.limits, [cellKey('plus', 'daily_ai_operations')]: 10 },
      matrix: { ...d.matrix, [cellKey('free', 'studio_ai')]: { mode: 'limited', limit: 3 } },
      costs: { ...d.costs, generation: { ...d.costs.generation!, credits: 4 } },
      free: { ...d.free, creditsPerGrant: 9 },
      page: { ...d.page, headline: 'New headline' },
    }))
    const changes = diffDraft(base, draft)
    expect(countBySection(changes)).toEqual({ plans: 0, matrix: 1, limits: 1, costs: 1, free: 1, pricing: 1 })
    expect(changes.find((c) => c.section === 'limits')).toMatchObject({ resource: 'limits', body: { planId: 'plus', limitKey: 'daily_ai_operations', value: 10 } })
    expect(changes.find((c) => c.section === 'matrix')).toMatchObject({ resource: 'plan-features', body: { planId: 'free', featureKey: 'studio_ai', mode: 'limited', limit: 3 } })
  })

  it('clearing a limit means unlimited (null) and is a change; typing the same value back is not', () => {
    const base = draftFromConfig(cfg())
    const k = cellKey('plus', 'daily_ai_operations')
    expect(diffDraft(base, edit(base, (d) => ({ limits: { ...d.limits, [k]: null } })))[0]!.body).toMatchObject({ value: null })
    expect(diffDraft(base, edit(base, (d) => ({ limits: { ...d.limits, [k]: 300 } })))).toEqual([])
  })

  it('"7.50" and "7.5" are the same price; blank feature rows are ignored', () => {
    const base = draftFromConfig(cfg())
    const same = edit(base, (d) => ({ plans: { ...d.plans, plus: { ...d.plans.plus!, monthly: '7.00' } }, display: { ...d.display, plus: { ...d.display.plus!, features: [...d.display.plus!.features, { uid: 'x', icon: 'Check', label: '   ', highlight: false }] } } }))
    expect(diffDraft(base, same)).toEqual([])
  })

  it('validates before anything is sent', () => {
    const base = draftFromConfig(cfg())
    const bad = (over: Partial<OwnerDraft['plans'][string]>) => diffDraft(base, edit(base, (d) => ({ plans: { ...d.plans, plus: { ...d.plans.plus!, ...over } } })))[0]!.problems
    expect(bad({ credits: 150 }).join(' ')).toMatch(/Monthly credits/)
    expect(bad({ monthly: 'abc' }).join(' ')).toMatch(/Monthly price/)
    expect(bad({ storageGb: '-1' }).join(' ')).toMatch(/Storage/)
    expect(bad({ displayName: '  ' }).join(' ')).toMatch(/display name/)
    expect(bad({ currency: 'dollars' }).join(' ')).toMatch(/Currency/)
    expect(bad({ providerMonthly: 'plan_x' })).toEqual([]) // free has no provider id
    expect(bad({ credits: 2000 })).toEqual([])
  })

  it('a provider plan id used by another plan is a problem', () => {
    const base = draftFromConfig(cfg())
    const f = { ...base.plans.free!, providerMonthly: 'plan_m' }
    expect(planProblems(f, Object.values(base.plans)).join(' ')).toMatch(/already used/)
  })
})

describe('owner draft: pricing feature list editing', () => {
  const rows = (d: OwnerDraft) => d.display.plus!.features

  it('add, edit, toggle highlight, delete and reorder each produce a plan-display change in the new order', () => {
    const base = draftFromConfig(cfg())
    let d = base
    d = edit(d, (x) => ({ display: { ...x.display, plus: { ...x.display.plus!, features: [...rows(x), { uid: 'n1', icon: 'Zap', label: '  {storage} storage ', highlight: false }] } } }))
    d = edit(d, (x) => ({ display: { ...x.display, plus: { ...x.display.plus!, features: reorder(rows(x), 2, 0) } } }))
    d = edit(d, (x) => ({ display: { ...x.display, plus: { ...x.display.plus!, features: rows(x).map((r) => (r.label === 'Geni' ? { ...r, label: 'Geni assistant', highlight: true } : r)) } } }))
    const changes = diffDraft(base, d)
    expect(changes).toHaveLength(1)
    expect((changes[0]!.body.features as any[]).map((f) => [f.label, f.highlight])).toEqual([['{storage} storage', false], ['{credits} credits', true], ['Geni assistant', true]])

    const removed = edit(d, (x) => ({ display: { ...x.display, plus: { ...x.display.plus!, features: rows(x).filter((r) => r.label.trim() !== '{storage} storage') } } }))
    expect((diffDraft(base, removed)[0]!.body.features as any[]).map((f) => f.label)).toEqual(['{credits} credits', 'Geni assistant'])
  })

  it('reorder helper ignores impossible moves', () => {
    expect(reorder([1, 2, 3], 0, 2)).toEqual([2, 3, 1])
    expect(reorder([1, 2, 3], 2, 3)).toEqual([1, 2, 3])
    expect(reorder([1, 2, 3], -1, 1)).toEqual([1, 2, 3])
  })

  it('the preview uses the UNSAVED plan values for {tokens}', () => {
    const base = draftFromConfig(cfg())
    const d = edit(base, (x) => ({ plans: { ...x.plans, plus: { ...x.plans.plus!, credits: 3000 } } }))
    expect(previewSnapshot(d).cards.find((c) => c.slug === 'plus')!.features[0]!.label).toBe('3,000 credits')
    expect(previewSnapshot(base).cards.find((c) => c.slug === 'plus')!.features[0]!.label).toBe('1,000 credits')
  })

  it('the preview hides plans that are disabled, hidden or switched off on the page', () => {
    const base = draftFromConfig(cfg())
    const d = edit(base, (x) => ({ display: { ...x.display, plus: { ...x.display.plus!, visible: false } }, plans: { ...x.plans, free: { ...x.plans.free!, showOnPricing: false } } }))
    expect(previewSnapshot(d).cards).toHaveLength(0)
  })
})

describe('owner draft: save, rebase and discard', () => {
  it('after a save the saved edit is no longer dirty; an edit the server did not take stays', () => {
    const c = cfg()
    const base = draftFromConfig(c)
    const draft = edit(base, (d) => ({ plans: { ...d.plans, plus: { ...d.plans.plus!, credits: 2000 } }, free: { ...d.free, creditsPerGrant: 9 } }))
    // the server accepted the plan change only
    const c2 = cfg()
    c2.plans[1]!.monthly_credits = 2000
    const base2 = draftFromConfig(c2)
    const rebased = rebaseDraft(base, base2, draft)
    const left = diffDraft(base2, rebased)
    expect(left.map((x) => x.section)).toEqual(['free'])
  })

  it('a reload (or a newly created plan) never wipes edits that are in progress', () => {
    const c = cfg()
    const base = draftFromConfig(c)
    const draft = edit(base, (d) => ({ costs: { ...d.costs, generation: { ...d.costs.generation!, credits: 7 } } }))
    const c2 = cfg()
    c2.plans.push(plan('team', { sort_order: 30 }))
    const base2 = draftFromConfig(c2)
    const rebased = rebaseDraft(base, base2, draft)
    expect(rebased.plans.team).toBeDefined()
    expect(rebased.costs.generation!.credits).toBe(7)
    expect(diffDraft(base2, rebased).map((x) => x.id)).toEqual(['costs:generation'])
  })

  it('untouched rows follow the server when someone else changed them', () => {
    const base = draftFromConfig(cfg())
    const c2 = cfg()
    c2.costs[0]!.credits = 11
    const base2 = draftFromConfig(c2)
    expect(rebaseDraft(base, base2, base).costs.generation!.credits).toBe(11)
  })

  it('discard resets one section or all of them', () => {
    const base = draftFromConfig(cfg())
    const draft = edit(base, (d) => ({ free: { ...d.free, creditsPerGrant: 9 }, costs: { ...d.costs, generation: { ...d.costs.generation!, credits: 7 } } }))
    expect(countBySection(diffDraft(base, discardSection(base, draft, 'free')))).toMatchObject({ free: 0, costs: 1 })
    expect(diffDraft(base, discardSection(base, draft, 'all'))).toEqual([])
  })

  it('plan bodies carry money as integer cents and storage as bytes', () => {
    const base = draftFromConfig(cfg())
    const b = planBody({ ...base.plans.plus!, monthly: '7.5', annual: '59.88', storageGb: '0.5' })
    expect(b).toMatchObject({ monthlyPriceCents: 750, annualPriceCents: 5988, storageBytes: GIB / 2 })
  })
})
