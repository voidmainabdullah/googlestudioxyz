import { format } from 'date-fns'
import type { CrmRecord, DataFlowLink, Field, ID, Module } from '#/types'
import { nowIso, uid } from '#/utils/id'
import type { RecordEvent } from '#/utils/events'
import { displayValue, makeCtx, matchesFilter, recordTitle, toIds, valueOf, type Ctx } from '#/utils/records'
import { isEmpty } from '#/utils/fieldTypes'
import { flowSummary } from '#/utils/dataflow'
import { useModuleStore } from '#/stores/moduleStore'
import { useRecordStore } from '#/stores/recordStore'
import { useDataFlowStore, useRunStore } from '#/stores/collections'
import { useUserStore } from '#/stores/userStore'
import { logActivity } from '#/stores/activityStore'
import {
  DataFlowExecutor, SchemaCatalog, catalogField, convertValue, createLinked, encodeCascade, linkByMatch, sameValue,
  type CatalogField, type ChangeEvent, type DataFlowDefinition, type DataFlowRun, type DataFlowStore, type ModuleLike, type OperationPort, type RecordSnapshot,
} from '#/engine/dataflow'

/** Same loop protection as workflows: a flow written record may trigger flows, but only this many levels deep. */
export const MAX_FLOW_DEPTH = 3

const modulesNow = () => useModuleStore.getState().modules
const ctxNow = (): Ctx => makeCtx(modulesNow(), useRecordStore.getState().records, useUserStore.getState().users)
const getModule = (id: ID): Module | undefined => modulesNow().find((m) => m.id === id)

function logRun(link: DataFlowLink, status: 'success' | 'skipped' | 'error', message: string, rec?: CrmRecord, key?: string) {
  useRunStore.getState().add({
    id: uid('run'),
    workspaceId: link.workspaceId,
    workflowId: link.id,
    workflowName: `Data flow: ${link.name}`,
    kind: 'dataflow',
    recordId: rec?.id,
    moduleId: rec?.moduleId ?? link.sourceModuleId,
    status,
    message,
    at: nowIso(),
    key,
  })
}

class FlowSkip extends Error {}

function tokens(tpl: string, m: Module, rec: CrmRecord, ctx: Ctx): string {
  return tpl.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_all, key: string) => {
    if (key === 'today') return format(new Date(), 'yyyy-MM-dd')
    if (key === 'now') return nowIso()
    if (key === 'id') return rec.id
    if (key === 'title') return recordTitle(m, rec, ctx)
    if (key === 'module') return m.name
    const f = m.fields.find((x) => x.id === key || x.name === key)
    return f ? displayValue(f, valueOf(m, rec, f, ctx), ctx) : ''
  })
}

const TEXT_TYPES = new Set(['shortText', 'longText', 'email', 'phone', 'website'])

/** A typed default / fixed value, with {{tokens}} filled in for text fields. */
function fixedValue(target: Field, raw: unknown, sm: Module, rec: CrmRecord, ctx: Ctx): unknown {
  if (typeof raw === 'string' && raw.includes('{{') && TEXT_TYPES.has(target.type)) return tokens(raw, sm, rec, ctx)
  return raw
}

const catField = (m: Module, f: Field): CatalogField => catalogField(m.id, f as unknown as Record<string, unknown>)

/** The shared engine's conversion rules (`convertValue`); `displayValue` only turns structured values into text. */
const convert = (sm: Module, src: Field | undefined, tm: Module, tgt: Field, raw: unknown, ctx: Ctx): unknown =>
  convertValue(src ? catField(sm, src) : undefined, catField(tm, tgt), raw, src ? (r) => displayValue(src, r, ctx) : undefined)

function conditionsPass(link: DataFlowLink, sm: Module, rec: CrmRecord, ctx: Ctx): boolean {
  return link.conditions.every((c) => matchesFilter(sm, rec, { id: c.id, fieldId: c.fieldId, op: c.op, value: c.value }, ctx))
}

