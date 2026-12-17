import type { SupabaseClient } from '@supabase/supabase-js'
import { resolveFeatureLabel, type FeatureRowT, type PlanFacts, type PricingCard, type PricingSnapshot } from '#/lib/pricingConfig'
import { ApiError } from './http'

/**
 * The pricing page is data. Two kinds of data, with two different lifecycles:
 *
 *  - EDITORIAL (headline, badge, button text, feature rows, ...): a draft (plan_display + pricing_page_config) that goes live
 *    when the owner presses Publish; the published copy is frozen in pricing_page_config.published_snapshot.
 *  - FACTS (price, currency, plan name, credits, storage, limits, whether a plan is on sale / shown): always read live from
 *    plans / plan_limits / free_credit_settings. A published snapshot is NEVER trusted for these, otherwise a price or credit
 *    change would show the old number on /pricing while checkout and enforcement already use the new one.
 */
export interface PlanRowFull {
  id: string
  slug: string
  display_name: string
  description: string
  is_free: boolean
  is_enterprise: boolean
  show_on_pricing: boolean
  subscribable: boolean
  is_active: boolean
  monthly_price_cents: number | null
  annual_price_cents: number | null
  currency: string
  sort_order: number
  monthly_credits: number
  storage_bytes: number
}

interface DisplayRow {
  plan_id: string
  subtitle: string
  description: string
  price_display_text: string | null
  billing_note: string
  badge_text: string
  cta_text: string
  visible: boolean
  highlighted: boolean
  custom_info: string
  features: FeatureRowT[]
}

export interface LiveFacts {
  plans: PlanRowFull[]
  limits: Map<string, Record<string, number | null>>
  free: PlanFacts['free']
}

const PLAN_COLS = 'id, slug, display_name, description, is_free, is_enterprise, show_on_pricing, subscribable, is_active, monthly_price_cents, annual_price_cents, currency, sort_order, monthly_credits, storage_bytes'
const FREE_DEFAULT: PlanFacts['free'] = { creditsPerGrant: 5, intervalHours: 24, durationDays: 3 }
const setupError = () => new ApiError(500, 'db_error', 'Pricing is not set up yet. Run the database migrations (docs/SETUP.md).')

/** Reads every fact the page shows straight from the database (no module-level cache: a saved change is visible on the next read). */
export async function loadLiveFacts(admin: SupabaseClient): Promise<LiveFacts> {
  const [plans, limits, free] = await Promise.all([
    admin.from('plans').select(PLAN_COLS).order('sort_order'),
    admin.from('plan_limits').select('plan_id, limit_key, value'),
    admin.from('free_credit_settings').select('credits_per_grant, interval_hours, duration_days').eq('id', true).maybeSingle(),
  ])
  if (plans.error || limits.error || free.error) throw setupError()
  const byPlan = new Map<string, Record<string, number | null>>()
  for (const l of (limits.data ?? []) as { plan_id: string; limit_key: string; value: number | null }[]) {
    const m = byPlan.get(l.plan_id) ?? {}
    m[l.limit_key] = l.value === null ? null : Number(l.value)
    byPlan.set(l.plan_id, m)
  }
  const f = free.data as { credits_per_grant: number; interval_hours: number; duration_days: number } | null
  return {
    plans: (plans.data ?? []) as PlanRowFull[],
    limits: byPlan,
    free: f ? { creditsPerGrant: f.credits_per_grant, intervalHours: f.interval_hours, durationDays: f.duration_days } : FREE_DEFAULT,
  }
}

export const factsFor = (live: LiveFacts, p: Pick<PlanRowFull, 'id' | 'monthly_credits' | 'storage_bytes'>): PlanFacts => ({
  credits: p.monthly_credits,
  storageBytes: Number(p.storage_bytes),
  limits: live.limits.get(p.id) ?? {},
  free: live.free,
})

