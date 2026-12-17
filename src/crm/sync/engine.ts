import { create } from 'zustand'
import type { RealtimeChannel } from '@supabase/supabase-js'
import { getSupabase, isSupabaseConfigured } from '#/genius/auth/authStore'
import { ApiFailure } from '#/lib/api'
import type { CrmChange, CrmModuleRow, CrmObjectRow, CrmRecordRow, CrmSnapshot, CrmWorkspaceRow } from '#/lib/crm/types'
import { readJson, writeJson } from '#/services/storage/storageService'
import { useDashboardStore, useDataFlowStore, useFormStore, useViewStore, useWorkflowStore } from '#/stores/collections'
import { useModuleStore } from '#/stores/moduleStore'
import { useRecordStore } from '#/stores/recordStore'
import { useWorkspaceStore } from '#/stores/workspaceStore'
import type { CrmRecord, Module, Workspace } from '#/types'
import { crmCall, unavailable } from './api'
import {
  baseOf, decide, entityKey, fingerprint, moduleFromRow, nextWrite, objectFromRow, parseKey, recordFromRow, SYNCED_OBJECT_KINDS, workspaceFromRow,
  type Base, type EntityRef, type EntityType, type EntityValue, type ObjectItem, type ServerEntity, type SyncedObjectKind, type WorkspaceOp, type WriteItem,
} from './model'

/**
 * Keeps the app's stores and the CRM database in step. The stores stay the app's working copy (and browser storage its offline
 * cache), so every screen keeps working while the server is slow, offline, or not set up at all ("local mode").
 *
 *  load      workspaces.list -> snapshot of every synced workspace -> three-way merge (model.ts) into the stores
 *  push      store changes (debounced) -> one versioned write per entity per round -> the confirmed version becomes the base
 *  conflict  a 409 (someone else changed it, or the id is taken) keeps both copies and asks the person; nothing is overwritten
 *  realtime  Supabase Realtime on crm_change_feed (ids + versions only) -> fetch what changed -> the same merge; polling backs it up
 *
 * A workspace is synced only when the server has it and this browser holds no unmigrated data for it. Local workspaces with data
 * the server does not have yet are "local only" until the migration (src/crm/migration) has copied AND verified them.
 */
export type SyncMode = 'off' | 'connecting' | 'online' | 'offline' | 'local'

export interface SyncConflict {
  key: string
  type: EntityType
  workspaceId: string
  label: string
  local: EntityValue | null
  server: EntityValue | null
  serverVersion: number | null
}

export interface SyncRejection {
  key: string
  label: string
  code: string
  message: string
  fp: string
}

interface SyncState {
  mode: SyncMode
  reason?: string
  missing?: string[]
  synced: string[]
  /** local workspaces with data the database does not have yet: they need the migration */
  localOnly: string[]
  /** were synced, but the database no longer has them (deleted elsewhere or access removed): kept locally, not synced */
  detached: string[]
  conflicts: SyncConflict[]
  rejected: SyncRejection[]
  pending: number
  lastSyncedAt: number | null
  realtime: 'off' | 'live' | 'polling'
}

export const useSyncStore = create<SyncState>(() => ({ mode: 'off', synced: [], localOnly: [], detached: [], conflicts: [], rejected: [], pending: 0, lastSyncedAt: null, realtime: 'off' }))

const OBJECT_STORES = { view: useViewStore, form: useFormStore, dashboard: useDashboardStore, workflow: useWorkflowStore, dataflow: useDataFlowStore } as const
const STATE_KEY = 'crm:sync:v1'
const PUSH_DELAY = 800
const ROUNDS = 4

interface Persisted {
  v: 1
  bases: Record<string, [number, string]>
  synced: string[]
  cursors: Record<string, number>
}

