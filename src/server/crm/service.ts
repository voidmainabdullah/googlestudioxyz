import { z } from 'zod'
import { OBJECT_KINDS } from '#/lib/crm/types'
import { ApiError } from '#/server/http'
import type { CrmRepository } from './repository'

/**
 * POST /api/crm body: one operation, or a batch of record/module/object writes. Every shape is strict (unknown keys are refused)
 * and bounded; the database checks membership, permissions, field access, values and versions again for each call.
 * The workspace id is a plain id the database resolves against the caller's memberships, so naming a workspace you are not in
 * gets the same "not found" as a workspace that does not exist (no IDOR, nothing learned about other tenants).
 */
const Id = z.string().regex(/^[A-Za-z0-9_.:-]{1,160}$/)
const WsId = z.string().regex(/^[A-Za-z0-9_-]{1,80}$/)
const Version = z.number().int().min(1).nullable().optional()
const Json = z.record(z.string(), z.unknown())
const Kind = z.enum(OBJECT_KINDS)
const Role = z.enum(['owner', 'admin', 'manager', 'member', 'viewer'])
const Condition = z.object({ field: z.string().max(160), op: z.enum(['equals', 'not_equals', 'contains', 'not_contains', 'greater', 'less', 'empty', 'not_empty', 'in']), value: z.unknown().optional() }).strict()

export const RecordWriteBody = z
  .object({
    op: z.enum(['create', 'update', 'delete', 'restore', 'archive', 'unarchive', 'purge']),
    id: Id,
    moduleId: Id.optional(),
    data: Json.optional(),
    meta: Json.optional(),
    expectedVersion: Version,
    mutationId: z.string().max(120).optional(),
  })
  .strict()

const ModuleWrite = z.object({ type: z.literal('module.upsert'), module: Json.and(z.object({ id: Id, name: z.string().min(1).max(200) })), expectedVersion: Version }).strict()
const ModuleDelete = z.object({ type: z.literal('module.delete'), id: Id, expectedVersion: Version }).strict()
const ObjectWrite = z
  .object({ type: z.literal('object.upsert'), kind: Kind, id: Id, doc: Json, expectedVersion: Version, moduleId: Id.nullable().optional(), parentId: Id.nullable().optional(), name: z.string().max(300).nullable().optional(), position: z.number().int().nullable().optional() })
  .strict()
const ObjectDelete = z.object({ type: z.literal('object.delete'), kind: Kind, id: Id, expectedVersion: Version }).strict()
const RecordWriteItem = RecordWriteBody.extend({ type: z.literal('record') }).strict()
export const WriteItem = z.discriminatedUnion('type', [RecordWriteItem, ModuleWrite, ModuleDelete, ObjectWrite, ObjectDelete])
export type WriteItem = z.infer<typeof WriteItem>

export const CrmBody = z.discriminatedUnion('op', [
  z.object({ op: z.literal('workspaces.list') }).strict(),
  z.object({ op: z.literal('workspaces.ensurePersonal'), preferredId: WsId.nullable().optional(), name: z.string().max(120).optional() }).strict(),
  z.object({ op: z.literal('workspaces.create'), id: WsId, name: z.string().trim().min(1).max(120), kind: z.enum(['project', 'team']).optional(), description: z.string().max(2000).nullable().optional(), icon: z.string().max(60).nullable().optional(), color: z.string().max(40).nullable().optional(), settings: Json.optional() }).strict(),
  z.object({ op: z.literal('workspaces.update'), workspaceId: WsId, patch: z.object({ name: z.string().max(120).optional(), description: z.string().max(2000).nullable().optional(), icon: z.string().max(60).optional(), color: z.string().max(40).optional(), settings: Json.optional() }).strict(), expectedVersion: Version }).strict(),
  z.object({ op: z.literal('workspaces.delete'), workspaceId: WsId, expectedVersion: Version }).strict(),
  z.object({ op: z.literal('members.list'), workspaceId: WsId }).strict(),
  z.object({ op: z.literal('members.invite'), workspaceId: WsId, email: z.string().email().max(320), role: Role }).strict(),
  z.object({ op: z.literal('members.update'), workspaceId: WsId, userId: z.string().uuid(), role: Role, permissions: z.object({ grant: z.array(z.string().max(60)).max(30).optional(), deny: z.array(z.string().max(60)).max(30).optional() }).strict().nullable().optional(), fieldAccess: z.record(z.string(), z.record(z.string(), z.enum(['edit', 'view', 'hidden']))).nullable().optional() }).strict(),
  z.object({ op: z.literal('members.remove'), workspaceId: WsId, userId: z.string().uuid() }).strict(),
  z.object({ op: z.literal('snapshot'), workspaceId: WsId, after: Id.nullable().optional(), limit: z.number().int().min(1).max(5000).optional() }).strict(),
  z.object({ op: z.literal('changes'), workspaceId: WsId, cursor: z.number().int().min(0), limit: z.number().int().min(1).max(2000).optional() }).strict(),
  z.object({ op: z.literal('record.get'), workspaceId: WsId, id: Id }).strict(),
  z.object({ op: z.literal('record.related'), workspaceId: WsId, id: Id }).strict(),
  z.object({ op: z.literal('record.history'), workspaceId: WsId, id: Id, limit: z.number().int().min(1).max(200).optional() }).strict(),
  z.object({ op: z.literal('records.query'), workspaceId: WsId, moduleId: Id.nullable(), query: z.object({ search: z.string().max(200).optional(), where: z.array(Condition).max(20).optional(), includeDeleted: z.boolean().optional(), includeArchived: z.boolean().optional(), limit: z.number().int().min(1).max(500).optional(), offset: z.number().int().min(0).optional(), orderBy: z.string().max(160).optional(), desc: z.boolean().optional() }).strict().optional() }).strict(),
  z.object({ op: z.literal('records.aggregate'), workspaceId: WsId, moduleId: Id, metric: z.enum(['count', 'sum', 'avg', 'min', 'max']), field: Id.nullable().optional(), groupBy: Id.nullable().optional(), where: z.array(Condition).max(20).optional() }).strict(),
  z.object({ op: z.literal('module.get'), workspaceId: WsId, id: Id }).strict(),
  z.object({ op: z.literal('object.get'), workspaceId: WsId, kind: Kind, id: Id }).strict(),
  z.object({ op: z.literal('module.restore'), workspaceId: WsId, id: Id }).strict(),
  z.object({ op: z.literal('record.write'), workspaceId: WsId, write: RecordWriteBody }).strict(),
  z.object({ op: z.literal('write'), workspaceId: WsId, items: z.array(WriteItem).min(1).max(100) }).strict(),
])
export type CrmBody = z.infer<typeof CrmBody>

