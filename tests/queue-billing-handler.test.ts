import { describe, expect, it } from 'vitest'
import { billingEventHandler } from '#/server/execution/handlers'
import { persistBillingEvent } from '#/server/billing/process'
import { drain } from '#/server/execution/queue'
import type { NormalizedBillingEvent } from '#/lib/subscriptionState'

const ev = { provider: 'whop', eventId: 'evt_1', type: 'ignored' } as unknown as NormalizedBillingEvent

describe('durable webhook -> queue -> processing', () => {
  it('persist reports stored, duplicate (unique violation) and throws on other errors', async () => {
    const mk = (error: unknown) => ({ from: () => ({ insert: async () => ({ error }) }) }) as never
    expect(await persistBillingEvent(mk(null), ev, {})).toBe('stored')
    expect(await persistBillingEvent(mk({ code: '23505', message: 'dup' }), ev, {})).toBe('duplicate')
    await expect(persistBillingEvent(mk({ code: '08006', message: 'down' }), ev, {})).rejects.toThrow(/could not store/)
  })
  it('handler rejects malformed messages and missing rows (so they retry, then dead-letter)', async () => {
    const admin = { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) }) } as never
    const h = billingEventHandler(admin, { parseEvent: () => null })
    await expect(h({ kind: 'billing.event', dedupe: 'd', row_id: 'nope' })).rejects.toThrow(/invalid/)
    await expect(h({ kind: 'billing.event', dedupe: 'd', row_id: '11111111-1111-1111-1111-111111111111' })).rejects.toThrow(/not found/)
  })
  it('unsupported event types are acknowledged through the drain loop; poison messages are dead-lettered', async () => {
    const rpcs: string[] = []
    const rows = [
      { msg_id: 1, read_ct: 1, message: { kind: 'billing.event', dedupe: 'a', row_id: '11111111-1111-1111-1111-111111111111' } },
      { msg_id: 2, read_ct: 9, message: { kind: 'billing.event', dedupe: 'b', row_id: 'bad' } },
    ]
    const admin = {
      rpc: async (fn: string) => { rpcs.push(fn); return { data: fn === 'zedue_dequeue' ? rows : true, error: null } },
      from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { payload: { type: 'x' } }, error: null }) }) }) }),
    } as never
    const r = await drain(admin, { 'billing.event': billingEventHandler(admin, { parseEvent: () => null }) })
    expect(r).toEqual({ acked: 1, retried: 0, deadLettered: 1 })
    expect(rpcs).toContain('zedue_ack')
    expect(rpcs).toContain('zedue_dead_letter')
  })
})