let bases = new Map<string, Base>()
let synced = new Set<string>()
let cursors: Record<string, number> = {}
let started = false
let applying = false
let flushing = false
let again = false
let pushTimer: ReturnType<typeof setTimeout> | undefined
let persistTimer: ReturnType<typeof setTimeout> | undefined
let retryTimer: ReturnType<typeof setTimeout> | undefined
let pollTimer: ReturnType<typeof setInterval> | undefined
let retryDelay = 5_000
let unsubs: (() => void)[] = []
const channels = new Map<string, RealtimeChannel>()
const catchingUp = new Set<string>()

const set = (p: Partial<SyncState>) => useSyncStore.setState(p)
const get = () => useSyncStore.getState()

// ------------------------------------------------------------------------------------------------ persisted bookkeeping
function load() {
  const p = readJson<Persisted | null>(STATE_KEY, null)
  bases = new Map(Object.entries(p?.v === 1 ? p.bases : {}).map(([k, [version, fp]]) => [k, { version, fp }]))
  synced = new Set(p?.v === 1 ? p.synced : [])
  cursors = p?.v === 1 ? p.cursors : {}
}
function persist() {
  clearTimeout(persistTimer)
  persistTimer = setTimeout(() => {
    const out: Persisted = { v: 1, bases: Object.fromEntries([...bases].map(([k, b]) => [k, [b.version, b.fp]])), synced: [...synced], cursors }
    writeJson(STATE_KEY, out)
  }, 400)
  set({ synced: [...synced] })
}

// ------------------------------------------------------------------------------------------------ the app's stores
type Entry = { ref: EntityRef; value: EntityValue }

function collectLocal(ws: ReadonlySet<string>): Map<string, Entry> {
  const out = new Map<string, Entry>()
  const put = (ref: EntityRef, value: EntityValue) => out.set(entityKey(ref), { ref, value })
  for (const w of useWorkspaceStore.getState().workspaces) if (ws.has(w.id)) put({ type: 'workspace', workspaceId: w.id, id: w.id }, w)
  for (const m of useModuleStore.getState().modules) if (ws.has(m.workspaceId)) put({ type: 'module', workspaceId: m.workspaceId, id: m.id }, m)
  for (const r of useRecordStore.getState().records) if (ws.has(r.workspaceId)) put({ type: 'record', workspaceId: r.workspaceId, id: r.id }, r)
  for (const kind of SYNCED_OBJECT_KINDS) for (const o of OBJECT_STORES[kind].getState().items as unknown as ObjectItem[]) if (ws.has(o.workspaceId)) put({ type: 'object', kind, workspaceId: o.workspaceId, id: o.id }, o)
  return out
}

/** true when this browser holds modules, records or synced objects for the workspace */
export function workspaceHasData(ws: string): boolean {
  if (useModuleStore.getState().modules.some((m) => m.workspaceId === ws)) return true
  if (useRecordStore.getState().records.some((r) => r.workspaceId === ws)) return true
  return SYNCED_OBJECT_KINDS.some((k) => (OBJECT_STORES[k].getState().items as { workspaceId: string }[]).some((o) => o.workspaceId === ws))
}

function mergeList<T extends { id: string }>(list: T[], puts: Map<string, T>, removes: Set<string>): T[] {
  if (!puts.size && !removes.size) return list
  const seen = new Set<string>()
  const out: T[] = []
  for (const x of list) {
    if (removes.has(x.id)) continue
    const p = puts.get(x.id)
    if (p) seen.add(x.id)
    out.push(p ?? x)
  }
  for (const [id, p] of puts) if (!seen.has(id)) out.push(p)
  return out
}

