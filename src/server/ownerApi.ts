import { z } from 'zod'
import { PlanDisplayInput, PricingPageInput } from '#/lib/pricingConfig'
import { isValidFeatureKey, isValidPlanCredits, validatePlanDraft } from '#/lib/planValidation'
import { type Ctx, unwrap } from './context'
import { ApiError, readJson } from './http'
import { buildDraftSnapshot, hasUnpublishedChanges } from './pricing'
import { requireOwner } from './owner'
import { aiHealth } from './ai/api'
import { handleOwnerConfig } from './config/api'

/**
 * Owner API. Every call: verified user -> requireOwner (role from user_roles, server-side) -> action. Writes are made with the
 * owner's OWN session (ctx.db), so the database enforces is_owner() through RLS as well, and the audit trigger records the real actor.
 * Reads that span other users' rows (users list, config for all plans) use the service client after the role check.
 *
 * Nothing here is cached: every response carries `Cache-Control: no-store` (see http.json) and every read goes to the database,
 * so a saved change is what the next request sees.
 */
const Uuid = z.string().uuid()
const Nullable = <T extends z.ZodTypeAny>(t: T) => t.nullable()
const KEY = /^[a-z][a-z0-9_]{1,48}$/
const MAX_COUNT = 1_000_000_000_000 // 1e12: far above any real quota, far below Number.MAX_SAFE_INTEGER

const PlanInput = z.object({
  id: Uuid.optional(),
  slug: z.string().max(40),
  displayName: z.string().trim().min(1).max(80),
  description: z.string().max(500).default(''),
  isActive: z.boolean().default(true),
  isEnterprise: z.boolean().default(false),
  showOnPricing: z.boolean().default(true),
  subscribable: z.boolean().default(true),
  monthlyPriceCents: Nullable(z.number().int().min(0).max(100_000_00)),
  annualPriceCents: Nullable(z.number().int().min(0).max(100_000_00)),
  currency: z.string().regex(/^[a-z]{3}$/).default('usd'),
  monthlyCredits: z.number().int(),
  creditsRollOver: z.boolean().default(false),
  storageBytes: z.number().int().min(0).max(MAX_COUNT * 1000),
  providerPlanIdMonthly: Nullable(z.string().trim().max(80)).default(null),
  providerPlanIdYearly: Nullable(z.string().trim().max(80)).default(null),
  enterpriseInfo: z.string().max(600).default(''),
  sortOrder: z.number().int().min(-100000).max(100000).default(0),
})

const FeatureInput = z.object({ key: z.string(), label: z.string().trim().min(1).max(80), description: z.string().max(300).default(''), category: z.string().max(40).default('general'), supportsLimit: z.boolean().default(false), sortOrder: z.number().int().min(-100000).max(100000).default(0) })
const PlanFeatureInput = z.object({ planId: Uuid, featureKey: z.string(), mode: z.enum(['free', 'premium', 'disabled', 'limited']), limit: Nullable(z.number().int().min(0).max(MAX_COUNT)).default(null) })
const LimitInput = z.object({ planId: Uuid, limitKey: z.string().regex(KEY), value: Nullable(z.number().int().min(0).max(MAX_COUNT)) })
const CostInput = z.object({ actionKey: z.string().regex(KEY), label: z.string().trim().min(1).max(80), description: z.string().max(300).default(''), featureKey: Nullable(z.string().regex(KEY)).default(null), credits: z.number().int().min(0).max(100000), isActive: z.boolean().default(true) })
const FreeInput = z.object({
  enabled: z.boolean(),
  recurringEnabled: z.boolean(),
  creditsPerGrant: z.number().int().min(0).max(100000),
  intervalHours: z.number().int().min(1).max(8760),
  durationDays: z.number().int().min(0).max(365),
  expireUnused: z.boolean(),
  expiryHours: z.number().int().min(1).max(87600),
})

const clientError = (message: string) => new ApiError(400, 'validation_failed', message)

/** Database errors become short, safe messages (constraint and index names never reach the browser). */
const write = <T>(res: { data: T | null; error: { message: string; code?: string } | null }) => {
  if (res.error) {
    const code = res.error.code
    if (code === '23505') throw clientError('Another item already uses that id, slug or provider plan id. Each must be unique.')
    if (code === '23514') throw clientError('One of the values is outside the range the database allows (for example monthly credits must be 0 or 100–10,000 in steps of 100).')
    if (code === '23503') throw clientError('That refers to something that does not exist (or no longer exists). Reload the page and try again.')
    if (code === '42501') throw new ApiError(403, 'forbidden', 'The database refused this change for your account.')
    console.error('[owner] write failed:', res.error.message)
    throw new ApiError(500, 'db_error', 'The change could not be saved. Please try again.')
  }
  return res.data as T
}

