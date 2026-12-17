import { KEYS, readJson, writeJson, type AmbiguousData } from '#/services/storage/storageService'
import { useDashboardStore, useDataFlowStore, useFormStore, useViewStore, useWorkflowStore } from '#/stores/collections'
import { useModuleStore } from '#/stores/moduleStore'
import { useRecordStore } from '#/stores/recordStore'
import { useWorkspaceStore } from '#/stores/workspaceStore'
import type { CrmRecord, Module, Workspace } from '#/types'
import { migrateCall } from '../sync/api'
import { SYNCED_OBJECT_KINDS, type ObjectItem, type SyncedObjectKind } from '../sync/model'

/**
 * Copies browser data into the CRM database (supabase/migrations/0550) and proves it arrived:
 *  1. items are collected in a fixed order and cut into batches; each batch's exact JSON text gets a sha256 the server re-checks;
 *  2. the run is keyed by device + source + manifest checksum, so running again after a failure resumes the same run and the
 *     batches the server already applied are not sent again;
 *  3. the server never overwrites a row that exists (already present / newer in the database / conflict are reported);
 *  4. every item is then looked up in the database (verify); only a workspace whose every item is there counts as verified.
 * Nothing is ever deleted from this browser: the local copy stays as the offline cache and as the fallback.
 */
export type ItemKind = 'workspace' | 'module' | 'record' | 'object'
const KIND_ORDER: ItemKind[] = ['workspace', 'module', 'record', 'object']
const MAX_ITEMS = 500
const MAX_BYTES = 3_500_000
const VERIFY_CHUNK = 5000

export interface Item {
  kind: ItemKind
  id: string
  workspaceId: string
  objectKind?: SyncedObjectKind
  body: Record<string, unknown>
}

export interface Batch {
  kind: ItemKind
  batchNo: number
  text: string
  checksum: string
  count: number
}

export interface BatchResult {
  kind: ItemKind
  batchNo: number
  items: number
  applied: number
  alreadyPresent: number
  newerInDatabase: number
  conflicts: Record<string, unknown>[]
  orphans: Record<string, unknown>[]
  errors: Record<string, unknown>[]
  warnings: Record<string, unknown>[]
  replayed?: boolean
}

export interface MigrationReport {
  runId: string
  source: 'namespaced' | 'recovery'
  status: 'running' | 'failed' | 'completed' | 'completed_with_issues'
  startedAt: string
  finishedAt?: string
  workspaces: string[]
  /** workspaces whose every item was found in the database */
  verifiedWorkspaces: string[]
  totals: Record<ItemKind, { items: number; applied: number; alreadyPresent: number; newerInDatabase: number }>
  batches: { done: number; total: number; resumed: number }
  conflicts: Record<string, unknown>[]
  orphans: Record<string, unknown>[]
  errors: Record<string, unknown>[]
  warnings: Record<string, unknown>[]
  verify?: { checked: number; present: number; missing: { kind: string; id: string; workspaceId?: string }[] }
  recordsWithDanglingLinks?: number
  failure?: string
}

export type Progress = (r: MigrationReport) => void

