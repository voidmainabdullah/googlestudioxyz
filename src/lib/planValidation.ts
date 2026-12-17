/** Validation shared by the owner dashboard (UI), the owner API (server) and mirrored by the plans table constraints. */
export const CREDIT_MIN = 100
export const CREDIT_MAX = 10000
export const CREDIT_STEP = 100

/** Selectable monthly credit allocations: 100, 200 … 10000. */
export const CREDIT_OPTIONS: number[] = Array.from({ length: (CREDIT_MAX - CREDIT_MIN) / CREDIT_STEP + 1 }, (_, i) => CREDIT_MIN + i * CREDIT_STEP)

/** 0 means "no monthly allocation" (the Free plan, or an Enterprise plan with custom entitlements); otherwise 100..10000 in steps of 100. */
export function isValidPlanCredits(n: unknown): n is number {
  return typeof n === 'number' && Number.isInteger(n) && (n === 0 || (n >= CREDIT_MIN && n <= CREDIT_MAX && n % CREDIT_STEP === 0))
}

export const isValidCents = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= 100_000_00
export const isValidSlug = (s: unknown): s is string => typeof s === 'string' && /^[a-z0-9][a-z0-9_-]{1,39}$/.test(s)
export const isValidFeatureKey = (s: unknown): s is string => typeof s === 'string' && /^[a-z][a-z0-9_]{1,48}$/.test(s)

export interface PlanDraft {
  slug: string
  displayName: string
  monthlyPriceCents: number | null
  annualPriceCents: number | null
  monthlyCredits: number
  storageBytes: number
}

/** Returns a list of human-readable problems; empty when the draft is valid. */
export function validatePlanDraft(p: PlanDraft): string[] {
  const errors: string[] = []
  if (!isValidSlug(p.slug)) errors.push('The plan id must be 2–40 characters: lowercase letters, numbers, dashes or underscores.')
  if (!p.displayName.trim() || p.displayName.length > 80) errors.push('Give the plan a display name (up to 80 characters).')
  if (p.monthlyPriceCents !== null && !isValidCents(p.monthlyPriceCents)) errors.push('The monthly price must be zero or more.')
  if (p.annualPriceCents !== null && !isValidCents(p.annualPriceCents)) errors.push('The yearly price must be zero or more.')
  if (!isValidPlanCredits(p.monthlyCredits)) errors.push(`Monthly credits must be 0 or between ${CREDIT_MIN} and ${CREDIT_MAX} in steps of ${CREDIT_STEP}.`)
  if (!Number.isInteger(p.storageBytes) || p.storageBytes < 0) errors.push('Storage must be zero or more bytes.')
  return errors
}
