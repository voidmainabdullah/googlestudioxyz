import {
  DataFlowExecutor, downstreamOf, impactCount, SchemaCatalog, toDefinition, validateFlow, validateWithGraph,
  type DataFlowDefinition, type DataFlowInput, type DataFlowRun, type FieldImpact, type FieldRef, type FlowValidation,
} from '#/engine/dataflow'
import type { CrmModuleRow, CrmObjectRow } from '#/lib/crm/types'
import type { CrmRepository } from '#/server/crm/repository'
import { ApiError } from '#/server/http'
import { CrmRecordPort, previewStore } from './ports'

export interface FlowVersion {
  version: number
  name: string
  def: Record<string, unknown>
  op: 'create' | 'update' | 'restore'
  restoredFrom: number | null
  actorId: string | null
  at: string
}

export interface StructuralChange {
  id: string
  moduleId: string
  moduleVersion: number
  module: CrmModuleRow
  change: { op: string; fieldId?: string; field?: Record<string, unknown>; impact?: FieldImpact; disabledFlows?: string[] }
  undoneAt: string | null
}

const invalid = (v: FlowValidation) => new ApiError(422, 'flow_invalid', `This data flow cannot be saved: ${v.errors.join('; ')}`, { details: { errors: v.errors, warnings: v.warnings } })

/**
 * Data flows for one workspace, as the signed-in member. Every call is a database function that checks their membership and
 * permission (schema.read to look, workflows.manage to change, audit.read for run logs, schema.manage for structural changes).
 * Flows are validated by the shared engine against the live catalogue before they are stored, are always stored disabled, and
 * only run after an explicit activation.
 */
export class DataFlowService {
  private cat: SchemaCatalog | null = null

  constructor(readonly repo: CrmRepository, readonly workspaceId: string, private readonly now: () => Date = () => new Date()) {}

  // ---------------------------------------------------------------- catalogue
  async catalog(fresh = false): Promise<SchemaCatalog> {
    if (this.cat && !fresh) return this.cat
    const snap = await this.repo.snapshot(this.workspaceId, null, 1)
    const flows = await this.list()
    const docs = ((snap.objects ?? []) as CrmObjectRow[]).map((o) => ({ kind: o.kind, id: o.id, name: o.name, moduleId: o.moduleId, doc: o.doc, deletedAt: o.deletedAt }))
    this.cat = new SchemaCatalog((snap.modules ?? []).filter((m) => !m.deletedAt), docs, flows)
    return this.cat
  }

  // ---------------------------------------------------------------- definitions
  list(): Promise<DataFlowDefinition[]> {
    return this.repo.call<DataFlowDefinition[]>('crm_dataflow_list', { p_workspace: this.workspaceId, p_include_deleted: false })
  }

  async get(id: string): Promise<DataFlowDefinition> {
    const f = await this.repo.call<DataFlowDefinition | null>('crm_dataflow_get', { p_workspace: this.workspaceId, p_id: id })
    if (!f) throw new ApiError(404, 'not_found', 'That data flow does not exist.', { details: { id } })
    return f
  }

  async validate(input: DataFlowInput): Promise<FlowValidation & { flow: DataFlowDefinition }> {
    const flow = toDefinition(input, this.workspaceId)
    const cat = await this.catalog()
    return { ...validateWithGraph(flow, cat.flows, cat), flow }
  }

  /** create or edit; stored disabled (an edit of an active flow deactivates it until it is activated again) */
  async save(input: DataFlowInput, expectedVersion: number | null): Promise<{ flow: DataFlowDefinition; warnings: string[] }> {
    const v = await this.validate(input)
    if (!v.ok) throw invalid(v)
    const { enabled: _e, activatedBy: _a, version: _v, workspaceId: _w, ...def } = v.flow
    const flow = await this.repo.call<DataFlowDefinition>('crm_dataflow_save', { p_workspace: this.workspaceId, p_flow: def, p_expected_version: expectedVersion })
    const back = await this.get(flow.id)
    if (back.version !== flow.version || back.enabled) throw new ApiError(500, 'write_not_verified', 'The data flow was sent, but reading it back did not show it. Reload and check.', { details: { id: flow.id } })
    this.cat = null
    return { flow: back, warnings: v.warnings }
  }

