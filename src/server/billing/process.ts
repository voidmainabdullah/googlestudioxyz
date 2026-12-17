import type { SupabaseClient } from '@supabase/supabase-js'
import { decideEvent, paymentGrantKey } from '#/lib/billingEvents'
import { transition, subscriptionCreditExpiry, type NormalizedBillingEvent, type ResolvedPlan, type SubscriptionRow, type Transition } from '#/lib/subscriptionState'

/**
 * Applies ONE verified billing event. Idempotent end to end: the event row is unique per (provider, event id), the subscription
 * update is a set-to-state (not an increment), and the credit grant has a deterministic key per payment. A retry of a half-done
 * event simply finishes the work. Callers must have verified the signature first; nothing here trusts the network.
 */
export interface ProcessResult {
  status: 'processed' | 'ignored' | 'duplicate' | 'failed'
  detail?: string
  kind?: Transition['kind']
  userId?: string
}

interface DbSub {
  id: string
  user_id: string
  plan_id: string
  billing_interval: 'monthly' | 'yearly'
  status: SubscriptionRow['status']
  current_period_start: string | null
  current_period_end: string | null
  cancel_at_period_end: boolean
  cancelled_at: string | null
  provider_subscription_id: string | null
}

interface PlanInfo {
  id: string
  monthly_credits: number
  credits_roll_over: boolean
  display_name: string
  monthly_price_cents: number | null
  provider_plan_id_monthly: string | null
  provider_plan_id_yearly: string | null
}

const toRow = (s: DbSub): SubscriptionRow => ({ status: s.status, planId: s.plan_id, interval: s.billing_interval, currentPeriodStart: s.current_period_start, currentPeriodEnd: s.current_period_end, cancelAtPeriodEnd: s.cancel_at_period_end, cancelledAt: s.cancelled_at })

async function finish(admin: SupabaseClient, eventRowId: string, patch: Record<string, unknown>) {
  await admin.from('payment_webhook_events').update({ ...patch, processed_at: new Date().toISOString() }).eq('id', eventRowId)
}

