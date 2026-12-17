import { describe, expect, it } from 'vitest'
import { checkQuota } from '#/lib/storageQuota'
import { resolveFeatureLabel, type PlanFacts } from '#/lib/pricingConfig'
import { ApiError, json, respond } from '#/server/http'
import { handleOwner } from '#/server/ownerApi'
import { checkLimit, loadEntitlements, requireFeature } from '#/server/features'
import { reserveCredits, resolveDailyLimit } from '#/server/credits'
import { buildDraftSnapshot, getPublicPricing, hasUnpublishedChanges, loadLiveFacts, materializeSnapshot, rawDraftSnapshot } from '#/server/pricing'
import { ctxFor, FakeDb, FREE_ID, GIB, jsonRequest, OWNER_ID, PLUS_ID, seedDb, USER_ID } from './fakeSupabase'

const owner = (db: FakeDb) => ctxFor(db, OWNER_ID, 'owner@example.com')
const user = (db: FakeDb) => ctxFor(db, USER_ID)
const put = (db: FakeDb, resource: string, body: unknown) => handleOwner(owner(db), 'PUT', resource, jsonRequest('PUT', resource, body)) as Promise<any>
const plusBody = (over: Record<string, unknown> = {}) => ({ id: PLUS_ID, slug: 'plus', displayName: 'Plus', description: 'More', isActive: true, isEnterprise: false, showOnPricing: true, subscribable: true, monthlyPriceCents: 700, annualPriceCents: 5988, currency: 'usd', monthlyCredits: 1000, creditsRollOver: false, storageBytes: 10 * GIB, providerPlanIdMonthly: 'plan_m', providerPlanIdYearly: 'plan_y', enterpriseInfo: '', sortOrder: 20, ...over })

describe('a saved per-plan credit amount is what every read path sees', () => {
  it('entitlements (what the account / billing pages and credit grants read) return the new monthly credits straight away', async () => {
    const db = seedDb()
    expect((await loadEntitlements(user(db), USER_ID)).plan.monthly_credits).toBe(1000)
    await put(db, 'plans', plusBody({ monthlyCredits: 2500 }))
    expect((await loadEntitlements(user(db), USER_ID)).plan.monthly_credits).toBe(2500)
  })

  it('the PUBLISHED pricing page shows the new credits and price even though the published snapshot holds the old ones', async () => {
    const db = seedDb()
    const before = await getPublicPricing(db as any)
    expect(before.published).toBe(true)
    expect(before.cards[0]!.features[0]!.label).toBe('1,000 credits every month')

    await put(db, 'plans', plusBody({ monthlyCredits: 2500, monthlyPriceCents: 900, annualPriceCents: 7900 }))

    const after = await getPublicPricing(db as any)
    expect(after.published).toBe(true) // still the published wording...
    const plus = after.cards.find((c) => c.slug === 'plus')!
    expect(plus.features[0]!.label).toBe('2,500 credits every month') // ...over live credits
    expect(plus.monthlyPriceCents).toBe(900) // ...and live prices (checkout charges these, so the page must show them)
    expect(plus.annualPriceCents).toBe(7900)
  })

  it('storage and limit tokens follow the saved plan too', async () => {
    const db = seedDb()
    await put(db, 'plans', plusBody({ storageBytes: 50 * GIB }))
    await put(db, 'limits', { planId: PLUS_ID, limitKey: 'daily_ai_operations', value: 42 })
    const plus = (await getPublicPricing(db as any)).cards.find((c) => c.slug === 'plus')!
    expect(plus.features.map((f) => f.label)).toEqual(['1,000 credits every month', '50 GB private file storage', 'Up to 42 AI actions a day'])
  })

  it('a plan that is disabled or hidden leaves the published page immediately', async () => {
    const db = seedDb()
    await put(db, 'plans', plusBody({ showOnPricing: false }))
    expect((await getPublicPricing(db as any)).cards).toHaveLength(0)
  })

  it('free-credit settings are read live for the {free_*} tokens', async () => {
    const db = seedDb()
    await put(db, 'free-credits', { enabled: true, recurringEnabled: true, creditsPerGrant: 8, intervalHours: 48, durationDays: 6, expireUnused: false, expiryHours: 72 })
    const live = await loadLiveFacts(db as any)
    expect(live.free).toEqual({ creditsPerGrant: 8, intervalHours: 48, durationDays: 6 })
    const free = (await buildDraftSnapshot(db as any)).cards.find((c) => c.slug === 'free')!
    expect(free.features[0]!.label).toBe('8 free credits every 2 days')
  })
})

