import { verifyStandardWebhook } from '#/lib/billingEvents'
import type { BillingEventType, NormalizedBillingEvent } from '#/lib/subscriptionState'
import type { BillingAdapter } from './types'

/**
 * Whop adapter. Webhooks are signed with the Standard Webhooks scheme (headers webhook-id / webhook-timestamp /
 * webhook-signature) using WHOP_WEBHOOK_SECRET. Plan mapping: plans.provider_plan_id_monthly / _yearly hold the Whop plan ids
 * (plan_…). The payload field names below follow Whop's v1 webhook format; the parser reads every field defensively, so an
 * unexpected shape yields "ignored" (never a wrong activation). Verify against a real event once credentials exist (docs/SETUP.md).
 */
const EVENT_MAP: Record<string, BillingEventType> = {
  'payment.succeeded': 'payment_succeeded',
  'payment_succeeded': 'payment_succeeded',
  'payment.failed': 'payment_failed',
  'payment_failed': 'payment_failed',
  'membership.activated': 'subscription_activated',
  'membership_activated': 'subscription_activated',
  'membership.deactivated': 'subscription_deactivated',
  'membership_deactivated': 'subscription_deactivated',
  'membership.cancel_at_period_end_changed': 'subscription_cancel_scheduled',
  'membership_cancel_at_period_end_changed': 'subscription_cancel_scheduled',
  'refund.created': 'refund',
}

type Json = Record<string, any>
const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined)
const iso = (v: unknown): string | undefined => {
  if (typeof v === 'number') return new Date(v > 1e12 ? v : v * 1000).toISOString()
  if (typeof v === 'string' && v) {
    const t = Date.parse(v)
    return Number.isFinite(t) ? new Date(t).toISOString() : undefined
  }
  return undefined
}

export function parseWhopEvent(rawBody: string): NormalizedBillingEvent | null {
  let body: Json
  try {
    body = JSON.parse(rawBody) as Json
  } catch {
    return null
  }
  const type = EVENT_MAP[String(body.type ?? body.action ?? '')]
  const data: Json = (body.data && typeof body.data === 'object' ? body.data : {}) as Json
  const eventId = str(body.id) ?? str(data.id)
  if (!type || !eventId) return null
  const membership: Json = (data.membership && typeof data.membership === 'object' ? data.membership : {}) as Json
  const isMembershipEvent = type.startsWith('subscription_')
  const metadata: Json = { ...(membership.metadata ?? {}), ...(data.metadata ?? {}) }
  return {
    provider: 'whop',
    eventId,
    type,
    providerPaymentId: type.startsWith('payment_') ? str(data.id) : undefined,
    providerSubscriptionId: isMembershipEvent ? str(data.id) : (str(membership.id) ?? str(data.membership_id)),
    providerPlanId: str(data.plan?.id) ?? str(data.plan_id) ?? str(membership.plan?.id) ?? str(membership.plan_id),
    providerCustomerId: str(data.user?.id) ?? str(data.user_id) ?? str(membership.user?.id),
    userRef: {
      checkoutRef: str(metadata.genicrm_ref),
      email: str(data.user?.email)?.toLowerCase() ?? str(data.email)?.toLowerCase() ?? str(membership.user?.email)?.toLowerCase(),
      providerUserId: str(data.user?.id) ?? str(data.user_id),
    },
    occurredAt: iso(body.timestamp) ?? iso(data.paid_at) ?? iso(data.created_at) ?? new Date().toISOString(),
    periodStart: iso(data.renewal_period_start) ?? iso(membership.renewal_period_start),
    periodEnd: iso(data.renewal_period_end) ?? iso(membership.renewal_period_end),
    cancelAtPeriodEnd: typeof data.cancel_at_period_end === 'boolean' ? data.cancel_at_period_end : undefined,
    trialing: data.status === 'trialing' || membership.status === 'trialing',
  }
}

export const whopAdapter: BillingAdapter = {
  id: 'whop',
  missing: (c) => (c.whopWebhookSecret ? [] : ['WHOP_WEBHOOK_SECRET']),
  verifyWebhook: (config, headers, rawBody) =>
    verifyStandardWebhook({
      secret: config.whopWebhookSecret,
      headers: { id: headers.get('webhook-id'), timestamp: headers.get('webhook-timestamp'), signature: headers.get('webhook-signature') },
      body: rawBody,
    }),
  parseEvent: parseWhopEvent,
  async createCheckout(config, input, f = fetch) {
    // With an API key we create a checkout configuration that carries our reference as metadata (attribution by reference).
    if (config.whopApiKey) {
      const res = await f('https://api.whop.com/api/v1/checkout_configurations', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${config.whopApiKey}` },
        body: JSON.stringify({ plan_id: input.providerPlanId, redirect_url: input.returnUrl, metadata: { genicrm_ref: input.checkoutRef, genicrm_user_id: input.user.id } }),
      })
      if (!res.ok) throw new Error(`Whop checkout configuration failed (${res.status})`)
      const out = (await res.json()) as { purchase_url?: string }
      if (!out.purchase_url) throw new Error('Whop did not return a checkout URL')
      return { url: out.purchase_url }
    }
    // Without one, send the buyer to the plan's hosted checkout; the webhook then attributes the payment by email.
    const url = new URL(`https://whop.com/checkout/${encodeURIComponent(input.providerPlanId)}/`)
    if (input.user.email) url.searchParams.set('email', input.user.email)
    return { url: url.toString() }
  },
  manageUrl: (c) => c.billingManageUrl || 'https://whop.com/@me/settings/memberships/',
}
