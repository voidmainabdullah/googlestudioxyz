import type { DataFlowDefinition, DataFlowRun, RecordSnapshot } from './types'
import type { ClaimInput, ClaimResult, DataFlowStore } from './executor'
import type { OperationPort } from './operations'
import { sameValue } from './coerce'

/**
 * In-memory implementations of the engine's ports. The claim and watermark rules are the same ones the database functions in
 * migration 0750 enforce, so tests of the executor exercise the real duplicate / out-of-order behaviour.
 */
export class MemoryDataFlowStore implements DataFlowStore {
  flows: DataFlowDefinition[] = []
  runs: DataFlowRun[] = []
  keys = new Set<string>()
  watermarks = new Map<string, number>()

  constructor(flows: DataFlowDefinition[] = [], private readonly now: () => Date = () => new Date()) {
    this.flows = flows
  }

  async activeFlows(workspaceId: string) {
    return this.flows.filter((f) => f.workspaceId === workspaceId && f.enabled)
  }

  async claim(c: ClaimInput): Promise<ClaimResult> {
    if (this.keys.has(c.idempotencyKey)) return 'duplicate'
    const wk = `${c.workspaceId}|${c.flowId}|${c.sourceRecordId}`
    const seen = this.watermarks.get(wk)
    if (seen !== undefined && c.sourceVersion < seen) return 'stale'
    this.keys.add(c.idempotencyKey)
    this.watermarks.set(wk, Math.max(seen ?? 0, c.sourceVersion))
    return 'new'
  }

  async logRun(run: DataFlowRun) {
    if (run.retryOf) {
      const prev = this.runs.find((r) => r.id === run.retryOf)
      if (prev && prev.status === 'retry') prev.status = 'retried'
    }
    this.runs.push(run)
  }

  async dueRetries(limit: number) {
    const now = this.now().getTime()
    return this.runs.filter((r) => r.status === 'retry' && (!r.nextAttemptAt || new Date(r.nextAttemptAt).getTime() <= now)).slice(0, limit)
  }
}

export class MemoryRecordPort implements OperationPort {
  records = new Map<string, RecordSnapshot>()
  writes: { recordId: string; patch: Record<string, unknown>; mutationId: string }[] = []
  /** test hook: throw from write() for these record ids */
  failWrites = new Map<string, Error>()

  constructor(records: RecordSnapshot[] = []) {
    for (const r of records) this.records.set(r.id, structuredClone(r))
  }

  async get(_ws: string, id: string) {
    const r = this.records.get(id)
    return r ? structuredClone(r) : null
  }

  async linked(_ws: string, objectId: string, linkFieldId: string, recordId: string) {
    return [...this.records.values()].filter((r) => r.objectId === objectId && !r.deletedAt && (Array.isArray(r.data[linkFieldId]) ? (r.data[linkFieldId] as unknown[]).includes(recordId) : r.data[linkFieldId] === recordId)).map((r) => structuredClone(r))
  }

  async write(_ws: string, target: RecordSnapshot, patch: Record<string, unknown>, mutationId: string) {
    const fail = this.failWrites.get(target.id)
    if (fail) throw fail
    const cur = this.records.get(target.id)
    if (!cur) throw Object.assign(new Error('record_not_found'), { status: 404, code: 'record_not_found' })
    if (cur.version !== target.version) throw Object.assign(new Error('version_conflict'), { status: 409, code: 'version_conflict' })
    const changed = Object.keys(patch).some((k) => !sameValue(cur.data[k], patch[k]))
    const next = changed ? { ...cur, version: cur.version + 1, data: { ...cur.data, ...patch } } : cur
    this.records.set(target.id, next)
    this.writes.push({ recordId: target.id, patch, mutationId })
    return structuredClone(next)
  }

  created: { id: string; flowId: string; recordId: string }[] = []

  async list(_ws: string, objectId: string) {
    return [...this.records.values()].filter((r) => r.objectId === objectId && !r.deletedAt).map((r) => structuredClone(r))
  }

  async findCreated(_ws: string, objectId: string, flowId: string, sourceRecordId: string) {
    const c = this.created.find((x) => x.flowId === flowId && x.recordId === sourceRecordId && this.records.get(x.id)?.objectId === objectId && !this.records.get(x.id)?.deletedAt)
    return c ? structuredClone(this.records.get(c.id)!) : null
  }

  async create(_ws: string, objectId: string, data: Record<string, unknown>, origin: { flowId: string; recordId: string }) {
    const id = `rec_${this.records.size + 1}`
    this.records.set(id, { id, objectId, version: 1, data: structuredClone(data) })
    this.created.push({ id, ...origin })
    return structuredClone(this.records.get(id)!)
  }

  /** a user edit: bumps the version and returns the event the database would emit */
  update(id: string, patch: Record<string, unknown>, eventId = `evt_${id}_${Math.random().toString(36).slice(2, 8)}`) {
    const cur = this.records.get(id)!
    const changedFields = Object.keys(patch).filter((k) => !sameValue(cur.data[k], patch[k]))
    const next = { ...cur, version: cur.version + 1, data: { ...cur.data, ...patch } }
    this.records.set(id, next)
    return { eventId, workspaceId: 'ws', type: 'record.updated', objectId: cur.objectId, recordId: id, version: next.version, changedFields }
  }
}