export interface WriteResult {
  index: number
  ok: boolean
  value?: unknown
  error?: { code: string; message: string; details: Record<string, unknown>; status: number }
}

async function runWrite(repo: CrmRepository, ws: string, item: WriteItem): Promise<unknown> {
  switch (item.type) {
    case 'record': {
      const { type: _t, ...w } = item
      return (await repo.writeRecord(ws, w)).value
    }
    case 'module.upsert':
      return (await repo.upsertModule(ws, item.module, item.expectedVersion ?? null)).value
    case 'module.delete':
      return (await repo.deleteModule(ws, item.id, item.expectedVersion ?? null)).value
    case 'object.upsert':
      return (await repo.upsertObject(ws, item)).value
    case 'object.delete':
      return (await repo.deleteObject(ws, item.kind, item.id, item.expectedVersion ?? null)).value
  }
}

/**
 * A batch is a list of independent writes, applied in order; each is its own transaction and reports its own outcome, so one
 * conflict does not lose the others. Authentication and setup failures stop the whole batch (nothing after them can succeed).
 */
export async function runWrites(repo: CrmRepository, ws: string, items: WriteItem[]): Promise<WriteResult[]> {
  const out: WriteResult[] = []
  for (const [index, item] of items.entries()) {
    try {
      out.push({ index, ok: true, value: await runWrite(repo, ws, item) })
    } catch (e) {
      if (!(e instanceof ApiError)) throw e
      if (e.status === 401 || e.status === 503 || e.code === 'database_not_ready') throw e
      out.push({ index, ok: false, error: { code: e.code, message: e.message, details: (e.extra.details as Record<string, unknown>) ?? {}, status: e.status } })
    }
  }
  return out
}

