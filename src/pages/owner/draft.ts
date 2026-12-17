import { validatePlanDraft } from '#/lib/planValidation'
import { resolveFeatureLabel, type PlanFacts, type PricingCard, type PricingSnapshot } from '#/lib/pricingConfig'
import { uid } from '#/utils/id'
import type { OwnerConfig, PlanFeatureRow, PlanRow } from './shared'

/**
 * The owner console edits ONE draft of everything editable (plans, matrix, limits, AI costs, free credits, pricing page).
 * `diffDraft(base, draft)` is the list of server calls "Save all" must make; its length is the "n unsaved changes" counter.
 * Pure and framework-free so it is unit-tested.
 */
export type SectionId = 'plans' | 'matrix' | 'limits' | 'costs' | 'free' | 'pricing'
export type Mode = PlanFeatureRow['mode']

export const GIB = 1024 ** 3

export interface PlanForm {
  id: string; slug: string; displayName: string; description: string; isActive: boolean; isEnterprise: boolean; showOnPricing: boolean; subscribable: boolean; isFree: boolean
  monthly: string; annual: string; currency: string; credits: number; rollOver: boolean; storageGb: string; providerMonthly: string; providerYearly: string; enterpriseInfo: string; sortOrder: number
}
export interface CellForm { mode: Mode; limit: number | null }
export interface CostForm { label: string; description: string; featureKey: string | null; credits: number; isActive: boolean }
export interface FreeForm { enabled: boolean; recurringEnabled: boolean; creditsPerGrant: number; intervalHours: number; durationDays: number; expireUnused: boolean; expiryHours: number }
export interface PageForm { headline: string; subheadline: string; monthlyLabel: string; yearlyLabel: string; yearlyNote: string; footerNote: string; recommendedPlanId: string }
export interface FeatureRowForm { uid: string; icon: string; label: string; highlight: boolean }
export interface DisplayForm { subtitle: string; description: string; priceText: string; billingNote: string; badge: string; cta: string; visible: boolean; highlighted: boolean; customInfo: string; features: FeatureRowForm[] }

export interface OwnerDraft {
  plans: Record<string, PlanForm>
  matrix: Record<string, CellForm>
  limits: Record<string, number | null>
  costs: Record<string, CostForm>
  free: FreeForm
  page: PageForm
  display: Record<string, DisplayForm>
}

export interface Change {
  /** stable id, e.g. `plans:<planId>` */
  id: string
  section: SectionId
  label: string
  resource: string
  body: Record<string, unknown>
  problems: string[]
}

export const SECTIONS: SectionId[] = ['plans', 'matrix', 'limits', 'costs', 'free', 'pricing']
export const cellKey = (planId: string, featureKey: string) => `${planId}:${featureKey}`
export const splitKey = (k: string): [string, string] => { const i = k.indexOf(':'); return [k.slice(0, i), k.slice(i + 1)] }

export const FREE_DEFAULTS: FreeForm = { enabled: true, recurringEnabled: true, creditsPerGrant: 5, intervalHours: 24, durationDays: 3, expireUnused: false, expiryHours: 72 }
export const PAGE_DEFAULTS: PageForm = { headline: 'Pricing', subheadline: '', monthlyLabel: 'Monthly', yearlyLabel: 'Yearly', yearlyNote: 'Billed yearly', footerNote: '', recommendedPlanId: '' }

// ------------------------------------------------------------------------------------------------ server -> form

export const planToForm = (p: PlanRow): PlanForm => ({
  id: p.id, slug: p.slug, displayName: p.display_name, description: p.description ?? '', isActive: p.is_active, isEnterprise: p.is_enterprise, showOnPricing: p.show_on_pricing, subscribable: p.subscribable, isFree: p.is_free,
  monthly: p.monthly_price_cents == null ? '' : String(p.monthly_price_cents / 100), annual: p.annual_price_cents == null ? '' : String(p.annual_price_cents / 100), currency: p.currency,
  credits: p.monthly_credits, rollOver: p.credits_roll_over, storageGb: String(Math.round((Number(p.storage_bytes) / GIB) * 1000) / 1000), providerMonthly: p.provider_plan_id_monthly ?? '', providerYearly: p.provider_plan_id_yearly ?? '', enterpriseInfo: p.enterprise_info ?? '', sortOrder: p.sort_order,
})