/** writes server copies into the stores without triggering a push (the bases already match them) */
function applyToStores(puts: Entry[], removes: EntityRef[]) {
  if (!puts.length && !removes.length) return
  const by = (t: EntityType, kind?: SyncedObjectKind) => ({
    puts: new Map(puts.filter((e) => e.ref.type === t && e.ref.kind === kind).map((e) => [e.ref.id, e.value])),
    removes: new Set(removes.filter((r) => r.type === t && r.kind === kind).map((r) => r.id)),
  })
  applying = true
  try {
    const w = by('workspace')
    useWorkspaceStore.setState((s) => ({ workspaces: mergeList(s.workspaces, w.puts as Map<string, Workspace>, w.removes) }))
    const m = by('module')
    useModuleStore.setState((s) => ({ modules: mergeList(s.modules, m.puts as Map<string, Module>, m.removes) }))
    const r = by('record')
    useRecordStore.setState((s) => ({ records: mergeList(s.records, r.puts as Map<string, CrmRecord>, r.removes) }))
    for (const kind of SYNCED_OBJECT_KINDS) {
      const o = by('object', kind)
      const store = OBJECT_STORES[kind] as unknown as { setState: (fn: (s: { items: ObjectItem[] }) => { items: ObjectItem[] }) => void }
      store.setState((s) => ({ items: mergeList(s.items, o.puts as Map<string, ObjectItem>, o.removes) }))
    }
  } finally {
    applying = false
  }
}

function labelOf(ref: EntityRef, v: EntityValue | null | undefined): string {
  if (!v) return ref.id
  if (ref.type === 'record') {
    const r = v as CrmRecord
    const mod = useModuleStore.getState().modules.find((m) => m.id === r.moduleId)
    const first = Object.values(r.data ?? {}).find((x) => typeof x === 'string' && x.trim())
    return `${mod?.name ?? 'Record'}: ${typeof first === 'string' ? first.slice(0, 60) : r.id}`
  }
  const name = (v as { name?: unknown }).name
  return `${ref.type === 'object' ? ref.kind : ref.type} “${typeof name === 'string' && name ? name : ref.id}”`
}

// ------------------------------------------------------------------------------------------------ server reads
function serverEntries(snap: CrmSnapshot, records: CrmRecordRow[]): Map<string, Entry & { server: ServerEntity }> {
  const out = new Map<string, Entry & { server: ServerEntity }>()
  const add = (ref: EntityRef, version: number, value: EntityValue, updatedAt: string) => out.set(entityKey(ref), { ref, value, server: { version, value, updatedAt } })
  const ws = snap.workspace
  const localWs = useWorkspaceStore.getState().workspaces.find((w) => w.id === ws.id)
  add({ type: 'workspace', workspaceId: ws.id, id: ws.id }, ws.version, workspaceFromRow(ws, localWs), ws.updatedAt)
  for (const m of snap.modules ?? []) add({ type: 'module', workspaceId: ws.id, id: m.id }, m.version, moduleFromRow(m), m.updatedAt)
  for (const r of records) add({ type: 'record', workspaceId: ws.id, id: r.id }, r.version, recordFromRow(r), r.updatedAt)
  for (const o of snap.objects ?? []) {
    if (!(SYNCED_OBJECT_KINDS as readonly string[]).includes(o.kind)) continue
    add({ type: 'object', kind: o.kind as SyncedObjectKind, workspaceId: ws.id, id: o.id }, o.version, objectFromRow(o), o.updatedAt)
  }
  return out
}

async function loadSnapshot(ws: string): Promise<{ snap: CrmSnapshot; records: CrmRecordRow[] }> {
  let after: string | null = null
  let first: CrmSnapshot | null = null
  const records: CrmRecordRow[] = []
  do {
    const res: { snapshot: CrmSnapshot } = await crmCall<{ snapshot: CrmSnapshot }>({ op: 'snapshot', workspaceId: ws, after, limit: 2000 })
    first ??= res.snapshot
    records.push(...res.snapshot.records)
    after = res.snapshot.nextCursor
  } while (after)
  return { snap: first!, records }
}