describe('a saved limit is enforced on the very next request', () => {
  /** reserve_credits as the database does it for the daily cap: count today's reservations under the limit it was given */
  function ledgerRpc(db: FakeDb) {
    let used = 0
    db.rpcHandlers.reserve_credits = (a) => {
      if (a.p_daily_limit !== null && used >= a.p_daily_limit) return { ok: false, code: 'daily_limit_reached', limit: a.p_daily_limit, used }
      used++
      return { ok: true, duplicate: false, reservation_id: `r${used}`, amount: 3, status: 'reserved' }
    }
    return () => used
  }

  it('daily_ai_operations: the saved number is passed to the atomic reserve, and the next reservation past it is refused', async () => {
    const db = seedDb()
    ledgerRpc(db)
    await put(db, 'limits', { planId: PLUS_ID, limitKey: 'daily_ai_operations', value: 2 })
    expect(await resolveDailyLimit(user(db))).toBe(2)

    await reserveCredits(user(db), { actionKey: 'generation', idempotencyKey: 'k-0001' })
    await reserveCredits(user(db), { actionKey: 'generation', idempotencyKey: 'k-0002' })
    const passed = db.rpcCalls.filter((c) => c.fn === 'reserve_credits').map((c) => c.args.p_daily_limit)
    expect(passed).toEqual([2, 2])
    const err = await reserveCredits(user(db), { actionKey: 'generation', idempotencyKey: 'k-0003' }).catch((e) => e)
    expect(err).toBeInstanceOf(ApiError)
    expect(err).toMatchObject({ status: 429, code: 'daily_limit_reached' })
  })

  it('raising the limit lets the same user continue; clearing it (unlimited) passes null', async () => {
    const db = seedDb()
    ledgerRpc(db)
    await put(db, 'limits', { planId: PLUS_ID, limitKey: 'daily_ai_operations', value: 1 })
    await reserveCredits(user(db), { actionKey: 'generation', idempotencyKey: 'k-0001' })
    await expect(reserveCredits(user(db), { actionKey: 'generation', idempotencyKey: 'k-0002' })).rejects.toMatchObject({ code: 'daily_limit_reached' })

    await put(db, 'limits', { planId: PLUS_ID, limitKey: 'daily_ai_operations', value: 5 })
    await expect(reserveCredits(user(db), { actionKey: 'generation', idempotencyKey: 'k-0002' })).resolves.toMatchObject({ amount: 3 })

    await put(db, 'limits', { planId: PLUS_ID, limitKey: 'daily_ai_operations', value: null })
    await reserveCredits(user(db), { actionKey: 'generation', idempotencyKey: 'k-0004' })
    expect(db.rpcCalls.filter((c) => c.fn === 'reserve_credits').at(-1)!.args.p_daily_limit).toBeNull()
  })

  it('an explicit dailyLimit from the caller still wins (null = explicitly unlimited)', async () => {
    const db = seedDb()
    ledgerRpc(db)
    await reserveCredits(user(db), { actionKey: 'generation', idempotencyKey: 'k-0001', dailyLimit: null })
    expect(db.rpcCalls.find((c) => c.fn === 'reserve_credits')!.args.p_daily_limit).toBeNull()
  })

  it('files limit: checkLimit refuses the upload that would pass the saved number', async () => {
    const db = seedDb()
    await expect(checkLimit(user(db), USER_ID, 'files', 9)).resolves.toBeTruthy() // 5000 allowed on Plus
    await put(db, 'limits', { planId: PLUS_ID, limitKey: 'files', value: 10 })
    await expect(checkLimit(user(db), USER_ID, 'files', 9)).resolves.toBeTruthy() // the 10th file is fine
    await expect(checkLimit(user(db), USER_ID, 'files', 10)).rejects.toMatchObject({ status: 403, code: 'limit_reached' })
    await put(db, 'limits', { planId: PLUS_ID, limitKey: 'files', value: null })
    await expect(checkLimit(user(db), USER_ID, 'files', 10_000)).resolves.toBeTruthy()
  })

  it('storage: the saved plan size is the quota the upload check uses; max_file_bytes is the per-file cap', async () => {
    const db = seedDb()
    const tenGb = await loadEntitlements(user(db), USER_ID)
    expect(checkQuota({ usedBytes: 0, reservedBytes: 0, limitBytes: tenGb.plan.storage_bytes }, 20 * GIB).ok).toBe(false)

    await put(db, 'plans', plusBody({ storageBytes: 30 * GIB }))
    await put(db, 'limits', { planId: PLUS_ID, limitKey: 'max_file_bytes', value: 1000 })
    const ent = await loadEntitlements(user(db), USER_ID)
    expect(ent.plan.storage_bytes).toBe(30 * GIB)
    expect(checkQuota({ usedBytes: 0, reservedBytes: 0, limitBytes: ent.plan.storage_bytes }, 20 * GIB).ok).toBe(true)
    expect(checkQuota({ usedBytes: 0, reservedBytes: 0, limitBytes: ent.plan.storage_bytes }, 1001, ent.limits.max_file_bytes).ok).toBe(false)
  })

  it('feature matrix: a saved cell flips requireFeature on the next call, and a limited cell carries its new daily cap', async () => {
    const db = seedDb()
    await expect(requireFeature(user(db), USER_ID, 'studio_ai')).resolves.toMatchObject({ gate: { mode: 'free' } })
    await put(db, 'plan-features', { planId: PLUS_ID, featureKey: 'studio_ai', mode: 'limited', limit: 7 })
    await expect(requireFeature(user(db), USER_ID, 'studio_ai')).resolves.toMatchObject({ gate: { mode: 'limited', dailyLimit: 7 } })
    await put(db, 'plan-features', { planId: PLUS_ID, featureKey: 'studio_ai', mode: 'disabled', limit: null })
    await expect(requireFeature(user(db), USER_ID, 'studio_ai')).rejects.toMatchObject({ status: 403, code: 'feature_unavailable' })
  })
})

