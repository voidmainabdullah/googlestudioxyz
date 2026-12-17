import { z } from 'zod'
import { limits } from '#/genius/limits'
import { chunk, mapLimit } from '#/lib/batch'
import { executePlan, report, validatePlan, type ActionResult, type LifecycleState, type PlannedAction } from '#/genius/plan/dag'
import { DataFlowInput } from '#/engine/dataflow'
import type { CrmRepository } from '#/server/crm/repository'
import { DataFlowService } from '#/server/dataflow/service'
import { ApiError } from '#/server/http'

/**
 * Structured schema operations: what the model PROPOSES. They become dependency-aware PlannedActions, and the only thing that
 * ever mutates is CrmRepository (database functions with membership, permission and version checks, each write read back).
 * Dependencies are derived from the operations themselves (relationship targets, dashboard sources, workflow modules), never
 * from the order the user wrote the request in.
 */
const Id = z.string().regex(/^[A-Za-z0-9_.:-]{1,160}$/)
const FieldIn = z.object({ id: Id, name: z.string().max(120).optional(), label: z.string().min(1).max(200), type: z.string().min(1).max(40), options: z.array(z.record(z.string(), z.unknown())).max(limits().options).optional(), relation: z.object({ moduleId: Id, cardinality: z.string().max(20), lookupFieldId: Id.optional() }).passthrough().optional() }).passthrough()
const Widget = z.object({ id: Id, type: z.string().max(40), title: z.string().max(200), moduleId: Id.optional(), fieldId: Id.optional(), expenseFieldId: Id.optional(), filters: z.array(z.record(z.string(), z.unknown())).max(20).optional() }).passthrough()
const Base = { id: Id, dependsOn: z.array(Id).max(1000).optional() }

export const SchemaOp = z.discriminatedUnion('op', [
  z.object({ ...Base, op: z.literal('module.create'), module: z.object({ id: Id, name: z.string().min(1).max(200), fields: z.array(FieldIn).max(limits().fieldsPerModule) }).passthrough() }).strict(),
  z.object({ ...Base, op: z.literal('field.add'), moduleId: Id, field: FieldIn }).strict(),
  z.object({ ...Base, op: z.literal('dashboard.create'), dashboard: z.object({ id: Id, name: z.string().min(1).max(200), widgets: z.array(Widget).max(limits().componentsPerDashboard) }).passthrough() }).strict(),
  z.object({ ...Base, op: z.literal('workflow.create'), workflow: z.object({ id: Id, moduleId: Id, name: z.string().min(1).max(200), trigger: z.object({ type: z.string(), fieldId: Id.optional() }).passthrough(), actions: z.array(z.record(z.string(), z.unknown())).max(100) }).passthrough() }).strict(),
  // field-level data flows (src/engine/dataflow): created disabled; activation is its own, explicitly requested operation
  z.object({ ...Base, op: z.literal('dataflow.create'), flow: DataFlowInput }).strict(),
  z.object({ ...Base, op: z.literal('dataflow.activate'), flowId: Id }).strict(),
  // forms, views, pipelines and formulas: parity with the Studio Builder. Each only references fields that must exist (checked in checkOps).
  z.object({ ...Base, op: z.literal('form.create'), form: z.object({ id: Id, moduleId: Id, name: z.string().min(1).max(200), fieldIds: z.array(Id).min(1).max(limits().fieldsPerModule) }).passthrough() }).strict(),
  z.object({ ...Base, op: z.literal('view.create'), view: z.object({ id: Id, moduleId: Id, name: z.string().min(1).max(200), type: z.enum(['table', 'kanban', 'calendar', 'gallery', 'list']).default('table'), fieldIds: z.array(Id).max(limits().fieldsPerModule).optional(), groupByFieldId: Id.optional(), filters: z.array(z.record(z.string(), z.unknown())).max(20).optional(), sort: z.array(z.record(z.string(), z.unknown())).max(5).optional() }).passthrough() }).strict(),
  z.object({ ...Base, op: z.literal('pipeline.create'), pipeline: z.object({ id: Id, moduleId: Id, name: z.string().min(1).max(200), stageFieldId: Id, fieldIds: z.array(Id).max(limits().fieldsPerModule).optional() }).passthrough() }).strict(),
  z.object({ ...Base, op: z.literal('formula.create'), moduleId: Id, field: z.object({ id: Id, label: z.string().min(1).max(200), expression: z.string().min(1).max(2000), resultType: z.enum(['number', 'currency', 'text', 'date', 'boolean']).default('number') }).strict() }).strict(),
  // structural change: the impact preview is shown before approval; the module is snapshotted so the change can be undone
  z.object({ ...Base, op: z.literal('field.delete'), moduleId: Id, fieldId: Id }).strict(),
  // data the user asked to add: records with their own ids (so running it again never adds a second copy), written in batches
  z.object({ ...Base, op: z.literal('records.create'), moduleId: Id, records: z.array(z.object({ id: Id, values: z.record(z.string(), z.unknown()) }).strict()).min(1).max(limits().recordsPerOp) }).strict(),
])
export type SchemaOp = z.infer<typeof SchemaOp>
export const SchemaOpsBody = z.array(SchemaOp).min(1).max(limits().opsPerPlan)

