import { describe, expect, it } from 'vitest'
import { formatMoney, priceDisplay, yearlyEquivalentCents, yearlySavingPercent } from '#/lib/pricingDisplay'
import { reorder } from '#/lib/pricingConfig'

const plus = { monthlyPriceCents: 700, annualPriceCents: 5988 }
const business = { monthlyPriceCents: 1500, annualPriceCents: 9588 }

describe('yearly price display', () => {
  it('Plus: $7/month, or $4.99/month equivalent always labelled billed yearly $59.88', () => {
    expect(priceDisplay(plus, 'monthly')).toMatchObject({ main: '$7', suffix: '/month', billing: 'billed monthly' })
    const y = priceDisplay(plus, 'yearly')
    expect(y.main).toBe('$4.99')
    expect(y.suffix).toBe('/month equivalent')
    expect(y.billing).toBe('billed yearly $59.88')
    expect(y.full).toBe('$4.99/month equivalent, billed yearly $59.88')
  })
  it('Business: $15/month, $7.99 equivalent billed yearly $95.88', () => {
    expect(priceDisplay(business, 'monthly').main).toBe('$15')
    const y = priceDisplay(business, 'yearly')
    expect(y.main).toBe('$7.99')
    expect(y.billing).toBe('billed yearly $95.88')
  })
  it('a yearly figure is never presented as a plain monthly charge', () => {
    expect(priceDisplay(plus, 'yearly').full).not.toMatch(/^\$4\.99\/month,/)
    expect(priceDisplay(plus, 'yearly').full).toContain('billed yearly')
  })
  it('free and custom plans', () => {
    expect(priceDisplay({ monthlyPriceCents: 0, annualPriceCents: 0 }, 'yearly')).toMatchObject({ main: '$0', billing: 'Free forever' })
    expect(priceDisplay({ monthlyPriceCents: null, annualPriceCents: null }, 'monthly')).toMatchObject({ main: 'Custom' })
  })
  it('a custom price text overrides the amount only', () => {
    expect(priceDisplay({ ...plus, priceDisplayText: 'From $5' }, 'yearly').main).toBe('From $5')
  })
  it('equivalent rounds down to the cent; saving is a whole percent', () => {
    expect(yearlyEquivalentCents(5988)).toBe(499)
    expect(yearlyEquivalentCents(9588)).toBe(799)
    expect(yearlySavingPercent(700, 5988)).toBe(29)
    expect(yearlySavingPercent(700, 8400)).toBe(0)
    expect(yearlySavingPercent(null, 100)).toBe(0)
  })
  it('formats money', () => {
    expect(formatMoney(700)).toBe('$7')
    expect(formatMoney(5988)).toBe('$59.88')
  })
})

describe('pricing row reorder', () => {
  it('moves an item without mutating the input', () => {
    const a = ['a', 'b', 'c', 'd']
    expect(reorder(a, 0, 2)).toEqual(['b', 'c', 'a', 'd'])
    expect(reorder(a, 3, 0)).toEqual(['d', 'a', 'b', 'c'])
    expect(a).toEqual(['a', 'b', 'c', 'd'])
  })
  it('ignores out-of-range and no-op moves', () => {
    expect(reorder(['a', 'b'], 0, 0)).toEqual(['a', 'b'])
    expect(reorder(['a', 'b'], 0, 5)).toEqual(['a', 'b'])
    expect(reorder(['a', 'b'], -1, 1)).toEqual(['a', 'b'])
  })
})
