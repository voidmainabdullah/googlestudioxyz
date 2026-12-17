/**
 * Price text for plan cards. A yearly plan is ALWAYS labelled as billed yearly with the full yearly amount; the per-month
 * figure is only ever described as an "equivalent", never as a monthly charge.
 */
export type Interval = 'monthly' | 'yearly'

export function formatMoney(cents: number, currency = 'usd'): string {
  const major = cents / 100
  const whole = Number.isInteger(major)
  try {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency: currency.toUpperCase(), minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: 2 }).format(major)
  } catch {
    return `$${whole ? major : major.toFixed(2)}`
  }
}

/** Yearly price expressed per month, rounded down to the cent so the equivalent never overstates a saving. */
export const yearlyEquivalentCents = (annualCents: number): number => Math.floor(annualCents / 12)

export interface PriceDisplay {
  /** big number text, e.g. "$7" or "$4.99" or "Custom" */
  main: string
  /** small suffix next to it, e.g. "/month" or "/month equivalent" */
  suffix: string
  /** the line that states how it is billed, e.g. "billed yearly $59.88" */
  billing: string
  /** one string that is safe to show anywhere */
  full: string
}

export function priceDisplay(plan: { monthlyPriceCents: number | null; annualPriceCents: number | null; currency?: string; priceDisplayText?: string | null }, interval: Interval): PriceDisplay {
  const cur = plan.currency ?? 'usd'
  const override = plan.priceDisplayText?.trim()
  const monthly = plan.monthlyPriceCents
  const annual = plan.annualPriceCents
  if (override) return { main: override, suffix: '', billing: '', full: override }
  if (monthly === null && annual === null) return { main: 'Custom', suffix: '', billing: 'Custom pricing', full: 'Custom pricing' }
  if ((monthly ?? 0) === 0 && (annual ?? 0) === 0) return { main: formatMoney(0, cur), suffix: '/month', billing: 'Free forever', full: `${formatMoney(0, cur)} free forever` }
  if (interval === 'yearly' && annual !== null) {
    const per = formatMoney(yearlyEquivalentCents(annual), cur)
    const billing = `billed yearly ${formatMoney(annual, cur)}`
    return { main: per, suffix: '/month equivalent', billing, full: `${per}/month equivalent, ${billing}` }
  }
  if (monthly !== null) {
    const m = formatMoney(monthly, cur)
    return { main: m, suffix: '/month', billing: 'billed monthly', full: `${m}/month, billed monthly` }
  }
  // yearly only
  const a = formatMoney(annual ?? 0, cur)
  return { main: a, suffix: '/year', billing: `billed yearly ${a}`, full: `${a}/year, billed yearly` }
}

/** How much cheaper the yearly option is than twelve monthly payments, as a whole percent (0 when there is no saving). */
export function yearlySavingPercent(monthlyCents: number | null, annualCents: number | null): number {
  if (!monthlyCents || !annualCents) return 0
  const full = monthlyCents * 12
  return annualCents >= full ? 0 : Math.round(((full - annualCents) / full) * 100)
}
