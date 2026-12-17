import type { SubscriptionStatus } from './entitlements'

/**
 * Provider-agnostic billing events and the subscription state machine. A provider adapter (src/server/billing/*) turns its own
 * webhook payload into a NormalizedBillingEvent; this module decides what that does to the subscription and whether credits are
 * granted. Pure, so every transition is unit-tested.
 */
export type BillingEventType = 'payment_succeeded' | 'payment_failed' | 'subscription_activated' | 'subscription_cancel_scheduled' | 'subscription_deactivated' | 'refund' | 'ignored'

export interface NormalizedBillingEvent {
  provider: string
  eventId: string
  type: BillingEventType
  providerPaymentId?: string
  providerSubscriptionId?: string
  providerPlanId?: string
  providerCustomerId?: string
  /** how we find our user: a reference we put on the checkout, the provider's user id, or a verified email */
  userRef: { checkoutRef?: string; email?: string; providerUserId?: string }
  occurredAt: string
  periodStart?: string
  periodEnd?: string
  cancelAtPeriodEnd?: boolean
  trialing?: boolean
}

export interface SubscriptionRow {
  status: SubscriptionStatus
  planId: string
  interval: 'monthly' | 'yearly'
  currentPeriodStart: string | null
  currentPeriodEnd: string | null
  cancelAtPeriodEnd: boolean
  cancelledAt: string | null
}

export type TransitionKind = 'new' | 'renewal' | 'upgrade' | 'downgrade' | 'plan_change' | 'payment_failed' | 'cancel_scheduled' | 'expired' | 'activated' | 'noop'

export interface Transition {
  next: SubscriptionRow | null
  kind: TransitionKind
  /** grant the plan's monthly credits (idempotent per payment) */
  grantCredits: boolean
}

export interface ResolvedPlan {
  planId: string
  interval: 'monthly' | 'yearly'
  /** monthly price in minor units, used only to tell an upgrade from a downgrade */
  rank: number
}

const entitled = (s: SubscriptionStatus | undefined) => s === 'active' || s === 'trialing' || s === 'past_due'

function addPeriod(from: Date, interval: 'monthly' | 'yearly'): Date {
  const d = new Date(from.getTime())
  if (interval === 'yearly') d.setUTCFullYear(d.getUTCFullYear() + 1)
  else d.setUTCMonth(d.getUTCMonth() + 1)
  return d
}

export function transition(prev: SubscriptionRow | null, prevRank: number, ev: NormalizedBillingEvent, plan: ResolvedPlan | null, now: Date = new Date()): Transition {
  const nowIso = now.toISOString()
  switch (ev.type) {
    case 'payment_succeeded': {
      if (!plan) return { next: prev, kind: 'noop', grantCredits: false }
      const start = ev.periodStart ?? ev.occurredAt
      const end = ev.periodEnd ?? addPeriod(new Date(start), plan.interval).toISOString()
      let kind: TransitionKind = 'new'
      if (prev && entitled(prev.status)) kind = prev.planId === plan.planId ? 'renewal' : plan.rank > prevRank ? 'upgrade' : plan.rank < prevRank ? 'downgrade' : 'plan_change'
      return {
        next: { status: 'active', planId: plan.planId, interval: plan.interval, currentPeriodStart: start, currentPeriodEnd: end, cancelAtPeriodEnd: ev.cancelAtPeriodEnd ?? false, cancelledAt: null },
        kind,
        grantCredits: true,
      }
    }
    case 'payment_failed': {
      if (!prev) return { next: null, kind: 'noop', grantCredits: false }
      // first failure: grace (past_due, access kept while the provider retries); a repeat failure: payment_failed (access ends)
      const status: SubscriptionStatus = prev.status === 'active' || prev.status === 'trialing' ? 'past_due' : prev.status === 'past_due' ? 'payment_failed' : prev.status
      return { next: { ...prev, status }, kind: 'payment_failed', grantCredits: false }
    }
    case 'subscription_activated': {
      if (!plan) return { next: prev, kind: 'noop', grantCredits: false }
      if (prev && entitled(prev.status) && prev.planId === plan.planId) return { next: prev, kind: 'noop', grantCredits: false }
      return {
        next: {
          status: ev.trialing ? 'trialing' : 'active',
          planId: plan.planId,
          interval: plan.interval,
          currentPeriodStart: ev.periodStart ?? prev?.currentPeriodStart ?? ev.occurredAt,
          currentPeriodEnd: ev.periodEnd ?? prev?.currentPeriodEnd ?? addPeriod(new Date(ev.occurredAt), plan.interval).toISOString(),
          cancelAtPeriodEnd: ev.cancelAtPeriodEnd ?? false,
          cancelledAt: null,
        },
        kind: 'activated',
        grantCredits: false, // credits only ever follow a confirmed payment
      }
    }
    case 'subscription_cancel_scheduled': {
      if (!prev) return { next: null, kind: 'noop', grantCredits: false }
      if (ev.cancelAtPeriodEnd === false) return { next: { ...prev, status: prev.status === 'cancelled' ? 'active' : prev.status, cancelAtPeriodEnd: false, cancelledAt: null }, kind: 'noop', grantCredits: false }
      return { next: { ...prev, status: 'cancelled', cancelAtPeriodEnd: true, cancelledAt: nowIso }, kind: 'cancel_scheduled', grantCredits: false }
    }
    case 'subscription_deactivated': {
      if (!prev) return { next: null, kind: 'noop', grantCredits: false }
      return { next: { ...prev, status: 'expired', currentPeriodEnd: prev.currentPeriodEnd && prev.currentPeriodEnd < nowIso ? prev.currentPeriodEnd : nowIso }, kind: 'expired', grantCredits: false }
    }
    default:
      return { next: prev, kind: 'noop', grantCredits: false }
  }
}

/** A cancelled subscription whose paid period has passed is expired. Used by the nightly sweep and when reading state. */
export function sweepExpired(row: SubscriptionRow, now: Date = new Date()): SubscriptionRow {
  if (row.status === 'cancelled' && row.currentPeriodEnd && new Date(row.currentPeriodEnd).getTime() <= now.getTime()) return { ...row, status: 'expired' }
  return row
}

/** Credits granted by a payment expire at the end of the paid period unless the plan rolls credits over. */
export function subscriptionCreditExpiry(periodEnd: string | null | undefined, rollOver: boolean, now: Date = new Date()): string | null {
  if (rollOver) return null
  const end = periodEnd ? new Date(periodEnd) : null
  if (!end || end.getTime() <= now.getTime()) return new Date(now.getTime() + 86_400_000).toISOString()
  return end.toISOString()
}
