import { DataFlowExecutor, SchemaCatalog, type ChangeEvent, type DataFlowDefinition, type DataFlowRun } from '#/engine/dataflow'
import type { CrmObjectRow } from '#/lib/crm/types'
import type { CrmRepository, RpcClient } from '#/server/crm/repository'
import type { OutboxEvent } from '#/server/crm/outbox'
import { CrmRecordPort, RpcDataFlowStore } from './ports'

/**
 * The record-update path into the engine: the CRM outbox (domain events written in the same transaction as each record change,
 * migration 0500) is drained by /api/crm-outbox, and every record.created / record.updated event passes through here before
 * webhooks are delivered. Flows run with their activator's authority: a short-lived JWT for that member, so the database applies
 * their current membership, permissions and field access to every read and write the flow makes.
 */
export interface DataFlowHookDeps {
  admin: RpcClient
  /** CrmRepository acting as one member (server-minted 60 s JWT) */
  repoFor: (userId: string) => Promise<CrmRepository>
  now?: () => Date
}

const pick = (o: Record<string, unknown>, keys: string[]) => Object.fromEntries(keys.map((k) => [k, o[k] ?? null]))

export function toChangeEvent(e: OutboxEvent & { correlationId?: string | null }): ChangeEvent | null {
  if (!e.entityId || !e.moduleId || e.version === null) return null
  return {
    eventId: e.eventId, schemaVersion: 1, workspaceId: e.workspaceId, type: e.type, objectId: e.moduleId, recordId: e.entityId, version: Number(e.version),
    changedFields: e.changedFields ?? [], previous: e.type === 'record.updated' && e.before && typeof e.before === 'object' ? pick(e.before, e.changedFields ?? []) : null, actorId: e.actorId, correlation: e.correlationId ?? null, occurredAt: e.occurredAt,
  }
}

export function dataflowEngine(d: DataFlowHookDeps) {
  const store = new RpcDataFlowStore(d.admin)
  const repos = new Map<string, Promise<CrmRepository>>()
  const repo = (userId: string) => {
    if (!repos.has(userId)) repos.set(userId, d.repoFor(userId))
    return repos.get(userId)!
  }
  const catalogs = new Map<string, Promise<SchemaCatalog>>()
  const perms = new Map<string, Promise<boolean>>()
  const activator = (f: DataFlowDefinition) => {
    if (!f.activatedBy) throw Object.assign(new Error('This flow has no activating member'), { status: 403, code: 'not_authorized' })
    return f.activatedBy
  }
  const catalog = (ws: string) => {
    if (!catalogs.has(ws)) {
      catalogs.set(ws, (async () => {
        const flows = await store.activeFlows(ws)
        const who = flows.find((f) => f.activatedBy)?.activatedBy
        if (!who) return new SchemaCatalog([], [], flows)
        const snap = await (await repo(who)).snapshot(ws, null, 1)
        return new SchemaCatalog((snap.modules ?? []).filter((m) => !m.deletedAt), ((snap.objects ?? []) as CrmObjectRow[]).map((o) => ({ kind: o.kind, id: o.id, name: o.name, moduleId: o.moduleId, doc: o.doc })), flows)
      })())
    }
    return catalogs.get(ws)!
  }
  const executor = new DataFlowExecutor({
    store,
    records: { get: async () => null, linked: async () => [], write: async () => { throw new Error('no actor') } },
    recordsFor: async (f) => new CrmRecordPort(await repo(activator(f))),
    catalog,
    authorize: async (f) => {
      const who = f.activatedBy
      if (!who) return false
      const k = `${f.workspaceId}|${who}`
      if (!perms.has(k)) perms.set(k, (async () => ((await (await repo(who)).listWorkspaces()).find((w) => w.id === f.workspaceId)?.permissions ?? []).includes('records.update'))())
      return perms.get(k)!
    },
    now: d.now,
  })
  return executor
}

export interface HookOutcome {
  ok: boolean
  final?: boolean
  reason?: string
  runs?: DataFlowRun[]
}

/** for drainOutbox: run the flows an event triggers. A throw here (storage down) leaves the event for a retry. */
export function dataflowOutboxHook(d: DataFlowHookDeps) {
  const executor = dataflowEngine(d)
  return async (e: OutboxEvent & { correlationId?: string | null }): Promise<HookOutcome> => {
    if (e.type !== 'record.created' && e.type !== 'record.updated') return { ok: true }
    const ev = toChangeEvent(e)
    if (!ev) return { ok: true }
    const res = await executor.handle(ev)
    if (res.rejected) return { ok: false, final: true, reason: res.rejected }
    return { ok: true, runs: res.runs }
  }
}

/** retries due failed flow runs (backoff, then dead letter); called by the same scheduled drain */
export const retryDataflows = (d: DataFlowHookDeps, limit = 25) => dataflowEngine(d).retryDue(limit)
