import { api } from '#/lib/api'
import type { PaymentStatus } from '../types'
import { wsItems } from '../persist'
import { recordPayment, updatePayment, usePaymentLinkStore, usePaymentStore } from './store'

export interface ProviderEvent {
  provider: string
  event_id: string
  link_ref: string
  type: 'succeeded' | 'failed' | 'pending' | 'refunded'
  amount: number | string | null
  currency: string | null
  provider_payment_id: string | null
  occurred_at: string
}

export interface ProviderStatus {
  links: { missing: string[] }
  webhook: { missing: string[] }
  events: ProviderEvent[]
}

/**
 * Applies verified provider events to this workspace's payment links: a new payment (or a status change of the same provider
 * payment). Idempotent: an event already applied is skipped, so syncing twice never doubles a payment. Pure apart from the stores.
 */
export function applyProviderEvents(events: ProviderEvent[]): number {
  const links = wsItems(usePaymentLinkStore)
  let applied = 0
  for (const e of events) {
    const link = links.find((l) => l.id === e.link_ref)
    if (!link) continue
    const all = usePaymentStore.getState().items
    if (all.some((p) => p.source?.provider === e.provider && p.source.eventId === e.event_id)) continue
    const same = e.provider_payment_id ? all.find((p) => p.paymentLinkId === link.id && p.reference === e.provider_payment_id) : undefined
    const status: PaymentStatus = e.type
    if (same) {
      if (same.status !== status) {
        updatePayment(same.id, { status, source: { provider: e.provider, eventId: e.event_id } })
        applied++
      }
      continue
    }
    if (e.type === 'refunded') continue
    const amount = e.amount === null ? link.amount : Number(e.amount)
    const p = recordPayment({
      amount: Number.isFinite(amount) ? amount : link.amount,
      currency: e.currency ?? link.currency,
      date: e.occurred_at.slice(0, 10),
      method: e.provider === 'whop' ? 'Whop' : e.provider,
      reference: e.provider_payment_id ?? undefined,
      status,
      invoiceId: link.invoiceId,
      paymentLinkId: link.id,
      source: { provider: e.provider, eventId: e.event_id },
    })
    if (p) applied++
  }
  return applied
}

export async function fetchProviderStatus(): Promise<ProviderStatus> {
  return api<ProviderStatus & { ok: true }>('/api/crm-payments')
}

export async function syncProviderPayments(): Promise<{ applied: number; status: ProviderStatus }> {
  const status = await fetchProviderStatus()
  return { applied: applyProviderEvents(status.events), status }
}
