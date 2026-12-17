import { describe, expect, it } from 'vitest'
import { standardWebhookSignature, verifyStandardWebhook } from '#/lib/billingEvents'

describe('webhook signature verification', () => {
  it('rejects a forged signature quickly', async () => {
    const t0 = Date.now()
    const v = await verifyStandardWebhook({ secret: 'ws_test', headers: { id: 'msg_1', timestamp: String(Math.floor(Date.now() / 1000)), signature: 'v1,AAAA' }, body: '{}' })
    expect(v.ok).toBe(false)
    expect(Date.now() - t0).toBeLessThan(500)
  })
  it('rejects missing headers', async () => {
    const v = await verifyStandardWebhook({ secret: 'ws_test', headers: { id: null, timestamp: null, signature: null }, body: '{}' })
    expect(v.ok).toBe(false)
  })
  it('accepts a correctly signed body and rejects tampering and stale timestamps', async () => {
    const ts = String(Math.floor(Date.now() / 1000))
    const body = '{"type":"x"}'
    const sig = `v1,${await standardWebhookSignature('ws_test', 'msg_1', ts, body)}`
    const h = { id: 'msg_1', timestamp: ts, signature: sig }
    expect((await verifyStandardWebhook({ secret: 'ws_test', headers: h, body })).ok).toBe(true)
    expect((await verifyStandardWebhook({ secret: 'ws_test', headers: h, body: body + ' ' })).ok).toBe(false)
    expect((await verifyStandardWebhook({ secret: 'ws_other', headers: h, body })).ok).toBe(false)
    const old = String(Math.floor(Date.now() / 1000) - 3600)
    const oldSig = `v1,${await standardWebhookSignature('ws_test', 'msg_1', old, body)}`
    expect((await verifyStandardWebhook({ secret: 'ws_test', headers: { id: 'msg_1', timestamp: old, signature: oldSig }, body })).ok).toBe(false)
  })
})