export function draftFromConfig(cfg: OwnerConfig): OwnerDraft {
  const matrix: Record<string, CellForm> = {}
  for (const p of cfg.plans) for (const f of cfg.features) matrix[cellKey(p.id, f.key)] = { mode: 'disabled', limit: null }
  for (const c of cfg.planFeatures) matrix[cellKey(c.plan_id, c.feature_key)] = { mode: c.mode, limit: c.mode === 'limited' ? c.limit_value : null }

  const limits: Record<string, number | null> = {}
  const limitKeys = [...new Set(cfg.planLimits.map((l) => l.limit_key))]
  for (const p of cfg.plans) for (const k of limitKeys) limits[cellKey(p.id, k)] = null
  for (const l of cfg.planLimits) limits[cellKey(l.plan_id, l.limit_key)] = l.value === null ? null : Number(l.value)

  const costs: Record<string, CostForm> = {}
  for (const c of cfg.costs) costs[c.action_key] = { label: c.label, description: c.description ?? '', featureKey: c.feature_key, credits: c.credits, isActive: c.is_active }

  const s = cfg.freeSettings
  const free: FreeForm = s ? { enabled: s.enabled, recurringEnabled: s.recurring_enabled, creditsPerGrant: s.credits_per_grant, intervalHours: s.interval_hours, durationDays: s.duration_days, expireUnused: s.expire_unused, expiryHours: s.expiry_hours } : { ...FREE_DEFAULTS }

  const pp = cfg.pricingPage
  const page: PageForm = pp ? { headline: pp.headline, subheadline: pp.subheadline, monthlyLabel: pp.monthly_label, yearlyLabel: pp.yearly_label, yearlyNote: pp.yearly_note, footerNote: pp.footer_note, recommendedPlanId: pp.recommended_plan_id ?? '' } : { ...PAGE_DEFAULTS }

  const display: Record<string, DisplayForm> = {}
  for (const p of cfg.plans) {
    const d = cfg.planDisplay.find((x) => x.plan_id === p.id)
    display[p.id] = {
      subtitle: d?.subtitle ?? '', description: d?.description || p.description || '', priceText: d?.price_display_text ?? '', billingNote: d?.billing_note ?? '', badge: d?.badge_text ?? '', cta: d?.cta_text ?? 'Get started',
      visible: d?.visible ?? true, highlighted: d?.highlighted ?? false, customInfo: d?.custom_info || p.enterprise_info || '',
      features: (d?.features ?? []).map((f) => ({ uid: uid('row'), icon: f.icon || 'Check', label: f.label, highlight: !!f.highlight })),
    }
  }

  return { plans: Object.fromEntries(cfg.plans.map((p) => [p.id, planToForm(p)])), matrix, limits, costs, free, page, display }
}

// ------------------------------------------------------------------------------------------------ form -> request body

/** `undefined` = not a valid number; `null` = empty. */
export function parseMoney(s: string): number | null | undefined {
  const t = s.trim().replace(',', '.')
  if (t === '') return null
  if (!/^\d+(\.\d{0,2})?$/.test(t)) return undefined
  return Math.round(Number(t) * 100)
}

export function parseGiB(s: string): number | undefined {
  const t = s.trim().replace(',', '.')
  if (!/^\d+(\.\d+)?$/.test(t)) return undefined
  return Math.round(Number(t) * GIB)
}

export function planBody(f: PlanForm): Record<string, unknown> {
  const m = parseMoney(f.monthly)
  const a = parseMoney(f.annual)
  const storage = parseGiB(f.storageGb)
  return {
    id: f.id, slug: f.slug.trim(), displayName: f.displayName, description: f.description, isActive: f.isActive, isEnterprise: f.isEnterprise, showOnPricing: f.showOnPricing, subscribable: f.subscribable,
    monthlyPriceCents: m === undefined ? 'invalid' : m, annualPriceCents: a === undefined ? 'invalid' : a, currency: f.currency.trim().toLowerCase(),
    monthlyCredits: f.credits, creditsRollOver: f.rollOver, storageBytes: storage === undefined ? 'invalid' : storage,
    providerPlanIdMonthly: f.providerMonthly.trim() || null, providerPlanIdYearly: f.providerYearly.trim() || null, enterpriseInfo: f.enterpriseInfo, sortOrder: f.sortOrder,
  }
}