const moduleIdsOf = (o: SchemaOp): string[] => {
  switch (o.op) {
    case 'module.create': return o.module.fields.flatMap((f) => (f.relation ? [f.relation.moduleId] : []))
    case 'field.add': return [o.moduleId, ...(o.field.relation ? [o.field.relation.moduleId] : [])]
    case 'dashboard.create': return [...new Set(o.dashboard.widgets.flatMap((w) => (w.moduleId ? [w.moduleId] : [])))]
    case 'workflow.create': return [o.workflow.moduleId]
    case 'dataflow.create': return [...new Set([o.flow.source.objectId, o.flow.target.objectId, ...(o.flow.path ?? []).map((s) => s.objectId)])]
    case 'dataflow.activate': return []
    case 'field.delete': return [o.moduleId]
    case 'records.create': return [o.moduleId]
    case 'form.create': return [o.form.moduleId]
    case 'view.create': return [o.view.moduleId]
    case 'pipeline.create': return [o.pipeline.moduleId]
    case 'formula.create': return [o.moduleId]
  }
}

const targetOf = (o: SchemaOp): string => {
  switch (o.op) {
    case 'module.create': return o.module.id
    case 'field.add': return o.moduleId
    case 'dashboard.create': return o.dashboard.id
    case 'workflow.create': return o.workflow.id
    case 'dataflow.create': return o.flow.id
    case 'dataflow.activate': return o.flowId
    case 'field.delete': return `${o.moduleId}.${o.fieldId}`
    case 'records.create': return o.moduleId
    case 'form.create': return o.form.id
    case 'view.create': return o.view.id
    case 'pipeline.create': return o.pipeline.id
    case 'formula.create': return `${o.moduleId}.${o.field.id}`
  }
}
const permissionsOf = (o: SchemaOp): string[] =>
  o.op === 'view.create' || o.op === 'pipeline.create' ? ['views.manage'] : o.op === 'records.create' ? ['records.create'] : o.op === 'dashboard.create' ? ['dashboards.manage'] : o.op === 'workflow.create' || o.op === 'dataflow.create' ? ['workflows.manage'] : o.op === 'dataflow.activate' ? ['workflows.manage', 'records.update'] : ['schema.manage']
const riskOf = (o: SchemaOp): PlannedAction['risk'] => (o.op === 'dataflow.activate' || o.op === 'field.delete' ? 'high' : o.op === 'records.create' || o.op === 'workflow.create' || o.op === 'dataflow.create' ? 'medium' : 'low')

/** op list -> validated PlannedActions. A dependency is the op that creates a module the op refers to (plus explicit dependsOn). */
/** the name a person knows an operation's subject by ("Students", "Parent Phone"), for the cards that show what was done */
export function opLabel(o: SchemaOp | undefined): string | undefined {
  if (!o) return undefined
  const x = o as unknown as Record<string, any>
  return (x.module?.name ?? x.form?.name ?? x.view?.name ?? x.pipeline?.name ?? x.field?.label ?? x.dashboard?.name ?? x.workflow?.name ?? x.flow?.name ?? x.label ?? x.name) as string | undefined
}

