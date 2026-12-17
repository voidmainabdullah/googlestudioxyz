import { describe, expect, it } from 'vitest'
import { DEFAULT_FREE_CREDIT_CONFIG, dueFreeGrants, freeGrantSchedule, nextFreeGrantAt, totalFreeCredits } from '#/lib/creditSchedule'
import { CreditLedger } from '#/lib/creditLedger'

const H = 3_600_000
const T0 = new Date('2026-01-01T00:00:00Z')
const at = (hours: number) => new Date(T0.getTime() + hours * H)

describe('Free Forever grant schedule', () => {
  const cfg = DEFAULT_FREE_CREDIT_CONFIG
  const issue = (hours: number, issued = new Set<string>()) => dueFreeGrants(cfg, 'u1', T0, at(hours), issued)

  it('defaults: 5 credits at signup, +24h and +48h, 15 in total', () => {
    const s = freeGrantSchedule(cfg, 'u1', T0)
    expect(s.map((g) => (g.at.getTime() - T0.getTime()) / H)).toEqual([0, 24, 48])
    expect(s.every((g) => g.amount === 5)).toBe(true)
    expect(totalFreeCredits(cfg)).toBe(15)
  })

  it('grants only what is due at each moment', () => {
    expect(issue(0)).toHaveLength(1)
    expect(issue(23.99)).toHaveLength(1)
    expect(issue(24)).toHaveLength(2)
    expect(issue(48)).toHaveLength(3)
  })

  it('gives nothing new after 72 hours, however late the claim is', () => {
    expect(issue(72)).toHaveLength(3)
    expect(issue(24 * 365)).toHaveLength(3)
    const all = new Set(freeGrantSchedule(cfg, 'u1', T0).map((g) => g.idempotencyKey))
    expect(issue(24 * 365, all)).toHaveLength(0)
    expect(nextFreeGrantAt(cfg, 'u1', T0, at(100), all)).toBeNull()
  })

  it('claiming twice never duplicates a grant', () => {
    const first = issue(30)
    const issued = new Set(first.map((g) => g.idempotencyKey))
    expect(issue(30, issued)).toHaveLength(0)
    expect(issue(50, issued).map((g) => g.index)).toEqual([2])
  })

  it('is configurable: amount, interval, duration, recurring switch, expiry', () => {
    expect(totalFreeCredits({ ...cfg, creditsPerGrant: 10, intervalHours: 12, durationDays: 2 })).toBe(40)
    expect(freeGrantSchedule({ ...cfg, recurringEnabled: false }, 'u', T0)).toHaveLength(1)
    expect(freeGrantSchedule({ ...cfg, enabled: false }, 'u', T0)).toHaveLength(0)
    expect(freeGrantSchedule({ ...cfg, creditsPerGrant: 0 }, 'u', T0)).toHaveLength(0)
    const exp = freeGrantSchedule({ ...cfg, expireUnused: true, expiryHours: 10 }, 'u', T0)
    expect(exp[1].expiresAt?.getTime()).toBe(at(34).getTime())
    expect(freeGrantSchedule(cfg, 'u', T0)[0].expiresAt).toBeNull()
  })

  it('uses stable idempotency keys per user and slot', () => {
    expect(freeGrantSchedule(cfg, 'abc', T0).map((g) => g.idempotencyKey)).toEqual(['free:abc:0', 'free:abc:1', 'free:abc:2'])
  })
})

