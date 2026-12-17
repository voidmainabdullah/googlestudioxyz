import { useEffect, useState } from 'react'
import { api, ApiFailure, publicApi } from './api'
import type { PricingCard, PricingSnapshot } from './pricingConfig'
import type { Interval } from './pricingDisplay'
import type { CardAction } from '#/components/pricing/PricingCards'

export interface PublicPricing {
  pricing: PricingSnapshot
  billingConfigured: boolean
  purchasable: Record<string, { monthly: boolean; yearly: boolean }>
}

type State = { status: 'loading' } | { status: 'ready'; data: PublicPricing } | { status: 'error'; message: string; missing?: string[]; setup: boolean }

/** Loads the published pricing (public endpoint, no sign-in needed). */
export function usePublicPricing(): State {
  const [state, setState] = useState<State>({ status: 'loading' })
  useEffect(() => {
    let live = true
    publicApi<PublicPricing & { ok: true }>('/api/pricing')
      .then((d) => live && setState({ status: 'ready', data: d }))
      .catch((e) => live && setState({ status: 'error', message: e instanceof Error ? e.message : 'Could not load pricing.', setup: e instanceof ApiFailure && e.setupRequired, missing: e instanceof ApiFailure ? e.data.missing : undefined }))
    return () => { live = false }
  }, [])
  return state
}

/** Asks the server to start a checkout and returns the provider's hosted URL. Nothing is activated until the signed webhook arrives. */
export async function startCheckout(planId: string, interval: Interval): Promise<string> {
  const res = await api<{ url: string }>('/api/billing/checkout', { body: { planId, interval } })
  return res.url
}

export interface ActionContext {
  signedIn: boolean
  billingConfigured: boolean
  purchasable: PublicPricing['purchasable']
  currentPlanId?: string
  busyPlanId?: string | null
  onCheckout: (card: PricingCard, interval: Interval) => void
}

/** The one rule set for what a plan card's button does, shared by /pricing, /billing and the owner preview. */
export function planAction(card: PricingCard, interval: Interval, c: ActionContext): CardAction | null {
  if (c.currentPlanId === card.planId) return { label: 'Current plan', disabled: true }
  if (card.isFree) return c.signedIn ? null : { label: card.ctaText, href: '/signup' }
  if (card.isEnterprise) {
    const target = /^(https?:\/\/\S+|\S+@\S+\.\S+)$/.exec(card.customInfo.trim())?.[0]
    return target ? { label: card.ctaText, href: target.includes('@') && !target.startsWith('http') ? `mailto:${target}` : target } : null
  }
  if (!c.billingConfigured) return { label: 'Billing not configured', disabled: true }
  if (!card.subscribable) return { label: 'Not available', disabled: true }
  if (!c.purchasable[card.planId]?.[interval]) return { label: 'Billing not configured', disabled: true, note: `The ${interval} ${card.name} plan is not linked to the payment provider yet.` }
  if (!c.signedIn) return { label: card.ctaText, href: '/signup' }
  return { label: card.ctaText, busy: c.busyPlanId === card.planId, onClick: () => c.onCheckout(card, interval) }
}