async function fetchServer(ref: EntityRef): Promise<ServerEntity | null> {
  try {
    if (ref.type === 'record') {
      const { record } = await crmCall<{ record: CrmRecordRow }>({ op: 'record.get', workspaceId: ref.workspaceId, id: ref.id })
      return { version: record.version, value: recordFromRow(record), updatedAt: record.updatedAt }
    }
    if (ref.type === 'module') {
      const { module } = await crmCall<{ module: CrmModuleRow }>({ op: 'module.get', workspaceId: ref.workspaceId, id: ref.id })
      return module.deletedAt ? null : { version: module.version, value: moduleFromRow(module), updatedAt: module.updatedAt }
    }
    if (ref.type === 'object') {
      const { object } = await crmCall<{ object: CrmObjectRow }>({ op: 'object.get', workspaceId: ref.workspaceId, kind: ref.kind, id: ref.id })
      return object.deletedAt ? null : { version: object.version, value: objectFromRow(object), updatedAt: object.updatedAt }
    }
    const { workspaces } = await crmCall<{ workspaces: CrmWorkspaceRow[] }>({ op: 'workspaces.list' })
    const w = workspaces.find((x) => x.id === ref.id)
    return w ? { version: w.version, value: workspaceFromRow(w, useWorkspaceStore.getState().workspaces.find((x) => x.id === w.id)), updatedAt: w.updatedAt } : null
  } catch (e) {
    if (e instanceof ApiFailure && e.status === 404) return null
    throw e
  }
}

// ------------------------------------------------------------------------------------------------ merge
function addConflict(ref: EntityRef, local: EntityValue | null, server: ServerEntity | null) {
  const key = entityKey(ref)
  const c: SyncConflict = { key, type: ref.type, workspaceId: ref.workspaceId, label: labelOf(ref, local ?? server?.value), local, server: server?.value ?? null, serverVersion: server?.version ?? null }
  set({ conflicts: [...get().conflicts.filter((x) => x.key !== key), c] })
}

/** one entity: apply the merge decision; returns what to write into the stores */
function mergeOne(ref: EntityRef, local: EntityValue | undefined, server: ServerEntity | undefined, puts: Entry[], removes: EntityRef[]) {
  const key = entityKey(ref)
  const base = bases.get(key)
  const d = decide(local, base, server)
  switch (d.kind) {
    case 'take_server':
      bases.set(key, baseOf(server!.version, server!.value))
      puts.push({ ref, value: server!.value })
      break
    case 'keep_local':
      // unchanged on both sides: keep the local copy as the base so normalisation differences never cause a write
      if (base && server!.version === base.version && local && fingerprint(local) === base.fp) bases.set(key, { version: base.version, fp: base.fp, value: local })
      else bases.set(key, baseOf(server!.version, server!.value))
      break
    case 'remove_local':
      bases.delete(key)
      if (ref.type === 'workspace') detach(ref.id)
      else removes.push(ref)
      break
    case 'conflict':
      addConflict(ref, local ?? null, server ?? null)
      break
    case 'none':
      if (!server && !local) bases.delete(key)
      break
  }
}

function reconcileWorkspace(ws: string, snap: CrmSnapshot, records: CrmRecordRow[]) {
  const local = collectLocal(new Set([ws]))
  const server = serverEntries(snap, records)
  const keys = new Set([...local.keys(), ...server.keys(), ...[...bases.keys()].filter((k) => parseKey(k)?.workspaceId === ws)])
  const puts: Entry[] = []
  const removes: EntityRef[] = []
  for (const key of keys) {
    const ref = local.get(key)?.ref ?? server.get(key)?.ref ?? parseKey(key)
    if (!ref) continue
    mergeOne(ref, local.get(key)?.value, server.get(key)?.server, puts, removes)
  }
  applyToStores(puts, removes)
  cursors[ws] = Math.max(cursors[ws] ?? 0, snap.feedCursor ?? 0)
}

function detach(ws: string) {
  synced.delete(ws)
  for (const k of [...bases.keys()]) if (parseKey(k)?.workspaceId === ws) bases.delete(k)
  channels.get(ws)?.unsubscribe()
  channels.delete(ws)
  set({ detached: [...new Set([...get().detached, ws])] })
  persist()
}

// ------------------------------------------------------------------------------------------------ push
interface Planned {
  key: string
  ref: EntityRef
  local: EntityValue | undefined
  item: WriteItem | WorkspaceOp
  after: EntityValue | null
}

