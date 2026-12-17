import type { ServerConfig } from '../env'
import type { BillingAdapter } from './types'
import { whopAdapter } from './whop'

/** Registered adapters. BILLING_PROVIDER picks one (default: whop). With no provider configured nothing is simulated. */
const ADAPTERS: Record<string, BillingAdapter> = { whop: whopAdapter }

export function getAdapter(provider = 'whop'): BillingAdapter | null {
  return ADAPTERS[provider] ?? null
}

export function activeProvider(env: Record<string, string | undefined>): string {
  return (env.BILLING_PROVIDER ?? 'whop').trim().toLowerCase() || 'whop'
}

/** True when the active adapter has everything it needs to take payments (checkout) — the webhook needs only the secret. */
export function billingConfigured(config: ServerConfig, adapter: BillingAdapter | null): boolean {
  return !!adapter && adapter.missing(config).length === 0
}
