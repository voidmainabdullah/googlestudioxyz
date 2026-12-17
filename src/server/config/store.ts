import type { SupabaseClient } from '@supabase/supabase-js'

export type VersionStatus = 'pending' | 'active' | 'retired' | 'failed' | 'discarded'

/** One stored version. value_enc is ciphertext; it never leaves the server. */
export interface VersionRow {
  id: string
  config_key: string
  version: number
  status: VersionStatus
  value_enc: string | null
  enc_key_id: string | null
  fingerprint: string | null
  is_secret: boolean
  batch_id: string | null
  note: string | null
  test_ok: boolean | null
  test_message: string | null
  tested_at: string | null
  created_by: string | null
  created_at: string
  activated_at: string | null
  retired_at: string | null
}

export interface AuditRow {
  id: string
  actor_email: string | null
  action: string
  config_key: string | null
  version: number | null
  batch_id: string | null
  outcome: 'ok' | 'failed' | 'rejected'
  detail: Record<string, unknown>
  created_at: string
}

export type ApplyOp = 'set' | 'stage' | 'activate' | 'deactivate' | 'discard'
export interface ApplyItem {
  key: string
  op: ApplyOp
  /** id of the version the caller saw as active ('' for none); a mismatch fails the whole batch with version_conflict */
  expected_active?: string
  version_id?: string
  value_enc?: string
  enc_key_id?: string
  fingerprint?: string
  is_secret?: boolean
  note?: string
  test_ok?: boolean
  test_message?: string
}
export interface ApplyBatch {
  actorId: string
  actorEmail: string | null
  action: string
  batchId: string
  items: ApplyItem[]
}
export interface ApplyResultItem {
  key: string
  op: ApplyOp
  id: string | null
  version: number | null
}

/** Raised by apply(); the whole batch was rolled back. reason is a stable code, key names the item that failed. */
export class ConfigStoreError extends Error {
  constructor(public reason: 'version_conflict' | 'not_activatable' | 'nothing_active' | 'not_discardable' | 'missing_value' | 'unavailable' | 'failed', public key?: string) {
    super(`runtime config store: ${reason}${key ? ` (${key})` : ''}`)
  }
}

export interface ConfigStore {
  activeVersions(): Promise<Pick<VersionRow, 'id' | 'config_key' | 'version' | 'value_enc' | 'fingerprint' | 'activated_at' | 'test_ok' | 'tested_at'>[]>
  versions(key?: string): Promise<VersionRow[]>
  version(id: string): Promise<VersionRow | null>
  /** all items in one transaction, audit rows included */
  apply(batch: ApplyBatch): Promise<ApplyResultItem[]>
  recordTest(id: string, ok: boolean, message: string): Promise<void>
  audit(entry: { actorId: string | null; actorEmail: string | null; action: string; key?: string | null; version?: number | null; batchId?: string | null; outcome: AuditRow['outcome']; detail?: Record<string, unknown> }): Promise<void>
  listAudit(opts: { limit: number; offset: number; key?: string }): Promise<{ rows: AuditRow[]; total: number }>
}

const VERSION_COLS = 'id, config_key, version, status, value_enc, enc_key_id, fingerprint, is_secret, batch_id, note, test_ok, test_message, tested_at, created_by, created_at, activated_at, retired_at'
const STORE_REASONS = ['version_conflict', 'not_activatable', 'nothing_active', 'not_discardable', 'missing_value'] as const

function fail(what: string, error: { message: string; code?: string }): never {
  console.error(`[runtime-config] ${what}:`, error.code ?? '', error.message.slice(0, 120))
  // 42P01: the 0400 migration has not been applied yet
  throw new ConfigStoreError(error.code === '42P01' || error.code === 'PGRST205' || error.code === 'PGRST202' ? 'unavailable' : 'failed')
}

/** Service-role store. Use only after the caller is verified as owner (or for the server's own config reads). */
export class SupabaseConfigStore implements ConfigStore {
  constructor(private admin: SupabaseClient) {}

  async activeVersions() {
    const res = await this.admin.from('owner_runtime_config_versions').select('id, config_key, version, value_enc, fingerprint, activated_at, test_ok, tested_at').eq('status', 'active')
    if (res.error) fail('read active', res.error)
    return (res.data ?? []) as Awaited<ReturnType<ConfigStore['activeVersions']>>
  }

  async versions(key?: string) {
    let q = this.admin.from('owner_runtime_config_versions').select(VERSION_COLS).order('version', { ascending: false }).limit(500)
    if (key) q = q.eq('config_key', key)
    const res = await q
    if (res.error) fail('read versions', res.error)
    return (res.data ?? []) as VersionRow[]
  }

  async version(id: string) {
    const res = await this.admin.from('owner_runtime_config_versions').select(VERSION_COLS).eq('id', id).maybeSingle()
    if (res.error) fail('read version', res.error)
    return (res.data ?? null) as VersionRow | null
  }

  async apply(batch: ApplyBatch) {
    const res = await this.admin.rpc('owner_runtime_config_apply', { p_actor: batch.actorId, p_actor_email: batch.actorEmail, p_action: batch.action, p_batch: batch.batchId, p_items: batch.items })
    if (res.error) {
      const m = /^(\w+):(\w+)/.exec(res.error.message ?? '')
      const reason = STORE_REASONS.find((r) => r === m?.[1])
      if (reason) throw new ConfigStoreError(reason, m?.[2])
      fail('apply', res.error)
    }
    return (res.data ?? []) as ApplyResultItem[]
  }

  async recordTest(id: string, ok: boolean, message: string) {
    const row = await this.version(id)
    if (!row) return
    const patch: Record<string, unknown> = { test_ok: ok, test_message: message.slice(0, 300), tested_at: new Date().toISOString() }
    if (!ok && row.status === 'pending') patch.status = 'failed'
    const res = await this.admin.from('owner_runtime_config_versions').update(patch).eq('id', id)
    if (res.error) fail('record test', res.error)
  }

  async audit(e: Parameters<ConfigStore['audit']>[0]) {
    const res = await this.admin.from('owner_runtime_config_audit').insert({ actor_id: e.actorId, actor_email: e.actorEmail, action: e.action, config_key: e.key ?? null, version: e.version ?? null, batch_id: e.batchId ?? null, outcome: e.outcome, detail: e.detail ?? {} })
    if (res.error) console.error('[runtime-config] audit write failed:', res.error.message.slice(0, 120))
  }

  async listAudit(o: { limit: number; offset: number; key?: string }) {
    let q = this.admin.from('owner_runtime_config_audit').select('id, actor_email, action, config_key, version, batch_id, outcome, detail, created_at', { count: 'exact' }).order('created_at', { ascending: false }).range(o.offset, o.offset + o.limit - 1)
    if (o.key) q = q.eq('config_key', o.key)
    const res = await q
    if (res.error) fail('read audit', res.error)
    return { rows: (res.data ?? []) as AuditRow[], total: res.count ?? 0 }
  }
}
