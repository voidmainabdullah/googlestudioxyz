/**
 * Feature-gate resolution, shared by the server guard (requireFeature / checkLimit) and the UI. Pure: it takes the plan matrix
 * and the subscription state and says whether something is allowed. The server reads the matrix from the database; the UI only
 * uses the answer to explain, it never decides.
 */
export type FeatureMode = 'free' | 'premium' | 'disabled' | 'limited'
export type SubscriptionStatus = 'pending' | 'active' | 'trialing' | 'past_due' | 'payment_failed' | 'cancelled' | 'expired'

export interface FeatureCell {
  mode: FeatureMode
  /** for `limited`: operations per day; null/undefined = no number set */
  limit?: number | null
}

export interface SubscriptionState {
  planId: string
  status: SubscriptionStatus
  currentPeriodEnd?: string | Date | null
}

/**
 * Which plan applies right now. active / trialing / past_due keep access (past_due is a grace period while the payment is retried);
 * a cancelled subscription keeps access until its paid period ends; everything else falls back to the free plan.
 */
export function effectivePlanId(sub: SubscriptionState | null | undefined, freePlanId: string, now: Date = new Date()): string {
  if (!sub) return freePlanId
  if (sub.status === 'active' || sub.status === 'trialing' || sub.status === 'past_due') return sub.planId
  if (sub.status === 'cancelled' && sub.currentPeriodEnd && new Date(sub.currentPeriodEnd).getTime() > now.getTime()) return sub.planId
  return freePlanId
}

export type GateReason = 'not_in_plan' | 'unknown_feature' | 'daily_limit_reached'
export interface GateResult {
  allowed: boolean
  mode: FeatureMode | 'unknown'
  /** the daily cap that applies, if any */
  dailyLimit: number | null
  reason?: GateReason
}

/** Resolve one feature for one plan. A missing matrix cell means the feature is not part of that plan. */
export function resolveFeature(matrix: Readonly<Record<string, FeatureCell | undefined>>, featureKey: string, usedToday = 0): GateResult {
  const cell = matrix[featureKey]
  if (!cell) return { allowed: false, mode: 'unknown', dailyLimit: null, reason: 'unknown_feature' }
  if (cell.mode === 'disabled') return { allowed: false, mode: 'disabled', dailyLimit: null, reason: 'not_in_plan' }
  if (cell.mode === 'limited') {
    const limit = cell.limit ?? null
    if (limit !== null && usedToday >= limit) return { allowed: false, mode: 'limited', dailyLimit: limit, reason: 'daily_limit_reached' }
    return { allowed: true, mode: 'limited', dailyLimit: limit }
  }
  return { allowed: true, mode: cell.mode, dailyLimit: null }
}

/** Generic numeric limit check: null limit = unlimited. */
export function checkLimitValue(limit: number | null | undefined, used: number, adding = 1): { allowed: boolean; remaining: number | null } {
  if (limit === null || limit === undefined) return { allowed: true, remaining: null }
  return { allowed: used + adding <= limit, remaining: Math.max(limit - used, 0) }
}

export const FEATURE_MODE_LABEL: Record<FeatureMode, string> = { free: 'Included', premium: 'Premium', disabled: 'Not available', limited: 'Limited' }
