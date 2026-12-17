import type { SupabaseClient } from '@supabase/supabase-js'
import { missingEnv, resolveSyncPrefs } from '#/lib/integrations/registry'
import type { ConnectionStatus, ConnectorDefinition, ConnectorState } from '#/lib/integrations/types'
import { ApiError, setupRequired } from '#/server/http'
import { MIN_KEY_CHARS, openJson, sealJson } from './crypto'
import type { IntegrationEnv } from './env'

/**
 * Connection rows (one per user and provider). Credentials are sealed before they reach the database and opened only inside a
 * server request; nothing in this file returns them to a caller that sends JSON to the browser (see toState).
 */
export interface ConnectionRow {
  id: string
  user_id: string
  provider: string
  status: 'pending' | 'connected' | 'error' | 'disconnected'
  account_label: string | null
  external_id: string | null
  credentials_enc: string | null
  config: Record<string, unknown>
  sync_prefs: Record<string, unknown>
  scopes: string[]
  last_error: string | null
  last_error_at: string | null
  last_sync_at: string | null
  sync_cursor: string | null
  connected_at: string | null
  disconnected_at: string | null
}

const fail = (what: string, e: { message: string } | null) => {
  if (e) {
    console.error(`[integrations] ${what}:`, e.message)
    throw new ApiError(500, 'db_error', 'The integration settings could not be saved. Please try again.')
  }
}

export async function getConnection(db: SupabaseClient, userId: string, provider: string): Promise<ConnectionRow | null> {
  const { data, error } = await db.from('integration_connections').select('*').eq('user_id', userId).eq('provider', provider).maybeSingle()
  fail('load connection', error)
  return (data as ConnectionRow | null) ?? null
}

export async function listConnections(db: SupabaseClient, userId: string): Promise<ConnectionRow[]> {
  const { data, error } = await db.from('integration_connections').select('*').eq('user_id', userId)
  fail('list connections', error)
  return (data as ConnectionRow[]) ?? []
}

export async function saveConnection(db: SupabaseClient, userId: string, provider: string, patch: Partial<Omit<ConnectionRow, 'id' | 'user_id' | 'provider'>>): Promise<ConnectionRow> {
  const { data, error } = await db.from('integration_connections').upsert({ user_id: userId, provider, ...patch }, { onConflict: 'user_id,provider' }).select('*').single()
  fail('save connection', error)
  return data as ConnectionRow
}

export function requireEncryption(ie: IntegrationEnv) {
  if (!ie.encryptionKey) throw setupRequired(['INTEGRATIONS_ENCRYPTION_KEY'])
  if (ie.encryptionKey.length < MIN_KEY_CHARS) throw new ApiError(503, 'setup_required', `Setup required: INTEGRATIONS_ENCRYPTION_KEY must be at least ${MIN_KEY_CHARS} characters.`, { missing: ['INTEGRATIONS_ENCRYPTION_KEY'] })
}

export async function sealCredentials(ie: IntegrationEnv, creds: Record<string, unknown>): Promise<string> {
  requireEncryption(ie)
  return sealJson(ie.encryptionKey, creds)
}

export async function readCredentials<T = Record<string, unknown>>(ie: IntegrationEnv, row: Pick<ConnectionRow, 'credentials_enc' | 'provider'> | null): Promise<T | null> {
  if (!row?.credentials_enc) return null
  requireEncryption(ie)
  try {
    return await openJson<T>(ie.encryptionKey, row.credentials_enc)
  } catch {
    throw new ApiError(409, 'credentials_unreadable', `The saved ${row.provider} credentials cannot be decrypted (was INTEGRATIONS_ENCRYPTION_KEY changed?). Reconnect the integration.`)
  }
}

export async function logEvent(db: SupabaseClient, userId: string, provider: string, level: 'info' | 'warning' | 'error', message: string) {
  const { error } = await db.from('integration_events').insert({ user_id: userId, provider, level, message: message.slice(0, 1000) })
  if (error) console.error('[integrations] log event:', error.message)
}