export function planProblems(f: PlanForm, all: PlanForm[] = []): string[] {
  const b = planBody(f)
  const out: string[] = []
  if (b.monthlyPriceCents === 'invalid') out.push('Monthly price: use a number like 7 or 7.50.')
  if (b.annualPriceCents === 'invalid') out.push('Yearly price: use a number like 59 or 59.88.')
  if (b.storageBytes === 'invalid') out.push('Storage: use a number of GiB like 10 or 0.5.')
  if (!/^[a-z]{3}$/.test(String(b.currency))) out.push('Currency must be a 3-letter code such as usd.')
  if (!Number.isInteger(f.credits)) out.push('Monthly credits must be a whole number.')
  out.push(
    ...validatePlanDraft({
      slug: String(b.slug), displayName: f.displayName,
      monthlyPriceCents: typeof b.monthlyPriceCents === 'number' ? b.monthlyPriceCents : null, annualPriceCents: typeof b.annualPriceCents === 'number' ? b.annualPriceCents : null,
      monthlyCredits: f.credits, storageBytes: typeof b.storageBytes === 'number' ? b.storageBytes : 0,
    }).filter((p) => !(b.storageBytes === 'invalid' && p.startsWith('Storage')) && !(p.includes('price') && (b.monthlyPriceCents === 'invalid' || b.annualPriceCents === 'invalid'))),
  )
  if (typeof b.monthlyPriceCents === 'number' && b.monthlyPriceCents > 0 && b.annualPriceCents === 0) out.push('A paid plan needs a yearly price above zero (or leave it empty for monthly-only).')
  for (const [label, v] of [['monthly', f.providerMonthly], ['yearly', f.providerYearly]] as const) {
    const t = v.trim()
    if (!t) continue
    if (t.length > 80) out.push(`The ${label} provider plan id is too long.`)
    if (all.some((o) => o.id !== f.id && (o.providerMonthly.trim() === t || o.providerYearly.trim() === t))) out.push(`The ${label} provider plan id is already used by another plan.`)
  }
  return out
}

export const displayBody = (planId: string, x: DisplayForm): Record<string, unknown> => ({
  planId, subtitle: x.subtitle, description: x.description, priceDisplayText: x.priceText.trim() || null, billingNote: x.billingNote, badgeText: x.badge, ctaText: x.cta.trim() || 'Get started', visible: x.visible, highlighted: x.highlighted, customInfo: x.customInfo,
  features: x.features.filter((r) => r.label.trim()).map((r) => ({ icon: r.icon, label: r.label.trim(), highlight: r.highlight })),
})
export const pageBody = (p: PageForm): Record<string, unknown> => ({ headline: p.headline, subheadline: p.subheadline, monthlyLabel: p.monthlyLabel, yearlyLabel: p.yearlyLabel, yearlyNote: p.yearlyNote, footerNote: p.footerNote, recommendedPlanId: p.recommendedPlanId || null })
export const costBody = (key: string, c: CostForm): Record<string, unknown> => ({ actionKey: key, label: c.label, description: c.description, featureKey: c.featureKey, credits: c.credits, isActive: c.isActive })
export const freeBody = (f: FreeForm): Record<string, unknown> => ({ enabled: f.enabled, recurringEnabled: f.recurringEnabled, creditsPerGrant: f.creditsPerGrant, intervalHours: f.intervalHours, durationDays: f.durationDays, expireUnused: f.expireUnused, expiryHours: f.expiryHours })
export const cellBody = (key: string, c: CellForm): Record<string, unknown> => { const [planId, featureKey] = splitKey(key); return { planId, featureKey, mode: c.mode, limit: c.mode === 'limited' ? c.limit : null } }
export const limitBody = (key: string, v: number | null): Record<string, unknown> => { const [planId, limitKey] = splitKey(key); return { planId, limitKey, value: v } }

export function pageProblems(p: PageForm): string[] {
  const out: string[] = []
  if (!p.headline.trim()) out.push('The pricing page needs a headline.')
  if (!p.monthlyLabel.trim() || !p.yearlyLabel.trim()) out.push('The monthly and yearly toggle labels cannot be empty.')
  if (!p.yearlyNote.trim()) out.push('The yearly billing note cannot be empty.')
  return out
}

export function displayProblems(x: DisplayForm): string[] {
  const out: string[] = []
  if (x.features.length > 40) out.push('A card can have at most 40 feature rows.')
  if (x.cta.length > 40) out.push('Button text is limited to 40 characters.')
  return out
}

export function costProblems(c: CostForm): string[] {
  const out: string[] = []
  if (!c.label.trim()) out.push('Give the action a name.')
  if (!Number.isInteger(c.credits) || c.credits < 0 || c.credits > 100000) out.push('Credits must be a whole number from 0 to 100,000.')
  return out
}

export function freeProblems(f: FreeForm): string[] {
  const out: string[] = []
  const int = (n: number, lo: number, hi: number) => Number.isInteger(n) && n >= lo && n <= hi
  if (!int(f.creditsPerGrant, 0, 100000)) out.push('Credits per grant: 0 to 100,000.')
  if (!int(f.intervalHours, 1, 8760)) out.push('Interval: 1 to 8,760 hours.')
  if (!int(f.durationDays, 0, 365)) out.push('Duration: 0 to 365 days.')
  if (!int(f.expiryHours, 1, 87600)) out.push('Expiry: 1 to 87,600 hours.')
  return out
}