/** Query-string text that is safe inside an ilike pattern. */
const likeTerm = (s: string) => s.trim().replace(/[%,()_\\*]/g, '').slice(0, 80)

export async function handleOwner(ctx: Ctx, method: string, resource: string, request: Request): Promise<unknown> {
  // authorisation comes first and covers EVERY action below, including unknown ones (a non-owner learns nothing about which exist)
  await requireOwner(ctx)
  if (resource === 'runtime-config' || resource.startsWith('runtime-config/')) return handleOwnerConfig(ctx, method, resource.slice('runtime-config'.length).replace(/^\/+/, ''), request)
  const url = new URL(request.url)
  const key = `${method.toUpperCase()} ${resource}`

  switch (key) {
    case 'GET me':
      return { ok: true, owner: true }

    case 'GET config': {
      const a = ctx.admin
      const [plans, features, planFeatures, planLimits, costs, free, page, display] = await Promise.all([
        a.from('plans').select('*').order('sort_order'),
        a.from('feature_registry').select('*').order('sort_order'),
        a.from('plan_features').select('*'),
        a.from('plan_limits').select('*'),
        a.from('ai_action_costs').select('*').order('action_key'),
        a.from('free_credit_settings').select('*').eq('id', true).maybeSingle(),
        a.from('pricing_page_config').select('id, headline, subheadline, monthly_label, yearly_label, yearly_note, footer_note, recommended_plan_id, published_at, published_snapshot, updated_at').eq('id', true).maybeSingle(),
        a.from('plan_display').select('*'),
      ])
      const pageRow = unwrap(page) as (Record<string, any> & { published_snapshot?: any }) | null
      const { published_snapshot, ...pricingPage } = pageRow ?? ({} as Record<string, any>)
      // does Publish have anything to do? (editorial content only: prices and credits are live and never need publishing)
      const draftRaw = await buildDraftSnapshot(a, { raw: true })
      return {
        ok: true,
        plans: unwrap(plans),
        features: unwrap(features),
        planFeatures: unwrap(planFeatures),
        planLimits: unwrap(planLimits),
        costs: unwrap(costs),
        freeSettings: unwrap(free),
        pricingPage: pageRow ? pricingPage : null,
        planDisplay: unwrap(display),
        pricingStatus: { publishedAt: pricingPage.published_at ?? null, unpublished: hasUnpublishedChanges(draftRaw, published_snapshot) },
      }
    }

    case 'PUT plans': {
      const b = await readJson(request, (v) => PlanInput.parse(v))
      const problems = validatePlanDraft({ slug: b.slug, displayName: b.displayName, monthlyPriceCents: b.monthlyPriceCents, annualPriceCents: b.annualPriceCents, monthlyCredits: b.monthlyCredits, storageBytes: b.storageBytes })
      if (!isValidPlanCredits(b.monthlyCredits)) problems.push('Invalid credit allocation.')
      if (b.annualPriceCents !== null && b.monthlyPriceCents !== null && b.monthlyPriceCents > 0 && b.annualPriceCents === 0) problems.push('A paid plan needs a yearly price above zero (or leave it empty for monthly-only).')
      if (problems.length) throw clientError(problems.join(' '))
      const row = {
        slug: b.slug,
        display_name: b.displayName,
        description: b.description,
        is_active: b.isActive,
        is_enterprise: b.isEnterprise,
        show_on_pricing: b.showOnPricing,
        subscribable: b.subscribable,
        monthly_price_cents: b.monthlyPriceCents,
        annual_price_cents: b.annualPriceCents,
        currency: b.currency,
        monthly_credits: b.monthlyCredits,
        credits_roll_over: b.creditsRollOver,
        storage_bytes: b.storageBytes,
        provider_plan_id_monthly: b.providerPlanIdMonthly || null,
        provider_plan_id_yearly: b.providerPlanIdYearly || null,
        enterprise_info: b.enterpriseInfo,
        sort_order: b.sortOrder,
      }
      if (b.id) {
        const existing = unwrap(await ctx.admin.from('plans').select('id, is_free, slug').eq('id', b.id).maybeSingle()) as { id: string; is_free: boolean } | null
        if (!existing) throw new ApiError(404, 'not_found', 'That plan does not exist.')
        if (existing.is_free) {
          // the Free plan is the fallback for everyone: it stays enabled, is never sold, never enterprise and always costs nothing
          row.is_active = true
          row.subscribable = false
          row.is_enterprise = false
          row.monthly_price_cents = 0
          row.annual_price_cents = 0
          row.provider_plan_id_monthly = null
          row.provider_plan_id_yearly = null
        }
        // the id (slug) is stable once created: billing and code refer to it
        const { slug: _slug, ...update } = row
        const saved = write(await ctx.db.from('plans').update(update).eq('id', b.id).select('*').maybeSingle())
        if (!saved) throw new ApiError(404, 'not_found', 'That plan does not exist.')
        return { ok: true, plan: saved }
      }
      const created = write(await ctx.db.from('plans').insert(row).select('*').single())
      return { ok: true, plan: created }
    }

    case 'PUT features': {
      const b = await readJson(request, (v) => FeatureInput.parse(v))
      if (!isValidFeatureKey(b.key)) throw clientError('The feature id must be lowercase letters, numbers and underscores (2–49 characters).')
      const saved = write(await ctx.db.from('feature_registry').upsert({ key: b.key, label: b.label, description: b.description, category: b.category, supports_limit: b.supportsLimit, sort_order: b.sortOrder }, { onConflict: 'key' }).select('*').single())
      return { ok: true, feature: saved }
    }

    case 'PUT plan-features': {
      const b = await readJson(request, (v) => PlanFeatureInput.parse(v))
      if (!isValidFeatureKey(b.featureKey)) throw clientError('That feature id is not valid.')
      if (b.mode !== 'limited') b.limit = null
      if (b.mode === 'limited') {
        const feat = unwrap(await ctx.admin.from('feature_registry').select('supports_limit').eq('key', b.featureKey).maybeSingle()) as { supports_limit: boolean } | null
        if (!feat) throw clientError('That feature does not exist.')
        if (!feat.supports_limit) throw clientError('This feature cannot be limited: choose Included, Premium or Disabled.')
      }
      const saved = write(await ctx.db.from('plan_features').upsert({ plan_id: b.planId, feature_key: b.featureKey, mode: b.mode, limit_value: b.limit }, { onConflict: 'plan_id,feature_key' }).select('*').single())
      return { ok: true, planFeature: saved }
    }

    case 'PUT limits': {
      const b = await readJson(request, (v) => LimitInput.parse(v))
      const saved = write(await ctx.db.from('plan_limits').upsert({ plan_id: b.planId, limit_key: b.limitKey, value: b.value }, { onConflict: 'plan_id,limit_key' }).select('*').single())
      return { ok: true, limit: saved }
    }

    case 'PUT costs': {
      const b = await readJson(request, (v) => CostInput.parse(v))
      const saved = write(await ctx.db.from('ai_action_costs').upsert({ action_key: b.actionKey, label: b.label, description: b.description, feature_key: b.featureKey, credits: b.credits, is_active: b.isActive }, { onConflict: 'action_key' }).select('*').single())
      return { ok: true, cost: saved }
    }

    case 'PUT free-credits': {
      const b = await readJson(request, (v) => FreeInput.parse(v))
      const saved = write(
        await ctx.db.from('free_credit_settings').upsert({ id: true, enabled: b.enabled, recurring_enabled: b.recurringEnabled, credits_per_grant: b.creditsPerGrant, interval_hours: b.intervalHours, duration_days: b.durationDays, expire_unused: b.expireUnused, expiry_hours: b.expiryHours }, { onConflict: 'id' }).select('*').single(),
      )
      return { ok: true, freeSettings: saved }
    }

    case 'PUT pricing-page': {
      const b = await readJson(request, (v) => PricingPageInput.parse(v))
      const saved = write(
        await ctx.db.from('pricing_page_config').upsert({ id: true, headline: b.headline, subheadline: b.subheadline, monthly_label: b.monthlyLabel, yearly_label: b.yearlyLabel, yearly_note: b.yearlyNote, footer_note: b.footerNote, recommended_plan_id: b.recommendedPlanId }, { onConflict: 'id' }).select('id').single(),
      )
      return { ok: true, saved: !!saved }
    }

    case 'PUT plan-display': {
      const b = await readJson(request, (v) => PlanDisplayInput.parse(v))
      write(
        await ctx.db
          .from('plan_display')
          .upsert({ plan_id: b.planId, subtitle: b.subtitle, description: b.description, price_display_text: b.priceDisplayText?.trim() || null, billing_note: b.billingNote, badge_text: b.badgeText, cta_text: b.ctaText, visible: b.visible, highlighted: b.highlighted, custom_info: b.customInfo, features: b.features }, { onConflict: 'plan_id' })
          .select('plan_id')
          .single(),
      )
      return { ok: true }
    }

    case 'GET pricing-preview': {
      return { ok: true, pricing: await buildDraftSnapshot(ctx.admin) }
    }

    case 'POST pricing-publish': {
      // what is frozen is the editorial draft with its {tokens} intact; prices / credits / limits are read live on every page view
      const snapshot = await buildDraftSnapshot(ctx.admin, { raw: true })
      if (snapshot.cards.length === 0) throw clientError('Make at least one plan visible before publishing.')
      const now = new Date().toISOString()
      write(await ctx.db.from('pricing_page_config').update({ published_snapshot: { ...snapshot, publishedAt: now }, published_at: now, published_by: ctx.userId }).eq('id', true).select('id').single())
      return { ok: true, publishedAt: now }
    }

    case 'GET ai-health':
      return aiHealth(ctx, { recheck: url.searchParams.has('recheck') })

    case 'GET audit': {
      const limit = Math.min(Math.max(Number(url.searchParams.get('limit')) || 50, 1), 50)
      const offset = Math.min(Math.max(Number(url.searchParams.get('offset')) || 0, 0), 1_000_000)
      const entity = (url.searchParams.get('entity') ?? '').trim()
      if (entity && !/^[a-z][a-z0-9_]{0,48}$/.test(entity)) throw clientError('The entity filter is not valid.')
      let q = ctx.admin.from('owner_audit_logs').select('id, actor_email, action, entity, entity_id, previous_value, new_value, created_at', { count: 'exact' }).order('created_at', { ascending: false }).range(offset, offset + limit - 1)
      if (entity) q = q.eq('entity', entity)
      const res = await q
      if (res.error) throw new ApiError(500, 'db_error', 'Could not load the audit log.')
      return { ok: true, logs: res.data ?? [], total: res.count ?? 0 }
    }

    case 'GET users': {
      const limit = 25
      const page = Math.min(Math.max(Number(url.searchParams.get('page')) || 0, 0), 100_000)
      const term = likeTerm(url.searchParams.get('q') ?? '')
      let q = ctx.admin.from('profiles').select('id, email, full_name, created_at', { count: 'exact' }).order('created_at', { ascending: false }).range(page * limit, page * limit + limit - 1)
      if (term) q = q.ilike('email', `%${term}%`)
      const res = await q
      if (res.error) throw new ApiError(500, 'db_error', 'Could not load users.')
      const ids = (res.data ?? []).map((u) => u.id as string)
      const [subs, wallets, storage, roles] = ids.length
        ? await Promise.all([
            ctx.admin.from('user_subscriptions').select('user_id, status, billing_interval, current_period_end, plans(display_name)').in('user_id', ids).neq('status', 'pending').order('created_at', { ascending: false }),
            ctx.admin.from('credit_wallets').select('user_id, balance').in('user_id', ids),
            ctx.admin.from('storage_usage').select('user_id, used_bytes').in('user_id', ids),
            ctx.admin.from('user_roles').select('user_id, role').in('user_id', ids),
          ])
        : [{ data: [] }, { data: [] }, { data: [] }, { data: [] }]
      const firstSub = new Map<string, any>()
      for (const s of (subs.data ?? []) as any[]) if (!firstSub.has(s.user_id)) firstSub.set(s.user_id, s)
      const bal = new Map(((wallets.data ?? []) as any[]).map((w) => [w.user_id, w.balance]))
      const used = new Map(((storage.data ?? []) as any[]).map((w) => [w.user_id, w.used_bytes]))
      const role = new Map(((roles.data ?? []) as any[]).map((w) => [w.user_id, w.role]))
      return {
        ok: true,
        total: res.count ?? 0,
        pageSize: limit,
        users: (res.data ?? []).map((u) => {
          const s = firstSub.get(u.id as string)
          return { id: u.id, email: u.email, name: u.full_name, joinedAt: u.created_at, plan: s?.plans?.display_name ?? 'Free Forever', status: s?.status ?? 'none', interval: s?.billing_interval ?? null, periodEnd: s?.current_period_end ?? null, credits: bal.get(u.id as string) ?? 0, storageUsed: used.get(u.id as string) ?? 0, role: role.get(u.id as string) ?? 'user' }
        }),
      }
    }

    case 'GET webhooks': {
      const res = await ctx.admin.from('payment_webhook_events').select('id, provider, event_id, event_type, status, error, attempts, received_at, processed_at').order('received_at', { ascending: false }).limit(50)
      if (res.error) throw new ApiError(500, 'db_error', 'Could not load webhook events.')
      return { ok: true, events: res.data ?? [] }
    }

    default:
      throw new ApiError(404, 'not_found', 'Unknown owner endpoint.')
  }
}
