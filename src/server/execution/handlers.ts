import type { SupabaseClient } from '@supabase/supabase-js'
import type { BillingAdapter } from '#/server/billing/types'
import { processBillingEvent } from '#/server/billing/process'
import type { QueueMessage } from './queue'

/**
 * Queue handlers. Each is idempotent: processBillingEvent treats a processed event as a duplicate and finishes a half-done one,
 * so PGMQ's at-least-once delivery cannot double-apply a subscription change or a credit grant.
 */
export function billingEventHandler(admin: SupabaseClient, adapter: Pick<BillingAdapter, 'parseEvent'>) {
  return async (m: QueueMessage['message']) => {
    const rowId = String(m.row_id ?? '')
    if (!/^[0-9a-f-]{36}$/i.test(rowId)) throw new Error('invalid billing.event message')
    const { data, error } = await admin.from('payment_webhook_events').select('payload').eq('id', rowId).maybeSingle()
    if (error || !data) throw new Error('billing event row not found')
    const ev = adapter.parseEvent(JSON.stringify(data.payload))
    if (!ev) return // an event type we do not act on: acknowledged
    const r = await processBillingEvent(admin, ev, data.payload)
    if (r.status === 'failed') throw new Error(`billing event failed: ${r.detail ?? 'unknown'}`) // left unacked: retried, then dead-lettered
  }
}