async function doCreateLinked(link: DataFlowLink, sm: Module, tm: Module, rec: CrmRecord, depth: number, ctx: Ctx): Promise<string> {
  const a = link.action
  const data: Record<string, unknown> = {}
  for (const [fid, raw] of Object.entries(a.defaults)) {
    const f = tm.fields.find((x) => x.id === fid)
    if (!f || isEmpty(raw)) continue
    data[fid] = fixedValue(f, raw, sm, rec, ctx)
  }
  const notes: string[] = []
  for (const m of a.mappings) {
    const sf = sm.fields.find((x) => x.id === m.sourceFieldId)
    const tf = tm.fields.find((x) => x.id === m.targetFieldId)
    if (!sf || !tf) throw new Error('A mapped field no longer exists')
    try {
      const v = convert(sm, sf, tm, tf, valueOf(sm, rec, sf, ctx), ctx)
      if (v !== undefined) data[tf.id] = v
    } catch (e) {
      notes.push(e instanceof Error ? e.message : 'could not convert a value')
    }
  }
  const lf = a.linkField
  const linkTarget = lf?.side === 'target' ? tm.fields.find((f) => f.id === lf.fieldId) : undefined
  const linkSource = lf?.side === 'source' ? sm.fields.find((f) => f.id === lf.fieldId) : undefined
  if (lf && !linkTarget && !linkSource) throw new Error('The relationship field no longer exists')
  if (linkTarget) data[linkTarget.id] = catField(tm, linkTarget).relation?.cardinality === 'one-to-many' || catField(tm, linkTarget).relation?.cardinality === 'many-to-many' ? [rec.id] : rec.id

  const port = new StoreRecordPort(depth)
  const source = (await port.get(link.workspaceId, rec.id)) ?? { id: rec.id, objectId: rec.moduleId, version: 1, data: rec.data }
  let res: Awaited<ReturnType<typeof createLinked>>
  try {
    res = await createLinked(port, link.workspaceId, { flowId: link.id, source, targetObjectId: tm.id, data, sourceLink: linkSource ? { field: catField(sm, linkSource) } : undefined })
  } catch (e) {
    if ((e as { code?: string }).code === 'write_refused') throw new Error('Could not create the record')
    throw e
  }
  const extra = notes.length ? ` (skipped: ${notes.join('; ')})` : ''
  const made = useRecordStore.getState().records.find((r) => r.id === res.record.id)!
  return res.action === 'updated'
    ? `Updated the ${tm.name} record "${recordTitle(tm, made, ctx)}" that this flow created earlier${extra}`
    : `Created ${tm.name} "${recordTitle(tm, made, ctx)}"${extra}`
}

// ---------------------------------------------------------------- update_linked: runs on the shared engine (src/engine/dataflow)

/** The shared engine's record port over the browser record store. Writes go through the store, so they still reach the event bus. */
class StoreRecordPort implements OperationPort {
  private static versions = new Map<string, number>()
  constructor(private readonly depth: number) {}

  static versionOf(id: ID) {
    return StoreRecordPort.versions.get(id) ?? 1
  }

  private snap(r: CrmRecord): RecordSnapshot {
    return { id: r.id, objectId: r.moduleId, version: StoreRecordPort.versionOf(r.id), data: r.data, deletedAt: r.deletedAt ?? null }
  }

  async get(_ws: string, id: string) {
    const r = useRecordStore.getState().records.find((x) => x.id === id)
    return r ? this.snap(r) : null
  }

  async linked(_ws: string, objectId: string, linkFieldId: string, recordId: string) {
    return useRecordStore.getState().records
      .filter((r) => r.moduleId === objectId && !r.deletedAt && toIds(r.data[linkFieldId]).includes(recordId))
      .map((r) => this.snap(r))
  }

  async list(_ws: string, objectId: string) {
    return useRecordStore.getState().records.filter((r) => r.moduleId === objectId && !r.deletedAt && !r.archived).map((r) => this.snap(r))
  }

  async findCreated(_ws: string, objectId: string, flowId: string, sourceRecordId: string) {
    const r = useRecordStore.getState().records.find((x) => x.moduleId === objectId && !x.deletedAt && x.origin?.linkId === flowId && x.origin.recordId === sourceRecordId)
    return r ? this.snap(r) : null
  }