/** Record a failure on the connection (shown on the Integrations page with a Reconnect button) and in the event log. */
export async function markError(db: SupabaseClient, userId: string, provider: string, message: string) {
  const { error } = await db.from('integration_connections').update({ status: 'error', last_error: message.slice(0, 500), last_error_at: new Date().toISOString() }).eq('user_id', userId).eq('provider', provider)
  if (error) console.error('[integrations] mark error:', error.message)
  await logEvent(db, userId, provider, 'error', message)
}

export async function clearError(db: SupabaseClient, userId: string, provider: string) {
  await db.from('integration_connections').update({ status: 'connected', last_error: null, last_error_at: null }).eq('user_id', userId).eq('provider', provider).eq('status', 'error')
}

/**
 * Disconnect: forget the credentials and stop using the connection. Data that came through it (messages, tickets, email history,
 * links to contacts) is NOT touched.
 */
export async function disconnect(db: SupabaseClient, userId: string, provider: string) {
  const { error } = await db.from('integration_connections').update({ status: 'disconnected', credentials_enc: null, disconnected_at: new Date().toISOString(), last_error: null, last_error_at: null }).eq('user_id', userId).eq('provider', provider)
  fail('disconnect', error)
  await logEvent(db, userId, provider, 'info', 'Disconnected. Existing CRM data was kept.')
}

/** Env vars a connector still needs on this server (its own, plus the backend's service key). */
export function connectorMissing(def: ConnectorDefinition, ie: IntegrationEnv): string[] {
  const own = missingEnv(def.requiredEnv, ie.raw)
  const backend = missingEnv(['SUPABASE_SERVICE_ROLE_KEY'], ie.raw)
  const keyTooShort = def.requiredEnv.includes('INTEGRATIONS_ENCRYPTION_KEY') && ie.encryptionKey && ie.encryptionKey.length < MIN_KEY_CHARS ? ['INTEGRATIONS_ENCRYPTION_KEY'] : []
  return [...new Set([...own, ...backend, ...keyTooShort])]
}

/** The browser-safe view of a connection. Secret config fields are reported as `true` when set, never their value. */
export function toState(def: ConnectorDefinition, row: ConnectionRow | null, missing: string[], publicConfig?: Record<string, string>): ConnectorState {
  const secretIds = new Set((def.configFields ?? []).filter((f) => f.secret).map((f) => f.id))
  const config: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(row?.config ?? {})) if (!secretIds.has(k) && !k.startsWith('_')) config[k] = v
  for (const id of secretIds) if ((row?.config as Record<string, unknown> | undefined)?.[`_has_${id}`]) config[id] = true
  let status: ConnectionStatus
  if (missing.length) status = 'setup_required'
  else if (!row) status = 'not_connected'
  else status = row.status === 'disconnected' ? 'disconnected' : row.status
  return {
    id: def.id,
    status,
    missing,
    accountLabel: row?.status === 'disconnected' ? undefined : (row?.account_label ?? undefined),
    externalId: row?.status === 'disconnected' ? undefined : (row?.external_id ?? undefined),
    connectedAt: row?.connected_at ?? undefined,
    lastSyncAt: row?.last_sync_at ?? undefined,
    lastError: row?.last_error ?? undefined,
    lastErrorAt: row?.last_error_at ?? undefined,
    syncPrefs: resolveSyncPrefs(def.syncOptions, row?.sync_prefs),
    config,
    publicConfig,
  }
}

/** The connected row for a provider, or a 409 the UI shows as "connect X first". */
export async function requireConnected(db: SupabaseClient, userId: string, provider: string, label: string): Promise<ConnectionRow> {
  const row = await getConnection(db, userId, provider)
  if (!row || row.status === 'disconnected' || row.status === 'pending') throw new ApiError(409, 'not_connected', `${label} is not connected. Connect it on the Integrations page first.`, { provider })
  return row
}
