import { createClient } from '@supabase/supabase-js'
import { readBaseServerEnv, readServerEnv, setServerEnvOverlay, type ServerEnv } from '#/genius/server/env'
import { getSupabaseConfig } from '#/genius/supabaseConfig'
import { ConfigCryptoError, keyringFromEnv, openConfigValue } from './crypto'
import { CONFIG_REGISTRY, getKeyDef, type ConfigKeyDef } from './registry'
import { SupabaseConfigStore, type ConfigStore } from './store'

/**
 * Effective runtime configuration. Precedence is per key (see registry.ts):
 *   dynamic keys:            owner-managed active version  >  deployment binding  >  unset
 *   platform keys:           Whop runtime binding only (never overridden)
 *   bootstrap / deployment:  deployment binding only
 *
 * Owner values are decrypted into a per-isolate snapshot that lives RUNTIME_CONFIG_TTL_MS and is dropped as soon as this isolate
 * activates a change. The snapshot is layered over process.env through readServerEnv(), so readConfig(), readIntegrationEnv(),
 * mail, meetings, billing and the Studio provider all see it without code changes. Call primeRuntimeConfig() at the start of a
 * request so it is fresh; a stale snapshot still answers (and refreshes in the background) rather than blocking.
 */
export const RUNTIME_CONFIG_TTL_MS = 30_000
const LOAD_TIMEOUT_MS = 2_500

export interface ActiveMeta {
  id: string
  version: number
  fingerprint: string | null
  activatedAt: string | null
}
export interface RuntimeSnapshot {
  loadedAt: number
  values: Record<string, string>
  active: Record<string, ActiveMeta>
  /** keys whose owner value could not be opened (wrong or missing root key): the deployment value is used and the UI says so */
  unreadable: Record<string, string>
  /** why the store could not be read at all (migration missing, database down); deployment values are used */
  error?: string
}

let snapshot: RuntimeSnapshot | null = null
let inflight: Promise<void> | null = null
let loader: (() => Promise<RuntimeSnapshot>) | null = null

const empty = (error?: string): RuntimeSnapshot => ({ loadedAt: Date.now(), values: {}, active: {}, unreadable: {}, ...(error ? { error } : {}) })

/** Only owner values for dynamic keys ever reach the overlay, whatever the store holds. */
export function overlayFrom(values: Record<string, string>): ServerEnv {
  const out: ServerEnv = {}
  for (const [k, v] of Object.entries(values)) if (getKeyDef(k)?.management === 'dynamic' && v) out[k] = v
  return out
}

export type Source = 'owner' | 'deployment' | 'platform' | 'unset'
/** Where a key's effective value comes from, and the value. Pure: base is the raw bindings, owner the decrypted owner value. */
export function resolveKey(def: ConfigKeyDef, owner: string | undefined, base: ServerEnv): { source: Source; value: string | undefined } {
  const env = base[def.key]?.trim() || undefined
  if (def.management === 'platform') return env ? { source: 'platform', value: env } : { source: 'unset', value: undefined }
  if (def.management !== 'dynamic') return env ? { source: 'deployment', value: env } : { source: 'unset', value: undefined }
  if (owner) return { source: 'owner', value: owner }
  return env ? { source: 'deployment', value: env } : { source: 'unset', value: undefined }
}

export function currentSnapshot(): RuntimeSnapshot | null {
  return snapshot
}

/** Drop the snapshot so the next request reads the store again (called right after an activation, rollback or removal). */
export function invalidateRuntimeConfig(): void {
  snapshot = null
}

/** Tests: replace the loader, or install a fixed snapshot. */
export function setRuntimeConfigLoader(fn: (() => Promise<RuntimeSnapshot>) | null): void {
  loader = fn
  snapshot = null
}
export function setRuntimeSnapshot(s: RuntimeSnapshot | null): void {
  snapshot = s
}

async function refresh(): Promise<void> {
  inflight ??= (async () => {
    try {
      snapshot = await (loader ?? loadFromDatabase)()
    } catch (e) {
      console.warn('[runtime-config] refresh failed:', e instanceof Error ? e.message.slice(0, 120) : 'unknown')
      // keep serving the last good values; try again after the TTL
      snapshot = snapshot ? { ...snapshot, loadedAt: Date.now(), error: 'refresh_failed' } : empty('refresh_failed')
    } finally {
      inflight = null
    }
  })()
  return inflight
}

export async function primeRuntimeConfig(opts: { force?: boolean } = {}): Promise<void> {
  if (!opts.force && snapshot && Date.now() - snapshot.loadedAt < RUNTIME_CONFIG_TTL_MS) return
  await refresh()
}

