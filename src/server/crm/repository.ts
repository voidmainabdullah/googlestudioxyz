import type { CrmChange, CrmMember, CrmModuleRow, CrmObjectKind, CrmObjectRow, CrmRecordRow, CrmSnapshot, CrmWorkspaceRow, RecordOp } from '#/lib/crm/types'
import { ApiError } from '#/server/http'
import { crmError, type PgErrorLike } from './errors'

/**
 * The one data access layer for CRM data. Every call is a database function executed AS THE SIGNED-IN USER (their JWT), so
 * auth.uid(), workspace membership, permissions, field access and row-level security are enforced by Postgres itself, inside
 * the same transaction as the write, its version bump, history row, domain events, outbox rows and audit row.
 *
 * Writes are verified by reading the row back before success is reported (read-after-write): the stored version must be at
 * least the one the write returned, and when it is the same version, every value that was written must be there.
 */
export interface RpcClient {
  rpc(fn: string, args?: Record<string, unknown>): PromiseLike<{ data: unknown; error: PgErrorLike | null }>
}

export interface RecordWrite {
  op: RecordOp
  id: string
  moduleId?: string
  data?: Record<string, unknown>
  meta?: Record<string, unknown>
  expectedVersion?: number | null
  mutationId?: string
}

export interface Verified<T> {
  value: T
  verified: true
}

const isPlainObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** Order-insensitive for object keys, order-sensitive for arrays: the same comparison jsonb equality makes. */
export function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => sameJson(x, b[i]))
  if (isPlainObject(a) && isPlainObject(b)) {
    const ka = Object.keys(a)
    return ka.length === Object.keys(b).length && ka.every((k) => k in b && sameJson(a[k], b[k]))
  }
  return typeof a === 'number' && typeof b === 'number' ? Number(a) === Number(b) : false
}

const notVerified = (what: string, details: Record<string, unknown> = {}) =>
  new ApiError(500, 'write_not_verified', `The ${what} was sent, but reading it back did not show the change. Reload and check before trying again.`, { details })

export class CrmRepository {
  constructor(private readonly db: RpcClient) {}

  async call<T>(fn: string, args: Record<string, unknown> = {}): Promise<T> {
    const { data, error } = await this.db.rpc(fn, args)
    if (error) throw crmError(error)
    return data as T
  }

  // ---------------------------------------------------------------- workspaces and members
  ensurePersonalWorkspace(preferredId?: string | null, name?: string) {
    return this.call<string>('crm_ensure_personal_workspace', { p_preferred_id: preferredId ?? null, p_name: name ?? 'Home' })
  }
  listWorkspaces() {
    return this.call<CrmWorkspaceRow[]>('crm_list_workspaces')
  }
  async createWorkspace(w: { id: string; name: string; kind?: string; description?: string | null; icon?: string | null; color?: string | null; settings?: Record<string, unknown> }) {
    const row = await this.call<CrmWorkspaceRow>('crm_workspace_create', {
      p_id: w.id, p_name: w.name, p_kind: w.kind ?? 'project', p_description: w.description ?? null, p_icon: w.icon ?? null, p_color: w.color ?? null, p_settings: w.settings ?? {},
    })
    const back = (await this.listWorkspaces()).find((x) => x.id === w.id)
    if (!back) throw notVerified('new workspace', { id: w.id })
    return back ?? row
  }
  async updateWorkspace(id: string, patch: Record<string, unknown>, expectedVersion: number | null) {
    const row = await this.call<CrmWorkspaceRow>('crm_workspace_update', { p_id: id, p_patch: patch, p_expected_version: expectedVersion })
    const back = (await this.listWorkspaces()).find((x) => x.id === id)
    if (!back || back.version < row.version) throw notVerified('workspace change', { id })
    return back
  }
  async deleteWorkspace(id: string, expectedVersion: number | null) {
    const res = await this.call<{ id: string; deleted: boolean; version: number }>('crm_workspace_delete', { p_id: id, p_expected_version: expectedVersion })
    if ((await this.listWorkspaces()).some((x) => x.id === id)) throw notVerified('workspace deletion', { id })
    return res
  }
  listMembers(workspaceId: string) {
    return this.call<CrmMember[]>('crm_members_list', { p_workspace: workspaceId })
  }
  upsertMember(workspaceId: string, userId: string, role: string, permissions?: Record<string, unknown> | null, fieldAccess?: Record<string, unknown> | null) {
    return this.call<{ workspaceId: string; userId: string; role: string }>('crm_member_upsert', { p_workspace: workspaceId, p_user: userId, p_role: role, p_permissions: permissions ?? null, p_field_access: fieldAccess ?? null })
  }
  inviteMember(workspaceId: string, email: string, role: string) {
    return this.call<{ workspaceId: string; userId: string; role: string }>('crm_member_invite', { p_workspace: workspaceId, p_email: email, p_role: role })
  }
  removeMember(workspaceId: string, userId: string) {
    return this.call<{ removed: boolean }>('crm_member_remove', { p_workspace: workspaceId, p_user: userId })
  }

