import type { GenerateWire, TransportFailure } from '#/genius/ai/wire'
import { type Ctx, requireUser } from './context'
import { commitCredits, releaseCredits, reserveCredits, type Reserved, type Usage } from './credits'
import { requireFeature } from './features'
import { ApiError } from './http'

/** Which cost row a Studio request is billed under. The credit amounts themselves live only in ai_action_costs. */
export function studioActionFor(wire: Pick<GenerateWire, 'operation' | 'kind' | 'mode'>): 'generation' | 'editing' | 'data_processing' {
  if (wire.operation === 'question' || wire.kind === 'answer' || wire.kind === 'queryspec') return 'data_processing'
  // the specialist agents of step two belong to the build: same cost row, and the same correlation id, so they ride on its charge
  if (wire.operation === 'new_build' && (wire.kind === 'blueprint' || wire.kind === 'extend')) return 'generation'
  return 'editing'
}

/** Steps of one run (repair loops) share a correlation id; later steps inside this window ride on the first charge. */
export const STUDIO_COVER_WINDOW_MS = 30 * 60_000

export type StudioGate = { ok: true; ctx: Ctx; reserved: Reserved; action: string } | { ok: false; failure: TransportFailure }

const failureCode = (e: ApiError): TransportFailure['code'] => {
  switch (e.code) {
    case 'unauthorized': return 'auth_required'
    case 'setup_required': return 'setup_required'
    case 'feature_unavailable': return 'feature_unavailable'
    case 'insufficient_credits': return 'insufficient_credits'
    case 'daily_limit_reached': return 'limit_reached'
    default: return 'unavailable'
  }
}

/** authenticate -> feature entitlement -> reserve credits. Nothing is charged until the model call succeeds (see finishStudio). */
export async function beginStudio(request: Request, wire: GenerateWire): Promise<StudioGate> {
  try {
    const ctx = await requireUser(request)
    const { gate } = await requireFeature(ctx, ctx.userId, 'studio_ai')
    const action = studioActionFor(wire)
    const reserved = await reserveCredits(ctx, {
      actionKey: action,
      idempotencyKey: `studio:${ctx.userId.slice(0, 8)}:${wire.correlationId}`,
      featureDailyLimit: gate.dailyLimit,
      coverRepeatsWithinMs: STUDIO_COVER_WINDOW_MS,
    })
    return { ok: true, ctx, reserved, action }
  } catch (e) {
    if (e instanceof ApiError) return { ok: false, failure: { ok: false, code: failureCode(e), message: `${e.message} Your CRM is unchanged.`, retryable: e.status >= 500, preservedRequest: wire.variable.request } }
    console.error('[studio] gate failed', e instanceof Error ? e.message : e)
    return { ok: false, failure: { ok: false, code: 'unavailable', message: 'Could not check your plan right now. Your CRM is unchanged.', retryable: true, preservedRequest: wire.variable.request } }
  }
}

/** Commit on success; release (no charge) on failure or when the client went away before receiving the result. */
export async function finishStudio(gate: Extract<StudioGate, { ok: true }>, outcome: 'success' | 'failed' | 'cancelled', usage: Usage = {}): Promise<void> {
  try {
    if (outcome === 'success') await commitCredits(gate.ctx, gate.reserved, usage)
    else await releaseCredits(gate.ctx, gate.reserved, outcome, usage)
  } catch (e) {
    console.error('[studio] could not settle credits', e instanceof Error ? e.message : e)
  }
}
