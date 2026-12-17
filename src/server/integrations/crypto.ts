/**
 * Server-only crypto for integrations (WebCrypto, works on Workers and Node). Credentials are sealed with AES-256-GCM under a key
 * derived from INTEGRATIONS_ENCRYPTION_KEY (SHA-256 of the secret), so the database only ever holds ciphertext.
 */
const enc = new TextEncoder()
const dec = new TextDecoder()

export const MIN_KEY_CHARS = 32

const b64 = (bytes: Uint8Array) => {
  let s = ''
  for (const b of bytes) s += String.fromCharCode(b)
  return btoa(s)
}
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))

async function aesKey(secret: string): Promise<CryptoKey> {
  if (secret.length < MIN_KEY_CHARS) throw new Error(`INTEGRATIONS_ENCRYPTION_KEY must be at least ${MIN_KEY_CHARS} characters`)
  const digest = await crypto.subtle.digest('SHA-256', enc.encode(secret))
  return crypto.subtle.importKey('raw', digest, 'AES-GCM', false, ['encrypt', 'decrypt'])
}

export async function sealJson(secret: string, value: unknown): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await aesKey(secret), enc.encode(JSON.stringify(value)))
  return `v1:${b64(iv)}:${b64(new Uint8Array(ct))}`
}

export async function openJson<T = Record<string, unknown>>(secret: string, sealed: string): Promise<T> {
  const [v, iv, ct] = sealed.split(':')
  if (v !== 'v1' || !iv || !ct) throw new Error('Unknown credential format')
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(iv) }, await aesKey(secret), unb64(ct))
  return JSON.parse(dec.decode(pt)) as T
}

async function hmac(secret: string, data: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(data)))
}
export const hmacHex = async (secret: string, data: string) => [...(await hmac(secret, data))].map((b) => b.toString(16).padStart(2, '0')).join('')
export const hmacBase64 = async (secret: string, data: string) => b64(await hmac(secret, data))

/** Constant-time string comparison (length is not secret). */
export function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

/** Meta webhooks: X-Hub-Signature-256 is "sha256=" + hex HMAC-SHA256 of the raw body with the app secret. */
export async function verifyMetaSignature(appSecret: string, rawBody: string, header: string | null): Promise<boolean> {
  if (!appSecret || !header?.startsWith('sha256=')) return false
  return safeEqual(header.slice(7).toLowerCase(), await hmacHex(appSecret, rawBody))
}

/** Zendesk webhooks: X-Zendesk-Webhook-Signature is base64 HMAC-SHA256 of (timestamp header + raw body). */
export async function verifyZendeskSignature(secret: string, rawBody: string, signature: string | null, timestamp: string | null): Promise<boolean> {
  if (!secret || !signature || !timestamp) return false
  return safeEqual(signature, await hmacBase64(secret, timestamp + rawBody))
}

/** Mailgun webhooks / routes: hex HMAC-SHA256 of timestamp + token with the webhook signing key. */
export async function verifyMailgunSignature(signingKey: string, timestamp: string, token: string, signature: string): Promise<boolean> {
  if (!signingKey || !timestamp || !token || !signature) return false
  return safeEqual(signature.toLowerCase(), await hmacHex(signingKey, timestamp + token))
}

export function randomToken(bytes = 24): string {
  return b64(crypto.getRandomValues(new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}