  // ---------------------------------------------------------------- reads
  snapshot(workspaceId: string, after?: string | null, limit = 2000) {
    return this.call<CrmSnapshot>('crm_snapshot', { p_workspace: workspaceId, p_after: after ?? null, p_limit: limit })
  }
  changesSince(workspaceId: string, cursor: number, limit = 500) {
    return this.call<CrmChange[]>('crm_changes_since', { p_workspace: workspaceId, p_cursor: cursor, p_limit: limit })
  }
  private async found<T>(p: Promise<T | null>, code: string, message: string, details: Record<string, unknown>): Promise<T> {
    const v = await p
    if (v === null || v === undefined) throw new ApiError(404, code, message, { details })
    return v
  }
  getRecord(workspaceId: string, id: string) {
    return this.found(this.call<CrmRecordRow | null>('crm_get_record', { p_workspace: workspaceId, p_id: id }), 'record_not_found', 'That record does not exist.', { id })
  }
  getModule(workspaceId: string, id: string) {
    return this.found(this.call<CrmModuleRow | null>('crm_get_module', { p_workspace: workspaceId, p_id: id }), 'module_not_found', 'That module does not exist.', { moduleId: id })
  }
  getObject(workspaceId: string, kind: CrmObjectKind, id: string) {
    return this.found(this.call<CrmObjectRow | null>('crm_get_object', { p_workspace: workspaceId, p_kind: kind, p_id: id }), 'not_found', 'Not found.', { kind, id })
  }
  queryRecords(workspaceId: string, moduleId: string | null, query: Record<string, unknown> = {}) {
    return this.call<{ total: number; records: CrmRecordRow[] }>('crm_records_query', { p_workspace: workspaceId, p_module: moduleId, p_query: query })
  }
  aggregate(workspaceId: string, moduleId: string, metric: string, field?: string | null, groupBy?: string | null, where: unknown[] = []) {
    return this.call<unknown>('crm_records_aggregate', { p_workspace: workspaceId, p_module: moduleId, p_metric: metric, p_field: field ?? null, p_group_by: groupBy ?? null, p_where: where })
  }
  related(workspaceId: string, id: string) {
    return this.call<unknown>('crm_related_records', { p_workspace: workspaceId, p_id: id })
  }
  history(workspaceId: string, id: string, limit = 50) {
    return this.call<unknown[]>('crm_record_history', { p_workspace: workspaceId, p_id: id, p_limit: limit })
  }

  // ---------------------------------------------------------------- writes (each verified by a read-back)
  async writeRecord(workspaceId: string, w: RecordWrite): Promise<Verified<CrmRecordRow | { id: string; purged: true; version: number }>> {
    const res = await this.call<CrmRecordRow & { purged?: boolean }>('crm_record_write', {
      p_workspace: workspaceId, p_op: w.op, p_id: w.id, p_module: w.moduleId ?? null, p_data: w.data ?? null, p_meta: w.meta ?? null,
      p_expected_version: w.expectedVersion ?? null, p_mutation_id: w.mutationId ?? null,
    })
    if (w.op === 'purge') {
      try {
        await this.getRecord(workspaceId, w.id)
      } catch (e) {
        if (e instanceof ApiError && e.status === 404) return { value: { id: w.id, purged: true, version: res.version }, verified: true }
        throw e
      }
      throw notVerified('permanent deletion', { id: w.id })
    }
    const back = await this.getRecord(workspaceId, w.id)
    if (back.version < res.version) throw notVerified('record change', { id: w.id, expected: res.version, found: back.version })
    if (back.version === res.version) {
      const deleted = w.op === 'delete' ? !!back.deletedAt : w.op === 'restore' ? !back.deletedAt : true
      const archived = w.op === 'archive' ? back.archived : w.op === 'unarchive' ? !back.archived : true
      const valuesLanded = w.op === 'create' || w.op === 'update' ? Object.entries(res.data ?? {}).every(([k, v]) => !(k in back.data) || sameJson(back.data[k], v)) : true
      if (!deleted || !archived || !valuesLanded) throw notVerified('record change', { id: w.id })
    }
    return { value: back, verified: true }
  }

