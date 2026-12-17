import { describe, expect, it } from 'vitest'
import { decideEvent, eventUniqueKey, paymentGrantKey, safeEqual, standardWebhookSignature, verifyStandardWebhook } from '#/lib/billingEvents'
import { CreditLedger } from '#/lib/creditLedger'
import { sweepExpired, subscriptionCreditExpiry, transition, type NormalizedBillingEvent, type ResolvedPlan, type SubscriptionRow } from '#/lib/subscriptionState'
import { parseWhopEvent } from '#/server/billing/whop'

const SECRET = 'whsec_' + btoa('super-secret-signing-key')
const NOW = Date.parse('2026-03-01T12:00:00Z')

async function signed(body: string, over: Partial<{ id: string; ts: string; secret: string }> = {}) {
  const id = over.id ?? 'msg_1'
  const ts = over.ts ?? String(Math.floor(NOW / 1000))
  const sig = await standardWebhookSignature(over.secret ?? SECRET, id, ts, body)
  return { id, timestamp: ts, signature: `v1,${sig}` }
}

describe('webhook signature verification', () => {
  const body = JSON.stringify({ type: 'payment.succeeded', id: 'evt_1' })
  it('accepts a correctly signed, fresh request', async () => {
    expect(await verifyStandardWebhook({ secret: SECRET, headers: await signed(body), body, now: NOW })).toEqual({ ok: true })
  })
  it('rejects a tampered body, a wrong secret and a missing secret', async () => {
    const h = await signed(body)
    expect(await verifyStandardWebhook({ secret: SECRET, headers: h, body: body + ' ', now: NOW })).toEqual({ ok: false, reason: 'bad_signature' })
    expect(await verifyStandardWebhook({ secret: 'whsec_' + btoa('other'), headers: h, body, now: NOW })).toEqual({ ok: false, reason: 'bad_signature' })
    expect(await verifyStandardWebhook({ secret: undefined, headers: h, body, now: NOW })).toEqual({ ok: false, reason: 'no_secret' })
  })
  it('rejects missing headers and stale (replayed) timestamps', async () => {
    expect(await verifyStandardWebhook({ secret: SECRET, headers: { id: 'x' }, body, now: NOW })).toEqual({ ok: false, reason: 'missing_headers' })
    const old = await signed(body, { ts: String(Math.floor(NOW / 1000) - 3600) })
    expect(await verifyStandardWebhook({ secret: SECRET, headers: old, body, now: NOW })).toEqual({ ok: false, reason: 'stale_timestamp' })
  })
  it('accepts one valid signature among several', async () => {
    const h = await signed(body)
    expect(await verifyStandardWebhook({ secret: SECRET, headers: { ...h, signature: `v1,AAAA ${h.signature}` }, body, now: NOW })).toEqual({ ok: true })
  })
  it('compares in constant time and handles unequal lengths', () => {
    expect(safeEqual('abc', 'abc')).toBe(true)
    expect(safeEqual('abc', 'abd')).toBe(false)
    expect(safeEqual('abc', 'abcd')).toBe(false)
  })
})

describe('Whop event parsing', () => {
  it('maps a payment to a normalised event, reading our checkout reference', () => {
    const ev = parseWhopEvent(JSON.stringify({ id: 'evt_9', type: 'payment.succeeded', timestamp: '2026-03-01T10:00:00Z', data: { id: 'pay_1', plan: { id: 'plan_plus_m' }, user: { id: 'user_w', email: 'A@B.com' }, metadata: { genicrm_ref: 'ref-1' }, renewal_period_end: '2026-04-01T10:00:00Z' } }))
    expect(ev).toMatchObject({ provider: 'whop', eventId: 'evt_9', type: 'payment_succeeded', providerPaymentId: 'pay_1', providerPlanId: 'plan_plus_m', userRef: { checkoutRef: 'ref-1', email: 'a@b.com' } })
    expect(ev?.periodEnd).toBe('2026-04-01T10:00:00.000Z')
  })
  it('returns null for unknown types, missing ids and garbage (never a wrong activation)', () => {
    expect(parseWhopEvent('{"id":"1","type":"something.else"}')).toBeNull()
    expect(parseWhopEvent('{"type":"payment.succeeded"}')).toBeNull()
    expect(parseWhopEvent('not json')).toBeNull()
  })
})

describe('webhook idempotency', () => {
  it('first delivery processes, repeats are duplicates, failed ones are retried', () => {
    expect(decideEvent(undefined)).toBe('process')
    expect(decideEvent('processed')).toBe('duplicate')
    expect(decideEvent('ignored')).toBe('duplicate')
    expect(decideEvent('failed')).toBe('retry')
    expect(decideEvent('received')).toBe('retry')
  })
  it('keys are namespaced per provider', () => {
    expect(eventUniqueKey('whop', 'evt_1')).not.toBe(eventUniqueKey('other', 'evt_1'))
    expect(paymentGrantKey('whop', 'pay_1')).toBe('sub:whop:pay_1')
  })

  /** A miniature of processBillingEvent built from the same pure pieces: a retried webhook must not grant credits twice. */
  it('replaying the same payment event grants the monthly credits exactly once', () => {
    const seen = new Map<string, 'processed'>()
    const ledger = new CreditLedger()
    const deliver = (ev: NormalizedBillingEvent) => {
      const k = eventUniqueKey(ev.provider, ev.eventId)
      if (decideEvent(seen.get(k)) === 'duplicate') return 'duplicate'
      ledger.grant(1000, 'plan', paymentGrantKey(ev.provider, ev.providerPaymentId!), NOW)
      seen.set(k, 'processed')
      return 'processed'
    }
    const ev: NormalizedBillingEvent = { provider: 'whop', eventId: 'evt_1', type: 'payment_succeeded', providerPaymentId: 'pay_1', userRef: {}, occurredAt: new Date(NOW).toISOString() }
    expect([deliver(ev), deliver(ev), deliver(ev)]).toEqual(['processed', 'duplicate', 'duplicate'])
    expect(ledger.balance(NOW)).toBe(1000)
    // even if the event row were lost, the per-payment grant key still blocks a double grant
    const again = { ...ev, eventId: 'evt_1_retry_new_id' }
    deliver(again)
    expect(ledger.balance(NOW)).toBe(1000)
  })
})