describe('draft vs published', () => {
  it('Publish freezes the wording with its {tokens}, not a typed-in number', async () => {
    const db = seedDb()
    await handleOwner(owner(db), 'POST', 'pricing-publish', jsonRequest('POST', 'pricing-publish', {}))
    const stored = db.tables.pricing_page_config![0]!.published_snapshot
    expect(stored.cards.find((c: any) => c.slug === 'plus').features[0].label).toBe('{credits} credits every month')
  })

  it('config reports whether there is something to publish (editorial edits only; price changes never need publishing)', async () => {
    const db = seedDb()
    const cfg = async () => (await handleOwner(owner(db), 'GET', 'config', jsonRequest('GET', 'config'))) as any
    // the seed's published snapshot predates the Free card, so the draft differs
    expect((await cfg()).pricingStatus.unpublished).toBe(true)
    await handleOwner(owner(db), 'POST', 'pricing-publish', jsonRequest('POST', 'pricing-publish', {}))
    expect((await cfg()).pricingStatus.unpublished).toBe(false)

    await put(db, 'plans', plusBody({ monthlyPriceCents: 1200, annualPriceCents: 9900, monthlyCredits: 4000 }))
    expect((await cfg()).pricingStatus.unpublished).toBe(false)

    await put(db, 'plan-display', { planId: PLUS_ID, subtitle: 'New wording', description: '', priceDisplayText: null, billingNote: '', badgeText: 'Most popular', ctaText: 'Choose Plus', visible: true, highlighted: false, customInfo: '', features: [] })
    expect((await cfg()).pricingStatus.unpublished).toBe(true)
  })

  it('hasUnpublishedChanges compares wording only', async () => {
    const db = seedDb()
    const live = await loadLiveFacts(db as any)
    const raw = rawDraftSnapshot(live, db.tables.plan_display as any, db.tables.pricing_page_config![0]!)
    expect(hasUnpublishedChanges(raw, raw)).toBe(false)
    expect(hasUnpublishedChanges(raw, null)).toBe(true)
    const priced = { ...raw, cards: raw.cards.map((c) => ({ ...c, monthlyPriceCents: 1 })) }
    expect(hasUnpublishedChanges(priced, raw)).toBe(false)
    const reworded = { ...raw, headline: 'Other' }
    expect(hasUnpublishedChanges(reworded, raw)).toBe(true)
  })

  it('materializeSnapshot ignores stale prices in a snapshot and drops plans that no longer exist', async () => {
    const db = seedDb()
    const live = await loadLiveFacts(db as any)
    const stale = { ...rawDraftSnapshot(live, db.tables.plan_display as any, null), cards: [{ ...rawDraftSnapshot(live, db.tables.plan_display as any, null).cards[1]!, monthlyPriceCents: 1 }, { ...rawDraftSnapshot(live, db.tables.plan_display as any, null).cards[1]!, planId: 'gone' }] }
    const out = materializeSnapshot(stale, live)
    expect(out.cards).toHaveLength(1)
    expect(out.cards[0]!.monthlyPriceCents).toBe(700)
  })
})

