import { ConfigStoreError, type ApplyBatch, type ApplyResultItem, type AuditRow, type ConfigStore, type VersionRow } from '#/server/config/store'

/**
 * In-memory ConfigStore with the same rules as owner_runtime_config_apply(): one active version per key, expected_active
 * conflict checks, and all-or-nothing batches (state is restored when any item fails). `failAfter` makes the Nth item of the
 * next batch fail, to prove a half-applied batch is rolled back.
 */
export class MemoryConfigStore implements ConfigStore {
  rows: VersionRow[] = []
  auditRows: AuditRow[] = []
  failAfter: number | null = null
  private clock = Date.UTC(2026, 11, 1)

  private now() {
    return new Date((this.clock += 1000)).toISOString()
  }

  async activeVersions() {
    return this.rows.filter((r) => r.status === 'active').map((r) => ({ id: r.id, config_key: r.config_key, version: r.version, value_enc: r.value_enc, fingerprint: r.fingerprint, activated_at: r.activated_at, test_ok: r.test_ok, tested_at: r.tested_at }))
  }
  async versions(key?: string) {
    return this.rows.filter((r) => !key || r.config_key === key).sort((a, b) => b.version - a.version).map((r) => ({ ...r }))
  }
  async version(id: string) {
    const r = this.rows.find((x) => x.id === id)
    return r ? { ...r } : null
  }

  async apply(batch: ApplyBatch): Promise<ApplyResultItem[]> {
    const savedRows = this.rows.map((r) => ({ ...r }))
    const savedAudit = [...this.auditRows]
    const results: ApplyResultItem[] = []
    try {
      batch.items.forEach((it, i) => {
        if (this.failAfter !== null && i >= this.failAfter) throw new ConfigStoreError('failed', it.key)
        const cur = this.rows.find((r) => r.config_key === it.key && r.status === 'active')
        if (it.expected_active !== undefined && (cur?.id ?? '') !== it.expected_active) throw new ConfigStoreError('version_conflict', it.key)
        let target: VersionRow | undefined
        if (it.op === 'set' || it.op === 'stage') {
          if (!it.value_enc) throw new ConfigStoreError('missing_value', it.key)
          if (it.op === 'set' && cur) Object.assign(cur, { status: 'retired', retired_at: this.now() })
          const version = Math.max(0, ...this.rows.filter((r) => r.config_key === it.key).map((r) => r.version)) + 1
          target = { id: crypto.randomUUID(), config_key: it.key, version, status: it.op === 'set' ? 'active' : 'pending', value_enc: it.value_enc, enc_key_id: it.enc_key_id ?? null, fingerprint: it.fingerprint ?? null, is_secret: it.is_secret ?? true, batch_id: batch.batchId, note: it.note ?? null, test_ok: it.test_ok ?? null, test_message: it.test_message ?? null, tested_at: it.test_ok !== undefined ? this.now() : null, created_by: batch.actorId, created_at: this.now(), activated_at: it.op === 'set' ? this.now() : null, retired_at: null }
          this.rows.push(target)
        } else if (it.op === 'activate') {
          target = this.rows.find((r) => r.id === it.version_id && r.config_key === it.key && ['pending', 'retired', 'failed'].includes(r.status) && r.value_enc)
          if (!target) throw new ConfigStoreError('not_activatable', it.key)
          if (cur) Object.assign(cur, { status: 'retired', retired_at: this.now() })
          Object.assign(target, { status: 'active', activated_at: this.now(), retired_at: null })
        } else if (it.op === 'deactivate') {
          if (!cur) throw new ConfigStoreError('nothing_active', it.key)
          Object.assign(cur, { status: 'retired', retired_at: this.now() })
          target = cur
        } else if (it.op === 'discard') {
          target = this.rows.find((r) => r.id === it.version_id && r.config_key === it.key && ['pending', 'retired', 'failed'].includes(r.status))
          if (!target) throw new ConfigStoreError('not_discardable', it.key)
          Object.assign(target, { status: 'discarded', value_enc: null })
        }
        this.auditRows.push({ id: crypto.randomUUID(), actor_email: batch.actorEmail, action: batch.action, config_key: it.key, version: target?.version ?? null, batch_id: batch.batchId, outcome: 'ok', detail: { op: it.op, fingerprint: it.fingerprint ?? null }, created_at: this.now() })
        results.push({ key: it.key, op: it.op, id: target?.id ?? null, version: target?.version ?? null })
      })
    } catch (e) {
      this.rows = savedRows
      this.auditRows = savedAudit
      throw e
    } finally {
      this.failAfter = null
    }
    return results
  }

  async recordTest(id: string, ok: boolean, message: string) {
    const r = this.rows.find((x) => x.id === id)
    if (!r) return
    Object.assign(r, { test_ok: ok, test_message: message, tested_at: this.now() })
    if (!ok && r.status === 'pending') r.status = 'failed'
  }
  async audit(e: Parameters<ConfigStore['audit']>[0]) {
    this.auditRows.push({ id: crypto.randomUUID(), actor_email: e.actorEmail, action: e.action, config_key: e.key ?? null, version: e.version ?? null, batch_id: e.batchId ?? null, outcome: e.outcome, detail: e.detail ?? {}, created_at: this.now() })
  }
  async listAudit(o: { limit: number; offset: number; key?: string }) {
    const rows = this.auditRows.filter((r) => !o.key || r.config_key === o.key).reverse()
    return { rows: rows.slice(o.offset, o.offset + o.limit), total: rows.length }
  }
}
