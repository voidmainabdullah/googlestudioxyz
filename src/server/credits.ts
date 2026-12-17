import type { Ctx } from './context'
import { type Entitlements, loadEntitlements } from './features'
import { ApiError } from './http'

/** Thin, typed wrappers over the credit SQL functions (supabase/migrations/0003_credits.sql). Only the service role may call them. */
export interface Wallet {
  balance: number
  reserved: number
  available: number
  lifetime_granted: number
  lifetime_consumed: number
  upcoming_expirations: { expires_at: string; amount: number }[]
}

type Rpc = { data: unknown; error: { message: string } | null }
function check(res: Rpc, what: string): Record<string, any> {
  if (res.error) {
    console.error(`[credits] ${what}:`, res.error.message)
    throw new ApiError(500, 'db_error', 'The credit system is not available right now. Please try again.')
  }
  return (res.data ?? {}) as Record<string, any>
}

/** Lazy claim path: issues any free grants that are due. Safe to call on every request (idempotent). */
export async function claimFreeCredits(ctx: Pick<Ctx, 'admin' | 'userId'>) {
  check(await ctx.admin.rpc('claim_free_credits', { p_user: ctx.userId }), 'claim_free_credits')
}

export async function getWallet(ctx: Pick<Ctx, 'admin' | 'userId'>): Promise<Wallet> {
  await claimFreeCredits(ctx)
  // expire anything past its date so the balance is honest
  check(await ctx.admin.rpc('expire_credits', { p_user: ctx.userId }), 'expire_credits')
  return check(await ctx.admin.rpc('get_wallet', { p_user: ctx.userId }), 'get_wallet') as Wallet
}

/** The plan limit that caps total AI operations per day (set per plan in /owner > Limits; empty = unlimited). */
export const DAILY_AI_LIMIT_KEY = 'daily_ai_operations'

export interface ReserveOptions {
  actionKey: string
  idempotencyKey: string
  /**
   * Per-day cap on all AI operations, enforced atomically inside reserve_credits. Left undefined, it is read from the user's
   * CURRENT plan (plan_limits.daily_ai_operations) at reservation time, so an owner edit applies to the very next request.
   * Pass null to mean "explicitly unlimited".
   */
  dailyLimit?: number | null
  featureDailyLimit?: number | null
  /** entitlements the caller already loaded for this request (saves a lookup) */
  entitlements?: Entitlements
  /** a repeat of the same idempotency key inside this window (ms) is "covered" by the first charge instead of being rejected */
  coverRepeatsWithinMs?: number
}

export interface Reserved {
  reservationId: string | null
  amount: number
  /** true when this request rides on an earlier reservation of the same operation and must not be charged again */
  covered: boolean
}

/** The user's daily AI-operation cap from their effective plan right now (null = unlimited / not set). Read fresh on every call. */
export async function resolveDailyLimit(ctx: Pick<Ctx, 'admin' | 'userId'>, entitlements?: Entitlements): Promise<number | null> {
  const ent = entitlements ?? (await loadEntitlements(ctx, ctx.userId))
  const v = ent.limits[DAILY_AI_LIMIT_KEY]
  return v === undefined || v === null ? null : Number(v)
}

export async function reserveCredits(ctx: Pick<Ctx, 'admin' | 'userId'>, o: ReserveOptions): Promise<Reserved> {
  await claimFreeCredits(ctx)
  const dailyLimit = o.dailyLimit !== undefined ? o.dailyLimit : (await resolveDailyLimit(ctx, o.entitlements))
  let key = o.idempotencyKey
  for (let attempt = 0; attempt < 6; attempt++) {
    const r = check(
      await ctx.admin.rpc('reserve_credits', { p_user: ctx.userId, p_action_key: o.actionKey, p_idempotency_key: key, p_daily_limit: dailyLimit, p_feature_daily_limit: o.featureDailyLimit ?? null }),
      'reserve_credits',
    )
    if (r.ok && !r.duplicate) return { reservationId: r.reservation_id, amount: r.amount, covered: false }
    if (r.ok && r.duplicate) {
      if (r.status === 'released') {
        key = `${o.idempotencyKey}:r${attempt + 1}` // the earlier attempt failed and was refunded: this is a fresh attempt
        continue
      }
      const age = Date.now() - new Date(r.created_at as string).getTime()
      if (o.coverRepeatsWithinMs && age <= o.coverRepeatsWithinMs) return { reservationId: null, amount: 0, covered: true }
      throw new ApiError(409, 'duplicate_operation', 'That operation was already processed.')
    }
    switch (r.code) {
      case 'insufficient_credits':
        throw new ApiError(402, 'insufficient_credits', `Not enough credits: this needs ${r.required} and you have ${r.available}.`, { available: r.available, required: r.required })
      case 'daily_limit_reached':
      case 'feature_daily_limit_reached':
        throw new ApiError(429, 'daily_limit_reached', `You have reached today's usage limit for your plan (${r.limit}). It resets at midnight UTC, or you can upgrade.`, { limit: r.limit })
      case 'unknown_action':
        throw new ApiError(500, 'action_not_configured', `The cost for "${o.actionKey}" is not configured or is switched off.`)
      default:
        throw new ApiError(500, 'db_error', 'The credit system is not available right now. Please try again.')
    }
  }
  throw new ApiError(409, 'duplicate_operation', 'That operation was already processed.')
}

export interface Usage {
  model?: string
  input_tokens?: number
  output_tokens?: number
  latency_ms?: number
  metadata?: Record<string, unknown>
}

export async function commitCredits(ctx: Pick<Ctx, 'admin' | 'userId'>, r: Reserved, usage: Usage = {}) {
  if (r.covered || !r.reservationId) return { charged: 0 }
  const out = check(await ctx.admin.rpc('commit_credits', { p_user: ctx.userId, p_reservation_id: r.reservationId, p_usage: usage }), 'commit_credits')
  return { charged: (out.charged as number | undefined) ?? 0 }
}

export async function releaseCredits(ctx: Pick<Ctx, 'admin' | 'userId'>, r: Reserved, outcome: 'failed' | 'cancelled' = 'failed', usage: Usage = {}) {
  if (r.covered || !r.reservationId) return
  try {
    await ctx.admin.rpc('release_credits', { p_user: ctx.userId, p_reservation_id: r.reservationId, p_outcome: outcome, p_usage: usage })
  } catch (e) {
    // a reservation we could not release expires on its own (TTL) and never charges; log and carry on
    console.error('[credits] release failed', e instanceof Error ? e.message : e)
  }
}

export async function getActionCosts(ctx: Pick<Ctx, 'admin'>) {
  const { data, error } = await ctx.admin.from('ai_action_costs').select('action_key, label, description, feature_key, credits, is_active').order('action_key')
  if (error) throw new ApiError(500, 'db_error', 'The database request failed. Please try again.')
  return data ?? []
}
