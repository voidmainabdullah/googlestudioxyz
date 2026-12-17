import { describe, expect, it } from 'vitest'
import { CreditLedger } from '#/lib/creditLedger'
import { freeGrantSchedule, DEFAULT_FREE_CREDIT_CONFIG } from '#/lib/creditSchedule'
import { subscriptionCreditExpiry, type NormalizedBillingEvent } from '#/lib/subscriptionState'
import { diffDraft, draftFromConfig, type OwnerDraft } from '#/pages/owner/draft'
import type { OwnerConfig } from '#/pages/owner/shared'
import { processBillingEvent } from '#/server/billing/process'
import { loadEntitlements } from '#/server/features'
import { handleOwner } from '#/server/ownerApi'
import { ctxFor, FakeDb, jsonRequest, OWNER_ID, PLUS_ID, seedDb, USER_ID } from './fakeSupabase'

const owner = (db: FakeDb) => ctxFor(db, OWNER_ID, 'owner@example.com')
const get = (db: FakeDb, resource: string) => handleOwner(owner(db), 'GET', resource, jsonRequest('GET', resource)) as Promise<any>
const put = (db: FakeDb, resource: string, body: unknown) => handleOwner(owner(db), 'PUT', resource, jsonRequest('PUT', resource, body)) as Promise<any>

/** What the console does on "Save all": send every change the diff lists, then read the config back. */
async function saveAll(db: FakeDb, edit: (d: OwnerDraft) => OwnerDraft) {
  const before = (await get(db, 'config')) as OwnerConfig
  const base = draftFromConfig(before)
  const changes = diffDraft(base, edit(structuredClone(base)))
  for (const c of changes) {
    expect(c.problems, c.label).toEqual([])
    await put(db, c.resource, c.body)
  }
  const after = (await get(db, 'config')) as OwnerConfig
  return { changes, base, after, afterDraft: draftFromConfig(after) }
}

const payment = (over: Partial<NormalizedBillingEvent> = {}): NormalizedBillingEvent => ({
  provider: 'whop', eventId: 'evt_1', type: 'payment_succeeded', providerPaymentId: 'pay_1', providerSubscriptionId: 'sub_1', providerPlanId: 'plan_m', userRef: {}, occurredAt: '2026-06-01T00:00:00.000Z', periodStart: '2026-06-01T00:00:00.000Z', periodEnd: '2026-07-01T00:00:00.000Z', ...over,
})

function billingDb() {
  const db = seedDb()
  db.tables.user_subscriptions![0]!.provider_subscription_id = 'sub_1'
  db.tables.payment_webhook_events = []
  const base = db.uniqueViolation
  // the table is unique per (provider, event_id): the database refuses a repeated delivery
  db.uniqueViolation = (t, row, rows) => (t === 'payment_webhook_events' && rows.some((r) => r.provider === row.provider && r.event_id === row.event_id) ? 'duplicate key value violates unique constraint' : (base?.(t, row, rows) ?? null))
  // grant_credits as the database does it: once per idempotency key, recorded in a real ledger
  const ledger = new CreditLedger()
  db.rpcHandlers.grant_credits = (a) => {
    ledger.grant(a.p_amount, a.p_source, a.p_idempotency_key, Date.parse('2026-06-01T00:00:00Z'), { expiresAt: a.p_expires_at ? Date.parse(a.p_expires_at) : null })
    return {}
  }
  return { db, ledger }
}

describe('Save all: every edited field is written and reads back identical', () => {
  it('plan, limits, features, costs, free credits and pricing text round-trip through the owner API', async () => {
    const db = seedDb()
    const { changes, afterDraft } = await saveAll(db, (d) => {
      const p = d.plans[PLUS_ID]!
      p.displayName = 'Plus Pro'
      p.monthly = '9.50'
      p.annual = '90'
      p.credits = 2500
      p.storageGb = '25'
      p.rollOver = true
      d.limits[`${PLUS_ID}:daily_ai_operations`] = 77
      d.limits[`${PLUS_ID}:files`] = null
      d.matrix[`${PLUS_ID}:studio_ai`] = { mode: 'limited', limit: 12 }
      d.costs.generation!.credits = 7
      d.free = { ...d.free, creditsPerGrant: 9, intervalHours: 12, durationDays: 4 }
      d.page = { ...d.page, headline: 'Choose a plan' }
      d.display[PLUS_ID] = { ...d.display[PLUS_ID]!, badge: 'Best value', highlighted: true, features: [...d.display[PLUS_ID]!.features.slice().reverse(), { uid: 'new', icon: 'Check', label: 'Priority support', highlight: true }] }
      return d
    })
    expect(changes.length).toBeGreaterThanOrEqual(8)
    const plus = afterDraft.plans[PLUS_ID]!
    expect(plus).toMatchObject({ displayName: 'Plus Pro', monthly: '9.5', annual: '90', credits: 2500, storageGb: '25', rollOver: true })
    expect(afterDraft.limits[`${PLUS_ID}:daily_ai_operations`]).toBe(77)
    expect(afterDraft.limits[`${PLUS_ID}:files`]).toBeNull()
    expect(afterDraft.matrix[`${PLUS_ID}:studio_ai`]).toEqual({ mode: 'limited', limit: 12 })
    expect(afterDraft.costs.generation!.credits).toBe(7)
    expect(afterDraft.free).toMatchObject({ creditsPerGrant: 9, intervalHours: 12, durationDays: 4 })
    expect(afterDraft.page.headline).toBe('Choose a plan')
    const shown = afterDraft.display[PLUS_ID]!
    expect(shown).toMatchObject({ badge: 'Best value', highlighted: true })
    expect(shown.features.map((f) => f.label)).toEqual(['Up to {daily_ai_operations} AI actions a day', '{storage} private file storage', '{credits} credits every month', 'Priority support'])
  })

  it('after saving, a second diff against the saved config is empty (nothing is left "unsaved")', async () => {
    const db = seedDb()
    const { after, afterDraft } = await saveAll(db, (d) => { d.plans[PLUS_ID]!.credits = 3000; d.display[PLUS_ID]!.badge = 'Hot'; return d })
    expect(diffDraft(draftFromConfig(after), afterDraft)).toEqual([])
  })
})

