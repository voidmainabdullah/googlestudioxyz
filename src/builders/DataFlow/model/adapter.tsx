import { createContext, useContext, useSyncExternalStore, type ReactNode } from 'react'
import type { Module } from '#/types'
import type { DataFlowRun, FlowValidation } from '#/engine/dataflow'
import { nowIso, uid } from '#/utils/id'
import {
  dryRunRow, historyOf, MappingTranslationError, toFieldMapping, toFlowInput, toMappingRun,
  type DryRunRow, type FlowVersionRow, type StoredFlow,
} from './engineMapping'
import { LOCAL_MAPPINGS_KEY, migrateLocalMappings, type MigrationReport } from './migrateLocal'
import type { FieldMapping, FieldRef, MappingConfig, MappingRun, MappingRunKind } from './types'

/**
 * SEAM: the Data Flow canvas reads and writes field mappings only through this interface.
 *
 * `createRemoteAdapter` stores them as engine definitions through POST /api/dataflow (`src/server/dataflow`), and falls back
 * to `createLocalAdapter` (memory + localStorage) when the server cannot be used. The translation between a FieldMapping and
 * an engine `DataFlowDefinition` lives in `engineMapping.ts`.
 */
export interface DataFlowAdapter {
  subscribe: (cb: () => void) => () => void
  /** every mapping of every workspace; the same array until something changes */
  getMappings: () => FieldMapping[]
  /** newest first; the same array until something changes */
  getRuns: () => MappingRun[]
  /** `undefined` when the connection cannot be stored (the reason is reported through the adapter's error callback) */
  create: (input: { workspaceId: string; source: FieldRef; target: FieldRef }) => FieldMapping | undefined
  /** stores a new version of the config; `activate` switches it on and out of draft */
  save: (id: string, config: MappingConfig, opts?: { activate?: boolean; note?: string }) => FieldMapping | undefined
  setEnabled: (id: string, enabled: boolean) => FieldMapping | undefined
  remove: (id: string) => void
  /** makes an older version current again (stored as a new version) */
  restore: (id: string, version: number) => FieldMapping | undefined
  log: (run: { mappingId: string; workspaceId: string; kind: MappingRunKind; status: MappingRun['status']; message: string }) => void
  /** where mappings are stored; the same object until it changes */
  getStatus?: () => AdapterStatus
  /** runs the given (possibly unsaved) settings through the server engine on real records without writing anything */
  dryRun?: (id: string, config: MappingConfig, recordIds: string[]) => Promise<DryRunRow[]>
}

export interface AdapterStatus {
  /** loading: reading from the server; remote: stored in the workspace database; local: this browser only */
  mode: 'loading' | 'remote' | 'local'
  message?: string
}

const LOCAL_STATUS: AdapterStatus = { mode: 'local' }

export const DEFAULT_CONFIG: MappingConfig = {
  enabled: true,
  conditionMode: 'all',
  conditions: [],
  valueMap: [],
  transform: 'none',
  nullHandling: 'skip',
  conflictPolicy: 'overwrite',
}

export const configOf = (m: FieldMapping): MappingConfig => ({
  enabled: m.enabled,
  conditionMode: m.conditionMode,
  conditions: m.conditions,
  valueMap: m.valueMap,
  transform: m.transform,
  template: m.template,
  nullHandling: m.nullHandling,
  defaultValue: m.defaultValue,
  conflictPolicy: m.conflictPolicy,
})

const KEY = LOCAL_MAPPINGS_KEY
const MAX_RUNS = 500
const MAX_VERSIONS = 20

interface Snapshot { mappings: FieldMapping[]; runs: MappingRun[] }

function load(): Snapshot {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(KEY) : null
    const p = raw ? (JSON.parse(raw) as Partial<Snapshot>) : {}
    return { mappings: Array.isArray(p.mappings) ? p.mappings : [], runs: Array.isArray(p.runs) ? p.runs : [] }
  } catch {
    return { mappings: [], runs: [] }
  }
}

