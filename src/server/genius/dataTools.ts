import type { CrmModuleRow, CrmRecordRow } from '#/lib/crm/types'
import { sameJson, type CrmRepository } from '#/server/crm/repository'
import { ApiError } from '#/server/http'
import { SchemaCatalogTools } from './catalogTools'

/**
 * Genius's data tools, executed on the server against ONE workspace as the signed-in user (the repository runs every query as
 * them, so the database enforces membership, permissions and field access). Names the model uses ("Deals", "Stage", "Won")
 * are resolved to ids here; anything that matches several things comes back as a question instead of a guess. Writes return
 * the record as read back from the database after the change, never what was sent.
 */
export type ToolOutcome =
  | { status: 'ok'; result: unknown; verified?: true }
  | { status: 'needs_clarification'; question: string; candidates?: Candidate[] }
  | { status: 'needs_confirmation'; summary: string }
  | { status: 'error'; code: string; message: string; details?: Record<string, unknown> }

export interface Candidate {
  id: string
  module: string
  label: string
  preview: Record<string, unknown>
}

/** The signed-in user's own account (credits, storage, files); absent when the server has no service-role key. */
export interface AccountTools {
  creditBalance(): Promise<unknown>
  storageUsage(): Promise<unknown>
  listFiles(): Promise<unknown>
}

type Field = { id: string; name: string; label: string; type: string; options?: { id: string; label: string }[]; pipeline?: unknown; relation?: { moduleId?: string; cardinality?: string } }

const norm = (s: string) => s.trim().toLowerCase().replace(/[\s_-]+/g, ' ')
const singular = (s: string) => norm(s).replace(/(ies)$/, 'y').replace(/s$/, '')
const fieldsOf = (m: CrmModuleRow) => m.fields as unknown as Field[]

class Clarify extends Error {
  constructor(public question: string, public candidates?: Candidate[]) {
    super(question)
  }
}
class ToolError extends Error {
  constructor(public code: string, message: string, public details: Record<string, unknown> = {}) {
    super(message)
  }
}

export class GeniusDataTools {
  private modules: CrmModuleRow[] | null = null

  constructor(
    private readonly repo: CrmRepository,
    private readonly workspaceId: string,
    private readonly newId: () => string = () => `rec_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`,
    private readonly account?: AccountTools,
  ) {}

  private accountTools(): AccountTools {
    if (!this.account) throw new ToolError('setup_required', 'Account information is not available on this server yet (SUPABASE_SERVICE_ROLE_KEY is not set).')
    return this.account
  }

  private async allModules(): Promise<CrmModuleRow[]> {
    if (!this.modules) this.modules = (await this.repo.snapshot(this.workspaceId, null, 1)).modules ?? []
    return this.modules
  }

  async module(ref: string): Promise<CrmModuleRow> {
    const mods = await this.allModules()
    const exact = mods.find((m) => m.id === ref)
    if (exact) return exact
    const byName = mods.filter((m) => norm(m.name) === norm(ref))
    const hits = byName.length ? byName : mods.filter((m) => singular(m.name) === singular(ref))
    if (hits.length === 1) return hits[0]
    if (hits.length > 1) throw new Clarify(`Several modules are called “${ref}”. Which one: ${hits.map((m) => m.name).join(', ')}?`)
    throw new ToolError('module_not_found', `There is no module called “${ref}”. Modules here: ${mods.map((m) => m.name).join(', ') || 'none yet'}.`)
  }

  field(m: CrmModuleRow, ref: string): Field {
    const fs = fieldsOf(m)
    const hit = fs.find((f) => f.id === ref) ?? fs.filter((f) => norm(f.name || '') === norm(ref) || norm(f.label) === norm(ref))
    if (!Array.isArray(hit)) return hit
    if (hit.length === 1) return hit[0]
    if (hit.length > 1) throw new Clarify(`“${ref}” matches several fields in ${m.name}: ${hit.map((f) => f.label).join(', ')}. Which one?`)
    throw new ToolError('field_not_found', `${m.name} has no field “${ref}”. Fields: ${fs.map((f) => f.label).join(', ')}.`)
  }

  private optionId(f: Field, v: unknown): unknown {
    if (!f.options?.length || typeof v !== 'string') return v
    const o = f.options.find((x) => x.id === v) ?? f.options.find((x) => norm(x.label) === norm(v))
    if (!o) throw new ToolError('validation_failed', `“${v}” is not an option of ${f.label}. Options: ${f.options.map((x) => x.label).join(', ')}.`)
    return o.id
  }