/** Decrypt active owner values for dynamic keys. Never throws for one bad row: that key is reported unreadable. */
export async function buildSnapshot(store: Pick<ConfigStore, 'activeVersions'>, base: ServerEnv): Promise<RuntimeSnapshot> {
  const rows = await store.activeVersions()
  const out = empty()
  if (!rows.length) return out
  const ring = await keyringFromEnv(base)
  for (const r of rows) {
    const def = getKeyDef(r.config_key)
    if (!def || def.management !== 'dynamic' || !r.value_enc) continue
    out.active[r.config_key] = { id: r.id, version: r.version, fingerprint: r.fingerprint, activatedAt: r.activated_at }
    if (!ring) {
      out.unreadable[r.config_key] = 'INTEGRATIONS_ENCRYPTION_KEY is not set'
      continue
    }
    try {
      out.values[r.config_key] = await openConfigValue(ring, r.config_key, r.value_enc)
    } catch (e) {
      out.unreadable[r.config_key] = e instanceof ConfigCryptoError && e.reason === 'unknown_key' ? 'sealed with a different encryption key' : 'could not be decrypted'
    }
  }
  return out
}

async function loadFromDatabase(): Promise<RuntimeSnapshot> {
  const base = readBaseServerEnv()
  const pub = getSupabaseConfig()
  const url = base.SUPABASE_URL?.trim() || pub.url
  const key = base.SUPABASE_SERVICE_ROLE_KEY?.trim()
  if (!url || !key) return empty()
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), LOAD_TIMEOUT_MS)
  try {
    const admin = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }, global: { fetch: (i, init) => fetch(i, { ...init, signal: ctl.signal }) } })
    return await buildSnapshot(new SupabaseConfigStore(admin), base)
  } catch (e) {
    const reason = (e as { reason?: string }).reason
    return empty(reason === 'unavailable' ? 'not_migrated' : 'unavailable')
  } finally {
    clearTimeout(timer)
  }
}

/** Installed once per isolate: readServerEnv() layers the snapshot over the bindings. A stale snapshot triggers a background refresh. */
export function installRuntimeConfigOverlay(): void {
  setServerEnvOverlay(() => {
    if (snapshot && Date.now() - snapshot.loadedAt >= RUNTIME_CONFIG_TTL_MS && !inflight) void refresh()
    return snapshot ? overlayFrom(snapshot.values) : undefined
  })
}
installRuntimeConfigOverlay()

// ---------------------------------------------------------------------------------------------------------------- provider API

export interface RuntimeConfigStatus {
  key: string
  source: Source
  configured: boolean
  activeVersion: number | null
  unreadable?: string
}
export interface ConfigUpdateOptions {
  activate?: 'after_test' | 'now' | 'never'
}
export interface ConfigUpdateResult {
  ok: boolean
  version?: number
  activated: boolean
  message: string
}
export interface ConfigDeleteResult {
  ok: boolean
  message: string
}

/** The spec's provider contract. Reads go through the snapshot; writes are delegated to the owner config service. */
export interface RuntimeConfigurationProvider {
  getPublicConfig(key: string): Promise<string | undefined>
  getSecret(key: string): Promise<string | undefined>
  setSecret(key: string, value: string, options?: ConfigUpdateOptions): Promise<ConfigUpdateResult>
  deleteSecret(key: string): Promise<ConfigDeleteResult>
  getStatus(key: string): Promise<RuntimeConfigStatus>
}

export function runtimeStatus(key: string, base: ServerEnv = readBaseServerEnv()): RuntimeConfigStatus {
  const def = getKeyDef(key)
  if (!def) return { key, source: 'unset', configured: false, activeVersion: null }
  const r = resolveKey(def, snapshot?.values[key], base)
  return { key, source: r.source, configured: !!r.value, activeVersion: snapshot?.active[key]?.version ?? null, ...(snapshot?.unreadable[key] ? { unreadable: snapshot.unreadable[key] } : {}) }
}

export function createRuntimeConfigurationProvider(writer: { set: RuntimeConfigurationProvider['setSecret']; remove: RuntimeConfigurationProvider['deleteSecret'] }): RuntimeConfigurationProvider {
  const read = async (key: string, secret: boolean) => {
    const def = getKeyDef(key)
    if (!def || def.secret !== secret) return undefined
    await primeRuntimeConfig()
    return readServerEnv()[key]?.trim() || undefined
  }
  return {
    getPublicConfig: (key) => read(key, false),
    getSecret: (key) => read(key, true),
    setSecret: writer.set,
    deleteSecret: writer.remove,
    getStatus: async (key) => {
      await primeRuntimeConfig()
      return runtimeStatus(key)
    },
  }
}

export const ALL_KEYS = CONFIG_REGISTRY.map((d) => d.key)