describe('credit ledger: reserve, commit, release', () => {
  const now = 1_000_000
  const funded = () => {
    const l = new CreditLedger()
    l.grant(10, 'free', 'g1', now)
    return l
  }

  it('reserve holds credits without spending them; commit spends; release gives back', () => {
    const l = funded()
    const r = l.reserve('op1', 3, now)
    expect(r.ok && r.reservation.amount).toBe(3)
    expect(l.balance(now)).toBe(10)
    expect(l.available(now)).toBe(7)
    const rid = (r as any).reservation.id
    expect(l.commit(rid, now)).toMatchObject({ ok: true, charged: 3 })
    expect(l.balance(now)).toBe(7)
    const r2 = l.reserve('op2', 4, now) as any
    expect(l.release(r2.reservation.id).ok).toBe(true)
    expect(l.balance(now)).toBe(7)
    expect(l.available(now)).toBe(7)
  })

  it('never goes negative: an over-sized reservation is refused', () => {
    const l = funded()
    expect(l.reserve('big', 11, now)).toMatchObject({ ok: false, code: 'insufficient_credits', available: 10 })
    l.reserve('a', 6, now)
    expect(l.reserve('b', 5, now)).toMatchObject({ ok: false, available: 4 })
    expect(l.balance(now)).toBeGreaterThanOrEqual(0)
  })

  it('is idempotent: the same key reserves once, commit and release repeat safely', () => {
    const l = funded()
    const a = l.reserve('same', 2, now) as any
    const b = l.reserve('same', 2, now) as any
    expect(b.duplicate).toBe(true)
    expect(b.reservation.id).toBe(a.reservation.id)
    expect(l.reserved()).toBe(2)
    expect(l.commit(a.reservation.id, now).charged).toBe(2)
    expect(l.commit(a.reservation.id, now)).toMatchObject({ ok: true, duplicate: true })
    expect(l.balance(now)).toBe(8)
    expect(l.release(a.reservation.id)).toMatchObject({ ok: false, code: 'already_committed' })
  })

  it('a released reservation cannot be committed afterwards', () => {
    const l = funded()
    const a = l.reserve('x', 2, now) as any
    l.release(a.reservation.id)
    expect(l.commit(a.reservation.id, now)).toMatchObject({ ok: false, code: 'reservation_released' })
    expect(l.release(a.reservation.id)).toMatchObject({ ok: true, duplicate: true })
  })

  it('spends the soonest-expiring grants first, never-expiring last', () => {
    const l = new CreditLedger()
    l.grant(5, 'plan', 'forever', now)
    l.grant(5, 'free', 'soon', now, { expiresAt: now + 100 })
    l.grant(5, 'free', 'later', now, { expiresAt: now + 1000 })
    const r = l.reserve('op', 7, now) as any
    l.commit(r.reservation.id, now)
    const by = (src: string) => l.grants.filter((g) => g.source === src).map((g) => g.remaining)
    expect(by('free')).toEqual([0, 3])
    expect(by('plan')).toEqual([5])
  })

  it('expired credits cannot be spent and are removed from the balance', () => {
    const l = new CreditLedger()
    l.grant(5, 'free', 'g', now, { expiresAt: now + 100 })
    expect(l.reserve('late', 1, now + 200)).toMatchObject({ ok: false, available: 0 })
    expect(l.balance(now + 200)).toBe(0)
    expect(l.txs.some((t) => t.type === 'expire' && t.amount === -5)).toBe(true)
  })

  it('grants and refunds are idempotent per key', () => {
    const l = new CreditLedger()
    expect(l.grant(100, 'plan', 'sub:whop:pay_1', now)).toEqual({ granted: true, duplicate: false })
    expect(l.grant(100, 'plan', 'sub:whop:pay_1', now)).toEqual({ granted: false, duplicate: true })
    expect(l.balance(now)).toBe(100)
    expect(l.refund(3, 'refund:op1', now).granted).toBe(true)
    expect(l.refund(3, 'refund:op1', now).granted).toBe(false)
    expect(l.balance(now)).toBe(103)
  })

  it('refuses negative grants', () => {
    expect(() => new CreditLedger().grant(-1, 'x', 'k', now)).toThrow()
  })

  it('the transaction trail always matches the balance', () => {
    const l = funded()
    const a = l.reserve('o', 4, now) as any
    l.commit(a.reservation.id, now)
    expect(l.txs.at(-1)?.balanceAfter).toBe(l.balance(now))
  })
})