/** The draft as the owner edited it: feature rows keep their {tokens} (this is what Publish freezes). */
export function rawDraftSnapshot(live: LiveFacts, displays: DisplayRow[], cfg: Record<string, any> | null): PricingSnapshot {
  const byPlan = new Map(displays.map((d) => [d.plan_id, d]))
  const c = cfg ?? {}
  const cards: PricingCard[] = []
  for (const p of live.plans) {
    if (!p.is_active) continue
    const d = byPlan.get(p.id)
    if (!p.show_on_pricing || (d && !d.visible)) continue
    cards.push({
      planId: p.id,
      slug: p.slug,
      name: p.display_name,
      subtitle: d?.subtitle ?? '',
      description: d?.description || p.description,
      monthlyPriceCents: p.monthly_price_cents,
      annualPriceCents: p.annual_price_cents,
      currency: p.currency,
      priceDisplayText: d?.price_display_text ?? null,
      billingNote: d?.billing_note ?? '',
      badgeText: d?.badge_text ?? '',
      ctaText: d?.cta_text || 'Get started',
      highlighted: d?.highlighted ?? false,
      recommended: c.recommended_plan_id === p.id,
      customInfo: d?.custom_info ?? '',
      isFree: p.is_free,
      isEnterprise: p.is_enterprise,
      subscribable: p.subscribable,
      features: Array.isArray(d?.features) ? d!.features : [],
    })
  }
  return {
    headline: c.headline ?? 'Pricing',
    subheadline: c.subheadline ?? '',
    monthlyLabel: c.monthly_label ?? 'Monthly',
    yearlyLabel: c.yearly_label ?? 'Yearly',
    yearlyNote: c.yearly_note ?? 'Billed yearly',
    footerNote: c.footer_note ?? '',
    cards,
    publishedAt: null,
  }
}

/**
 * Turns a snapshot (draft or published) into what visitors see: facts come from the LIVE plan rows, {tokens} in feature rows
 * resolve against the LIVE credits / storage / limits, and plans that are no longer sold or shown disappear immediately.
 */
export function materializeSnapshot(snap: PricingSnapshot, live: LiveFacts): PricingSnapshot {
  const byId = new Map(live.plans.map((p) => [p.id, p]))
  const cards: PricingCard[] = []
  for (const c of snap.cards) {
    const p = byId.get(c.planId)
    if (!p || !p.is_active || !p.show_on_pricing) continue
    const facts = factsFor(live, p)
    cards.push({
      ...c,
      slug: p.slug,
      name: p.display_name,
      monthlyPriceCents: p.monthly_price_cents,
      annualPriceCents: p.annual_price_cents,
      currency: p.currency,
      isFree: p.is_free,
      isEnterprise: p.is_enterprise,
      subscribable: p.subscribable,
      features: c.features.map((f) => ({ ...f, label: resolveFeatureLabel(f.label, facts) })),
    })
  }
  return { ...snap, cards }
}

/** Draft as visitors would see it right now (live facts + resolved tokens). Used for the owner preview and as the unpublished fallback. */
export async function buildDraftSnapshot(admin: SupabaseClient, opts: { raw?: boolean } = {}): Promise<PricingSnapshot> {
  const [live, displays, cfg] = await Promise.all([
    loadLiveFacts(admin),
    admin.from('plan_display').select('*'),
    admin.from('pricing_page_config').select('headline, subheadline, monthly_label, yearly_label, yearly_note, footer_note, recommended_plan_id').eq('id', true).maybeSingle(),
  ])
  if (displays.error || cfg.error) throw setupError()
  const raw = rawDraftSnapshot(live, (displays.data ?? []) as DisplayRow[], cfg.data as Record<string, any> | null)
  return opts.raw ? raw : materializeSnapshot(raw, live)
}

/** The part of a snapshot that only changes when the owner edits the pricing page (prices etc. are live and excluded). */
const editorial = (s: PricingSnapshot) =>
  JSON.stringify({
    h: [s.headline, s.subheadline, s.monthlyLabel, s.yearlyLabel, s.yearlyNote, s.footerNote],
    c: s.cards.map((c) => [c.planId, c.subtitle, c.description, c.priceDisplayText, c.billingNote, c.badgeText, c.ctaText, c.highlighted, c.recommended, c.customInfo, c.features.map((f) => [f.icon, f.label, f.highlight])]),
  })

/** True when the saved draft would look different from the published page (so the owner knows Publish has something to do). */
export function hasUnpublishedChanges(draftRaw: PricingSnapshot, published: PricingSnapshot | null | undefined): boolean {
  if (!published || !Array.isArray(published.cards)) return true
  return editorial(draftRaw) !== editorial(published)
}

/** Public page: the published editorial content (or the live draft when nothing was published) over LIVE facts. */
export async function getPublicPricing(admin: SupabaseClient): Promise<PricingSnapshot & { published: boolean }> {
  const [live, pub] = await Promise.all([loadLiveFacts(admin), admin.from('pricing_page_config').select('published_snapshot, published_at').eq('id', true).maybeSingle()])
  const row = pub.data as { published_snapshot: PricingSnapshot | null; published_at: string | null } | null
  const snap = row?.published_snapshot
  if (snap && Array.isArray(snap.cards)) return { ...materializeSnapshot(snap, live), publishedAt: row!.published_at, published: true }
  return { ...(await buildDraftSnapshot(admin)), published: false }
}