export async function processBillingEvent(admin: SupabaseClient, ev: NormalizedBillingEvent, rawPayload: unknown, now: Date = new Date()): Promise<ProcessResult> {
  // 1. record the event; a repeated id is a duplicate delivery
  const ins = await admin.from('payment_webhook_events').insert({ provider: ev.provider, event_id: ev.eventId, event_type: ev.type, payload: rawPayload ?? {} }).select('id').maybeSingle()
  let eventRowId = ins.data?.id as string | undefined
  if (!eventRowId) {
    const ex = await admin.from('payment_webhook_events').select('id, status, attempts').eq('provider', ev.provider).eq('event_id', ev.eventId).maybeSingle()
    if (!ex.data) throw new Error('could not record the webhook event')
    const decision = decideEvent(ex.data.status as 'received' | 'processed' | 'ignored' | 'failed')
    if (decision === 'duplicate') return { status: 'duplicate' }
    eventRowId = ex.data.id as string
    await admin.from('payment_webhook_events').update({ attempts: (ex.data.attempts as number) + 1, status: 'received', error: null }).eq('id', eventRowId)
  }

  try {
    if (ev.type === 'ignored' || ev.type === 'refund') {
      await finish(admin, eventRowId, { status: 'ignored' })
      return { status: 'ignored', detail: ev.type }
    }

    // 2. the plan this event is about (stored per plan as provider_plan_id_monthly / _yearly)
    let resolved: ResolvedPlan | null = null
    let planRow: PlanInfo | null = null
    if (ev.providerPlanId && /^[\w-]{3,80}$/.test(ev.providerPlanId)) {
      const { data } = await admin.from('plans').select('id, monthly_credits, credits_roll_over, display_name, monthly_price_cents, provider_plan_id_monthly, provider_plan_id_yearly').or(`provider_plan_id_monthly.eq.${ev.providerPlanId},provider_plan_id_yearly.eq.${ev.providerPlanId}`).limit(1)
      const p = data?.[0] as PlanInfo | undefined
      if (p) {
        planRow = p
        resolved = { planId: p.id, interval: p.provider_plan_id_yearly === ev.providerPlanId ? 'yearly' : 'monthly', rank: p.monthly_price_cents ?? 0 }
      }
    }

    // 3. the user: our checkout reference, an existing subscription of this provider, or a matching verified account email
    let sub: DbSub | null = null
    let userId: string | undefined
    if (ev.userRef.checkoutRef) {
      const { data } = await admin.from('user_subscriptions').select('*').eq('checkout_ref', ev.userRef.checkoutRef).maybeSingle()
      if (data) {
        sub = data as DbSub
        userId = sub.user_id
      }
    }
    if (!userId && ev.providerSubscriptionId) {
      const { data } = await admin.from('user_subscriptions').select('*').eq('provider', ev.provider).eq('provider_subscription_id', ev.providerSubscriptionId).maybeSingle()
      if (data) {
        sub = data as DbSub
        userId = sub.user_id
      }
    }
    if (!userId && ev.userRef.email) {
      const { data } = await admin.from('profiles').select('id').eq('email', ev.userRef.email).limit(2)
      if (data?.length === 1) userId = data[0]!.id as string
    }
    if (!userId) {
      await finish(admin, eventRowId, { status: 'failed', error: 'user_not_resolved' })
      return { status: 'failed', detail: 'user_not_resolved' }
    }
    if (!sub || sub.status === 'pending' || sub.status === 'expired') {
      // prefer the user's current entitled subscription (an upgrade changes it in place), else the pending checkout row
      const { data } = await admin.from('user_subscriptions').select('*').eq('user_id', userId).in('status', ['active', 'trialing', 'past_due', 'payment_failed', 'cancelled', 'pending']).order('created_at', { ascending: false }).limit(5)
      const rows = (data ?? []) as DbSub[]
      sub = rows.find((r) => ['active', 'trialing', 'past_due', 'payment_failed'].includes(r.status)) ?? sub ?? rows.find((r) => r.status === 'pending') ?? rows[0] ?? null
    }

    // 4. state machine
    let prevRank = 0
    if (sub) {
      const { data } = await admin.from('plans').select('monthly_price_cents').eq('id', sub.plan_id).maybeSingle()
      prevRank = (data?.monthly_price_cents as number | null) ?? 0
    }
    const t = transition(sub ? toRow(sub) : null, prevRank, ev, resolved, now)
    if (ev.type === 'payment_succeeded' && !resolved) {
      await finish(admin, eventRowId, { status: 'failed', error: 'plan_not_mapped', user_id: userId })
      return { status: 'failed', detail: 'plan_not_mapped', userId }
    }

    let subscriptionId = sub?.id
    if (t.next) {
      const fields = {
        plan_id: t.next.planId,
        billing_interval: t.next.interval,
        status: t.next.status,
        provider: ev.provider,
        provider_plan_id: ev.providerPlanId ?? null,
        provider_customer_id: ev.providerCustomerId ?? null,
        provider_subscription_id: ev.providerSubscriptionId ?? sub?.provider_subscription_id ?? null,
        current_period_start: t.next.currentPeriodStart,
        current_period_end: t.next.currentPeriodEnd,
        cancel_at_period_end: t.next.cancelAtPeriodEnd,
        cancelled_at: t.next.cancelledAt,
      }
      if (sub) {
        const { error } = await admin.from('user_subscriptions').update(fields).eq('id', sub.id)
        if (error) throw new Error(`subscription update failed: ${error.message}`)
      } else {
        const { data, error } = await admin.from('user_subscriptions').insert({ user_id: userId, ...fields }).select('id').single()
        if (error) throw new Error(`subscription insert failed: ${error.message}`)
        subscriptionId = data.id as string
      }
    }

    // 5. credits follow a CONFIRMED payment only, once per payment
    if (t.grantCredits && planRow && planRow.monthly_credits > 0 && t.next) {
      const key = paymentGrantKey(ev.provider, ev.providerPaymentId ?? ev.eventId)
      const { error } = await admin.rpc('grant_credits', {
        p_user: userId,
        p_amount: planRow.monthly_credits,
        p_source: 'subscription',
        p_reason: `${planRow.display_name} ${t.next.interval} credits`,
        p_idempotency_key: key,
        p_expires_at: subscriptionCreditExpiry(t.next.currentPeriodEnd, planRow.credits_roll_over, now),
        p_metadata: { event_id: ev.eventId, kind: t.kind },
        p_subscription_id: subscriptionId ?? null,
      })
      if (error) throw new Error(`credit grant failed: ${error.message}`)
    }

    await finish(admin, eventRowId, { status: t.kind === 'noop' ? 'ignored' : 'processed', user_id: userId, subscription_id: subscriptionId ?? null, error: null })
    return { status: t.kind === 'noop' ? 'ignored' : 'processed', kind: t.kind, userId }
  } catch (e) {
    const message = e instanceof Error ? e.message.slice(0, 300) : 'unknown error'
    await finish(admin, eventRowId, { status: 'failed', error: message })
    throw e
  }
}


/**
 * Durable-first path: stores the verified event and nothing else. The database trigger (payment_webhook_events_outbox)
 * enqueues it to PGMQ in the same transaction, and the queue consumer calls processBillingEvent later. A redelivery of the
 * same (provider, event id) hits the unique constraint and is acknowledged as a duplicate.
 */
export async function persistBillingEvent(admin: SupabaseClient, ev: NormalizedBillingEvent, rawPayload: unknown): Promise<'stored' | 'duplicate'> {
  const { error } = await admin.from('payment_webhook_events').insert({ provider: ev.provider, event_id: ev.eventId, event_type: ev.type, payload: rawPayload ?? {} })
  if (!error) return 'stored'
  if (error.code === '23505') return 'duplicate'
  throw new Error(`could not store the webhook event: ${error.message}`)
}
