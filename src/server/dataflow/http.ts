import { z } from 'zod'
import { DataFlowInput } from '#/engine/dataflow'
import type { CrmRepository } from '#/server/crm/repository'
import { DataFlowService } from './service'

const WsId = z.string().regex(/^[A-Za-z0-9_-]{1,80}$/)
const Id = z.string().regex(/^[A-Za-z0-9_.:-]{1,160}$/)
const Version = z.number().int().min(1)
const Ref = z.object({ objectId: Id, fieldId: Id }).strict()

/** POST /api/dataflow body. Strict shapes; the database re-checks membership and permission on every call. */
export const DataFlowBody = z.discriminatedUnion('op', [
  z.object({ op: z.literal('catalog'), workspaceId: WsId }).strict(),
  z.object({ op: z.literal('list'), workspaceId: WsId }).strict(),
  z.object({ op: z.literal('get'), workspaceId: WsId, id: Id }).strict(),
  z.object({ op: z.literal('validate'), workspaceId: WsId, flow: DataFlowInput }).strict(),
  z.object({ op: z.literal('save'), workspaceId: WsId, flow: DataFlowInput, expectedVersion: Version.nullable().optional() }).strict(),
  z.object({ op: z.literal('activate'), workspaceId: WsId, id: Id, expectedVersion: Version }).strict(),
  z.object({ op: z.literal('deactivate'), workspaceId: WsId, id: Id, expectedVersion: Version }).strict(),
  z.object({ op: z.literal('versions'), workspaceId: WsId, id: Id }).strict(),
  z.object({ op: z.literal('restore'), workspaceId: WsId, id: Id, version: Version, expectedVersion: Version }).strict(),
  z.object({ op: z.literal('delete'), workspaceId: WsId, id: Id, expectedVersion: Version }).strict(),
  z.object({ op: z.literal('runs'), workspaceId: WsId, flowId: Id.nullable().optional(), limit: z.number().int().min(1).max(500).optional() }).strict(),
  z.object({ op: z.literal('dryRun'), workspaceId: WsId, recordId: Id, flowId: Id.optional(), flow: DataFlowInput.optional(), cascade: z.boolean().optional() }).strict(),
  z.object({ op: z.literal('impact'), workspaceId: WsId, field: Ref }).strict(),
  z.object({ op: z.literal('deleteField'), workspaceId: WsId, field: Ref, confirm: z.boolean() }).strict(),
  z.object({ op: z.literal('changes'), workspaceId: WsId }).strict(),
  z.object({ op: z.literal('undo'), workspaceId: WsId, changeId: z.string().uuid() }).strict(),
])
export type DataFlowBody = z.infer<typeof DataFlowBody>

export async function handleDataFlow(repo: CrmRepository, body: DataFlowBody): Promise<Record<string, unknown>> {
  const s = new DataFlowService(repo, body.workspaceId)
  switch (body.op) {
    case 'catalog': {
      const c = await s.catalog()
      return { ok: true, objects: c.objects, relationships: c.relationships(), flows: c.flows }
    }
    case 'list': return { ok: true, flows: await s.list() }
    case 'get': return { ok: true, flow: await s.get(body.id) }
    case 'validate': {
      const v = await s.validate(body.flow)
      return { ok: v.ok, errors: v.errors, warnings: v.warnings }
    }
    case 'save': return { ok: true, ...(await s.save(body.flow, body.expectedVersion ?? null)) }
    case 'activate': return { ok: true, flow: await s.setEnabled(body.id, true, body.expectedVersion) }
    case 'deactivate': return { ok: true, flow: await s.setEnabled(body.id, false, body.expectedVersion) }
    case 'versions': return { ok: true, versions: await s.versions(body.id) }
    case 'restore': return { ok: true, flow: await s.restore(body.id, body.version, body.expectedVersion) }
    case 'delete': return { ok: true, flow: await s.remove(body.id, body.expectedVersion) }
    case 'runs': return { ok: true, runs: await s.runs(body.flowId, body.limit) }
    case 'dryRun': return { ok: true, dryRun: true, ...(await s.dryRun({ flow: body.flow, flowId: body.flowId, recordId: body.recordId, cascade: body.cascade })) }
    case 'impact': return { ok: true, impact: await s.impact(body.field) }
    case 'deleteField': return { ok: true, ...(await s.deleteField(body.field, body.confirm)) }
    case 'changes': return { ok: true, changes: await s.changes() }
    case 'undo': return { ok: true, ...(await s.undo(body.changeId)) }
  }
}
