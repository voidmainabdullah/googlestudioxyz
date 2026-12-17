import { create } from 'zustand'
import type { CrmRecord, ID, Module } from '#/types'
import { readJson, writeJson } from '#/services/storage/storageService'
import { useModuleStore } from '#/stores/moduleStore'
import { useRecordStore } from '#/stores/recordStore'
import {
  capEntries, editEntry, emptyUserMemory, forgetEntry, indexWorkspace, learnFacts, memoryDigest, rememberAll, retrieveMemory,
  type LearnInput, type MemoryDigest, type MemoryInput, type UserMemory,
} from '../ai/user-memory'

/** `crm:*` keys are stored per signed-in user by storageService, so each account has its own AI memory */
export const AI_MEMORY_KEY = 'crm:aiMemory'

interface AiMemoryState {
  byWs: Record<ID, UserMemory>
  setAll: (byWs: Record<ID, UserMemory>) => void
  of: (ws: ID) => UserMemory
  remember: (ws: ID, inputs: MemoryInput[]) => void
  edit: (ws: ID, id: string, text: string) => void
  forget: (ws: ID, id: string) => void
  clear: (ws: ID) => void
  refreshIndex: (ws: ID, modules: Module[], records: CrmRecord[]) => void
}

export function normalizeAiMemory(raw: unknown): Record<ID, UserMemory> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const out: Record<ID, UserMemory> = {}
  for (const [ws, v] of Object.entries(raw as Record<string, Partial<UserMemory>>)) {
    if (!v || typeof v !== 'object') continue
    const entries = Array.isArray(v.entries) ? v.entries.filter((e) => e && typeof e.id === 'string' && typeof e.text === 'string') : []
    const modules = Array.isArray(v.index?.modules) ? v.index.modules : []
    out[ws] = { entries: capEntries(entries), index: { modules, at: typeof v.index?.at === 'string' ? v.index.at : '' } }
  }
  return out
}

export const useAiMemoryStore = create<AiMemoryState>((set, get) => {
  const patch = (ws: ID, fn: (m: UserMemory) => UserMemory) =>
    set((s) => {
      const cur = s.byWs[ws] ?? emptyUserMemory()
      const next = fn(cur)
      return next === cur ? s : { byWs: { ...s.byWs, [ws]: next } }
    })
  return {
    byWs: {},
    setAll: (byWs) => set({ byWs }),
    of: (ws) => get().byWs[ws] ?? emptyUserMemory(),
    remember: (ws, inputs) => patch(ws, (m) => rememberAll(m, inputs)),
    edit: (ws, id, text) => patch(ws, (m) => editEntry(m, id, text)),
    forget: (ws, id) => patch(ws, (m) => forgetEntry(m, id)),
    clear: (ws) => patch(ws, (m) => ({ ...m, entries: [] })),
    refreshIndex: (ws, modules, records) =>
      patch(ws, (m) => {
        const index = indexWorkspace(m.index, modules, records)
        return index === m.index ? m : { ...m, index }
      }),
  }
})

export const aiMemoryStorage = {
  load: (): Record<ID, UserMemory> => normalizeAiMemory(readJson<unknown>(AI_MEMORY_KEY, null)),
  save: (byWs: Record<ID, UserMemory>) => writeJson(AI_MEMORY_KEY, byWs),
}

/** Bring one workspace's index up to date with the live stores (only changed modules are re-read). */
export function refreshWorkspaceIndex(ws: ID) {
  const modules = useModuleStore.getState().modules.filter((m) => m.workspaceId === ws)
  const records = useRecordStore.getState().records.filter((r) => r.workspaceId === ws)
  useAiMemoryStore.getState().refreshIndex(ws, modules, records)
}

let stopIndexer: (() => void) | null = null

/** Keep every workspace's index fresh: a quiet refresh a moment after modules or records change. */
export function startAiMemoryIndexer(delay = 1500): () => void {
  if (stopIndexer) return stopIndexer
  let timer: ReturnType<typeof setTimeout> | null = null
  const dirty = new Set<ID>()
  const flush = () => {
    timer = null
    for (const ws of dirty) refreshWorkspaceIndex(ws)
    dirty.clear()
  }
  const mark = (ids: Iterable<ID>) => {
    for (const id of ids) dirty.add(id)
    if (!timer) timer = setTimeout(flush, delay)
  }
  mark(new Set(useModuleStore.getState().modules.map((m) => m.workspaceId)))
  const a = useModuleStore.subscribe((s, p) => {
    if (s.modules === p.modules) return
    const before = new Set(p.modules)
    const ws = new Set(s.modules.filter((m) => !before.has(m)).map((m) => m.workspaceId))
    if (s.modules.length < p.modules.length) for (const m of p.modules) ws.add(m.workspaceId)
    mark(ws)
  })
  const b = useRecordStore.subscribe((s, p) => {
    if (s.records === p.records) return
    const before = new Set(p.records)
    const ws = new Set<ID>()
    for (const r of s.records) if (!before.has(r)) ws.add(r.workspaceId)
    if (s.records.length < p.records.length) for (const r of p.records) ws.add(r.workspaceId)
    mark(ws)
  })
  stopIndexer = () => { a(); b(); if (timer) clearTimeout(timer); timer = null; stopIndexer = null }
  return stopIndexer
}

/**
 * The memory slice for one AI request: only the facts and modules that match it, capped. The index is brought up to date
 * first, and the retrieved entries count as used (so they are the last to be dropped for room).
 */
export function memoryForRequest(ws: ID, request: string, maxChars?: number): MemoryDigest | undefined {
  refreshWorkspaceIndex(ws)
  const mem = useAiMemoryStore.getState().of(ws)
  const r = retrieveMemory(mem, request)
  if (r.entries.length) {
    const used = new Set(r.entries.map((e) => e.id))
    useAiMemoryStore.setState((s) => ({ byWs: { ...s.byWs, [ws]: { ...mem, entries: mem.entries.map((e) => (used.has(e.id) ? { ...e, hits: e.hits + 1 } : e)) } } }))
  }
  return memoryDigest(r, maxChars)
}

/** After an AI action that worked: keep what it taught (names, preferences, contacts), never values or secrets. */
export function learnFromAction(ws: ID, input: Omit<LearnInput, 'allModules'>) {
  const allModules = useModuleStore.getState().modules.filter((m) => m.workspaceId === ws && !m.archived && !m.system)
  const facts = learnFacts({ ...input, allModules })
  if (facts.length) useAiMemoryStore.getState().remember(ws, facts)
}
