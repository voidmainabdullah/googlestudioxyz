/**
 * Free Forever credit schedule: pure mirror of `claim_free_credits` in supabase/migrations/0003_credits.sql, so the rules can be
 * unit-tested without a database. The database stays the source of truth (it uses its own clock); this is for tests and for
 * showing "next free credits" in the UI.
 */
export interface FreeCreditConfig {
  enabled: boolean
  recurringEnabled: boolean
  creditsPerGrant: number
  intervalHours: number
  durationDays: number
  expireUnused: boolean
  expiryHours: number
}

export const DEFAULT_FREE_CREDIT_CONFIG: FreeCreditConfig = {
  enabled: true,
  recurringEnabled: true,
  creditsPerGrant: 5,
  intervalHours: 24,
  durationDays: 3,
  expireUnused: false,
  expiryHours: 72,
}

export interface ScheduledGrant {
  index: number
  at: Date
  amount: number
  source: 'free_signup' | 'free_recurring'
  expiresAt: Date | null
  idempotencyKey: string
}

const HOUR = 3_600_000

/** Every grant the configuration schedules for a user registered at `registeredAt` (regardless of what is due yet). */
export function freeGrantSchedule(cfg: FreeCreditConfig, userId: string, registeredAt: Date): ScheduledGrant[] {
  if (!cfg.enabled || cfg.creditsPerGrant <= 0) return []
  const count = cfg.recurringEnabled ? Math.ceil((cfg.durationDays * 24) / cfg.intervalHours) : cfg.durationDays > 0 ? 1 : 0
  const out: ScheduledGrant[] = []
  for (let k = 0; k < count; k++) {
    const at = new Date(registeredAt.getTime() + k * cfg.intervalHours * HOUR)
    out.push({
      index: k,
      at,
      amount: cfg.creditsPerGrant,
      source: k === 0 ? 'free_signup' : 'free_recurring',
      expiresAt: cfg.expireUnused ? new Date(at.getTime() + cfg.expiryHours * HOUR) : null,
      idempotencyKey: `free:${userId}:${k}`,
    })
  }
  return out
}

/** The grants that are due at `asOf` and not yet issued (`issuedKeys`). Claiming twice yields nothing the second time. */
export function dueFreeGrants(cfg: FreeCreditConfig, userId: string, registeredAt: Date, asOf: Date, issuedKeys: ReadonlySet<string> = new Set()): ScheduledGrant[] {
  return freeGrantSchedule(cfg, userId, registeredAt).filter((g) => g.at.getTime() <= asOf.getTime() && !issuedKeys.has(g.idempotencyKey))
}

/** Total free credits the configuration can ever hand out to one user. */
export const totalFreeCredits = (cfg: FreeCreditConfig): number => freeGrantSchedule(cfg, 'x', new Date(0)).reduce((s, g) => s + g.amount, 0)

/** When the next free grant arrives, or null when none are left. */
export function nextFreeGrantAt(cfg: FreeCreditConfig, userId: string, registeredAt: Date, asOf: Date, issuedKeys: ReadonlySet<string> = new Set()): Date | null {
  const next = freeGrantSchedule(cfg, userId, registeredAt).find((g) => g.at.getTime() > asOf.getTime() && !issuedKeys.has(g.idempotencyKey))
  return next?.at ?? null
}
