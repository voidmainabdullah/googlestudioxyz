import type { CrmRecordRow } from '#/lib/crm/types'
import type { ClaimInput, ClaimResult, DataFlowDefinition, DataFlowRun, DataFlowStore, RecordPort, RecordSnapshot } from '#/engine/dataflow'
import type { CrmRepository, RpcClient } from '#/server/crm/repository'
import { ApiError } from '#/server/http'

const snap = (r: CrmRecordRow): RecordSnapshot => ({ id: r.id, objectId: r.moduleId, version: r.version, data: r.data ?? {}, deletedAt: r.deletedAt })

/**
 * The engine's record port over CrmRepository: every read and write is a database function run as one member (their JWT), so
 * membership, permissions, field access and validation apply to data flows exactly as they do to people. Writes are already
 * verified by a read-back inside CrmRepository.writeRecord; the executor reads back once more and compares the field.
 */
export class CrmRecordPort implements RecordPort {
  constructor(private readonly repo: CrmRepository) {}

  async get(ws: string, id: string): Promise<RecordSnapshot | null> {
    try {
      return snap(await this.repo.getRecord(ws, id))
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) return null
      throw e
    }
  }

  async linked(ws: string, objectId: string, linkFieldId: string, recordId: string): Promise<RecordSnapshot[]> {
    const res = await this.repo.queryRecords(ws, objectId, { where: [{ field: linkFieldId, op: 'equals', value: recordId }], limit: 500 })
    // crm_match compares case-insensitively; record ids are case-sensitive, so filter exactly
    return res.records.filter((r) => (Array.isArray(r.data[linkFieldId]) ? (r.data[linkFieldId] as unknown[]).includes(recordId) : r.data[linkFieldId] === recordId)).map(snap)
  }

  async write(ws: string, target: RecordSnapshot, patch: Record<string, unknown>, mutationId: string): Promise<RecordSnapshot> {
    const res = await this.repo.writeRecord(ws, { op: 'update', id: target.id, data: patch, expectedVersion: target.version, mutationId })
    return snap(res.value as CrmRecordRow)
  }
}

async function call<T>(db: RpcClient, fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await db.rpc(fn, args)
  if (error) throw Object.assign(new Error(`${fn}: ${error.code ?? ''} ${(error.message ?? '').slice(0, 160)}`), { status: 503, code: 'dataflow_store_error' })
  return data as T
}

/** Engine storage through the service-role functions of migration 0750 (claims, watermarks, run log, retries). */
export class RpcDataFlowStore implements DataFlowStore {
  constructor(private readonly admin: RpcClient) {}

  activeFlows(workspaceId: string) {
    return call<DataFlowDefinition[]>(this.admin, 'crm_dataflow_active', { p_workspace: workspaceId })
  }

  claim(c: ClaimInput) {
    return call<ClaimResult>(this.admin, 'crm_dataflow_claim', { p_workspace: c.workspaceId, p_key: c.idempotencyKey, p_flow: c.flowId, p_flow_version: c.flowVersion, p_record: c.sourceRecordId, p_version: c.sourceVersion, p_event: c.eventId })
  }

  async logRun(run: DataFlowRun) {
    await call(this.admin, 'crm_dataflow_log_run', { p_run: run })
  }

  dueRetries(limit: number) {
    return call<DataFlowRun[]>(this.admin, 'crm_dataflow_due_retries', { p_limit: limit })
  }
}

/** Dry runs and previews: nothing is claimed or logged, and no active flow is read from storage. */
export const previewStore = (flows: DataFlowDefinition[] = []): DataFlowStore => ({
  activeFlows: async () => flows,
  claim: async () => 'new',
  logRun: async () => undefined,
})
