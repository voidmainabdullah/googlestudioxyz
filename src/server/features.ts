import { checkLimitValue, effectivePlanId, resolveFeature, type FeatureCell, type FeatureMode, type GateResult, type SubscriptionState } from '#/lib/entitlements'
import type { Ctx } from './context'
import { ApiError } from './http'

/**
 * Backend feature gate. Every server function that does feature work calls requireFeature(); hiding a button in the UI is
 * never the only protection. Reads the plan matrix from the database on each call (cheap, and always current).
 */
export interface PlanRow {
  id: string
  slug: string
  display_name: string
  is_free: boolean
  is_enterprise: boolean
  monthly_credits: number
  storage_bytes: number
  monthly_price_cents: number | null
  annual_price_cents: number | null
  credits_roll_over: boolean
}

export interface Entitlements {
  plan: PlanRow
  features: Record<string, FeatureCell>
  limits: Record<string, number | null>
  subscription: { id: string; status: string; billing_interval: 'monthly' | 'yearly'; current_period_end: string | null; cancel_at_period_end: boolean; plan_id: string; provider: string | null } | null
}

const PLAN_COLS = 'id, slug, display_name, is_free, is_enterprise, monthly_credits, storage_bytes, monthly_price_cents, annual_price_cents, credits_roll_over'

type Db = Pick<Ctx, 'admin'>

export async function loadEntitlements(db: Db, userId: string): Promise<Entitlements> {
  const [{ data: subs, error: subErr }, { data: free, error: freeErr }] = await Promise.all([
    db.admin.from('user_subscriptions').select('id, plan_id, status, billing_interval, current_period_end, cancel_at_period_end, provider').eq('user_id', userId).order('created_at', { ascending: false }).limit(5),
    db.admin.from('plans').select('id').eq('is_free', true).limit(1),
  ])
  if (subErr || freeErr || !free?.[0]) throw new ApiError(500, 'db_error', 'Plans are not set up yet. Run the database migrations (docs/SETUP.md).')
  const freeId = free[0].id as string
  const now = new Date()
  // the newest subscription that currently entitles the user (or the newest one, for display)
  const rows = (subs ?? []) as Entitlements['subscription'][]
  const entitled = rows.find((s) => s && effectivePlanId({ planId: s.plan_id, status: s.status as SubscriptionState['status'], currentPeriodEnd: s.current_period_end }, freeId, now) !== freeId) ?? null
  const planId = entitled ? entitled.plan_id : freeId
  const [{ data: plan, error: planErr }, { data: feats }, { data: lims }] = await Promise.all([
    db.admin.from('plans').select(PLAN_COLS).eq('id', planId).single(),
    db.admin.from('plan_features').select('feature_key, mode, limit_value').eq('plan_id', planId),
    db.admin.from('plan_limits').select('limit_key, value').eq('plan_id', planId),
  ])
  if (planErr || !plan) throw new ApiError(500, 'db_error', 'Plans are not set up yet. Run the database migrations (docs/SETUP.md).')
  const features: Record<string, FeatureCell> = {}
  for (const f of (feats ?? []) as { feature_key: string; mode: FeatureMode; limit_value: number | null }[]) features[f.feature_key] = { mode: f.mode, limit: f.limit_value }
  const limits: Record<string, number | null> = {}
  for (const l of (lims ?? []) as { limit_key: string; value: number | null }[]) limits[l.limit_key] = l.value
  return { plan: plan as PlanRow, features, limits, subscription: entitled ?? rows[0] ?? null }
}

/**
 * requireFeature(userId, featureKey): throws 403 when the user's plan does not include the feature. For `limited` features the
 * per-day cap is returned so the credit reservation can enforce it atomically (reserve_credits counts under a row lock).
 */
export async function requireFeature(db: Db, userId: string, featureKey: string, entitlements?: Entitlements): Promise<{ gate: GateResult; entitlements: Entitlements }> {
  const ent = entitlements ?? (await loadEntitlements(db, userId))
  const gate = resolveFeature(ent.features, featureKey)
  if (!gate.allowed) {
    const message = gate.reason === 'unknown_feature' ? 'That feature is not available on your plan.' : `${ent.plan.display_name} does not include this feature. Upgrade your plan to use it.`
    throw new ApiError(403, 'feature_unavailable', message, { feature: featureKey, plan: ent.plan.slug })
  }
  return { gate, entitlements: ent }
}

/** checkLimit(userId, limitKey, used): throws 403 when adding one more would pass the plan's limit (null limit = unlimited). */
export async function checkLimit(db: Db, userId: string, limitKey: string, used: number, adding = 1, entitlements?: Entitlements): Promise<Entitlements> {
  const ent = entitlements ?? (await loadEntitlements(db, userId))
  const limit = ent.limits[limitKey]
  const res = checkLimitValue(limit === undefined ? null : limit, used, adding)
  if (!res.allowed) throw new ApiError(403, 'limit_reached', `You have reached the ${limitKey.replace(/_/g, ' ')} limit of your ${ent.plan.display_name} plan (${limit}).`, { limit: limitKey, max: limit })
  return ent
}
