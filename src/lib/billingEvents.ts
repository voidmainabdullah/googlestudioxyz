/** Pure helpers for payment webhooks: signature verification and the idempotency decision. Works in Node and in Workers (Web Crypto). */
const enc = new TextEncoder()

function b64decode(s: string): Uint8Array {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/'))
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}
function b64encode(bytes: ArrayBuffer): string {
  let s = ''
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b)
  return btoa(s)
}

/** Constant-time string comparison. */
export function safeEqual(a: string, b: string): boolean {
  const x = enc.encode(a)
  const y = enc.encode(b)
  let diff = x.length ^ y.length
  const n = Math.max(x.length, y.length)
  for (let i = 0; i < n; i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0)
  return diff === 0
}

/**
 * Standard Webhooks signature (the scheme Whop uses): `webhook-signature: v1,<base64 hmac-sha256>` computed over
 * `${webhook-id}.${webhook-timestamp}.${raw body}`. The key is the secret's bytes (a `whsec_` prefix means base64).
 */
export async function standardWebhookSignature(secret: string, id: string, timestamp: string, body: string): Promise<string> {
  const keyBytes = secret.startsWith('whsec_') ? b64decode(secret.slice(6)) : enc.encode(secret)
  const key = await crypto.subtle.importKey('raw', keyBytes as BufferSource, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(`${id}.${timestamp}.${body}`))
  return b64encode(sig)
}

export type VerifyResult = { ok: true } | { ok: false; reason: 'missing_headers' | 'stale_timestamp' | 'bad_signature' | 'no_secret' }

export async function verifyStandardWebhook(opts: { secret: string | undefined; headers: { id?: string | null; timestamp?: string | null; signature?: string | null }; body: string; now?: number; toleranceSeconds?: number }): Promise<VerifyResult> {
  if (!opts.secret) return { ok: false, reason: 'no_secret' }
  const { id, timestamp, signature } = opts.headers
  if (!id || !timestamp || !signature) return { ok: false, reason: 'missing_headers' }
  const ts = Number(timestamp)
  const now = Math.floor((opts.now ?? Date.now()) / 1000)
  if (!Number.isFinite(ts) || Math.abs(now - ts) > (opts.toleranceSeconds ?? 300)) return { ok: false, reason: 'stale_timestamp' }
  const expected = await standardWebhookSignature(opts.secret, id, timestamp, opts.body)
  // the header may carry several space-separated signatures ("v1,xxx v1,yyy")
  for (const part of signature.split(' ')) {
    const [version, value] = part.split(',')
    if (version === 'v1' && value && safeEqual(value, expected)) return { ok: true }
  }
  return { ok: false, reason: 'bad_signature' }
}

export type EventDecision = 'process' | 'duplicate' | 'retry'
/** First delivery processes; a repeat of a processed/ignored event is a duplicate; a repeat of a failed/half-done one is retried (the steps are idempotent). */
export function decideEvent(existingStatus: 'received' | 'processed' | 'ignored' | 'failed' | undefined): EventDecision {
  if (!existingStatus) return 'process'
  return existingStatus === 'processed' || existingStatus === 'ignored' ? 'duplicate' : 'retry'
}

/** Idempotency key for the credits a payment grants: one grant per provider payment, whatever number of times the webhook arrives. */
export const paymentGrantKey = (provider: string, paymentId: string): string => `sub:${provider}:${paymentId}`
export const eventUniqueKey = (provider: string, eventId: string): string => `${provider}:${eventId}`
