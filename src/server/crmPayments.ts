import type { SupabaseClient } from '@supabase/supabase-js'
import type { ServerEnv } from './env'
import { ApiError } from './http'

/**
 * CRM payment links and payment tracking (not the GeniCRM subscription billing). A payment link created through Whop carries
 * `genicrm_crm_link` + `genicrm_user_id` metadata; a verified Whop webhook for that payment is stored in `crm_payment_events`
 * (migration 0150) and the owner's browser applies it to the matching link / invoice on its next sync.
 */
export interface CrmPaymentConfig {
  whopApiKey: string
  whopCompanyId: string
  webhookSecret: string
}

const clean = (v: string | undefined) => (v ?? '').trim()

export function readCrmPaymentConfig(env: ServerEnv): CrmPaymentConfig {
  return {
    whopApiKey: clean(env.CRM_WHOP_API_KEY) || clean(env.WHOP_API_KEY),
    whopCompanyId: clean(env.CRM_WHOP_COMPANY_ID) || clean(env.WHOP_COMPANY_ID),
    webhookSecret: clean(env.WHOP_CRM_WEBHOOK_SECRET) || clean(env.WHOP_WEBHOOK_SECRET),
  }
}

export const missingForLinks = (c: CrmPaymentConfig) => [...(c.whopApiKey ? [] : ['CRM_WHOP_API_KEY']), ...(c.whopCompanyId ? [] : ['WHOP_COMPANY_ID'])]
export const missingForWebhook = (c: CrmPaymentConfig) => (c.webhookSecret ? [] : ['WHOP_CRM_WEBHOOK_SECRET'])

export interface CrmPaymentEvent {
  provider: 'whop'
  eventId: string
  type: 'succeeded' | 'failed' | 'pending' | 'refunded'
  linkRef: string
  userId: string
  amount: number | null
  currency: string | null
  providerPaymentId: string | null
  occurredAt: string
}

const TYPES: Record<string, CrmPaymentEvent['type']> = {
  'payment.succeeded': 'succeeded',
  payment_succeeded: 'succeeded',
  'payment.failed': 'failed',
  payment_failed: 'failed',
  'payment.pending': 'pending',
  payment_pending: 'pending',
  'refund.created': 'refunded',
  refund_created: 'refunded',
}

type Json = Record<string, any>
const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined)
const numOr = (...vals: unknown[]) => {
  for (const v of vals) {
    const n = typeof v === 'string' ? Number(v) : v
    if (typeof n === 'number' && Number.isFinite(n)) return n
  }
  return null
}

/** Reads a Whop webhook body defensively; null = not a CRM payment event (ignored, never misapplied). Pure. */
export function parseCrmPaymentEvent(raw: string): CrmPaymentEvent | null {
  let body: Json
  try {
    body = JSON.parse(raw) as Json
  } catch {
    return null
  }
  const type = TYPES[String(body.type ?? body.action ?? '')]
  const data: Json = body.data && typeof body.data === 'object' ? body.data : {}
  const payment: Json = data.payment && typeof data.payment === 'object' ? data.payment : data
  const metadata: Json = { ...(payment.checkout_configuration?.metadata ?? {}), ...(payment.membership?.metadata ?? {}), ...(payment.metadata ?? {}), ...(data.metadata ?? {}) }
  const linkRef = str(metadata.genicrm_crm_link)
  const userId = str(metadata.genicrm_user_id)
  const eventId = str(body.id) ?? str(data.id)
  if (!type || !linkRef || !userId || !eventId) return null
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(linkRef) || !/^[0-9a-f-]{36}$/i.test(userId)) return null
  const at = str(body.timestamp) ?? str(payment.paid_at) ?? str(payment.created_at)
  const t = at ? Date.parse(at) : NaN
  return {
    provider: 'whop',
    eventId,
    type,
    linkRef,
    userId,
    amount: numOr(type === 'refunded' ? data.amount : undefined, payment.final_amount, payment.total, payment.subtotal, payment.amount, data.amount),
    currency: str(payment.currency)?.toUpperCase() ?? null,
    providerPaymentId: str(payment.id) ?? null,
    occurredAt: Number.isFinite(t) ? new Date(t).toISOString() : new Date().toISOString(),
  }
}

/** Stores a verified event once (unique on provider + event id). */
export async function storeCrmPaymentEvent(admin: SupabaseClient, e: CrmPaymentEvent, payload: unknown): Promise<'stored' | 'duplicate'> {
  const { error } = await admin.from('crm_payment_events').insert({
    owner_id: e.userId,
    provider: e.provider,
    event_id: e.eventId,
    link_ref: e.linkRef,
    type: e.type,
    amount: e.amount,
    currency: e.currency,
    provider_payment_id: e.providerPaymentId,
    occurred_at: e.occurredAt,
    payload,
  })
  if (!error) return 'stored'
  if (error.code === '23505') return 'duplicate'
  console.error('[crm-payments] store failed:', error.message)
  throw new ApiError(500, 'db_error', 'Could not store the payment event.')
}

export async function listCrmPaymentEvents(admin: SupabaseClient, userId: string, since?: string) {
  let q = admin.from('crm_payment_events').select('provider, event_id, link_ref, type, amount, currency, provider_payment_id, occurred_at').eq('owner_id', userId).order('occurred_at', { ascending: true }).limit(500)
  if (since && Number.isFinite(Date.parse(since))) q = q.gt('occurred_at', since)
  const { data, error } = await q
  if (error) {
    console.error('[crm-payments] list failed:', error.message)
    throw new ApiError(500, 'db_error', 'Could not read payment events. Has migration 0150 been run?')
  }
  return data ?? []
}

/** One-time Whop checkout for an amount, tagged so its webhook can be matched back to the CRM link. */
export async function createWhopPaymentLink(c: CrmPaymentConfig, input: { linkRef: string; userId: string; title: string; amount: number; currency: string; redirectUrl?: string }, f: typeof fetch = fetch): Promise<{ url: string; providerRef?: string }> {
  const res = await f('https://api.whop.com/api/v1/checkout_configurations', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${c.whopApiKey}` },
    body: JSON.stringify({
      plan: { company_id: c.whopCompanyId, currency: input.currency.toLowerCase(), initial_price: input.amount, plan_type: 'one_time', title: input.title.slice(0, 80) },
      metadata: { genicrm_crm_link: input.linkRef, genicrm_user_id: input.userId },
      ...(input.redirectUrl ? { redirect_url: input.redirectUrl } : {}),
    }),
  })
  if (!res.ok) {
    let detail = ''
    try {
      const j = (await res.json()) as Json
      detail = String(j.error?.message ?? j.message ?? '').slice(0, 200)
    } catch {
      /* no body */
    }
    throw new ApiError(502, 'provider_error', `Whop could not create the payment link (${res.status})${detail ? `: ${detail}` : ''}.`)
  }
  const out = (await res.json()) as Json
  const url = str(out.purchase_url) ?? str(out.url)
  if (!url) throw new ApiError(502, 'provider_error', 'Whop did not return a checkout URL.')
  return { url, providerRef: str(out.id) }
}