  /** the explicit activation step; an invalid flow (e.g. a field it uses was deleted) cannot be activated */
  async setEnabled(id: string, enabled: boolean, expectedVersion: number): Promise<DataFlowDefinition> {
    if (enabled) {
      const cur = await this.get(id)
      const cat = await this.catalog(true)
      const v = validateWithGraph(cur, cat.flows.filter((f) => f.enabled), cat)
      if (!v.ok) throw invalid(v)
    }
    const f = await this.repo.call<DataFlowDefinition>('crm_dataflow_set_enabled', { p_workspace: this.workspaceId, p_id: id, p_enabled: enabled, p_expected_version: expectedVersion })
    const back = await this.get(id)
    if (back.enabled !== enabled) throw new ApiError(500, 'write_not_verified', 'Reading the data flow back did not show the change.', { details: { id } })
    this.cat = null
    return back ?? f
  }

  versions(id: string): Promise<FlowVersion[]> {
    return this.repo.call<FlowVersion[]>('crm_dataflow_versions_list', { p_workspace: this.workspaceId, p_id: id })
  }

  async restore(id: string, version: number, expectedVersion: number): Promise<DataFlowDefinition> {
    const f = await this.repo.call<DataFlowDefinition>('crm_dataflow_restore', { p_workspace: this.workspaceId, p_id: id, p_version: version, p_expected_version: expectedVersion })
    this.cat = null
    return f
  }

  async remove(id: string, expectedVersion: number): Promise<DataFlowDefinition> {
    const f = await this.repo.call<DataFlowDefinition>('crm_dataflow_delete', { p_workspace: this.workspaceId, p_id: id, p_expected_version: expectedVersion })
    this.cat = null
    return f
  }

  runs(flowId?: string | null, limit = 50): Promise<DataFlowRun[]> {
    return this.repo.call<DataFlowRun[]>('crm_dataflow_runs_list', { p_workspace: this.workspaceId, p_flow: flowId ?? null, p_limit: limit })
  }

  // ---------------------------------------------------------------- test mode (dry run)
  /**
   * Runs a flow (saved or not, enabled or not) against a real record without writing anything: no record write, no claim, no
   * run log, nothing sent. With `cascade`, the workspace's active flows are previewed too, on the simulated values.
   */
  async dryRun(o: { flow?: DataFlowInput; flowId?: string; recordId: string; cascade?: boolean }): Promise<{ runs: DataFlowRun[]; validation: FlowValidation }> {
    const flow = o.flow ? toDefinition(o.flow, this.workspaceId) : await this.get(o.flowId ?? '')
    const cat = await this.catalog()
    const validation = validateFlow(flow, cat)
    if (!validation.ok) return { runs: [], validation }
    const port = new CrmRecordPort(this.repo)
    const rec = await port.get(this.workspaceId, o.recordId)
    if (!rec) throw new ApiError(404, 'record_not_found', 'That record does not exist.', { details: { id: o.recordId } })
    if (rec.objectId !== flow.source.objectId) throw new ApiError(422, 'wrong_object', `Pick a record of ${flow.source.objectId} to test this flow.`, { details: {} })
    const flows = [flow, ...(o.cascade ? cat.flows.filter((f) => f.enabled && f.id !== flow.id) : [])]
    const ex = new DataFlowExecutor({ store: previewStore(flows), records: port, catalog: async () => cat, now: this.now })
    const event = { eventId: `dryrun_${o.recordId}`, schemaVersion: 1, workspaceId: this.workspaceId, type: 'record.updated', objectId: rec.objectId, recordId: rec.id, version: rec.version, changedFields: ['*'] }
    const res = o.cascade ? await ex.runCascade(event, { dryRun: true, flows }) : await ex.handle(event, { dryRun: true, flows: [flow] })
    return { runs: res.runs, validation }
  }

  // ---------------------------------------------------------------- structural changes with impact preview and undo
  async impact(ref: FieldRef): Promise<FieldImpact & { downstream: { flows: string[]; fields: string[] }; total: number }> {
    const cat = await this.catalog(true)
    if (!cat.field(ref)) throw new ApiError(404, 'field_not_found', `${ref.objectId} has no field ${ref.fieldId}.`, { details: { ...ref } })
    const i = cat.impactOfFieldDeletion(ref)
    return { ...i, downstream: downstreamOf(ref, cat.flows, cat), total: impactCount(i) }
  }

