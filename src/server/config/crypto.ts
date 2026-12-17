import type { ServerEnv } from '#/genius/server/env'
import { MIN_KEY_CHARS } from '#/server/integrations/crypto'

/**
 * Sealing for owner runtime configuration. AES-256-GCM with a random 96-bit nonce per value; the AES key is derived with HKDF-SHA256
 * from INTEGRATIONS_ENCRYPTION_KEY (a deployment secret, never stored in the database) with a purpose label, so it is distinct
 * from the key that seals integration credentials. The config key name is the additional authenticated data, so a ciphertext only
 * opens under the key it was written for. Format: `rc1:<keyId>:<nonce b64>:<ciphertext b64>`; keyId names the root key, so a root
 * key rotation (INTEGRATIONS_ENCRYPTION_KEY_PREVIOUS) keeps older versions readable.
 */
const enc = new TextEncoder()
const dec = new TextDecoder()
const SALT = enc.encode('genicrm-owner-runtime-config')

export interface RootKey {
  id: string
  secret: string
}
export interface Keyring {
  current: RootKey
  previous?: RootKey
}

export class ConfigCryptoError extends Error {
  constructor(public reason: 'no_key' | 'unknown_key' | 'bad_format' | 'tampered') {
    super(`runtime config crypto: ${reason}`)
  }
}

const b64 = (bytes: Uint8Array) => {
  let s = ''
  for (const b of bytes) s += String.fromCharCode(b)
  return btoa(s)
}
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))
const hex = (bytes: Uint8Array) => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')

export async function rootKeyId(secret: string): Promise<string> {
  return hex(new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(`genicrm-root-key-id:${secret}`)))).slice(0, 12)
}

/** The keyring from the environment, or null when no usable root key is set. */
export async function keyringFromEnv(env: ServerEnv): Promise<Keyring | null> {
  const cur = (env.INTEGRATIONS_ENCRYPTION_KEY ?? '').trim()
  if (cur.length < MIN_KEY_CHARS) return null
  const prev = (env.INTEGRATIONS_ENCRYPTION_KEY_PREVIOUS ?? '').trim()
  return {
    current: { id: await rootKeyId(cur), secret: cur },
    ...(prev.length >= MIN_KEY_CHARS && prev !== cur ? { previous: { id: await rootKeyId(prev), secret: prev } } : {}),
  }
}

async function hkdfBase(secret: string) {
  return crypto.subtle.importKey('raw', enc.encode(secret), 'HKDF', false, ['deriveKey'])
}
async function aesKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: SALT, info: enc.encode('aes-gcm-v1') }, await hkdfBase(secret), { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
}
async function macKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: SALT, info: enc.encode('fingerprint-v1') }, await hkdfBase(secret), { name: 'HMAC', hash: 'SHA-256', length: 256 }, false, ['sign'])
}
const aad = (configKey: string) => enc.encode(`owner-runtime-config:${configKey}`)

export async function sealConfigValue(ring: Keyring, configKey: string, plaintext: string): Promise<{ sealed: string; keyId: string }> {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad(configKey) }, await aesKey(ring.current.secret), enc.encode(plaintext))
  return { sealed: `rc1:${ring.current.id}:${b64(iv)}:${b64(new Uint8Array(ct))}`, keyId: ring.current.id }
}

export async function openConfigValue(ring: Keyring, configKey: string, sealed: string): Promise<string> {
  const [v, id, iv, ct] = sealed.split(':')
  if (v !== 'rc1' || !id || !iv || !ct) throw new ConfigCryptoError('bad_format')
  const root = ring.current.id === id ? ring.current : ring.previous?.id === id ? ring.previous : undefined
  if (!root) throw new ConfigCryptoError('unknown_key')
  try {
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(iv), additionalData: aad(configKey) }, await aesKey(root.secret), unb64(ct))
    return dec.decode(pt)
  } catch {
    throw new ConfigCryptoError('tampered')
  }
}

/** A keyed, non-reversible tag that tells two versions apart without revealing either (shown as "fingerprint" in the UI). */
export async function fingerprintValue(ring: Keyring, configKey: string, value: string): Promise<string> {
  const sig = await crypto.subtle.sign('HMAC', await macKey(ring.current.secret), enc.encode(`${configKey}\u0000${value}`))
  return hex(new Uint8Array(sig)).slice(0, 12)
}