describe('a changed plan credit amount reaches the ledger', () => {
  it('the next verified payment grants the NEW monthly credits, not the old ones', async () => {
    const { db, ledger } = billingDb()
    await saveAll(db, (d) => { d.plans[PLUS_ID]!.credits = 2500; return d })

    const r = await processBillingEvent(db as any, payment(), {}, new Date('2026-06-01T00:00:00Z'))
    expect(r.status).toBe('processed')
    const grant = db.rpcCalls.find((c) => c.fn === 'grant_credits')!
    expect(grant.args).toMatchObject({ p_amount: 2500, p_source: 'subscription', p_user: USER_ID })
    expect(ledger.balance(Date.parse('2026-06-02T00:00:00Z'))).toBe(2500)
  })

  it('credits that were granted before the edit keep their value; a retried webhook does not grant twice', async () => {
    const { db, ledger } = billingDb()
    const now = new Date('2026-06-01T00:00:00Z')
    await processBillingEvent(db as any, payment(), {}, now)
    await saveAll(db, (d) => { d.plans[PLUS_ID]!.credits = 5000; return d })
    expect(ledger.balance(now.getTime())).toBe(1000)

    expect((await processBillingEvent(db as any, payment(), {}, now)).status).toBe('duplicate')
    expect(db.rpcCalls.filter((c) => c.fn === 'grant_credits')).toHaveLength(1)

    // next month's payment is a new payment id and grants the new amount
    await processBillingEvent(db as any, payment({ eventId: 'evt_2', providerPaymentId: 'pay_2', periodStart: '2026-07-01T00:00:00.000Z', periodEnd: '2026-08-01T00:00:00.000Z' }), {}, new Date('2026-07-01T00:00:00Z'))
    expect(db.rpcCalls.filter((c) => c.fn === 'grant_credits').map((c) => c.args.p_amount)).toEqual([1000, 5000])
  })

  it('"credits roll over" decides whether a grant expires with the paid period', async () => {
    const { db } = billingDb()
    await saveAll(db, (d) => { d.plans[PLUS_ID]!.rollOver = true; return d })
    await processBillingEvent(db as any, payment(), {}, new Date('2026-06-01T00:00:00Z'))
    expect(db.rpcCalls.find((c) => c.fn === 'grant_credits')!.args.p_expires_at).toBeNull()
    expect(subscriptionCreditExpiry('2026-07-01T00:00:00Z', false, new Date('2026-06-01T00:00:00Z'))).toBe('2026-07-01T00:00:00.000Z')
  })

  it('a plan set to 0 credits grants nothing', async () => {
    const { db } = billingDb()
    await saveAll(db, (d) => { d.plans[PLUS_ID]!.credits = 0; return d })
    await processBillingEvent(db as any, payment(), {}, new Date('2026-06-01T00:00:00Z'))
    expect(db.rpcCalls.some((c) => c.fn === 'grant_credits')).toBe(false)
  })

  it('the user\'s entitlements show the new credits and storage immediately', async () => {
    const db = seedDb()
    await saveAll(db, (d) => { d.plans[PLUS_ID]!.credits = 4000; d.plans[PLUS_ID]!.storageGb = '40'; d.limits[`${PLUS_ID}:daily_ai_operations`] = 9; return d })
    const ent = await loadEntitlements(ctxFor(db, USER_ID), USER_ID)
    expect(ent.plan.monthly_credits).toBe(4000)
    expect(ent.plan.storage_bytes).toBe(40 * 1024 ** 3)
    expect(ent.limits.daily_ai_operations).toBe(9)
  })
})

describe('free-plan credit settings reach the grant schedule', () => {
  it('the saved amount / interval / duration decide the grants a new account receives', async () => {
    const db = seedDb()
    const { afterDraft } = await saveAll(db, (d) => { d.free = { ...d.free, creditsPerGrant: 4, intervalHours: 12, durationDays: 2 }; return d })
    const f = afterDraft.free
    const sched = freeGrantSchedule({ ...DEFAULT_FREE_CREDIT_CONFIG, enabled: f.enabled, recurringEnabled: f.recurringEnabled, creditsPerGrant: f.creditsPerGrant, intervalHours: f.intervalHours, durationDays: f.durationDays, expireUnused: f.expireUnused, expiryHours: f.expiryHours }, 'u1', new Date(0))
    expect(sched.length).toBeGreaterThan(1)
    expect(sched.every((g) => g.amount === 4)).toBe(true)
    expect(sched.at(-1)!.at.getTime() - sched[0]!.at.getTime()).toBeLessThanOrEqual(2 * 86_400_000)
  })
})