function formulaFields(): Map<string, Set<string>> {
  return new Map(useModuleStore.getState().modules.map((m) => [m.id, new Set(m.fields.filter((f) => f.type === 'formula').map((f) => f.id))]))
}

const ITEM_ORDER: Record<string, number> = { 'module.upsert': 0, record: 1, 'object.upsert': 2, 'object.delete': 3, 'module.delete': 4 }

function planWrites(): { wsOps: Planned[]; items: Map<string, Planned[]> } {
  const local = collectLocal(synced)
  const keys = new Set([...local.keys(), ...[...bases.keys()].filter((k) => synced.has(parseKey(k)?.workspaceId ?? ''))])
  const conflicted = new Set(get().conflicts.map((c) => c.key))
  const rejected = new Map(get().rejected.map((r) => [r.key, r.fp]))
  const formulas = formulaFields()
  const localModules = new Set(useModuleStore.getState().modules.map((m) => m.id))
  const wsOps: Planned[] = []
  const items = new Map<string, Planned[]>()
  const planned: Planned[] = []
  for (const key of keys) {
    if (conflicted.has(key)) continue
    const ref = local.get(key)?.ref ?? parseKey(key)
    if (!ref) continue
    const value = local.get(key)?.value
    const base = bases.get(key)
    const moduleId = (value as CrmRecord | undefined)?.moduleId ?? (base?.value as CrmRecord | undefined)?.moduleId
    // records that vanished with their module are covered by the module's deletion
    if (ref.type === 'record' && !value && moduleId && !localModules.has(moduleId)) continue
    const w = nextWrite(ref, value, base, moduleId ? formulas.get(moduleId) : undefined)
    if (!w) continue
    if (rejected.get(key) === fingerprint(value ?? null)) continue
    planned.push({ key, ref, local: value, ...w })
  }
  const deletingWs = new Set(planned.filter((p) => 'op' in p.item && p.item.op === 'workspaces.delete').map((p) => p.ref.id))
  for (const p of planned) {
    if ('op' in p.item) wsOps.push(p)
    else if (!deletingWs.has(p.ref.workspaceId)) items.set(p.ref.workspaceId, [...(items.get(p.ref.workspaceId) ?? []), p])
  }
  for (const list of items.values()) list.sort((a, b) => ITEM_ORDER[(a.item as WriteItem).type] - ITEM_ORDER[(b.item as WriteItem).type])
  wsOps.sort((a, b) => Number((a.item as WorkspaceOp).op === 'workspaces.delete') - Number((b.item as WorkspaceOp).op === 'workspaces.delete'))
  return { wsOps, items }
}

function confirmed(p: Planned, version: number | undefined) {
  if (p.after === null) bases.delete(p.key)
  else bases.set(p.key, baseOf(version ?? bases.get(p.key)?.version ?? 1, p.after))
  if (get().rejected.some((r) => r.key === p.key)) set({ rejected: get().rejected.filter((r) => r.key !== p.key) })
}

async function refused(p: Planned, err: { code: string; message: string; status: number }) {
  // someone else changed it (409) or it is gone on the server (404): keep both copies and ask
  if (err.status === 409 || err.status === 404) {
    addConflict(p.ref, p.local ?? null, await fetchServer(p.ref))
    return
  }
  const r: SyncRejection = { key: p.key, label: labelOf(p.ref, p.local), code: err.code, message: err.message, fp: fingerprint(p.local ?? null) }
  set({ rejected: [...get().rejected.filter((x) => x.key !== p.key), r] })
}

async function runWorkspaceOp(p: Planned) {
  const op = p.item as WorkspaceOp
  try {
    const res = await crmCall<{ workspace?: CrmWorkspaceRow; version?: number }>(op as unknown as Record<string, unknown>)
    if (op.op === 'workspaces.delete') {
      for (const k of [...bases.keys()]) if (parseKey(k)?.workspaceId === p.ref.id) bases.delete(k)
      synced.delete(p.ref.id)
    } else {
      confirmed(p, res.workspace?.version)
      if (op.op === 'workspaces.create') subscribe(p.ref.id)
    }
  } catch (e) {
    if (e instanceof ApiFailure && !unavailable(e)) await refused(p, { code: e.code, message: e.message, status: e.status })
    else throw e
  }
}