describe('subscription state machine', () => {
  const plus: ResolvedPlan = { planId: 'plus', interval: 'monthly', rank: 700 }
  const business: ResolvedPlan = { planId: 'business', interval: 'monthly', rank: 1500 }
  const pay = (over: Partial<NormalizedBillingEvent> = {}): NormalizedBillingEvent => ({ provider: 'whop', eventId: 'e', type: 'payment_succeeded', providerPaymentId: 'p', userRef: {}, occurredAt: '2026-03-01T00:00:00Z', ...over })
  const active = (planId: string): SubscriptionRow => ({ status: 'active', planId, interval: 'monthly', currentPeriodStart: '2026-02-01T00:00:00Z', currentPeriodEnd: '2026-03-01T00:00:00Z', cancelAtPeriodEnd: false, cancelledAt: null })
  const now = new Date(NOW)

  it('new subscription: a confirmed payment activates it and grants credits', () => {
    const t = transition(null, 0, pay(), plus, now)
    expect(t).toMatchObject({ kind: 'new', grantCredits: true, next: { status: 'active', planId: 'plus', interval: 'monthly' } })
    expect(t.next?.currentPeriodEnd).toBe('2026-04-01T00:00:00.000Z')
  })
  it('yearly plans get a one-year period', () => {
    const t = transition(null, 0, pay(), { planId: 'plus', interval: 'yearly', rank: 700 }, now)
    expect(t.next?.currentPeriodEnd).toBe('2027-03-01T00:00:00.000Z')
  })
  it('renewal, upgrade and downgrade are told apart', () => {
    expect(transition(active('plus'), 700, pay(), plus, now).kind).toBe('renewal')
    expect(transition(active('plus'), 700, pay(), business, now).kind).toBe('upgrade')
    expect(transition(active('business'), 1500, pay(), plus, now).kind).toBe('downgrade')
  })
  it('activation alone never grants credits (only a confirmed payment does)', () => {
    const t = transition(null, 0, pay({ type: 'subscription_activated' }), plus, now)
    expect(t).toMatchObject({ kind: 'activated', grantCredits: false })
  })
  it('a payment for an unknown plan changes nothing', () => {
    expect(transition(null, 0, pay(), null, now)).toMatchObject({ next: null, kind: 'noop', grantCredits: false })
  })
  it('failed payment: grace (past_due) first, then payment_failed; no credits', () => {
    const first = transition(active('plus'), 700, pay({ type: 'payment_failed' }), plus, now)
    expect(first.next?.status).toBe('past_due')
    const second = transition(first.next, 700, pay({ type: 'payment_failed' }), plus, now)
    expect(second.next?.status).toBe('payment_failed')
    expect(second.grantCredits).toBe(false)
  })
  it('cancellation keeps the paid period, then the sweep expires it', () => {
    const c = transition(active('plus'), 700, pay({ type: 'subscription_cancel_scheduled', cancelAtPeriodEnd: true }), plus, now)
    expect(c.next).toMatchObject({ status: 'cancelled', cancelAtPeriodEnd: true })
    const row = { ...c.next!, currentPeriodEnd: '2026-03-02T00:00:00Z' }
    expect(sweepExpired(row, new Date('2026-03-01T13:00:00Z')).status).toBe('cancelled')
    expect(sweepExpired(row, new Date('2026-03-02T00:00:01Z')).status).toBe('expired')
  })
  it('un-cancelling restores the subscription', () => {
    const cancelled = { ...active('plus'), status: 'cancelled' as const, cancelAtPeriodEnd: true, cancelledAt: '2026-03-01T00:00:00Z' }
    expect(transition(cancelled, 700, pay({ type: 'subscription_cancel_scheduled', cancelAtPeriodEnd: false }), plus, now).next).toMatchObject({ status: 'active', cancelAtPeriodEnd: false })
  })
  it('deactivation expires it', () => {
    expect(transition(active('plus'), 700, pay({ type: 'subscription_deactivated' }), plus, now).next?.status).toBe('expired')
  })
  it('subscription credits expire with the paid period unless the plan rolls over', () => {
    expect(subscriptionCreditExpiry('2026-04-01T00:00:00Z', false, now)).toBe('2026-04-01T00:00:00.000Z')
    expect(subscriptionCreditExpiry('2026-04-01T00:00:00Z', true, now)).toBeNull()
  })
})