  /**
   * Deleting a field: without `confirm` this only returns the impact preview. With it: snapshot the module (undo point),
   * deactivate every active flow that uses the field, remove the field, and read the module back. Record values are kept.
   */
  async deleteField(ref: FieldRef, confirm: boolean): Promise<{ applied: boolean; impact: FieldImpact & { total: number }; changeId?: string; disabledFlows?: string[] }> {
    const impact = await this.impact(ref)
    if (!confirm) return { applied: false, impact }
    const m = await this.repo.getModule(this.workspaceId, ref.objectId)
    const field = m.fields.find((f) => f.id === ref.fieldId)
    if (!field) throw new ApiError(404, 'field_not_found', 'That field no longer exists.', { details: { ...ref } })
    const disabledFlows = impact.flows.filter((f) => f.enabled).map((f) => f.id)
    const changeId = await this.repo.call<string>('crm_schema_snapshot_save', { p_workspace: this.workspaceId, p_module_id: m.id, p_module: m, p_change: { op: 'field.delete', fieldId: ref.fieldId, field, impact, disabledFlows } })
    for (const id of disabledFlows) {
      const f = await this.get(id)
      await this.repo.call('crm_dataflow_set_enabled', { p_workspace: this.workspaceId, p_id: id, p_enabled: false, p_expected_version: f.version })
    }
    const res = await this.repo.upsertModule(this.workspaceId, { ...m, fields: m.fields.filter((f) => f.id !== ref.fieldId) }, m.version)
    if (res.value.fields.some((f) => f.id === ref.fieldId)) throw new ApiError(500, 'write_not_verified', 'The field is still there after the change.', { details: { ...ref } })
    this.cat = null
    return { applied: true, impact, changeId, disabledFlows }
  }

  changes(limit = 20) {
    return this.repo.call<Omit<StructuralChange, 'module'>[]>('crm_schema_snapshot_list', { p_workspace: this.workspaceId, p_limit: limit })
  }

  /**
   * Undo a structural change: the removed field goes back where it was (its stored values come back with it), other changes
   * made since are kept. Flows the change deactivated stay deactivated: they are listed so someone can activate them on purpose.
   */
  async undo(changeId: string): Promise<{ restoredField: string; flowsToReactivate: string[]; module: CrmModuleRow }> {
    const s = await this.repo.call<StructuralChange | null>('crm_schema_snapshot_get', { p_workspace: this.workspaceId, p_id: changeId })
    if (!s) throw new ApiError(404, 'not_found', 'That change does not exist.', { details: { changeId } })
    if (s.undoneAt) throw new ApiError(409, 'already_undone', 'That change was already undone.', { details: { changeId } })
    if (s.change.op !== 'field.delete' || !s.change.fieldId) throw new ApiError(422, 'not_undoable', 'Only field deletions can be undone here.', { details: {} })
    const cur = await this.repo.getModule(this.workspaceId, s.moduleId)
    const fid = s.change.fieldId
    let fields = cur.fields
    if (!fields.some((f) => f.id === fid)) {
      const original = (s.change.field ?? s.module.fields.find((f) => f.id === fid))!
      const at = s.module.fields.findIndex((f) => f.id === fid)
      fields = [...fields]
      fields.splice(Math.min(at < 0 ? fields.length : at, fields.length), 0, original)
      fields = fields.map((f, i) => ({ ...f, order: i }))
    }
    const res = await this.repo.upsertModule(this.workspaceId, { ...cur, fields }, cur.version)
    if (!res.value.fields.some((f) => f.id === fid)) throw new ApiError(500, 'write_not_verified', 'The field did not come back.', { details: { fid } })
    await this.repo.call('crm_schema_snapshot_mark_undone', { p_workspace: this.workspaceId, p_id: changeId })
    this.cat = null
    return { restoredField: fid, flowsToReactivate: s.change.disabledFlows ?? [], module: res.value }
  }
}