  /** labels/names -> field ids, option labels -> option ids */
  mapValues(m: CrmModuleRow, values: Record<string, unknown>): Record<string, unknown> {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(values)) {
      const f = this.field(m, k)
      if (f.type === 'multiSelect' || f.type === 'checkboxes') {
        const list = Array.isArray(v) ? v : typeof v === 'string' ? v.split(/\s*,\s*/).filter(Boolean) : v
        out[f.id] = Array.isArray(list) ? list.map((x) => this.optionId(f, x)) : list
      } else if (f.type === 'number' || f.type === 'currency' || f.type === 'percentage' || f.type === 'rating') out[f.id] = typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v.replace(/[, ]/g, ''))) ? Number(v.replace(/[, ]/g, '')) : v
      else if (f.type === 'yesNo') out[f.id] = typeof v === 'string' ? /^(yes|true|y|1|haan)$/i.test(v.trim()) : v
      else out[f.id] = this.optionId(f, v)
    }
    return out
  }

  private mapWhere(m: CrmModuleRow, where: { field: string; op: string; value?: unknown }[] = []) {
    return where.map((c) => {
      const f = this.field(m, c.field)
      return { field: f.id, op: c.op, value: c.value === undefined ? undefined : this.optionId(f, c.value) }
    })
  }

  displayField(m: CrmModuleRow): Field | undefined {
    const fs = fieldsOf(m)
    return fs.find((f) => /^(name|title|full name|company|subject)$/i.test(f.label) || /^(name|title)$/i.test(f.name)) ?? fs.find((f) => f.type === 'shortText')
  }

  private label(m: CrmModuleRow, r: CrmRecordRow): string {
    const f = this.displayField(m)
    const v = f ? r.data[f.id] : undefined
    return typeof v === 'string' && v.trim() ? v : r.id
  }

  /** what the model sees of a record: labels instead of ids, option labels instead of option ids */
  present(m: CrmModuleRow, r: CrmRecordRow, max = 12): Record<string, unknown> {
    const out: Record<string, unknown> = {}
    for (const f of fieldsOf(m).slice(0, max)) {
      const v = r.data[f.id]
      if (v === undefined || v === null || v === '') continue
      out[f.label] = f.options?.length ? (Array.isArray(v) ? v.map((x) => f.options!.find((o) => o.id === x)?.label ?? x) : (f.options.find((o) => o.id === v)?.label ?? v)) : v
    }
    return out
  }

  private async candidate(r: CrmRecordRow): Promise<Candidate> {
    const m = (await this.allModules()).find((x) => x.id === r.moduleId)
    return { id: r.id, module: m?.name ?? r.moduleId, label: m ? this.label(m, r) : r.id, preview: m ? this.present(m, r, 6) : r.data }
  }

  private async record(id: string): Promise<{ r: CrmRecordRow; m: CrmModuleRow }> {
    const r = await this.repo.getRecord(this.workspaceId, id)
    if (r.deletedAt) throw new ToolError('record_deleted', 'That record is in the trash.')
    const m = (await this.allModules()).find((x) => x.id === r.moduleId)
    if (!m) throw new ToolError('module_not_found', 'That record belongs to a module that no longer exists.')
    return { r, m }
  }

  private stageField(m: CrmModuleRow, ref?: string): Field {
    if (ref) return this.field(m, ref)
    const fs = fieldsOf(m)
    const pipes = fs.filter((f) => f.pipeline)
    if (pipes.length === 1) return pipes[0]
    if (pipes.length > 1) throw new Clarify(`${m.name} has more than one pipeline (${pipes.map((f) => f.label).join(', ')}). Which one?`)
    const stage = fs.find((f) => /stage|status/i.test(f.label) && f.options?.length)
    if (stage) return stage
    throw new ToolError('validation_failed', `${m.name} has no pipeline or stage field.`)
  }

  /**
   * Independent read-back of a write a step reported as done: the stored record must exist, be in the state the step claims
   * (in or out of the trash), be at least the reported version and, at that same version, hold the values the step reported.
   * Returns null when the database agrees, otherwise a sentence saying what did not match.
   */
  async verifyWrite(name: string, result: unknown): Promise<string | null> {
    const claimed = (result ?? {}) as { id?: unknown; version?: unknown; values?: Record<string, unknown> }
    if (typeof claimed.id !== 'string') return 'The step did not say which record it changed.'
    let back: CrmRecordRow
    try {
      back = await this.repo.getRecord(this.workspaceId, claimed.id)
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) return 'The record could not be found when it was read back.'
      throw e
    }
    if (name === 'delete_record') return back.deletedAt ? null : 'Reading the record back shows it is not in the trash.'
    if (back.deletedAt) return 'Reading the record back shows it is in the trash.'
    if (typeof claimed.version === 'number' && back.version < claimed.version) return `The database holds version ${back.version}, older than the reported version ${claimed.version}.`
    if (claimed.values && back.version === claimed.version) {
      const m = (await this.allModules()).find((x) => x.id === back.moduleId)
      if (m && !sameJson(this.present(m, back, 40), claimed.values)) return 'The stored values differ from what the step reported.'
    }
    return null
  }

  async run(name: string, args: Record<string, unknown>, o: { confirmed?: boolean } = {}): Promise<ToolOutcome> {
    try {
      return await this.exec(name, args, o)
    } catch (e) {
      if (e instanceof Clarify) return { status: 'needs_clarification', question: e.question, candidates: e.candidates }
      if (e instanceof ToolError) return { status: 'error', code: e.code, message: e.message, details: e.details }
      if (e instanceof ApiError) return { status: 'error', code: e.code, message: e.message, details: (e.extra.details as Record<string, unknown>) ?? {} }
      throw e
    }
  }

  private async exec(name: string, a: Record<string, any>, o: { confirmed?: boolean }): Promise<ToolOutcome> {
    const ws = this.workspaceId
    switch (name) {
      case 'list_modules': {
        const mods = (await this.allModules()).slice(0, 40)
        const counts = await Promise.all(mods.map(async (m) => ((await this.repo.aggregate(ws, m.id, 'count')) as { count: number }[])[0]?.count ?? 0))
        return { status: 'ok', result: mods.map((m, i) => ({ id: m.id, name: m.name, records: counts[i], fields: fieldsOf(m).slice(0, 40).map((f) => ({ label: f.label, type: f.type })) })) }
      }
      case 'describe_module': {
        const m = await this.module(a.module)
        return {
          status: 'ok',
          result: { id: m.id, name: m.name, fields: fieldsOf(m).map((f) => ({ label: f.label, name: f.name, type: f.type, options: f.options?.map((x) => x.label), pipeline: !!f.pipeline, linksTo: f.relation?.moduleId })) },
        }
      }
      case 'find_records': {
        const m = a.module ? await this.module(a.module) : null
        const res = await this.repo.queryRecords(ws, m?.id ?? null, { search: a.query || undefined, where: m ? this.mapWhere(m, a.where) : undefined, limit: a.limit ?? 10 })
        const candidates = await Promise.all(res.records.map((r) => this.candidate(r)))
        return { status: 'ok', result: { total: res.total, records: candidates, ...(a.query && res.total > 1 ? { note: 'Several records match. If the user meant one of them, ask which before changing anything.' } : {}) } }
      }
      case 'get_record': {
        const { r, m } = await this.record(a.recordId)
        const links = (await this.repo.related(ws, r.id)) as { direction: string; fieldId: string; recordId: string }[]
        return { status: 'ok', result: { id: r.id, module: m.name, version: r.version, values: this.present(m, r, 60), archived: r.archived, updatedAt: r.updatedAt, links: links.slice(0, 30) } }
      }
      case 'aggregate_records': {
        const m = await this.module(a.module)
        const field = a.field ? this.field(m, a.field) : null
        const group = a.groupBy ? this.field(m, a.groupBy) : null
        const rows = (await this.repo.aggregate(ws, m.id, a.metric, field?.id, group?.id, this.mapWhere(m, a.where))) as { group: string | null; value: number; count: number }[]
        return { status: 'ok', result: rows.map((x) => ({ group: group?.options?.find((op) => op.id === x.group)?.label ?? x.group, value: x.value, count: x.count })) }
      }
      case 'summarize_module': {
        const m = await this.module(a.module)
        const fs = fieldsOf(m)
        const total = ((await this.repo.aggregate(ws, m.id, 'count')) as { count: number }[])[0]?.count ?? 0
        const stage = fs.find((f) => f.pipeline) ?? fs.find((f) => f.options?.length && /stage|status/i.test(f.label))
        const byStage = stage ? ((await this.repo.aggregate(ws, m.id, 'count', null, stage.id)) as { group: string; count: number }[]).map((x) => ({ [stage.label]: stage.options?.find((op) => op.id === x.group)?.label ?? (x.group || '(none)'), count: x.count })) : undefined
        const totals: Record<string, unknown> = {}
        for (const f of fs.filter((x) => x.type === 'currency' || x.type === 'number').slice(0, 3)) totals[f.label] = ((await this.repo.aggregate(ws, m.id, 'sum', f.id)) as { value: number }[])[0]?.value ?? 0
        const latest = await this.repo.queryRecords(ws, m.id, { limit: 5, orderBy: 'updatedAt', desc: true })
        return { status: 'ok', result: { module: m.name, records: total, byStage, totals, recentlyChanged: await Promise.all(latest.records.map((r) => this.candidate(r))) } }
      }
      case 'create_record': {
        const m = await this.module(a.module)
        const data = this.mapValues(m, a.values)
        const shown = this.displayField(m)
        const key = shown ? data[shown.id] : undefined
        if (!a.allowDuplicate && typeof key === 'string' && key.trim()) {
          const dup = await this.repo.queryRecords(ws, m.id, { where: [{ field: shown!.id, op: 'equals', value: key }], limit: 5 })
          if (dup.total > 0) throw new Clarify(`${m.name} already has ${dup.total === 1 ? 'a record' : `${dup.total} records`} called “${key}”. Update ${dup.total === 1 ? 'it' : 'one of them'}, or create another one anyway?`, await Promise.all(dup.records.map((r) => this.candidate(r))))
        }
        const id = this.newId()
        const res = await this.repo.writeRecord(ws, { op: 'create', id, moduleId: m.id, data, meta: { source: 'genius' }, mutationId: `genius:${id}` })
        const r = res.value as CrmRecordRow
        return { status: 'ok', verified: true, result: { id: r.id, module: m.name, version: r.version, values: this.present(m, r, 40) } }
      }
      case 'update_record': {
        const { r, m } = await this.record(a.recordId)
        const res = await this.repo.writeRecord(ws, { op: 'update', id: r.id, data: this.mapValues(m, a.values), expectedVersion: r.version })
        const back = res.value as CrmRecordRow
        return { status: 'ok', verified: true, result: { id: back.id, module: m.name, version: back.version, values: this.present(m, back, 40) } }
      }
      case 'link_records': {
        const { r, m } = await this.record(a.recordId)
        const f = this.field(m, a.field)
        if (f.type !== 'relationship') throw new ToolError('validation_failed', `${f.label} is not a link field.`)
        const target = await this.record(a.targetId)
        if (f.relation?.moduleId && target.m.id !== f.relation.moduleId) throw new ToolError('validation_failed', `${f.label} links to ${(await this.allModules()).find((x) => x.id === f.relation!.moduleId)?.name ?? 'another module'}, not ${target.m.name}.`)
        const single = ['one-to-one', 'many-to-one', undefined].includes(f.relation?.cardinality)
        const cur = r.data[f.id]
        const next = single ? target.r.id : [...new Set([...(Array.isArray(cur) ? (cur as string[]) : []), target.r.id])]
        const res = await this.repo.writeRecord(ws, { op: 'update', id: r.id, data: { [f.id]: next }, expectedVersion: r.version })
        const back = res.value as CrmRecordRow
        return { status: 'ok', verified: true, result: { id: back.id, version: back.version, field: f.label, linked: this.label(target.m, target.r) } }
      }
      case 'move_stage': {
        const { r, m } = await this.record(a.recordId)
        const f = this.stageField(m, a.field)
        const stage = this.optionId(f, a.stage)
        const res = await this.repo.writeRecord(ws, { op: 'update', id: r.id, data: { [f.id]: stage }, expectedVersion: r.version })
        const back = res.value as CrmRecordRow
        return { status: 'ok', verified: true, result: { id: back.id, version: back.version, [f.label]: f.options?.find((x) => x.id === back.data[f.id])?.label ?? back.data[f.id] } }
      }
      case 'delete_record': {
        const { r, m } = await this.record(a.recordId)
        if (!o.confirmed) return { status: 'needs_confirmation', summary: `Move “${this.label(m, r)}” (${m.name}) to the trash` }
        await this.repo.writeRecord(ws, { op: 'delete', id: r.id, expectedVersion: r.version })
        return { status: 'ok', verified: true, result: { id: r.id, module: m.name, inTrash: true } }
      }
      case 'get_credit_balance':
        return { status: 'ok', result: await this.accountTools().creditBalance() }
      case 'get_storage_usage':
        return { status: 'ok', result: await this.accountTools().storageUsage() }
      case 'list_files':
        return { status: 'ok', result: await this.accountTools().listFiles() }
      case 'catalog_objects': case 'catalog_fields': case 'catalog_relationships': case 'catalog_flows': case 'field_impact': case 'dataflow_runs': case 'test_dataflow':
        try {
          return { status: 'ok', result: await new SchemaCatalogTools(this.repo, ws).run(name, a) }
        } catch (e) {
          if (e instanceof ApiError) throw e
          throw new ToolError(String((e as { code?: string }).code ?? 'catalog_error'), e instanceof Error ? e.message : String(e))
        }
      default:
        throw new ToolError('unknown_tool', 'Genius does not have that ability.')
    }
  }
}