  async create(_ws: string, objectId: string, data: Record<string, unknown>, origin: { flowId: string; recordId: string }) {
    const res = useRecordStore.getState().create(objectId, data, { depth: this.depth + 1, validate: false, origin: { linkId: origin.flowId, recordId: origin.recordId } })
    if (!res.record) throw Object.assign(new Error('Could not create the record'), { status: 422, code: 'write_refused' })
    StoreRecordPort.versions.set(res.record.id, 1)
    return this.snap(res.record)
  }

  async write(_ws: string, target: RecordSnapshot, patch: Record<string, unknown>) {
    const cur = useRecordStore.getState().records.find((r) => r.id === target.id)
    if (!cur) throw Object.assign(new Error('record_not_found'), { status: 404, code: 'record_not_found' })
    if (StoreRecordPort.versionOf(cur.id) !== target.version) throw Object.assign(new Error('version_conflict'), { status: 409, code: 'version_conflict' })
    const changed = Object.keys(patch).some((k) => !sameValue(cur.data[k], patch[k]))
    if (changed) {
      const res = useRecordStore.getState().update(cur.id, patch, { depth: this.depth + 1 })
      if (!res?.record) throw Object.assign(new Error(res?.errors ? Object.values(res.errors).join('; ') : 'The record could not be updated'), { status: 422, code: 'write_refused' })
      StoreRecordPort.versions.set(cur.id, target.version + 1)
    }
    const after = useRecordStore.getState().records.find((r) => r.id === cur.id)!
    return this.snap(after)
  }
}

/** Browser flows have no claim table: duplicates are filtered by event id in handleFlowEvent, and runs go to the run log. */
const localStore = (flows: DataFlowDefinition[], onRun: (r: DataFlowRun) => void): DataFlowStore => ({
  activeFlows: async () => flows,
  claim: async () => 'new',
  logRun: async (r) => onRun(r),
})

/** Each field to update becomes one engine flow from the source record to the linked target records. */
function engineFlows(link: DataFlowLink, sm: Module, tm: Module, rec: CrmRecord, ctx: Ctx): DataFlowDefinition[] {
  const lf = link.action.linkField
  if (!lf) throw new Error('No relationship field is set for this flow')
  if (!(lf.side === 'target' ? tm : sm).fields.some((f) => f.id === lf.fieldId)) throw new Error('The relationship field no longer exists')
  const path = [{ fieldId: lf.fieldId, objectId: tm.id, direction: lf.side === 'target' ? ('reverse' as const) : ('forward' as const) }]
  const anchor = sm.fields[0]?.id ?? 'id'
  return link.action.sets.map((s, i): DataFlowDefinition => {
    const tf = tm.fields.find((x) => x.id === s.targetFieldId)
    if (!tf) throw new Error('A field to update no longer exists')
    const sf = s.mode === 'copy' ? sm.fields.find((x) => x.id === s.sourceFieldId) : undefined
    if (s.mode === 'copy' && !sf) throw new Error('A source field no longer exists')
    return {
      id: `${link.id}#${i}`, workspaceId: link.workspaceId, name: `${link.name}: ${tf.label}`, version: 1, enabled: true,
      source: { objectId: sm.id, fieldId: sf?.id ?? anchor }, target: { objectId: tm.id, fieldId: tf.id }, path,
      trigger: { type: 'record.created_or_updated' }, conditions: [],
      value: s.mode === 'value' ? { kind: 'constant', value: fixedValue(tf, s.value, sm, rec, ctx) as never } : { kind: 'copy' },
      // an empty source empties the target, as it always did
      nullHandling: { mode: 'clear' }, conflictPolicy: 'overwrite', onMissingTarget: 'skip', onMultipleTargets: 'all',
    }
  })
}