export function compileSchemaOps(ops: SchemaOp[], workspaceId: string): PlannedAction[] {
  const creator = new Map<string, string>()
  const flowCreator = new Map<string, string>()
  for (const o of ops) if (o.op === 'module.create') creator.set(o.module.id, o.id)
  for (const o of ops) if (o.op === 'dataflow.create') flowCreator.set(o.flow.id, o.id)
  const actions = ops.map((o): PlannedAction => {
    const derived = moduleIdsOf(o).flatMap((m) => (creator.has(m) && creator.get(m) !== o.id ? [creator.get(m)!] : []))
    // activating a flow created in the same plan must come after its creation
    if (o.op === 'dataflow.activate' && flowCreator.has(o.flowId)) derived.push(flowCreator.get(o.flowId)!)
    // a field added to a module in the same plan must come after it, and a self reference needs no ordering
    return {
      id: o.id, type: o.op, workspaceId, target: targetOf(o),
      input: o as unknown as Record<string, unknown>, dependsOn: [...new Set([...(o.dependsOn ?? []), ...derived])],
      permissions: permissionsOf(o), risk: riskOf(o), sideEffects: 'internal', idempotencyKey: `${workspaceId}:${o.op}:${o.id}`,
    }
  })
  validatePlan(actions)
  return actions
}

type Row = { version: number; fields: Record<string, unknown>[]; [k: string]: unknown }
const withDefaults = (fields: z.infer<typeof FieldIn>[], from = 0) => fields.map((f, i) => ({ width: 'full', order: from + i, name: f.name ?? f.label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, ''), ...f }))

const missing = <T,>(p: Promise<T>) => p.catch((e) => (e instanceof ApiError && e.status === 404 ? null : Promise.reject(e)))

/** forms, views and pipelines are generic objects; an existing one with the same id is never overwritten */
async function saveObject(repo: CrmRepository, ws: string, kind: 'form' | 'view', id: string, moduleId: string, name: string, body: Record<string, unknown>) {
  const had = await missing(repo.getObject(ws, kind, id))
  if (had) return had
  const now = new Date().toISOString()
  return (await repo.upsertObject(ws, { kind, id, moduleId, name, doc: { ...body, workspaceId: ws, createdAt: now, updatedAt: now } })).value
}

/** Performs one action through the repository. Idempotent: re-running a module/field/object that already matches changes nothing. */
export async function runSchemaAction(repo: CrmRepository, ws: string, a: PlannedAction): Promise<unknown> {
  const o = a.input as unknown as SchemaOp
  switch (o.op) {
    case 'module.create': {
      const existing = await missing(repo.getModule(ws, o.module.id))
      if (existing) return existing
      return (await repo.upsertModule(ws, { ...o.module, fields: withDefaults(o.module.fields) }, null)).value
    }
    case 'field.add': {
      const m = (await repo.getModule(ws, o.moduleId)) as unknown as Row
      if (m.fields.some((f) => f.id === o.field.id)) return m
      return (await repo.upsertModule(ws, { ...m, fields: [...m.fields, ...withDefaults([o.field], m.fields.length)] }, m.version)).value
    }
    case 'dashboard.create': {
      const had = await missing(repo.getObject(ws, 'dashboard', o.dashboard.id))
      if (had) return had
      const now = new Date().toISOString()
      const widgets = o.dashboard.widgets.map((w, i) => ({ w: 1, h: 1, agg: 'count', dateRange: 'all', filters: [], ...w, order: i }))
      return (await repo.upsertObject(ws, { kind: 'dashboard', id: o.dashboard.id, name: o.dashboard.name, doc: { ...o.dashboard, widgets, workspaceId: ws, createdAt: now, updatedAt: now } })).value
    }
    case 'workflow.create': {
      const had = await missing(repo.getObject(ws, 'workflow', o.workflow.id))
      if (had) return had // never overwrite (or re-enable) an automation that already exists
      const now = new Date().toISOString()
      // always created disabled: enabling needs the user's explicit approval elsewhere. Nothing here runs or sends anything.
      const wf = { ...o.workflow, workspaceId: ws, enabled: false, origin: 'ai', consequential: true, conditions: [], createdAt: now, updatedAt: now }
      return (await repo.upsertObject(ws, { kind: 'workflow', id: o.workflow.id, moduleId: o.workflow.moduleId, name: o.workflow.name, doc: wf })).value
    }
    case 'dataflow.create': {
      const s = new DataFlowService(repo, ws)
      const had = await s.get(o.flow.id).catch((e) => (e instanceof ApiError && e.status === 404 ? null : Promise.reject(e)))
      if (had) return had // never overwrite (or deactivate) a flow that already exists
      return (await s.save(o.flow, null)).flow
    }
    case 'dataflow.activate': {
      const s = new DataFlowService(repo, ws)
      const f = await s.get(o.flowId)
      return f.enabled ? f : s.setEnabled(o.flowId, true, f.version)
    }
    case 'records.create': {
      // in batches, a few at a time; a record that already exists (same id) is left as it is, so a re-run adds nothing twice
      let created = 0
      for (const batch of chunk(o.records, limits().writeBatch)) {
        const res = await mapLimit(batch, limits().concurrency, async (r) => {
          const had = await missing(repo.getRecord(ws, r.id))
          if (had) return false
          await repo.writeRecord(ws, { op: 'create', id: r.id, moduleId: o.moduleId, data: r.values })
          return true
        })
        for (const x of res) { if (x.status === 'rejected') throw x.reason; if (x.value) created++ }
      }
      return { created, total: o.records.length }
    }
    case 'form.create': return saveObject(repo, ws, 'form', o.form.id, o.form.moduleId, o.form.name, { ...o.form, fieldIds: o.form.fieldIds, published: false })
    case 'view.create': return saveObject(repo, ws, 'view', o.view.id, o.view.moduleId, o.view.name, { ...o.view, filters: o.view.filters ?? [], sort: o.view.sort ?? [] })
    case 'pipeline.create': return saveObject(repo, ws, 'view', o.pipeline.id, o.pipeline.moduleId, o.pipeline.name, { ...o.pipeline, type: 'kanban', pipeline: true, groupByFieldId: o.pipeline.stageFieldId, filters: [], sort: [] })
    case 'formula.create': {
      const m = (await repo.getModule(ws, o.moduleId)) as unknown as Row
      if (m.fields.some((f) => f.id === o.field.id)) return m
      const f = { id: o.field.id, label: o.field.label, type: 'formula', expression: o.field.expression, resultType: o.field.resultType, readOnly: true }
      return (await repo.upsertModule(ws, { ...m, fields: [...m.fields, ...withDefaults([f as never], m.fields.length)] }, m.version)).value
    }
    case 'field.delete': {
      const m = (await repo.getModule(ws, o.moduleId)) as unknown as Row
      if (!m.fields.some((f) => f.id === o.fieldId)) return { applied: false, alreadyGone: true }
      return new DataFlowService(repo, ws).deleteField({ objectId: o.moduleId, fieldId: o.fieldId }, true)
    }
  }
}