// ------------------------------------------------------------------------------------------------ live preview of the pricing page

/** The live values {tokens} in feature rows resolve against, taken from the unsaved plan edits. */
export function planFactsFromDraft(draft: OwnerDraft, planId: string): PlanFacts {
  const f = draft.plans[planId]
  const limits: Record<string, number | null> = {}
  for (const [k, v] of Object.entries(draft.limits)) {
    const [p, key] = splitKey(k)
    if (p === planId) limits[key] = v
  }
  return { credits: f?.credits ?? 0, storageBytes: parseGiB(f?.storageGb ?? '0') ?? 0, limits, free: { creditsPerGrant: draft.free.creditsPerGrant, intervalHours: Math.max(1, draft.free.intervalHours), durationDays: draft.free.durationDays } }
}

/** What /pricing would show for the current (unsaved) edits. Mirrors server/pricing.ts: facts from the plan, text from the card editor. */
export function previewSnapshot(draft: OwnerDraft): PricingSnapshot {
  const cards: PricingCard[] = []
  for (const [id, p] of Object.entries(draft.plans).sort((x, y) => x[1].sortOrder - y[1].sortOrder)) {
    const d = draft.display[id]
    if (!p.isActive || !p.showOnPricing || !d?.visible) continue
    const m = parseMoney(p.monthly)
    const a = parseMoney(p.annual)
    const facts = planFactsFromDraft(draft, id)
    cards.push({
      planId: id, slug: p.slug, name: p.displayName, subtitle: d.subtitle, description: d.description, monthlyPriceCents: p.isFree ? 0 : m === undefined ? null : m, annualPriceCents: p.isFree ? 0 : a === undefined ? null : a, currency: p.currency || 'usd',
      priceDisplayText: d.priceText.trim() || null, billingNote: d.billingNote, badgeText: d.badge, ctaText: d.cta || 'Get started', highlighted: d.highlighted, recommended: draft.page.recommendedPlanId === id, customInfo: d.customInfo,
      isFree: p.isFree, isEnterprise: p.isEnterprise, subscribable: p.subscribable,
      features: d.features.filter((r) => r.label.trim()).map((r) => ({ icon: r.icon, label: resolveFeatureLabel(r.label, facts), highlight: r.highlight })),
    })
  }
  const pg = draft.page
  return { headline: pg.headline, subheadline: pg.subheadline, monthlyLabel: pg.monthlyLabel, yearlyLabel: pg.yearlyLabel, yearlyNote: pg.yearlyNote, footerNote: pg.footerNote, cards, publishedAt: null }
}

// ------------------------------------------------------------------------------------------------ diff / rebase

const sig = (v: unknown) => JSON.stringify(v, (k, val) => (k === 'uid' ? undefined : val))

const planSig = (f: PlanForm | undefined) => sig(f && planBody(f))
const displaySig = (f: DisplayForm | undefined) => sig(f && displayBody('', f))
const pageSig = (f: PageForm) => sig(pageBody(f))
const costSig = (f: CostForm | undefined) => sig(f && costBody('', f))
const freeSig = (f: FreeForm) => sig(freeBody(f))
const cellSig = (f: CellForm | undefined) => sig(f && { mode: f.mode, limit: f.mode === 'limited' ? f.limit : null })
const limitSig = (v: number | null | undefined) => sig(v === undefined ? null : v)