async function flush(): Promise<void> {
  if (get().mode !== 'online') return
  if (flushing) {
    again = true
    return
  }
  flushing = true
  again = false
  try {
    for (let round = 0; round < ROUNDS; round++) {
      const { wsOps, items } = planWrites()
      if (!wsOps.length && !items.size) break
      for (const p of wsOps) await runWorkspaceOp(p)
      for (const [ws, list] of items) {
        if (!synced.has(ws)) continue
        for (let i = 0; i < list.length; i += 100) {
          const chunk = list.slice(i, i + 100)
          const { results } = await crmCall<{ results: { index: number; ok: boolean; value?: { version?: number }; error?: { code: string; message: string; status: number } }[] }>({ op: 'write', workspaceId: ws, items: chunk.map((p) => p.item) })
          for (const r of results) {
            const p = chunk[r.index]
            if (r.ok) confirmed(p, r.value?.version)
            else if (r.error) await refused(p, r.error)
          }
        }
      }
      persist()
    }
    const left = planWrites()
    set({ pending: left.wsOps.length + [...left.items.values()].reduce((n, l) => n + l.length, 0), lastSyncedAt: Date.now() })
    retryDelay = 5_000
  } catch (e) {
    wentAway(e)
  } finally {
    flushing = false
    persist()
    if (again) schedulePush()
  }
}

function schedulePush() {
  if (applying || !started) return
  clearTimeout(pushTimer)
  pushTimer = setTimeout(() => void flush(), PUSH_DELAY)
  set({ pending: Math.max(get().pending, 1) })
}

// ------------------------------------------------------------------------------------------------ realtime and catch-up
async function catchUp(ws: string): Promise<void> {
  if (catchingUp.has(ws) || !synced.has(ws) || get().mode !== 'online') return
  catchingUp.add(ws)
  try {
    for (;;) {
      const { changes } = await crmCall<{ changes: CrmChange[] }>({ op: 'changes', workspaceId: ws, cursor: cursors[ws] ?? 0, limit: 500 })
      if (!changes.length) break
      if (changes.length >= 200) {
        // a big burst (an import elsewhere): one snapshot is cheaper than hundreds of reads
        const { snap, records } = await loadSnapshot(ws)
        reconcileWorkspace(ws, snap, records)
        break
      }
      const latest = new Map<string, { ref: EntityRef; version: number }>()
      for (const c of changes) {
        const ref: EntityRef | null =
          c.entity === 'workspace' ? { type: 'workspace', workspaceId: ws, id: ws }
          : c.entity === 'object' ? ((SYNCED_OBJECT_KINDS as readonly string[]).includes(c.kind ?? '') ? { type: 'object', kind: c.kind as SyncedObjectKind, workspaceId: ws, id: c.entityId } : null)
          : { type: c.entity, workspaceId: ws, id: c.entityId }
        if (ref) latest.set(entityKey(ref), { ref, version: Math.max(c.version ?? 0, latest.get(entityKey(ref))?.version ?? 0) })
      }
      const local = collectLocal(new Set([ws]))
      const puts: Entry[] = []
      const removes: EntityRef[] = []
      for (const [key, { ref, version }] of latest) {
        const base = bases.get(key)
        // our own write, or a change already merged
        if (base && version && base.version >= version) continue
        const server = await fetchServer(ref)
        mergeOne(ref, local.get(key)?.value, server ?? undefined, puts, removes)
      }
      applyToStores(puts, removes)
      cursors[ws] = changes[changes.length - 1].id
      if (changes.length < 500) break
    }
    persist()
  } catch (e) {
    wentAway(e)
  } finally {
    catchingUp.delete(ws)
  }
}

