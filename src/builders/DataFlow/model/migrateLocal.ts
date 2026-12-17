import type { Module } from '#/types'
import { DataFlowInput, type DataFlowInput as FlowInput } from '#/engine/dataflow/definition'
import { MappingTranslationError, toFlowInput, type FlowVersionRow, type StoredFlow } from './engineMapping'
import type { FieldMapping, MappingConfig } from './types'

/**
 * Moves the field mappings saved in this browser (localStorage, `zedue:dataflow:field-mappings:v1`) into the workspace database,
 * as engine definitions through POST /api/dataflow.
 *
 *  - Safe: browser data is only ever READ. It stays exactly as it was, whatever happens.
 *  - Ids are kept: a mapping `fmap_x` becomes the stored flow `fmap_x`. Its saved versions are replayed oldest to newest, so the
 *    database history ends in the same configuration the browser had; it is activated only if the browser had it switched on.
 *  - Idempotent: the database is the source of truth. For each mapping we find the newest of its versions the database already
 *    holds and continue after it, so running again (after a crash, a reload, in two tabs) never stores anything twice.
 *  - Conflicts are detected, never overwritten: a stored flow with the same id whose definition is none of this mapping's
 *    versions is left alone and reported.
 *  - Verified: every mapping is read back from the database and compared before it counts as migrated.
 *  - Resumable: progress is saved per workspace in the browser, so a later run reports where the last one stopped.
 *
 * Browser run logs (activity messages) are not moved: the database keeps its own run history, written by the engine.
 */
export const LOCAL_MAPPINGS_KEY = 'zedue:dataflow:field-mappings:v1'
export const progressKey = (workspaceId: string) => `zedue:dataflow:field-mappings:migration:v1:${workspaceId}`

export type EntryState = 'pending' | 'migrated' | 'already_present' | 'conflict' | 'failed'

export interface MigrationEntry {
  id: string
  state: EntryState
  /** how many distinct versions the database holds for this mapping after the run, out of `versions` */
  stored: number
  versions: number
  activated: boolean
  /** browser version number -> database version number */
  versionMap: Record<number, number>
  message?: string
  at: string
}

export interface MigrationReport {
  workspaceId: string
  status: 'nothing_to_migrate' | 'completed' | 'completed_with_issues' | 'failed'
  startedAt: string
  finishedAt: string
  total: number
  migrated: number
  alreadyPresent: number
  conflicts: number
  failed: number
  entries: MigrationEntry[]
  /** true when the database changed, so callers should read it again */
  changed: boolean
  /** browser data is never removed by this function */
  browserDataKept: true
  localRunsKept: number
}

export interface MigrationDeps {
  workspaceId: string
  call: <T>(body: Record<string, unknown>) => Promise<T>
  modules: () => Module[]
  storage?: Pick<Storage, 'getItem' | 'setItem'> | null
  now?: () => Date
}

interface LocalSnapshot { mappings: FieldMapping[]; runs: unknown[] }

const defaultStorage = (): Pick<Storage, 'getItem' | 'setItem'> | null => {
  try { return typeof localStorage !== 'undefined' ? localStorage : null } catch { return null }
}

export function readLocalSnapshot(storage: Pick<Storage, 'getItem'> | null): LocalSnapshot {
  try {
    const raw = storage?.getItem(LOCAL_MAPPINGS_KEY)
    const p = raw ? (JSON.parse(raw) as Partial<LocalSnapshot>) : {}
    return { mappings: Array.isArray(p.mappings) ? p.mappings.filter((m) => m && typeof m.id === 'string' && m.source && m.target) : [], runs: Array.isArray(p.runs) ? p.runs : [] }
  } catch {
    return { mappings: [], runs: [] }
  }
}