export function createLocalAdapter(opts: { persist?: boolean; initial?: Partial<Snapshot> } = {}): DataFlowAdapter {
  const persist = opts.persist ?? false
  let state: Snapshot = { mappings: [], runs: [], ...(persist ? load() : {}), ...opts.initial }
  const subs = new Set<() => void>()
  const set = (next: Snapshot) => {
    state = next
    if (persist) {
      try { localStorage.setItem(KEY, JSON.stringify(state)) } catch { /* storage unavailable */ }
    }
    subs.forEach((s) => s())
  }
  const find = (id: string) => state.mappings.find((m) => m.id === id)
  const put = (m: FieldMapping, run?: Omit<MappingRun, 'id' | 'at' | 'mappingId' | 'workspaceId'>) => {
    const runs = run ? [{ ...run, id: uid('mrun'), at: nowIso(), mappingId: m.id, workspaceId: m.workspaceId }, ...state.runs].slice(0, MAX_RUNS) : state.runs
    set({ mappings: state.mappings.some((x) => x.id === m.id) ? state.mappings.map((x) => (x.id === m.id ? m : x)) : [...state.mappings, m], runs })
    return m
  }

  return {
    subscribe: (cb) => { subs.add(cb); return () => { subs.delete(cb) } },
    getMappings: () => state.mappings,
    getRuns: () => state.runs,
    create: ({ workspaceId, source, target }) => {
      const t = nowIso()
      const m: FieldMapping = { ...DEFAULT_CONFIG, id: uid('fmap'), workspaceId, source, target, status: 'draft', version: 0, history: [], createdAt: t, updatedAt: t }
      return put(m, { kind: 'created', status: 'success', message: 'Connection created as a draft' })
    },
    save: (id, config, o = {}) => {
      const cur = find(id)
      if (!cur) return undefined
      const t = nowIso()
      const version = cur.version + 1
      const enabled = o.activate ? true : config.enabled
      const status = o.activate ? 'active' : cur.status === 'draft' ? 'draft' : enabled ? 'active' : 'paused'
      const next: FieldMapping = {
        ...cur, ...config, enabled, status, version, updatedAt: t,
        history: [{ version, savedAt: t, note: o.note, config: { ...config, enabled } }, ...cur.history].slice(0, MAX_VERSIONS),
      }
      return put(next, { kind: o.activate ? 'activated' : 'saved', status: 'success', message: `Saved version ${version}${o.activate ? ' and activated' : ''}` })
    },
    setEnabled: (id, enabled) => {
      const cur = find(id)
      if (!cur) return undefined
      const status = cur.status === 'draft' ? 'draft' : enabled ? 'active' : 'paused'
      return put({ ...cur, enabled, status, updatedAt: nowIso() }, { kind: enabled ? 'activated' : 'paused', status: 'success', message: enabled ? 'Switched on' : 'Switched off' })
    },
    remove: (id) => {
      if (!find(id)) return
      set({ mappings: state.mappings.filter((m) => m.id !== id), runs: state.runs.filter((r) => r.mappingId !== id) })
    },
    restore: (id, version) => {
      const cur = find(id)
      const v = cur?.history.find((h) => h.version === version)
      if (!cur || !v) return undefined
      const t = nowIso()
      const nv = cur.version + 1
      const next: FieldMapping = {
        ...cur, ...v.config, version: nv, updatedAt: t,
        status: cur.status === 'draft' ? 'draft' : v.config.enabled ? 'active' : 'paused',
        history: [{ version: nv, savedAt: t, note: `Restored version ${version}`, config: v.config }, ...cur.history].slice(0, MAX_VERSIONS),
      }
      return put(next, { kind: 'restored', status: 'success', message: `Restored version ${version} as version ${nv}` })
    },
    log: (run) => {
      set({ mappings: state.mappings, runs: [{ ...run, id: uid('mrun'), at: nowIso() }, ...state.runs].slice(0, MAX_RUNS) })
    },
  }
}

export interface RemoteAdapterOptions {
  workspaceId: string
  /** POST /api/dataflow with this body; rejects on a failed call */
  call: <T>(body: Record<string, unknown>) => Promise<T>
  /** the workspace's modules (field labels, relationship fields for the path) */
  modules: () => Module[]
  /** used while the server cannot be reached or is not set up */
  fallback: () => DataFlowAdapter
  /** a reason when `e` means the server cannot be used at all (not configured, offline, signed out); null for an ordinary error */
  unavailable?: (e: unknown) => string | null
  onError?: (title: string, message?: string) => void
  onWarning?: (title: string, message?: string) => void
  /** move field mappings saved in this browser into the database when the workspace is first read (default true; browser data is kept) */
  migrateLocal?: boolean | { storage?: Pick<Storage, 'getItem' | 'setItem'> | null }
  /** while stored in the browser only: milliseconds before the first automatic retry (doubles up to 5 minutes; 0 turns retrying off). Default 15 s. */
  retryMs?: number
}