function subscribe(ws: string) {
  if (channels.has(ws) || !isSupabaseConfigured()) return
  try {
    const ch = getSupabase()
      .channel(`crm-feed:${ws}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'crm_change_feed', filter: `workspace_id=eq.${ws}` }, () => void catchUp(ws))
      .subscribe((status) => {
        if (status === 'SUBSCRIBED') set({ realtime: 'live' })
        else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') set({ realtime: 'polling' })
      })
    channels.set(ws, ch)
  } catch {
    set({ realtime: 'polling' })
  }
}

function startPolling() {
  clearInterval(pollTimer)
  // realtime is the fast path; this catches anything it missed (and is the only path when realtime is unavailable)
  pollTimer = setInterval(() => {
    if (get().mode !== 'online') return
    if (get().realtime !== 'live' || Date.now() - (get().lastSyncedAt ?? 0) > 60_000) for (const ws of synced) void catchUp(ws)
  }, 15_000)
}

// ------------------------------------------------------------------------------------------------ lifecycle
function wentAway(e: unknown) {
  const u = unavailable(e)
  if (u?.kind === 'local') {
    set({ mode: 'local', reason: u.message, missing: u.missing })
    return
  }
  set({ mode: 'offline', reason: u?.kind === 'auth' ? 'Your session ended. Sign in again to sync.' : (u?.message ?? (e instanceof Error ? e.message : 'Sync failed.')) })
  if (u?.kind === 'auth') return
  clearTimeout(retryTimer)
  retryTimer = setTimeout(() => void connect(), retryDelay)
  retryDelay = Math.min(retryDelay * 2, 120_000)
}

/** decide which workspaces sync, which wait for the migration, and which were removed on the server */
async function planWorkspaces(rows: CrmWorkspaceRow[]): Promise<{ localOnly: string[]; detached: string[] }> {
  const serverIds = new Set(rows.map((r) => r.id))
  const localOnly: string[] = []
  const detached: string[] = []
  for (const w of useWorkspaceStore.getState().workspaces) {
    if (serverIds.has(w.id)) continue
    if (synced.has(w.id)) {
      synced.delete(w.id)
      detached.push(w.id)
      continue
    }
    if (workspaceHasData(w.id)) {
      localOnly.push(w.id)
      continue
    }
    if (w.kind === 'home') {
      const personal = rows.find((r) => r.isPersonal)
      if (!personal) {
        const res = await crmCall<{ workspaceId: string }>({ op: 'workspaces.ensurePersonal', preferredId: w.id, name: w.name })
        if (res.workspaceId === w.id) synced.add(w.id)
        else localOnly.push(w.id)
      } else {
        // an empty local Home is replaced by the account's existing Home (nothing is lost: it holds no data)
        applying = true
        try {
          useWorkspaceStore.setState((s) => ({ workspaces: s.workspaces.filter((x) => x.id !== w.id), currentId: s.currentId === w.id ? personal.id : s.currentId }))
        } finally {
          applying = false
        }
      }
      continue
    }
    // an empty project created in this browser: create it on the server
    synced.add(w.id)
  }
  for (const r of rows) {
    if (synced.has(r.id)) continue
    if (useWorkspaceStore.getState().workspaces.some((w) => w.id === r.id) && workspaceHasData(r.id)) localOnly.push(r.id)
    else synced.add(r.id)
  }
  return { localOnly, detached }
}

function watchStores() {
  if (unsubs.length) return
  const changed = () => schedulePush()
  unsubs = [
    useWorkspaceStore.subscribe((s, p) => {
      if (s.workspaces === p.workspaces || applying) return
      const before = new Set(p.workspaces.map((w) => w.id))
      const blocked = new Set([...get().localOnly, ...get().detached])
      for (const w of s.workspaces) if (!before.has(w.id) && !blocked.has(w.id) && !synced.has(w.id)) synced.add(w.id)
      changed()
    }),
    useModuleStore.subscribe((s, p) => s.modules !== p.modules && changed()),
    useRecordStore.subscribe((s, p) => s.records !== p.records && changed()),
    ...SYNCED_OBJECT_KINDS.map((k) => (OBJECT_STORES[k] as unknown as { subscribe: (fn: (s: { items: unknown }, p: { items: unknown }) => void) => () => void }).subscribe((s, p) => s.items !== p.items && changed())),
  ]
}

async function connect(): Promise<void> {
  set({ mode: 'connecting', reason: undefined })
  try {
    const { workspaces } = await crmCall<{ workspaces: CrmWorkspaceRow[] }>({ op: 'workspaces.list' })
    const { localOnly, detached } = await planWorkspaces(workspaces)
    set({ localOnly, detached: [...new Set([...get().detached, ...detached])] })
    for (const ws of [...synced]) {
      const { snap, records } = await loadSnapshot(ws).catch((e) => {
        if (e instanceof ApiFailure && e.status === 404) return { snap: null, records: [] }
        throw e
      })
      if (!snap) {
        if (workspaces.some((w) => w.id === ws)) detach(ws)
        continue
      }
      reconcileWorkspace(ws, snap, records)
    }
    persist()
    set({ mode: 'online', reason: undefined, missing: undefined, lastSyncedAt: Date.now() })
    watchStores()
    for (const ws of synced) subscribe(ws)
    startPolling()
    retryDelay = 5_000
    await flush()
  } catch (e) {
    wentAway(e)
  }
}

/** Start syncing for the signed-in user (idempotent). Without a database the app stays in local mode and keeps working. */
export function startSync(): void {
  if (started || typeof window === 'undefined') return
  started = true
  load()
  set({ synced: [...synced] })
  void connect()
}

/** Local mode without trying the server (no accounts configured): browser storage only. */
export function enterLocalMode(reason: string, missing?: string[]): void {
  set({ mode: 'local', reason, missing })
}

export function stopSync(): void {
  started = false
  for (const u of unsubs) u()
  unsubs = []
  for (const ch of channels.values()) void ch.unsubscribe()
  channels.clear()
  clearTimeout(pushTimer)
  clearTimeout(retryTimer)
  clearInterval(pollTimer)
  set({ mode: 'off', realtime: 'off' })
}

/** Push and pull now (the banner's "Sync now"). */
export async function syncNow(): Promise<void> {
  if (get().mode === 'offline' || get().mode === 'connecting') return connect()
  await flush()
  for (const ws of synced) await catchUp(ws)
}

/** After the migration verified a workspace in the database: sync it from now on. */
export async function adoptWorkspace(ws: string): Promise<void> {
  synced.add(ws)
  set({ localOnly: get().localOnly.filter((x) => x !== ws), detached: get().detached.filter((x) => x !== ws) })
  if (get().mode !== 'online') {
    persist()
    return
  }
  try {
    const { snap, records } = await loadSnapshot(ws)
    reconcileWorkspace(ws, snap, records)
    subscribe(ws)
    persist()
    await flush()
  } catch (e) {
    wentAway(e)
  }
}

/** Settle a conflict: keep this browser's copy (written over the server's current version) or take the server's copy. */
export function resolveConflict(key: string, choice: 'mine' | 'theirs'): void {
  const c = get().conflicts.find((x) => x.key === key)
  const ref = parseKey(key)
  if (!c || !ref) return
  if (choice === 'theirs') {
    if (c.server && c.serverVersion !== null) {
      bases.set(key, baseOf(c.serverVersion, c.server))
      applyToStores([{ ref, value: c.server }], [])
    } else {
      bases.delete(key)
      applyToStores([], [ref])
    }
  } else if (c.server && c.serverVersion !== null) bases.set(key, baseOf(c.serverVersion, c.server))
  else bases.delete(key)
  set({ conflicts: get().conflicts.filter((x) => x.key !== key) })
  persist()
  schedulePush()
}

/** test hook: forget all in-memory state */
export function _resetSyncForTests() {
  stopSync()
  bases = new Map()
  synced = new Set()
  cursors = {}
  useSyncStore.setState({ mode: 'off', synced: [], localOnly: [], detached: [], conflicts: [], rejected: [], pending: 0, lastSyncedAt: null, realtime: 'off' })
}