// ---------------------------------------------------------------- comparing definitions
const BOOKKEEPING = ['version', 'enabled', 'activatedBy', 'activatedAt', 'createdAt', 'updatedAt', 'deletedAt', 'workspaceId']
const stable = (v: unknown): unknown => (Array.isArray(v) ? v.map(stable) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v as Record<string, unknown>).filter(([, x]) => x !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, stable(x)])) : v)
/** the part of a definition that says what the flow does (name included), as stored by the server's own parser */
const fingerprint = (def: Record<string, unknown>) => JSON.stringify(stable(Object.fromEntries(Object.entries(DataFlowInput.parse(Object.fromEntries(Object.entries(def).filter(([k]) => !BOOKKEEPING.includes(k)))) as Record<string, unknown>))))

/** the engine inputs a mapping goes through, oldest first, without consecutive duplicates (the database ignores a re-save of the same definition) */
export function planOf(m: FieldMapping, modules: Module[]): { inputs: FlowInput[]; versions: number[] } {
  const chain: { version: number; config: MappingConfig }[] = [...m.history].sort((a, b) => a.version - b.version).map((h) => ({ version: h.version, config: h.config }))
  const end = { version: m.version, config: { enabled: false, conditionMode: m.conditionMode, conditions: m.conditions, valueMap: m.valueMap, transform: m.transform, template: m.template, nullHandling: m.nullHandling, defaultValue: m.defaultValue, conflictPolicy: m.conflictPolicy } as MappingConfig }
  const out: { version: number; input: FlowInput; fp: string }[] = []
  for (const step of [...chain, end]) {
    const input = toFlowInput({ id: m.id, source: m.source, target: m.target, ...step.config, enabled: false }, modules)
    const fp = fingerprint(input as unknown as Record<string, unknown>)
    if (out.length && out[out.length - 1].fp === fp) { out[out.length - 1].version = step.version; continue }
    out.push({ version: step.version, input, fp })
  }
  return { inputs: out.map((x) => x.input), versions: out.map((x) => x.version) }
}

const errText = (e: unknown) => {
  const errs = (e as { data?: { details?: { errors?: unknown } } })?.data?.details?.errors
  if (Array.isArray(errs) && errs.length) return errs.join(' ')
  return e instanceof Error ? e.message : 'Something went wrong.'
}
const status = (e: unknown) => (e as { status?: number })?.status

const inflight = new Map<string, Promise<MigrationReport>>()

export function migrateLocalMappings(d: MigrationDeps): Promise<MigrationReport> {
  const running = inflight.get(d.workspaceId)
  if (running) return running
  const p = run(d).finally(() => inflight.delete(d.workspaceId))
  inflight.set(d.workspaceId, p)
  return p
}

