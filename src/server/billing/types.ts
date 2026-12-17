import type { NormalizedBillingEvent } from '#/lib/subscriptionState'
import type { VerifyResult } from '#/lib/billingEvents'
import type { ServerConfig } from '../env'

/**
 * The provider-agnostic billing interface. The rest of the app (checkout route, webhook route, subscription processing) only
 * ever talks to this. Adding Stripe, Paddle-free alternatives or anything else means writing one more adapter file.
 */
export interface CheckoutInput {
  /** the provider's id for the chosen plan + interval (stored on the plan as provider_plan_id_monthly / _yearly) */
  providerPlanId: string
  planName: string
  interval: 'monthly' | 'yearly'
  user: { id: string; email?: string }
  /** an opaque reference we stored on a pending subscription; it comes back on the webhook so the payment can be attributed */
  checkoutRef: string
  returnUrl: string
}

export interface BillingAdapter {
  readonly id: string
  /** names of the env vars still missing (empty = ready) */
  missing(config: ServerConfig): string[]
  verifyWebhook(config: ServerConfig, headers: Headers, rawBody: string): Promise<VerifyResult>
  /** null = an event type we do not act on */
  parseEvent(rawBody: string): NormalizedBillingEvent | null
  createCheckout(config: ServerConfig, input: CheckoutInput, f?: typeof fetch): Promise<{ url: string }>
  manageUrl(config: ServerConfig): string | null
}
