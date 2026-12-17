/**
 * In-memory model of the credit ledger: a line-for-line mirror of reserve / commit / release / refund / expire in
 * supabase/migrations/0003_credits.sql. It exists so the money math and the idempotency rules are unit-tested without a database.
 */
export interface Grant {
  id: string
  amount: number
  remaining: number
  grantedAt: number
  expiresAt: number | null
  source: string
}

export interface Reservation {
  id: string
  key: string
  amount: number
  status: 'reserved' | 'committed' | 'released'
}

export interface Tx {
  type: 'grant' | 'consume' | 'refund' | 'expire'
  amount: number
  balanceAfter: number
  key: string
}

export type ReserveResult =
  | { ok: true; duplicate: boolean; reservation: Reservation }
  | { ok: false; code: 'insufficient_credits'; available: number; required: number }

export class CreditLedger {
  grants: Grant[] = []
  reservations: Reservation[] = []
  txs: Tx[] = []
  private keys = new Set<string>()
  private seq = 0

  /** unexpired remainder across grants */
  balance(now: number): number {
    return this.grants.filter((g) => g.expiresAt === null || g.expiresAt > now).reduce((s, g) => s + g.remaining, 0)
  }
  reserved(): number {
    return this.reservations.filter((r) => r.status === 'reserved').reduce((s, r) => s + r.amount, 0)
  }
  available(now: number): number {
    return Math.max(this.balance(now) - this.reserved(), 0)
  }

  grant(amount: number, source: string, key: string, now: number, opts: { expiresAt?: number | null; grantedAt?: number; type?: 'grant' | 'refund' } = {}): { granted: boolean; duplicate: boolean } {
    if (amount < 0) throw new Error('amount must be zero or positive')
    if (this.keys.has(`grant:${key}`)) return { granted: false, duplicate: true }
    this.keys.add(`grant:${key}`)
    const expiresAt = opts.expiresAt ?? null
    const remaining = expiresAt !== null && expiresAt <= now ? 0 : amount
    this.grants.push({ id: `g${++this.seq}`, amount, remaining, grantedAt: opts.grantedAt ?? now, expiresAt, source })
    this.txs.push({ type: opts.type ?? 'grant', amount: remaining, balanceAfter: this.balance(now), key: `grant:${key}` })
    return { granted: true, duplicate: false }
  }

  refund(amount: number, key: string, now: number) {
    return this.grant(amount, 'refund', key, now, { type: 'refund' })
  }

  expire(now: number): number {
    let total = 0
    for (const g of [...this.grants].sort((a, b) => (a.expiresAt ?? Infinity) - (b.expiresAt ?? Infinity))) {
      if (g.remaining > 0 && g.expiresAt !== null && g.expiresAt <= now) {
        const taken = g.remaining
        total += taken
        g.remaining = 0
        this.txs.push({ type: 'expire', amount: -taken, balanceAfter: this.balance(now), key: `expire:${g.id}` })
      }
    }
    return total
  }

  reserve(key: string, amount: number, now: number): ReserveResult {
    const existing = this.reservations.find((r) => r.key === key)
    if (existing) return { ok: true, duplicate: true, reservation: existing }
    this.expire(now)
    const avail = this.available(now)
    if (amount > avail) return { ok: false, code: 'insufficient_credits', available: avail, required: amount }
    const reservation: Reservation = { id: `r${++this.seq}`, key, amount, status: 'reserved' }
    this.reservations.push(reservation)
    return { ok: true, duplicate: false, reservation }
  }

  /** Spend soonest-expiring grants first; never-expiring last; never below zero. */
  commit(reservationId: string, now: number): { ok: boolean; duplicate?: boolean; charged?: number; code?: string } {
    const r = this.reservations.find((x) => x.id === reservationId)
    if (!r) return { ok: false, code: 'unknown_reservation' }
    if (r.status === 'committed') return { ok: true, duplicate: true }
    if (r.status === 'released') return { ok: false, code: 'reservation_released' }
    let left = r.amount
    const order = this.grants
      .filter((g) => g.remaining > 0 && (g.expiresAt === null || g.expiresAt > now))
      .sort((a, b) => (a.expiresAt ?? Infinity) - (b.expiresAt ?? Infinity) || a.grantedAt - b.grantedAt || a.id.localeCompare(b.id))
    for (const g of order) {
      if (left <= 0) break
      const take = Math.min(g.remaining, left)
      g.remaining -= take
      left -= take
    }
    const charged = r.amount - left
    r.status = 'committed'
    this.txs.push({ type: 'consume', amount: -charged, balanceAfter: this.balance(now), key: `consume:${r.id}` })
    return { ok: true, charged }
  }

  /** A failed or cancelled operation costs nothing. */
  release(reservationId: string): { ok: boolean; duplicate?: boolean; code?: string } {
    const r = this.reservations.find((x) => x.id === reservationId)
    if (!r) return { ok: false, code: 'unknown_reservation' }
    if (r.status === 'released') return { ok: true, duplicate: true }
    if (r.status === 'committed') return { ok: false, code: 'already_committed' }
    r.status = 'released'
    return { ok: true }
  }
}