export type RemoteAdapter = DataFlowAdapter & { getStatus: () => AdapterStatus; load: () => Promise<void>; idle: () => Promise<void>; getMigration: () => MigrationReport | null; /** try the server again now (also done by itself while the adapter is in browser-only mode) */ reconnect: () => Promise<void> }

const errorText = (e: unknown) => {
  const errs = (e as { data?: { details?: { errors?: unknown } } })?.data?.details?.errors
  if (Array.isArray(errs) && errs.length) return errs.join(' ')
  return e instanceof Error ? e.message : 'Something went wrong.'
}
const isConflict = (e: unknown) => (e as { status?: number })?.status === 409

/**
 * Field mappings stored as engine definitions in the workspace database. Reads are kept in memory so the canvas stays
 * synchronous; every write is applied optimistically, sent through POST /api/dataflow in order per mapping, and replaced by
 * what the server returns. Saving always stores a disabled version; only `save(..., { activate })` and `setEnabled(id, true)`
 * activate one, as a separate call. When the first read fails because the server is unavailable, everything is delegated to
 * `fallback` (browser storage) and the status says why.
 */
export function createRemoteAdapter(o: RemoteAdapterOptions): RemoteAdapter {
  const ws = o.workspaceId
  const subs = new Set<() => void>()
  let status: AdapterStatus = { mode: 'loading' }
  let mappings: FieldMapping[] = []
  let serverRuns: MappingRun[] = []
  let activity: MappingRun[] = []
  let runs: MappingRun[] = []
  const defs = new Map<string, StoredFlow>()
  const queues = new Map<string, Promise<unknown>>()
  const inflight = new Set<Promise<unknown>>()
  let loading: Promise<void> | null = null
  let migration: MigrationReport | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  let retryDelay = o.retryMs ?? 15_000
  /**
   * Browser-only mode is a fallback, not a place to stay: the server is tried again with backoff and when the browser comes
   * back online. The first successful read moves everything saved in this browser meanwhile into the database (migrateLocal).
   */
  const scheduleRetry = () => {
    if (!retryDelay || subs.size === 0 || timer) return
    timer = setTimeout(() => { timer = null; retryDelay = Math.min(retryDelay * 2, 300_000); void reconnect() }, retryDelay)
  }
  const reconnect = (): Promise<void> => {
    if (status.mode !== 'local') return Promise.resolve()
    if (timer) { clearTimeout(timer); timer = null }
    loading = null
    return load()
  }
  const onOnline = () => { retryDelay = o.retryMs ?? 15_000; void reconnect() }

  const emit = () => subs.forEach((s) => s())
  const setRuns = () => {
    runs = [...activity, ...serverRuns].sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0)).slice(0, MAX_RUNS)
  }
  const note = (mappingId: string, kind: MappingRunKind, st: MappingRun['status'], message: string) => {
    activity = [{ id: uid('mrun'), at: nowIso(), mappingId, workspaceId: ws, kind, status: st, message }, ...activity].slice(0, MAX_RUNS)
    setRuns()
    emit()
  }
  const find = (id: string) => mappings.find((m) => m.id === id)
  const put = (m: FieldMapping) => {
    mappings = mappings.some((x) => x.id === m.id) ? mappings.map((x) => (x.id === m.id ? m : x)) : [...mappings, m]
    emit()
    return m
  }
  const apply = (f: StoredFlow) => {
    defs.set(f.id, f)
    return put(toFieldMapping(f, find(f.id)?.history ?? [], nowIso()))
  }
  let fallback: DataFlowAdapter | null = null
  const fb = () => (fallback ??= o.fallback())
  const local = () => status.mode === 'local'
  const notReady = () => {
    if (status.mode !== 'loading') return false
    o.onError?.('Data flows are still loading', 'Try again in a moment.')
    return true
  }
  /** one write at a time per mapping, so each call carries the version the previous one produced */
  const enqueue = (id: string, job: () => Promise<void>) => {
    const next = (queues.get(id) ?? Promise.resolve()).then(job, job).catch(() => undefined)
    queues.set(id, next)
    inflight.add(next)
    void next.finally(() => inflight.delete(next))
    return next
  }

  const history = async (id: string) => {
    try {
      const { versions } = await o.call<{ versions: FlowVersionRow[] }>({ op: 'versions', workspaceId: ws, id })
      const cur = find(id)
      if (cur) put({ ...cur, history: historyOf(id, versions) })
    } catch { /* history stays as it was */ }
  }
  const refreshRuns = async () => {
    try {
      const res = await o.call<{ runs: DataFlowRun[] }>({ op: 'runs', workspaceId: ws, limit: 200 })
      serverRuns = res.runs.filter((r) => !r.dryRun).map(toMappingRun)
      setRuns()
      emit()
    } catch { /* run logs need audit.read; without it only this session's activity is shown */ }
  }
  /** after a failed write: show the server's current state again */
  const resync = async (id: string) => {
    try {
      const { flow } = await o.call<{ flow: StoredFlow }>({ op: 'get', workspaceId: ws, id })
      if (flow.deletedAt) { defs.delete(id); mappings = mappings.filter((m) => m.id !== id); emit() }
      else { apply(flow); await history(id) }
    } catch {
      const cur = find(id)
      if (cur) put({ ...cur, status: 'error' })
    }
  }
  const failed = async (id: string, title: string, e: unknown) => {
    const msg = isConflict(e) ? 'Someone else changed this mapping. The latest version has been loaded; review it and try again.' : errorText(e)
    o.onError?.(title, msg)
    note(id, 'error', 'error', `${title}: ${msg}`)
    if (defs.has(id)) await resync(id)
    else { const cur = find(id); if (cur) put({ ...cur, status: 'error' }) }
  }
  const input = (m: FieldMapping, title: string) => {
    try {
      return toFlowInput(m, o.modules(), defs.get(m.id))
    } catch (e) {
      if (!(e instanceof MappingTranslationError)) throw e
      o.onError?.(title, e.message)
      return null
    }
  }
  const store = async (m: FieldMapping, flow: NonNullable<ReturnType<typeof input>>) => {
    const res = await o.call<{ flow: StoredFlow; warnings?: string[] }>({ op: 'save', workspaceId: ws, flow, expectedVersion: defs.get(m.id)?.version ?? null })
    apply(res.flow)
    if (res.warnings?.length) o.onWarning?.('Saved with warnings', res.warnings.join(' '))
    return res.flow
  }

  const load = (): Promise<void> => {
    loading ??= (async () => {
      try {
        let { flows } = await o.call<{ flows: StoredFlow[] }>({ op: 'list', workspaceId: ws })
        if (o.migrateLocal !== false) {
          const storage = typeof o.migrateLocal === 'object' ? o.migrateLocal.storage : undefined
          migration = await migrateLocalMappings({ workspaceId: ws, call: o.call, modules: o.modules, storage }).catch(() => null)
          if (migration?.changed) flows = (await o.call<{ flows: StoredFlow[] }>({ op: 'list', workspaceId: ws })).flows
          if (migration && migration.conflicts + migration.failed > 0) o.onWarning?.('Some mappings saved in this browser were not moved', `${migration.conflicts} conflict${migration.conflicts === 1 ? '' : 's'}, ${migration.failed} failed. They are still in this browser; nothing was overwritten.`)
        }
        const versions = await Promise.all(flows.map((f) => o.call<{ versions: FlowVersionRow[] }>({ op: 'versions', workspaceId: ws, id: f.id }).then((r) => r.versions, () => [] as FlowVersionRow[])))
        defs.clear()
        const t = nowIso()
        flows.forEach((f) => defs.set(f.id, f))
        mappings = flows.map((f, i) => toFieldMapping(f, historyOf(f.id, versions[i]), t))
        status = { mode: 'remote' }
        retryDelay = o.retryMs ?? 15_000
        if (timer) clearTimeout(timer)
        timer = null
        emit()
        await refreshRuns()
      } catch (e) {
        status = { mode: 'local', message: o.unavailable?.(e) ?? errorText(e) }
        emit()
        scheduleRetry()
      }
    })()
    return loading
  }

  return {
    load,
    idle: async () => {
      await loading
      while (inflight.size) await Promise.all([...inflight])
    },
    getStatus: () => status,
    getMigration: () => migration,
    reconnect,
    subscribe: (cb) => {
      subs.add(cb)
      const off = fb().subscribe(() => { if (local()) cb() })
      if (subs.size === 1 && typeof window !== 'undefined') window.addEventListener('online', onOnline)
      void load().then(() => { if (local()) scheduleRetry() })
      return () => {
        subs.delete(cb)
        off()
        if (subs.size === 0) {
          if (timer) clearTimeout(timer)
          timer = null
          if (typeof window !== 'undefined') window.removeEventListener('online', onOnline)
        }
      }
    },
    getMappings: () => (local() ? fb().getMappings() : mappings),
    getRuns: () => (local() ? fb().getRuns() : runs),

    create: (i) => {
      if (local()) return fb().create(i)
      if (notReady()) return undefined
      const t = nowIso()
      const m: FieldMapping = { ...DEFAULT_CONFIG, enabled: false, id: uid('fmap'), workspaceId: i.workspaceId, source: i.source, target: i.target, status: 'draft', version: 0, history: [], createdAt: t, updatedAt: t }
      const flow = input(m, 'These fields can’t be connected yet')
      if (!flow) return undefined
      put(m)
      note(m.id, 'created', 'success', 'Connection created as a draft')
      void enqueue(m.id, async () => {
        try {
          const f = await store(m, flow)
          await history(m.id)
          note(m.id, 'saved', 'success', `Stored as version ${f.version}, disabled until activated`)
        } catch (e) { await failed(m.id, 'Could not store the connection', e) }
      })
      return m
    },

    save: (id, config, opts = {}) => {
      if (local()) return fb().save(id, config, opts)
      if (notReady()) return undefined
      const cur = find(id)
      if (!cur) return undefined
      const next: FieldMapping = { ...cur, ...config, enabled: cur.enabled, updatedAt: nowIso() }
      const flow = input(next, 'This mapping can’t be saved')
      if (!flow) return undefined
      put(next)
      void enqueue(id, async () => {
        try {
          let f = await store(next, flow)
          if (opts.activate) {
            f = (await o.call<{ flow: StoredFlow }>({ op: 'activate', workspaceId: ws, id, expectedVersion: f.version })).flow
            apply(f)
          }
          await history(id)
          note(id, opts.activate ? 'activated' : 'saved', 'success', `Saved version ${f.version}${opts.activate ? ' and activated' : ', disabled until activated'}`)
        } catch (e) { await failed(id, opts.activate ? 'Could not save and activate the mapping' : 'Could not save the mapping', e) }
      })
      return next
    },

    setEnabled: (id, enabled) => {
      if (local()) return fb().setEnabled(id, enabled)
      if (notReady()) return undefined
      const cur = find(id)
      if (!cur) return undefined
      if (!defs.has(id)) { o.onError?.('Save the mapping first', 'It has not been stored yet.'); return undefined }
      const next = put({ ...cur, enabled, status: enabled ? 'active' : 'draft', updatedAt: nowIso() })
      void enqueue(id, async () => {
        try {
          const { flow } = await o.call<{ flow: StoredFlow }>({ op: enabled ? 'activate' : 'deactivate', workspaceId: ws, id, expectedVersion: defs.get(id)!.version })
          apply(flow)
          note(id, enabled ? 'activated' : 'paused', 'success', enabled ? `Activated version ${flow.version}` : 'Switched off')
        } catch (e) { await failed(id, enabled ? 'Could not activate the mapping' : 'Could not switch the mapping off', e) }
      })
      return next
    },

    remove: (id) => {
      if (local()) return fb().remove(id)
      if (notReady() || !find(id)) return
      mappings = mappings.filter((m) => m.id !== id)
      activity = activity.filter((r) => r.mappingId !== id)
      setRuns()
      emit()
      void enqueue(id, async () => {
        const def = defs.get(id)
        if (!def) return
        try {
          await o.call({ op: 'delete', workspaceId: ws, id, expectedVersion: def.version })
          defs.delete(id)
        } catch (e) { await failed(id, 'Could not delete the mapping', e) }
      })
    },

    restore: (id, version) => {
      if (local()) return fb().restore(id, version)
      if (notReady()) return undefined
      const cur = find(id)
      const v = cur?.history.find((h) => h.version === version)
      if (!cur || !v || !defs.has(id)) return undefined
      const next = put({ ...cur, ...v.config, enabled: false, status: 'draft', updatedAt: nowIso() })
      void enqueue(id, async () => {
        try {
          const { flow } = await o.call<{ flow: StoredFlow }>({ op: 'restore', workspaceId: ws, id, version, expectedVersion: defs.get(id)!.version })
          apply(flow)
          await history(id)
          note(id, 'restored', 'success', `Restored version ${version} as version ${flow.version}, disabled until activated`)
        } catch (e) { await failed(id, 'Could not restore that version', e) }
      })
      return next
    },

    log: (run) => {
      if (local()) return fb().log(run)
      note(run.mappingId, run.kind, run.status, run.message)
    },

    dryRun: async (id, config, recordIds) => {
      const cur = find(id)
      if (local() || !cur) return []
      const flow = toFlowInput({ ...cur, ...config }, o.modules(), defs.get(id))
      const out: DryRunRow[] = []
      for (const recordId of recordIds) {
        try {
          const res = await o.call<{ runs: DataFlowRun[]; validation: FlowValidation }>({ op: 'dryRun', workspaceId: ws, recordId, flow })
          out.push(dryRunRow(recordId, res.runs, res.validation.ok ? [] : res.validation.errors))
        } catch (e) {
          out.push({ recordId, outcome: 'error', detail: errorText(e) })
        }
      }
      return out
    },
  }
}