export async function sha256Hex(text: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

// ------------------------------------------------------------------------------------------------ collecting items
const clean = <T>(v: T): Record<string, unknown> => JSON.parse(JSON.stringify(v ?? {})) as Record<string, unknown>

export interface Source {
  workspaces: Workspace[]
  modules: Module[]
  records: CrmRecord[]
  objects: Partial<Record<SyncedObjectKind, ObjectItem[]>>
}

export function itemsFrom(src: Source, only?: ReadonlySet<string>): Item[] {
  const keep = (ws: string) => !only || only.has(ws)
  const items: Item[] = []
  for (const w of src.workspaces) if (keep(w.id)) items.push({ kind: 'workspace', id: w.id, workspaceId: w.id, body: clean({ id: w.id, name: w.name, description: w.description, icon: w.icon, color: w.color, kind: w.kind, createdAt: w.createdAt, updatedAt: w.updatedAt }) })
  for (const m of src.modules) if (keep(m.workspaceId)) items.push({ kind: 'module', id: m.id, workspaceId: m.workspaceId, body: clean(m) })
  for (const r of src.records) {
    if (!keep(r.workspaceId)) continue
    const meta = clean({ source: r.source, origin: r.origin, attachments: r.attachments, stageEnteredAt: r.stageEnteredAt })
    items.push({ kind: 'record', id: r.id, workspaceId: r.workspaceId, body: clean({ id: r.id, workspaceId: r.workspaceId, moduleId: r.moduleId, data: r.data, meta, archived: !!r.archived, createdAt: r.createdAt, updatedAt: r.updatedAt, deletedAt: r.deletedAt }) })
  }
  for (const kind of SYNCED_OBJECT_KINDS) {
    for (const o of src.objects[kind] ?? []) {
      if (!keep(o.workspaceId)) continue
      items.push({
        kind: 'object', id: o.id, workspaceId: o.workspaceId, objectKind: kind,
        body: clean({ kind, id: o.id, workspaceId: o.workspaceId, moduleId: typeof o.moduleId === 'string' ? o.moduleId : undefined, name: typeof o.name === 'string' ? o.name : '', position: typeof o.order === 'number' ? Math.trunc(o.order) : 0, doc: o, createdAt: o.createdAt, updatedAt: o.updatedAt }),
      })
    }
  }
  return items
}

/** the signed-in account's working copy (the stores, loaded from this browser's storage) */
export function currentSource(): Source {
  return {
    workspaces: useWorkspaceStore.getState().workspaces,
    modules: useModuleStore.getState().modules,
    records: useRecordStore.getState().records,
    objects: {
      view: useViewStore.getState().items as unknown as ObjectItem[],
      form: useFormStore.getState().items as unknown as ObjectItem[],
      dashboard: useDashboardStore.getState().items as unknown as ObjectItem[],
      workflow: useWorkflowStore.getState().items as unknown as ObjectItem[],
      dataflow: useDataFlowStore.getState().items as unknown as ObjectItem[],
    },
  }
}

const OBJECT_KEYS: Record<SyncedObjectKind, string> = { view: KEYS.views, form: KEYS.forms, dashboard: KEYS.dashboards, workflow: KEYS.workflows, dataflow: KEYS.dataflows }

/** a parked copy of raw browser keys (legacy or another namespace), read without touching the app's stores */
export function sourceFromKeys(keys: Record<string, string>): Source {
  const arr = <T>(k: string): T[] => {
    try {
      const v = JSON.parse(keys[k] ?? '[]')
      return Array.isArray(v) ? (v as T[]) : []
    } catch {
      return []
    }
  }
  return {
    workspaces: arr<Workspace>(KEYS.workspaces),
    modules: arr<Module>(KEYS.modules),
    records: arr<CrmRecord>(KEYS.records),
    objects: Object.fromEntries(SYNCED_OBJECT_KINDS.map((k) => [k, arr<ObjectItem>(OBJECT_KEYS[k])])),
  }
}

export async function makeBatches(items: Item[]): Promise<Batch[]> {
  const out: Batch[] = []
  for (const kind of KIND_ORDER) {
    const list = items.filter((i) => i.kind === kind).sort((a, b) => (a.workspaceId + a.id < b.workspaceId + b.id ? -1 : 1))
    let cur: string[] = []
    let bytes = 2
    const close = async () => {
      if (!cur.length) return
      const text = `[${cur.join(',')}]`
      out.push({ kind, batchNo: out.filter((b) => b.kind === kind).length, text, checksum: await sha256Hex(text), count: cur.length })
      cur = []
      bytes = 2
    }
    for (const it of list) {
      const s = JSON.stringify(it.body)
      if (cur.length && (cur.length >= MAX_ITEMS || bytes + s.length + 1 > MAX_BYTES)) await close()
      cur.push(s)
      bytes += s.length + 1
    }
    await close()
  }
  return out
}

// ------------------------------------------------------------------------------------------------ running
const LAST_KEY = 'crm:migration:last'
const DEVICE_KEY = 'crm:migration:device'

export function deviceId(): string {
  try {
    let id = window.localStorage.getItem(DEVICE_KEY)
    if (!id) {
      id = `dev_${crypto.randomUUID()}`
      window.localStorage.setItem(DEVICE_KEY, id)
    }
    return id
  } catch {
    return 'dev_unknown'
  }
}

export const lastReport = () => readJson<MigrationReport | null>(LAST_KEY, null)
const save = (r: MigrationReport) => writeJson(LAST_KEY, r)

const emptyTotals = (): MigrationReport['totals'] => ({ workspace: { items: 0, applied: 0, alreadyPresent: 0, newerInDatabase: 0 }, module: { items: 0, applied: 0, alreadyPresent: 0, newerInDatabase: 0 }, record: { items: 0, applied: 0, alreadyPresent: 0, newerInDatabase: 0 }, object: { items: 0, applied: 0, alreadyPresent: 0, newerInDatabase: 0 } })

export interface RunOptions {
  source: 'namespaced' | 'recovery'
  sourceKey: string
  items: Item[]
  onProgress?: Progress
  /** injectable for tests */
  call?: typeof migrateCall
}

/** Upload, verify and report. Safe to call again after any failure: it resumes the same run. */
export async function runMigration(o: RunOptions): Promise<MigrationReport> {
  const call = o.call ?? migrateCall
  const batches = await makeBatches(o.items)
  const workspaces = [...new Set(o.items.map((i) => i.workspaceId))]
  const counts = Object.fromEntries(KIND_ORDER.map((k) => [k, o.items.filter((i) => i.kind === k).length]))
  const manifest = { format: 'zedue-browser-migration', version: 1, workspaces, counts, batches: batches.map((b) => ({ kind: b.kind, batchNo: b.batchNo, checksum: b.checksum, count: b.count })) }
  const report: MigrationReport = {
    runId: '', source: o.source, status: 'running', startedAt: new Date().toISOString(), workspaces, verifiedWorkspaces: [], totals: emptyTotals(),
    batches: { done: 0, total: batches.length, resumed: 0 }, conflicts: [], orphans: [], errors: [], warnings: [],
  }
  const tell = () => {
    save(report)
    o.onProgress?.({ ...report })
  }
  try {
    const start = await call<{ runId: string; batches: { kind: string; batchNo: number; checksum: string; status: string; result: BatchResult }[] }>({ op: 'start', source: o.source, sourceKey: o.sourceKey, deviceId: deviceId(), manifest })
    report.runId = start.runId
    const done = new Map(start.batches.filter((b) => b.status === 'applied').map((b) => [`${b.kind}:${b.batchNo}:${b.checksum}`, b.result]))
    tell()
    for (const b of batches) {
      let res = done.get(`${b.kind}:${b.batchNo}:${b.checksum}`)
      if (res) report.batches.resumed++
      else res = (await call<{ result: BatchResult }>({ op: 'batch', runId: report.runId, kind: b.kind, batchNo: b.batchNo, checksum: b.checksum, items: b.text })).result
      const t = report.totals[b.kind]
      t.items += res.items ?? b.count
      t.applied += res.applied ?? 0
      t.alreadyPresent += res.alreadyPresent ?? 0
      t.newerInDatabase += res.newerInDatabase ?? 0
      report.conflicts.push(...(res.conflicts ?? []))
      report.orphans.push(...(res.orphans ?? []))
      report.errors.push(...(res.errors ?? []))
      report.warnings.push(...(res.warnings ?? []).slice(0, 50))
      report.batches.done++
      tell()
    }
    // links between records of different batches are connected now, then every item is looked up
    const linked = await call<{ recordsWithDanglingLinks?: number }>({ op: 'finish', runId: report.runId, status: 'verifying', report: summary(report) })
    report.recordsWithDanglingLinks = linked.recordsWithDanglingLinks
    const refs = o.items.map((i) => ({ kind: i.kind, id: i.id, ...(i.kind === 'workspace' ? {} : { workspaceId: i.workspaceId }), ...(i.objectKind ? { objectKind: i.objectKind } : {}) }))
    const verify = { checked: 0, present: 0, missing: [] as { kind: string; id: string; workspaceId?: string }[] }
    for (let i = 0; i < refs.length; i += VERIFY_CHUNK) {
      const v = await call<{ checked: number; present: number; missing: { kind: string; id: string; workspaceId?: string }[] }>({ op: 'verify', runId: report.runId, items: refs.slice(i, i + VERIFY_CHUNK) })
      verify.checked += v.checked
      verify.present += v.present
      verify.missing.push(...v.missing)
    }
    report.verify = verify
    const missingWs = new Set(verify.missing.map((m) => m.workspaceId ?? m.id))
    report.verifiedWorkspaces = workspaces.filter((w) => !missingWs.has(w))
    const noIssues = verify.missing.length === 0 && !report.conflicts.length && !report.orphans.length && !report.errors.length
    report.status = noIssues ? 'completed' : 'completed_with_issues'
    report.finishedAt = new Date().toISOString()
    await call({ op: 'finish', runId: report.runId, status: report.status, report: summary(report) })
    tell()
    return report
  } catch (e) {
    report.status = 'failed'
    report.failure = e instanceof Error ? e.message : String(e)
    tell()
    return report
  }
}

/** what is stored with the run on the server (bounded: lists are cut) */
function summary(r: MigrationReport): Record<string, unknown> {
  return {
    totals: r.totals, batches: r.batches, workspaces: r.workspaces, verifiedWorkspaces: r.verifiedWorkspaces, verify: r.verify ? { checked: r.verify.checked, present: r.verify.present, missing: r.verify.missing.slice(0, 200) } : undefined,
    conflicts: r.conflicts.slice(0, 200), orphans: r.orphans.slice(0, 200), errors: r.errors.slice(0, 200), recordsWithDanglingLinks: r.recordsWithDanglingLinks,
  }
}

// ------------------------------------------------------------------------------------------------ ambiguous data: park, then claim or discard
export interface RecoveryItem {
  id: string
  source: string
  status: 'quarantined' | 'claimed' | 'discarded'
  summary: Record<string, unknown>
  claimedWorkspaceId: string | null
  createdAt: string
}

const PARKED_PREFIX = 'crm:migration:parked:'

/** Parks the data in the account's private recovery area (only this account sees it). The browser copy is left untouched. */
export async function quarantine(a: AmbiguousData, call: typeof migrateCall = migrateCall): Promise<{ id: string; checksum: string }> {
  const payload = JSON.stringify({ format: 'zedue-browser-keys', version: 1, source: a.source, keys: a.keys })
  const checksum = await sha256Hex(payload)
  const res = await call<{ id: string; status: string }>({ op: 'quarantine', source: a.source, checksum, payload, summary: { counts: a.counts, keys: Object.keys(a.keys).length, parkedAt: new Date().toISOString() } })
  // read it back before telling anyone it is safe
  const { items } = await call<{ items: RecoveryItem[] }>({ op: 'recovery.list' })
  if (!items.some((i) => i.id === res.id)) throw new Error('The data was sent, but it is not in your recovery area. Nothing was changed in this browser; try again.')
  try {
    window.localStorage.setItem(PARKED_PREFIX + checksum, res.id)
  } catch {
    /* only a hint for the UI */
  }
  return { id: res.id, checksum }
}

export async function wasParked(a: AmbiguousData): Promise<string | null> {
  const checksum = await sha256Hex(JSON.stringify({ format: 'zedue-browser-keys', version: 1, source: a.source, keys: a.keys }))
  try {
    return window.localStorage.getItem(PARKED_PREFIX + checksum)
  } catch {
    return null
  }
}

export const listRecovery = async (call: typeof migrateCall = migrateCall) => (await call<{ items: RecoveryItem[] }>({ op: 'recovery.list' })).items

/**
 * Claims parked data: its items are migrated (never overwriting anything) and verified, then the recovery entry is marked
 * claimed into the given workspace. If verification finds anything missing the entry stays quarantined.
 */
export async function claimRecovery(id: string, intoWorkspace: string, onProgress?: Progress, call: typeof migrateCall = migrateCall): Promise<MigrationReport> {
  const { item } = await call<{ item: { payload: string; checksum: string } }>({ op: 'recovery.get', id })
  if ((await sha256Hex(item.payload)) !== item.checksum) throw new Error('The parked data does not match its checksum. Nothing was claimed.')
  const parsed = JSON.parse(item.payload) as { keys?: Record<string, string> }
  const items = itemsFrom(sourceFromKeys(parsed.keys ?? {}))
  const report = await runMigration({ source: 'recovery', sourceKey: id, items, onProgress, call })
  if (report.status === 'completed' || (report.status === 'completed_with_issues' && report.verify?.missing.length === 0)) await call({ op: 'recovery.resolve', id, status: 'claimed', workspaceId: intoWorkspace })
  return report
}

export const discardRecovery = (id: string, call: typeof migrateCall = migrateCall) => call({ op: 'recovery.resolve', id, status: 'discarded' })