async function run(d: MigrationDeps): Promise<MigrationReport> {
  const now = d.now ?? (() => new Date())
  const storage = d.storage === undefined ? defaultStorage() : d.storage
  const ws = d.workspaceId
  const startedAt = now().toISOString()
  const snap = readLocalSnapshot(storage)
  const mine = snap.mappings.filter((m) => m.workspaceId === ws)
  const entries = new Map<string, MigrationEntry>()
  const save = (status: MigrationReport['status']) => {
    try { storage?.setItem(progressKey(ws), JSON.stringify({ workspaceId: ws, status, startedAt, updatedAt: now().toISOString(), entries: [...entries.values()] })) } catch { /* progress is best effort; the database is the source of truth */ }
  }
  const finish = (changed: boolean, forced?: MigrationReport['status']): MigrationReport => {
    const list = [...entries.values()]
    const conflicts = list.filter((e) => e.state === 'conflict').length
    const failed = list.filter((e) => e.state === 'failed').length
    const issues = conflicts + failed + list.filter((e) => e.message?.startsWith('Stored, but not activated')).length
    const st = forced ?? (!mine.length ? 'nothing_to_migrate' : issues ? 'completed_with_issues' : 'completed')
    save(st)
    return { workspaceId: ws, status: st, startedAt, finishedAt: now().toISOString(), total: mine.length, migrated: list.filter((e) => e.state === 'migrated').length, alreadyPresent: list.filter((e) => e.state === 'already_present').length, conflicts, failed, entries: list, changed, browserDataKept: true, localRunsKept: snap.runs.length }
  }
  if (!mine.length) return finish(false)

  let stored: Map<string, StoredFlow>
  try {
    const { flows } = await d.call<{ flows: StoredFlow[] }>({ op: 'list', workspaceId: ws })
    stored = new Map(flows.map((f) => [f.id, f]))
  } catch (e) {
    return finish(false, 'failed')
  }
  const modules = d.modules()
  let changed = false

  for (const m of mine) {
    const entry: MigrationEntry = { id: m.id, state: 'pending', stored: 0, versions: 0, activated: false, versionMap: {}, at: now().toISOString() }
    entries.set(m.id, entry)
    const fail = (message: string, state: EntryState = 'failed') => { entry.state = state; entry.message = message; entry.at = now().toISOString(); save('failed') }
    try {
      const plan = planOf(m, modules)
      entry.versions = plan.inputs.length
      const fps = plan.inputs.map((i) => fingerprint(i as unknown as Record<string, unknown>))
      let cur = stored.get(m.id) && !stored.get(m.id)!.deletedAt ? stored.get(m.id)! : undefined
      let done = 0 // plan steps the database already holds
      if (cur) {
        const at = fps.lastIndexOf(fingerprint(cur as unknown as Record<string, unknown>))
        if (at < 0) { fail('A different data flow with this id is already in the database. It was left as it is, and the browser copy was kept.', 'conflict'); continue }
        done = at + 1
        entry.state = done === plan.inputs.length ? 'already_present' : 'pending'
      }
      for (let i = done; i < plan.inputs.length; i++) {
        const res = await d.call<{ flow: StoredFlow }>({ op: 'save', workspaceId: ws, flow: plan.inputs[i], expectedVersion: cur ? cur.version : null })
        cur = res.flow
        stored.set(m.id, cur)
        entry.versionMap[plan.versions[i]] = cur.version
        entry.stored = i + 1
        changed = true
        entry.state = 'migrated'
        save('failed') // progress after every stored version: a crash resumes from the database state
      }
      entry.stored = plan.inputs.length
      // switched on in the browser -> switched on here, as its own explicit step (only an up to date, valid flow can be activated)
      const wantsOn = m.status === 'active' && m.enabled
      if (wantsOn && cur && !cur.enabled) {
        try {
          cur = (await d.call<{ flow: StoredFlow }>({ op: 'activate', workspaceId: ws, id: m.id, expectedVersion: cur.version })).flow
          stored.set(m.id, cur)
          entry.activated = true
          changed = true
        } catch (e) {
          entry.message = `Stored, but not activated: ${errText(e)}`
        }
      } else if (cur?.enabled) entry.activated = true
      // read it back: it only counts as migrated when the database shows what the browser had
      const back = (await d.call<{ flow: StoredFlow }>({ op: 'get', workspaceId: ws, id: m.id })).flow
      if (!back || back.deletedAt || fingerprint(back as unknown as Record<string, unknown>) !== fps[fps.length - 1]) throw new Error('Reading the data flow back from the database did not show the saved settings.')
      const versions = await d.call<{ versions: FlowVersionRow[] }>({ op: 'versions', workspaceId: ws, id: m.id }).then((r) => r.versions, () => null)
      if (versions && entry.state === 'migrated' && versions.length < plan.inputs.length) throw new Error('The database holds fewer saved versions than the browser did.')
      if (entry.state === 'pending') entry.state = 'migrated'
      entry.at = now().toISOString()
    } catch (e) {
      if (e instanceof MappingTranslationError) fail(`Not moved: ${e.message}`)
      else if (status(e) === 409) fail('Someone changed this data flow while it was being moved. Run the migration again.', 'conflict')
      else fail(errText(e))
    }
    if (entry.state === 'pending') entry.state = 'failed'
  }
  return finish(changed)
}