/** Independent read-back: the persisted rows must actually contain what the action promised. */
export async function verifySchemaAction(repo: CrmRepository, ws: string, a: PlannedAction): Promise<boolean> {
  const o = a.input as unknown as SchemaOp
  switch (o.op) {
    case 'module.create': {
      const m = (await repo.getModule(ws, o.module.id)) as unknown as Row
      return o.module.fields.every((f) => m.fields.some((x) => x.id === f.id && x.type === f.type))
    }
    case 'field.add': {
      const m = (await repo.getModule(ws, o.moduleId)) as unknown as Row
      return m.fields.some((x) => x.id === o.field.id && x.type === o.field.type)
    }
    case 'dashboard.create': {
      const d = await repo.getObject(ws, 'dashboard', o.dashboard.id)
      const ws_ = ((d.doc as { widgets?: { id: string }[] }).widgets ?? []).map((w) => w.id)
      // every widget must reference a field that exists in the persisted source module
      for (const w of o.dashboard.widgets) {
        if (!w.moduleId || !w.fieldId) continue
        const m = (await repo.getModule(ws, w.moduleId)) as unknown as Row
        if (!m.fields.some((f) => f.id === w.fieldId)) return false
      }
      return o.dashboard.widgets.every((w) => ws_.includes(w.id))
    }
    case 'workflow.create': {
      const w = await repo.getObject(ws, 'workflow', o.workflow.id)
      const doc = w.doc as { enabled?: boolean; actions?: unknown[] }
      const m = (await repo.getModule(ws, o.workflow.moduleId)) as unknown as Row
      const f = o.workflow.trigger.fieldId
      return doc.enabled === false && (doc.actions ?? []).length === o.workflow.actions.length && (!f || m.fields.some((x) => x.id === f))
    }
    case 'dataflow.create': {
      const f = await new DataFlowService(repo, ws).get(o.flow.id)
      return f.source.fieldId === o.flow.source.fieldId && f.target.fieldId === o.flow.target.fieldId
    }
    case 'dataflow.activate':
      return (await new DataFlowService(repo, ws).get(o.flowId)).enabled === true
    case 'form.create': case 'view.create': case 'pipeline.create': {
      const [kind, id, moduleId, refs] = o.op === 'form.create' ? ['form', o.form.id, o.form.moduleId, o.form.fieldIds] as const : o.op === 'view.create' ? ['view', o.view.id, o.view.moduleId, [...(o.view.fieldIds ?? []), ...(o.view.groupByFieldId ? [o.view.groupByFieldId] : [])]] as const : ['view', o.pipeline.id, o.pipeline.moduleId, [o.pipeline.stageFieldId, ...(o.pipeline.fieldIds ?? [])]] as const
      await repo.getObject(ws, kind, id)
      const m = (await repo.getModule(ws, moduleId)) as unknown as Row
      return refs.every((r) => m.fields.some((f) => f.id === r))
    }
    case 'formula.create': {
      const m = (await repo.getModule(ws, o.moduleId)) as unknown as Row
      return m.fields.some((x) => x.id === o.field.id && x.type === 'formula')
    }
    case 'field.delete': {
      const m = (await repo.getModule(ws, o.moduleId)) as unknown as Row
      return !m.fields.some((x) => x.id === o.fieldId)
    }
    case 'records.create': {
      // every record must be read back from the database with the values that were asked for
      for (const batch of chunk(o.records, limits().writeBatch)) {
        const res = await mapLimit(batch, limits().concurrency, async (r) => {
          const row = (await missing(repo.getRecord(ws, r.id))) as unknown as { moduleId?: string; data?: Record<string, unknown> } | null
          return !!row && row.moduleId === o.moduleId && Object.entries(r.values).every(([k, v]) => JSON.stringify(row.data?.[k] ?? null) === JSON.stringify(v ?? null))
        })
        if (res.some((x) => x.status === 'rejected' || !x.value)) return false
      }
      return true
    }
  }
}

