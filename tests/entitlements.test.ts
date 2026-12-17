import { describe, expect, it } from 'vitest'
import { checkLimitValue, effectivePlanId, resolveFeature, type FeatureCell } from '#/lib/entitlements'
import { CREDIT_OPTIONS, isValidFeatureKey, isValidPlanCredits, isValidSlug, validatePlanDraft } from '#/lib/planValidation'

describe('feature gate resolution', () => {
  const matrix: Record<string, FeatureCell> = { a: { mode: 'free' }, b: { mode: 'premium' }, c: { mode: 'disabled' }, d: { mode: 'limited', limit: 3 }, e: { mode: 'limited', limit: null } }
  it('free and premium cells are allowed on the plan that has them', () => {
    expect(resolveFeature(matrix, 'a')).toMatchObject({ allowed: true, mode: 'free' })
    expect(resolveFeature(matrix, 'b')).toMatchObject({ allowed: true, mode: 'premium' })
  })
  it('disabled and unknown features are refused', () => {
    expect(resolveFeature(matrix, 'c')).toMatchObject({ allowed: false, reason: 'not_in_plan' })
    expect(resolveFeature(matrix, 'nope')).toMatchObject({ allowed: false, reason: 'unknown_feature' })
  })
  it('limited features carry their daily cap and stop at it', () => {
    expect(resolveFeature(matrix, 'd', 2)).toEqual({ allowed: true, mode: 'limited', dailyLimit: 3 })
    expect(resolveFeature(matrix, 'd', 3)).toMatchObject({ allowed: false, reason: 'daily_limit_reached' })
    expect(resolveFeature(matrix, 'e', 9999).allowed).toBe(true)
  })
  it('generic limits: null is unlimited', () => {
    expect(checkLimitValue(null, 50)).toEqual({ allowed: true, remaining: null })
    expect(checkLimitValue(5, 4)).toEqual({ allowed: true, remaining: 1 })
    expect(checkLimitValue(5, 5)).toEqual({ allowed: false, remaining: 0 })
  })
})

describe('which plan applies', () => {
  const now = new Date('2026-06-01T00:00:00Z')
  const sub = (status: any, end?: string) => ({ planId: 'plus', status, currentPeriodEnd: end })
  it('active, trialing and past_due keep the paid plan', () => {
    for (const s of ['active', 'trialing', 'past_due']) expect(effectivePlanId(sub(s), 'free', now)).toBe('plus')
  })
  it('cancelled keeps access only until the paid period ends', () => {
    expect(effectivePlanId(sub('cancelled', '2026-06-10T00:00:00Z'), 'free', now)).toBe('plus')
    expect(effectivePlanId(sub('cancelled', '2026-05-30T00:00:00Z'), 'free', now)).toBe('free')
  })
  it('pending, expired, failed and no subscription fall back to free', () => {
    for (const s of ['pending', 'expired', 'payment_failed']) expect(effectivePlanId(sub(s), 'free', now)).toBe('free')
    expect(effectivePlanId(null, 'free', now)).toBe('free')
  })
})

describe('plan credit allocation validation', () => {
  it('accepts 0 and 100..10000 in steps of 100', () => {
    for (const n of [0, 100, 200, 1000, 9900, 10000]) expect(isValidPlanCredits(n)).toBe(true)
    expect(CREDIT_OPTIONS).toHaveLength(100)
    expect(CREDIT_OPTIONS[0]).toBe(100)
    expect(CREDIT_OPTIONS.at(-1)).toBe(10000)
  })
  it('rejects everything else', () => {
    for (const n of [-100, 1, 50, 99, 150, 10100, 10001, 1.5, Number.NaN, '100' as any, null as any]) expect(isValidPlanCredits(n)).toBe(false)
  })
  it('a plan draft reports every problem in plain words', () => {
    const ok = { slug: 'plus', displayName: 'Plus', monthlyPriceCents: 700, annualPriceCents: 5988, monthlyCredits: 1000, storageBytes: 10 * 1024 ** 3 }
    expect(validatePlanDraft(ok)).toEqual([])
    const bad = validatePlanDraft({ ...ok, slug: 'Bad Slug', displayName: ' ', monthlyCredits: 150, monthlyPriceCents: -1, storageBytes: -5 })
    expect(bad.length).toBeGreaterThanOrEqual(5)
    expect(bad.join(' ')).toMatch(/steps of 100/)
  })
  it('validates ids', () => {
    expect(isValidSlug('plus-2')).toBe(true)
    expect(isValidSlug('X')).toBe(false)
    expect(isValidFeatureKey('bulk_export')).toBe(true)
    expect(isValidFeatureKey('Bulk')).toBe(false)
  })
})