async function doUpdateLinked(link: DataFlowLink, sm: Module, tm: Module, rec: CrmRecord, depth: number, ctx: Ctx, previous?: CrmRecord): Promise<string> {
  const flows = engineFlows(link, sm, tm, rec, ctx)
  if (!flows.length) throw new Error('There is nothing to update')
  const runs: DataFlowRun[] = []
  const executor = new DataFlowExecutor({
    store: localStore(flows, (r) => runs.push(r)),
    records: new StoreRecordPort(depth),
    catalog: async () => new SchemaCatalog(modulesNow() as unknown as ModuleLike[]),
    maxCascadeDepth: MAX_FLOW_DEPTH,
  })
  // what the link fields held before this change: lets the engine also recompute the record a link moved away from
  const lf = link.action.linkField!
  const prev = previous && lf.side === 'source' && !sameValue(previous.data[lf.fieldId], rec.data[lf.fieldId]) ? { [lf.fieldId]: previous.data[lf.fieldId] ?? null } : null
  const event: ChangeEvent = {
    eventId: uid('evt'), workspaceId: link.workspaceId, type: 'record.updated', objectId: sm.id, recordId: rec.id,
    version: StoreRecordPort.versionOf(rec.id), changedFields: ['*', ...(prev ? Object.keys(prev) : [])], previous: prev,
    correlation: encodeCascade({ depth, root: 'local', chain: [] }),
  }
  const res = await executor.handle(event, { flows })
  if (res.rejected) throw new Error(res.rejected)
  const notes = res.runs.filter((r) => r.status === 'dead_letter' || r.status === 'retry').map((r) => r.error ?? r.reason ?? 'could not update a value')
  const touched = new Set(res.runs.flatMap((r) => r.changes.map((c) => c.recordId)))
  const noTarget = res.runs.length > 0 && res.runs.every((r) => r.status === 'skipped' && r.reason === 'no_target')
  if (noTarget) throw new FlowSkip(`No ${tm.name} records are linked to "${recordTitle(sm, rec, ctx)}"`)
  const loop = res.runs.find((r) => r.reason === 'max_cascade_depth')
  if (loop) throw new Error('Stopped: records written by flows and workflows triggered each other too many times (loop protection)')
  if (notes.length && !touched.size && notes.length === res.runs.length) throw new Error(notes[0])
  const extra = notes.length ? ` (skipped: ${[...new Set(notes)].join('; ')})` : ''
  return `${touched.size ? `Updated ${touched.size} linked ${tm.name} record${touched.size === 1 ? '' : 's'}` : `Checked the linked ${tm.name} records (already up to date)`}${extra}`
}

const norm = (s: string) => s.trim().toLowerCase()

async function doLinkRecords(link: DataFlowLink, sm: Module, tm: Module, rec: CrmRecord, depth: number, ctx: Ctx): Promise<string> {
  const a = link.action
  const lf = a.linkField
  const sf = sm.fields.find((f) => f.id === a.matchSourceFieldId)
  const tf = tm.fields.find((f) => f.id === a.matchTargetFieldId)
  if (!lf || !sf || !tf) throw new Error('The flow is missing its relationship or match fields')
  const wanted = norm(displayValue(sf, valueOf(sm, rec, sf, ctx), ctx))
  if (!wanted) throw new FlowSkip(`${sf.label} is empty, so there is nothing to match`)
  const lfield = (lf.side === 'source' ? sm : tm).fields.find((x) => x.id === lf.fieldId)
  if (!lfield) throw new Error('The relationship field no longer exists')
  const port = new StoreRecordPort(depth)
  const source = (await port.get(link.workspaceId, rec.id)) ?? { id: rec.id, objectId: rec.moduleId, version: 1, data: rec.data }
  const r = await linkByMatch(port, link.workspaceId, {
    flowId: link.id, source, targetObjectId: tm.id, wanted,
    textOf: (t) => norm(displayValue(tf, t.data[tf.id], ctx)),
    link: { side: lf.side, field: catField(lf.side === 'source' ? sm : tm, lfield) },
  })
  if (!r.matched) throw new FlowSkip(`No ${tm.name} record has ${tf.label} = “${displayValue(sf, valueOf(sm, rec, sf, ctx), ctx)}”`)
  const plural = (n: number) => `${n} ${tm.name} record${n === 1 ? '' : 's'}`
  if (lf.side === 'source') return r.changed ? `Linked to ${plural(catField(sm, lfield).relation?.cardinality === 'many-to-one' || catField(sm, lfield).relation?.cardinality === 'one-to-one' ? 1 : r.matched)}` : `Already linked to ${plural(r.matched)}`
  return r.changed ? `Linked ${plural(r.changed)} to this record` : `Already linked to ${plural(r.matched)}`
}