/** what a structural op will affect, shown on the approval card before anything changes */
export async function previewSchemaOps(repo: CrmRepository, ws: string, ops: SchemaOp[]): Promise<string[]> {
  const notes: string[] = []
  const s = new DataFlowService(repo, ws)
  for (const o of ops) {
    if (o.op === 'field.delete') {
      const i = await s.impact({ objectId: o.moduleId, fieldId: o.fieldId }).catch(() => null)
      if (!i) { notes.push(`${o.moduleId}.${o.fieldId}: field not found`); continue }
      const parts = [['data flows', i.flows.map((x) => `${x.name}${x.enabled ? ' (active, will be deactivated)' : ''}`)], ['forms', i.forms.map((x) => x.name)], ['views', i.views.map((x) => x.name)], ['formulas', i.formulas.map((x) => x.name)], ['automations', i.automations.map((x) => x.name)], ['dashboards', i.dashboards.map((x) => x.name)]] as const
      const used = parts.filter(([, xs]) => xs.length).map(([k, xs]) => `${k}: ${xs.join(', ')}`)
      notes.push(`Deleting ${o.moduleId}.${o.fieldId} affects ${i.total ? used.join('; ') : 'nothing else'}. Stored values are kept and the change can be undone.`)
    }
    if (o.op === 'dataflow.create') {
      const v = await s.validate(o.flow).catch((e) => ({ ok: false, errors: [String((e as Error).message)], warnings: [] }))
      notes.push(`Data flow ${o.flow.id}: ${v.ok ? 'valid' : `INVALID (${v.errors.join('; ')})`}${v.warnings.length ? `; ${v.warnings.join('; ')}` : ''}. It is created disabled.`)
    }
    if (o.op === 'dataflow.activate') notes.push(`Data flow ${o.flowId} will be ACTIVATED and will start changing records when its source changes.`)
  }
  return notes
}

export interface SchemaRunResult { results: ActionResult[]; lifecycle: LifecycleState; partial: boolean; summary: string }

/** Permission gate that fails closed: the user must hold every permission the action names in this workspace. */
export async function runSchemaPlan(repo: CrmRepository, ws: string, actions: PlannedAction[]): Promise<SchemaRunResult> {
  const w = (await repo.listWorkspaces()).find((x) => x.id === ws)
  if (!w) throw new ApiError(404, 'workspace_not_found', 'That workspace does not exist or you are not a member.', { details: {} })
  const held = new Set(w.permissions ?? [])
  const results = await executePlan(actions, {
    authorize: (a) => a.workspaceId === ws && a.permissions.every((p) => (held as Set<string>).has(p)),
    run: (a) => runSchemaAction(repo, ws, a),
    verify: (a) => verifySchemaAction(repo, ws, a),
    concurrency: limits().concurrency,
  })
  const r = report(actions, results)
  return { results, lifecycle: r.state, partial: r.partial, summary: r.text }
}