export async function handleCrm(repo: CrmRepository, body: CrmBody): Promise<Record<string, unknown>> {
  switch (body.op) {
    case 'workspaces.list':
      return { ok: true, workspaces: await repo.listWorkspaces() }
    case 'workspaces.ensurePersonal': {
      const id = await repo.ensurePersonalWorkspace(body.preferredId, body.name)
      return { ok: true, workspaceId: id, workspaces: await repo.listWorkspaces() }
    }
    case 'workspaces.create':
      return { ok: true, workspace: await repo.createWorkspace(body) }
    case 'workspaces.update':
      return { ok: true, workspace: await repo.updateWorkspace(body.workspaceId, body.patch, body.expectedVersion ?? null) }
    case 'workspaces.delete':
      return { ok: true, ...(await repo.deleteWorkspace(body.workspaceId, body.expectedVersion ?? null)) }
    case 'members.list':
      return { ok: true, members: await repo.listMembers(body.workspaceId) }
    case 'members.invite':
      return { ok: true, member: await repo.inviteMember(body.workspaceId, body.email, body.role) }
    case 'members.update':
      return { ok: true, member: await repo.upsertMember(body.workspaceId, body.userId, body.role, body.permissions ?? null, body.fieldAccess ?? null) }
    case 'members.remove':
      return { ok: true, ...(await repo.removeMember(body.workspaceId, body.userId)) }
    case 'snapshot':
      return { ok: true, snapshot: await repo.snapshot(body.workspaceId, body.after, body.limit) }
    case 'changes':
      return { ok: true, changes: await repo.changesSince(body.workspaceId, body.cursor, body.limit) }
    case 'record.get':
      return { ok: true, record: await repo.getRecord(body.workspaceId, body.id) }
    case 'record.related':
      return { ok: true, related: await repo.related(body.workspaceId, body.id) }
    case 'record.history':
      return { ok: true, history: await repo.history(body.workspaceId, body.id, body.limit) }
    case 'records.query':
      return { ok: true, ...(await repo.queryRecords(body.workspaceId, body.moduleId, body.query ?? {})) }
    case 'records.aggregate':
      return { ok: true, groups: await repo.aggregate(body.workspaceId, body.moduleId, body.metric, body.field, body.groupBy, body.where ?? []) }
    case 'module.get':
      return { ok: true, module: await repo.getModule(body.workspaceId, body.id) }
    case 'object.get':
      return { ok: true, object: await repo.getObject(body.workspaceId, body.kind, body.id) }
    case 'module.restore':
      return { ok: true, module: (await repo.restoreModule(body.workspaceId, body.id)).value }
    case 'record.write': {
      const res = await repo.writeRecord(body.workspaceId, body.write)
      return { ok: true, record: res.value, verified: res.verified }
    }
    case 'write':
      return { ok: true, results: await runWrites(repo, body.workspaceId, body.items) }
  }
}

export const MigrateBody = z.discriminatedUnion('op', [
  z.object({ op: z.literal('start'), source: z.enum(['namespaced', 'backup', 'recovery']), sourceKey: z.string().max(200), deviceId: z.string().max(120), manifest: Json }).strict(),
  z.object({ op: z.literal('batch'), runId: z.string().uuid(), kind: z.enum(['workspace', 'module', 'record', 'object']), batchNo: z.number().int().min(0).max(100_000), checksum: z.string().regex(/^[0-9a-f]{64}$/), items: z.string().max(4_194_304) }).strict(),
  z.object({ op: z.literal('verify'), runId: z.string().uuid(), items: z.array(z.object({ kind: z.enum(['workspace', 'module', 'record', 'object']), id: z.string().max(160), workspaceId: z.string().max(80).optional(), objectKind: z.string().max(40).optional() }).strict()).max(5000) }).strict(),
  z.object({ op: z.literal('finish'), runId: z.string().uuid(), status: z.enum(['verifying', 'completed', 'completed_with_issues', 'failed', 'abandoned']), report: Json }).strict(),
  z.object({ op: z.literal('runs') }).strict(),
  z.object({ op: z.literal('quarantine'), source: z.enum(['legacy_unnamespaced', 'id_conflict', 'other_namespace']), checksum: z.string().regex(/^[0-9a-f]{64}$/), payload: z.string().max(8_388_608), summary: Json }).strict(),
  z.object({ op: z.literal('recovery.list') }).strict(),
  z.object({ op: z.literal('recovery.get'), id: z.string().uuid() }).strict(),
  z.object({ op: z.literal('recovery.resolve'), id: z.string().uuid(), status: z.enum(['claimed', 'discarded']), workspaceId: WsId.nullable().optional() }).strict(),
])
export type MigrateBody = z.infer<typeof MigrateBody>

export async function handleMigrate(repo: CrmRepository, body: MigrateBody): Promise<Record<string, unknown>> {
  switch (body.op) {
    case 'start':
      return { ok: true, ...(await repo.migrationStart(body.source, body.sourceKey, body.deviceId, body.manifest)) }
    case 'batch':
      return { ok: true, result: await repo.migrationApplyBatch(body.runId, body.kind, body.batchNo, body.checksum, body.items) }
    case 'verify':
      return { ok: true, ...(await repo.migrationVerify(body.runId, body.items)) }
    case 'finish':
      return { ok: true, ...(await repo.migrationFinish(body.runId, body.status, body.report)) }
    case 'runs':
      return { ok: true, runs: await repo.migrationRuns() }
    case 'quarantine':
      return { ok: true, ...(await repo.quarantine(body.source, body.checksum, body.payload, body.summary)) }
    case 'recovery.list':
      return { ok: true, items: await repo.recoveryList() }
    case 'recovery.get':
      return { ok: true, item: await repo.recoveryGet(body.id) }
    case 'recovery.resolve':
      return { ok: true, ...(await repo.recoveryResolve(body.id, body.status, body.workspaceId)) }
  }
}