describe('feature-row tokens', () => {
  const facts: PlanFacts = { credits: 1500, storageBytes: 10 * GIB, limits: { daily_ai_operations: 300, files: null }, free: { creditsPerGrant: 5, intervalHours: 24, durationDays: 3 } }
  it('resolve credits, storage, limits and free-plan values', () => {
    expect(resolveFeatureLabel('{credits} credits', facts)).toBe('1,500 credits')
    expect(resolveFeatureLabel('{storage} storage', facts)).toBe('10 GB storage')
    expect(resolveFeatureLabel('{daily_ai_operations} a day, {files} files', facts)).toBe('300 a day, unlimited files')
    expect(resolveFeatureLabel('{free_credits} every {free_every} for {free_days} days', facts)).toBe('5 every day for 3 days')
    expect(resolveFeatureLabel('{free_every}', { ...facts, free: { ...facts.free, intervalHours: 12 } })).toBe('12 hours')
  })
  it('leave unknown tokens and plain text alone', () => {
    expect(resolveFeatureLabel('{nope} and {Credits} and 100% plain', facts)).toBe('{nope} and {Credits} and 100% plain')
  })
})

describe('owner API authorisation and validation', () => {
  const calls: [string, string, unknown?][] = [
    ['GET', 'me'], ['GET', 'config'], ['GET', 'audit'], ['GET', 'users'], ['GET', 'webhooks'], ['GET', 'pricing-preview'], ['POST', 'pricing-publish', {}],
    ['PUT', 'plans', plusBody()], ['PUT', 'features', { key: 'x_feature', label: 'X' }], ['PUT', 'plan-features', { planId: PLUS_ID, featureKey: 'studio_ai', mode: 'free', limit: null }],
    ['PUT', 'limits', { planId: PLUS_ID, limitKey: 'files', value: 1 }], ['PUT', 'costs', { actionKey: 'generation', label: 'g', credits: 99 }],
    ['PUT', 'free-credits', { enabled: false, recurringEnabled: false, creditsPerGrant: 0, intervalHours: 1, durationDays: 0, expireUnused: false, expiryHours: 1 }],
    ['PUT', 'pricing-page', { headline: 'Hacked' }], ['PUT', 'plan-display', { planId: PLUS_ID }], ['GET', 'does-not-exist'], ['DELETE', 'plans'],
  ]

  it('every action refuses a signed-in user who is not an owner, and changes nothing', async () => {
    const db = seedDb()
    const snapshot = JSON.stringify(db.tables)
    for (const [method, resource, body] of calls) {
      const err = await handleOwner(user(db), method, resource, jsonRequest(method === 'GET' ? 'GET' : method, resource, body)).catch((e) => e)
      expect(err, `${method} ${resource}`).toBeInstanceOf(ApiError)
      expect(err, `${method} ${resource}`).toMatchObject({ status: 403, code: 'forbidden' })
    }
    expect(JSON.stringify(db.tables)).toBe(snapshot)
  })

  it('the owner can call them (unknown endpoints are a 404, not a crash)', async () => {
    const db = seedDb()
    await expect(handleOwner(owner(db), 'GET', 'me', jsonRequest('GET', 'me'))).resolves.toEqual({ ok: true, owner: true })
    await expect(handleOwner(owner(db), 'GET', 'does-not-exist', jsonRequest('GET', 'x'))).rejects.toMatchObject({ status: 404 })
    await expect(handleOwner(owner(db), 'DELETE', 'plans', jsonRequest('DELETE', 'plans'))).rejects.toMatchObject({ status: 404 })
  })

  it('rejects invalid credit amounts, negative limits and malformed bodies with 400', async () => {
    const db = seedDb()
    await expect(put(db, 'plans', plusBody({ monthlyCredits: 150 }))).rejects.toMatchObject({ status: 400 })
    await expect(put(db, 'plans', plusBody({ monthlyCredits: 20000 }))).rejects.toMatchObject({ status: 400 })
    await expect(put(db, 'plans', plusBody({ monthlyPriceCents: -1 }))).rejects.toMatchObject({ status: 400 })
    await expect(put(db, 'plans', plusBody({ monthlyPriceCents: 700, annualPriceCents: 0 }))).rejects.toMatchObject({ status: 400 })
    await expect(put(db, 'limits', { planId: PLUS_ID, limitKey: 'files', value: -5 })).rejects.toMatchObject({ status: 400 })
    await expect(put(db, 'limits', { planId: 'not-a-uuid', limitKey: 'files', value: 5 })).rejects.toMatchObject({ status: 400 })
    await expect(put(db, 'limits', { planId: PLUS_ID, limitKey: 'Bad Key', value: 5 })).rejects.toMatchObject({ status: 400 })
    await expect(handleOwner(owner(db), 'PUT', 'plans', new Request('http://x/', { method: 'PUT', body: '{nope' }))).rejects.toMatchObject({ status: 400 })
    expect(db.tables.plans!.find((p) => p.id === PLUS_ID)!.monthly_credits).toBe(1000) // nothing was written
  })

  it('a limited cell needs a feature that supports limits', async () => {
    const db = seedDb()
    await expect(put(db, 'plan-features', { planId: PLUS_ID, featureKey: 'cloud_storage', mode: 'limited', limit: 3 })).rejects.toMatchObject({ status: 400 })
    await expect(put(db, 'plan-features', { planId: PLUS_ID, featureKey: 'nope_feature', mode: 'limited', limit: 3 })).rejects.toMatchObject({ status: 400 })
  })

  it('the free plan stays enabled, free and not for sale; the slug of an existing plan cannot change', async () => {
    const db = seedDb()
    const free = db.tables.plans!.find((p) => p.id === FREE_ID)!
    await put(db, 'plans', { ...plusBody(), id: FREE_ID, slug: 'free', displayName: 'Free Forever', isActive: false, subscribable: true, monthlyPriceCents: 500, annualPriceCents: 5000, providerPlanIdMonthly: 'plan_free', providerPlanIdYearly: null, monthlyCredits: 0 })
    expect(free).toMatchObject({ is_active: true, subscribable: false, monthly_price_cents: 0, annual_price_cents: 0, provider_plan_id_monthly: null })
    await put(db, 'plans', plusBody({ slug: 'renamed' }))
    expect(db.tables.plans!.find((p) => p.id === PLUS_ID)!.slug).toBe('plus')
  })

  it('a duplicate plan id gives a plain message, not a database constraint name', async () => {
    const db = seedDb()
    const err = await put(db, 'plans', { ...plusBody(), id: undefined, slug: 'plus' }).catch((e) => e)
    expect(err).toMatchObject({ status: 400 })
    expect(err.message).not.toMatch(/plans_slug_key|constraint/)
  })

  it('every owner / pricing / credits response is sent with Cache-Control: no-store', async () => {
    const res = await respond(async () => ({ ok: true }))
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(json({ ok: true }).headers.get('cache-control')).toBe('no-store')
    const err = await respond(async () => { throw new ApiError(403, 'forbidden', 'no') })
    expect(err.status).toBe(403)
    expect(err.headers.get('cache-control')).toBe('no-store')
  })
})