/** Everything that differs between what the server has (`base`) and what is on screen (`draft`), as ready-to-send calls. */
export function diffDraft(base: OwnerDraft, draft: OwnerDraft, ctx: { planName?: (id: string) => string; featureLabel?: (key: string) => string } = {}): Change[] {
  const out: Change[] = []
  const planName = (id: string) => ctx.planName?.(id) ?? draft.plans[id]?.displayName ?? id
  const featureLabel = (k: string) => ctx.featureLabel?.(k) ?? k
  const allPlans = Object.values(draft.plans)

  for (const [id, f] of Object.entries(draft.plans)) {
    if (planSig(f) !== planSig(base.plans[id])) out.push({ id: `plans:${id}`, section: 'plans', label: `Plan “${f.displayName || f.slug}”`, resource: 'plans', body: planBody(f), problems: planProblems(f, allPlans) })
  }
  for (const [k, c] of Object.entries(draft.matrix)) {
    if (cellSig(c) !== cellSig(base.matrix[k])) {
      const [planId, featureKey] = splitKey(k)
      out.push({ id: `matrix:${k}`, section: 'matrix', label: `${featureLabel(featureKey)} on ${planName(planId)}`, resource: 'plan-features', body: cellBody(k, c), problems: [] })
    }
  }
  for (const [k, v] of Object.entries(draft.limits)) {
    if (limitSig(v) !== limitSig(base.limits[k])) {
      const [planId, limitKey] = splitKey(k)
      out.push({ id: `limits:${k}`, section: 'limits', label: `${limitKey} on ${planName(planId)}`, resource: 'limits', body: limitBody(k, v), problems: v !== null && (!Number.isInteger(v) || v < 0) ? ['Limits must be whole numbers, zero or more.'] : [] })
    }
  }
  for (const [k, c] of Object.entries(draft.costs)) {
    if (costSig(c) !== costSig(base.costs[k])) out.push({ id: `costs:${k}`, section: 'costs', label: `AI cost “${c.label || k}”`, resource: 'costs', body: costBody(k, c), problems: costProblems(c) })
  }
  if (freeSig(draft.free) !== freeSig(base.free)) out.push({ id: 'free:settings', section: 'free', label: 'Free credit settings', resource: 'free-credits', body: freeBody(draft.free), problems: freeProblems(draft.free) })
  if (pageSig(draft.page) !== pageSig(base.page)) out.push({ id: 'pricing:page', section: 'pricing', label: 'Pricing page text', resource: 'pricing-page', body: pageBody(draft.page), problems: pageProblems(draft.page) })
  for (const [id, x] of Object.entries(draft.display)) {
    if (displaySig(x) !== displaySig(base.display[id])) out.push({ id: `pricing:${id}`, section: 'pricing', label: `Pricing card “${planName(id)}”`, resource: 'plan-display', body: displayBody(id, x), problems: displayProblems(x) })
  }
  return out
}

export const countBySection = (changes: Change[]): Record<SectionId, number> => {
  const c: Record<SectionId, number> = { plans: 0, matrix: 0, limits: 0, costs: 0, free: 0, pricing: 0 }
  for (const ch of changes) c[ch.section]++
  return c
}

function rebaseRecord<T>(oldB: Record<string, T>, newB: Record<string, T>, d: Record<string, T>, s: (v: T | undefined) => string): Record<string, T> {
  const out: Record<string, T> = {}
  for (const k of new Set([...Object.keys(newB), ...Object.keys(d)])) {
    const n = newB[k]
    const cur = d[k]
    if (cur === undefined) { if (n !== undefined) out[k] = n; continue }
    if (n === undefined) { out[k] = cur; continue }
    // untouched by the user (still what the server had) or already equal to what the server has now: take the server's version
    out[k] = s(cur) === s(oldB[k]) || s(cur) === s(n) ? n : cur
  }
  return out
}

/** After the server data changed (a save, a reload, a newly created plan): keep what the user is still editing, refresh everything else. */
export function rebaseDraft(oldBase: OwnerDraft, newBase: OwnerDraft, draft: OwnerDraft): OwnerDraft {
  const one = <T>(o: T, n: T, d: T, s: (v: T) => string): T => (s(d) === s(o) || s(d) === s(n) ? n : d)
  return {
    plans: rebaseRecord(oldBase.plans, newBase.plans, draft.plans, planSig),
    matrix: rebaseRecord(oldBase.matrix, newBase.matrix, draft.matrix, cellSig),
    limits: rebaseRecord(oldBase.limits, newBase.limits, draft.limits, limitSig),
    costs: rebaseRecord(oldBase.costs, newBase.costs, draft.costs, costSig),
    display: rebaseRecord(oldBase.display, newBase.display, draft.display, displaySig),
    free: one(oldBase.free, newBase.free, draft.free, freeSig),
    page: one(oldBase.page, newBase.page, draft.page, pageSig),
  }
}

/** Reset one section (or everything) of the draft back to the server's version. */
export function discardSection(base: OwnerDraft, draft: OwnerDraft, section: SectionId | 'all'): OwnerDraft {
  const all = section === 'all'
  return {
    plans: all || section === 'plans' ? base.plans : draft.plans,
    matrix: all || section === 'matrix' ? base.matrix : draft.matrix,
    limits: all || section === 'limits' ? base.limits : draft.limits,
    costs: all || section === 'costs' ? base.costs : draft.costs,
    free: all || section === 'free' ? base.free : draft.free,
    page: all || section === 'pricing' ? base.page : draft.page,
    display: all || section === 'pricing' ? base.display : draft.display,
  }
}