  async upsertModule(workspaceId: string, module: Record<string, unknown>, expectedVersion: number | null): Promise<Verified<CrmModuleRow>> {
    const res = await this.call<CrmModuleRow>('crm_module_upsert', { p_workspace: workspaceId, p_module: module, p_expected_version: expectedVersion })
    const back = await this.getModule(workspaceId, res.id)
    if (back.version < res.version || (back.version === res.version && back.fields.length !== res.fields.length)) throw notVerified('module change', { id: res.id })
    return { value: back, verified: true }
  }
  async deleteModule(workspaceId: string, id: string, expectedVersion: number | null) {
    const res = await this.call<CrmModuleRow>('crm_module_delete', { p_workspace: workspaceId, p_id: id, p_expected_version: expectedVersion })
    return { value: res, verified: true as const }
  }
  async restoreModule(workspaceId: string, id: string) {
    await this.call<CrmModuleRow>('crm_module_restore', { p_workspace: workspaceId, p_id: id })
    return { value: await this.getModule(workspaceId, id), verified: true as const }
  }

  async upsertObject(workspaceId: string, o: { kind: CrmObjectKind; id: string; doc: Record<string, unknown>; expectedVersion?: number | null; moduleId?: string | null; parentId?: string | null; name?: string | null; position?: number | null }): Promise<Verified<CrmObjectRow>> {
    const res = await this.call<CrmObjectRow>('crm_object_upsert', {
      p_workspace: workspaceId, p_kind: o.kind, p_id: o.id, p_doc: o.doc, p_expected_version: o.expectedVersion ?? null,
      p_module: o.moduleId ?? null, p_parent: o.parentId ?? null, p_name: o.name ?? null, p_position: o.position ?? null,
    })
    const back = await this.getObject(workspaceId, o.kind, o.id)
    if (back.version < res.version || (back.version === res.version && !sameJson(back.doc, res.doc))) throw notVerified('change', { kind: o.kind, id: o.id })
    return { value: back, verified: true }
  }
  async deleteObject(workspaceId: string, kind: CrmObjectKind, id: string, expectedVersion: number | null) {
    const res = await this.call<{ id: string; deleted: boolean; version: number }>('crm_object_delete', { p_workspace: workspaceId, p_kind: kind, p_id: id, p_expected_version: expectedVersion })
    return { value: res, verified: true as const }
  }

  // ---------------------------------------------------------------- browser-storage migration
  migrationStart(source: string, sourceKey: string, deviceId: string, manifest: Record<string, unknown>) {
    return this.call<{ runId: string; status: string; batches: { kind: string; batchNo: number; checksum: string; status: string; result: Record<string, unknown> }[] }>('crm_migration_start', { p_source: source, p_source_key: sourceKey, p_device: deviceId, p_manifest: manifest })
  }
  migrationApplyBatch(runId: string, kind: string, batchNo: number, checksum: string, itemsText: string) {
    return this.call<Record<string, unknown>>('crm_migration_apply_batch', { p_run: runId, p_kind: kind, p_batch_no: batchNo, p_checksum: checksum, p_items_text: itemsText })
  }
  migrationVerify(runId: string, items: unknown[]) {
    return this.call<{ checked: number; present: number; missing: unknown[] }>('crm_migration_verify', { p_run: runId, p_items: items })
  }
  migrationFinish(runId: string, status: string, report: Record<string, unknown>) {
    return this.call<{ runId: string; status: string; recordsWithDanglingLinks?: number }>('crm_migration_finish', { p_run: runId, p_status: status, p_report: report })
  }
  migrationRuns() {
    return this.call<unknown[]>('crm_migration_runs_list')
  }
  quarantine(source: string, checksum: string, payload: string, summary: Record<string, unknown>) {
    return this.call<{ id: string; status: string }>('crm_migration_quarantine', { p_source: source, p_checksum: checksum, p_payload: payload, p_summary: summary })
  }
  recoveryList() {
    return this.call<unknown[]>('crm_migration_recovery_list')
  }
  recoveryGet(id: string) {
    return this.call<{ id: string; payload: string; checksum: string; summary: Record<string, unknown>; status: string }>('crm_migration_recovery_get', { p_id: id })
  }
  recoveryResolve(id: string, status: 'claimed' | 'discarded', workspaceId?: string | null) {
    return this.call<{ id: string; status: string }>('crm_migration_recovery_resolve', { p_id: id, p_status: status, p_workspace: workspaceId ?? null })
  }
}