export async function executeFlow(link: DataFlowLink, recInput: CrmRecord, depth = 0, opts: { key?: string; previous?: CrmRecord } = {}): Promise<boolean> {
  const rec = useRecordStore.getState().records.find((r) => r.id === recInput.id) ?? recInput
  if (depth >= MAX_FLOW_DEPTH) {
    logRun(link, 'error', 'Stopped: records written by flows and workflows triggered each other too many times (loop protection)', rec, opts.key)
    return false
  }
  const sm = getModule(link.sourceModuleId)
  const tm = getModule(link.targetModuleId)
  if (!sm || !tm) {
    logRun(link, 'error', 'The source or target module no longer exists', rec, opts.key)
    return false
  }
  const ctx = ctxNow()
  try {
    if (!conditionsPass(link, sm, rec, ctx)) {
      logRun(link, 'skipped', 'Conditions not met', rec, opts.key)
      return false
    }
    const msg =
      link.action.type === 'create_linked' ? await doCreateLinked(link, sm, tm, rec, depth, ctx)
      : link.action.type === 'update_linked' ? await doUpdateLinked(link, sm, tm, rec, depth, ctx, opts.previous)
      : await doLinkRecords(link, sm, tm, rec, depth, ctx)
    logRun(link, 'success', `${msg} — from "${recordTitle(sm, rec, ctx)}"`, rec, opts.key)
    logActivity({ workspaceId: link.workspaceId, action: 'dataflow_ran', entity: 'workflow', moduleId: sm.id, recordId: rec.id, description: `Data flow "${link.name}": ${msg}` })
    return true
  } catch (e) {
    if (e instanceof FlowSkip) logRun(link, 'skipped', e.message, rec, opts.key)
    else logRun(link, 'error', e instanceof Error ? e.message : 'Unknown error', rec, opts.key)
    return false
  }
}

function triggerMatches(link: DataFlowLink, e: RecordEvent): boolean {
  const t = link.trigger
  switch (t.type) {
    case 'record_created': return e.type === 'created'
    case 'record_updated': return e.type === 'updated'
    case 'record_deleted': return e.type === 'deleted'
    case 'field_changed': {
      if (e.type !== 'updated' || !t.fieldId || !e.previous) return false
      const before = JSON.stringify(e.previous.data[t.fieldId] ?? '')
      const now = e.record.data[t.fieldId]
      if (before === JSON.stringify(now ?? '')) return false
      if (!isEmpty(t.value) && String(now) !== String(t.value)) return false
      return true
    }
  }
}

/** Called by the workflow engine for every record create / update / delete. */
const seenEvents: string[] = []

export function handleFlowEvent(e: RecordEvent) {
  const links = useDataFlowStore.getState().items.filter((l) => l.enabled && l.sourceModuleId === e.record.moduleId && l.workspaceId === e.record.workspaceId)
  for (const link of links) {
    if (!triggerMatches(link, e)) continue
    if (e.eventId) {
      const key = `${link.id}|${e.eventId}`
      if (seenEvents.includes(key)) continue // the same delivery twice must not run a flow twice
      seenEvents.push(key)
      if (seenEvents.length > 500) seenEvents.shift()
    }
    void executeFlow(link, e.record, e.depth, { previous: e.previous })
  }
}

/** “Run on existing records”: applies one flow to every active source record (or a chosen few). */
export async function runFlowNow(link: DataFlowLink, recordIds?: ID[]): Promise<{ ran: number; total: number }> {
  const all = useRecordStore.getState().records.filter((r) => r.moduleId === link.sourceModuleId && !r.deletedAt && !r.archived)
  const targets = recordIds ? all.filter((r) => recordIds.includes(r.id)) : all
  let ran = 0
  for (const r of targets) if (await executeFlow(link, r, 0)) ran++
  if (!targets.length) logRun(link, 'skipped', `No records to run on (${flowSummary(link, modulesNow())})`)
  return { ran, total: targets.length }
}