let browserAdapter: DataFlowAdapter | null = null
/** The default adapter: one per page, persisted in localStorage. */
export function defaultAdapter(): DataFlowAdapter {
  browserAdapter ??= createLocalAdapter({ persist: typeof localStorage !== 'undefined' })
  return browserAdapter
}

const Ctx = createContext<DataFlowAdapter | null>(null)

export function DataFlowAdapterProvider({ adapter, children }: { adapter: DataFlowAdapter; children: ReactNode }) {
  return <Ctx.Provider value={adapter}>{children}</Ctx.Provider>
}

export function useDataFlowAdapter(): DataFlowAdapter {
  return useContext(Ctx) ?? defaultAdapter()
}

const noSubscribe = () => () => {}
const localStatus = () => LOCAL_STATUS

export function useDataFlowAdapterStatus(): AdapterStatus {
  const a = useDataFlowAdapter()
  const get = a.getStatus ?? localStatus
  return useSyncExternalStore(a.getStatus ? a.subscribe : noSubscribe, get, get)
}

export function useFieldMappings(workspaceId: string): FieldMapping[] {
  const a = useDataFlowAdapter()
  const all = useSyncExternalStore(a.subscribe, a.getMappings, a.getMappings)
  return cachedBy(all, workspaceId, (list) => list.filter((m) => m.workspaceId === workspaceId))
}

export function useWorkspaceMappingRuns(workspaceId: string): MappingRun[] {
  const a = useDataFlowAdapter()
  const all = useSyncExternalStore(a.subscribe, a.getRuns, a.getRuns)
  return cachedBy(all, `ws:${workspaceId}`, (list) => list.filter((r) => r.workspaceId === workspaceId))
}

export function useMappingRuns(mappingId: string | undefined): MappingRun[] {
  const a = useDataFlowAdapter()
  const all = useSyncExternalStore(a.subscribe, a.getRuns, a.getRuns)
  return cachedBy(all, mappingId ?? '', (list) => list.filter((r) => r.mappingId === mappingId))
}

const memo = new WeakMap<object, Map<string, unknown>>()
/** Derived list that stays the same array while the source array and key are unchanged (safe across components). */
function cachedBy<T, R>(src: T[], key: string, derive: (s: T[]) => R): R {
  let byKey = memo.get(src)
  if (!byKey) { byKey = new Map(); memo.set(src, byKey) }
  if (!byKey.has(key)) byKey.set(key, derive(src))
  return byKey.get(key) as R
}
