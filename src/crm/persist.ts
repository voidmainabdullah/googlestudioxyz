import { useEffect, useMemo } from 'react'
import { create, type StoreApi, type UseBoundStore } from 'zustand'
import { getStorageNamespace, storageKey } from '#/services/storage/storageService'
import { useWorkspaceStore } from '#/stores/workspaceStore'
import { nowIso } from '#/utils/id'

/**
 * A workspace-scoped collection persisted to localStorage under `crm:x:<name>`. Keys go through `storageKey`, so every signed-in
 * account gets its own copy exactly like the core stores. Loading is lazy and keyed by the active storage namespace: the first
 * read after a sign-in (or an account switch) reloads that account's data instead of showing the previous one.
 */
export interface Coll<T extends { id: string; workspaceId: string }> {
  items: T[]
  loaded: boolean
  ensure: () => void
  add: (item: T) => T
  update: (id: string, patch: Partial<T>) => T | undefined
  remove: (id: string) => void
  removeWhere: (pred: (i: T) => boolean) => void
  replaceAll: (items: T[]) => void
}

const registry: { key: string; reload: () => void }[] = []
let listening = false

function listenStorage() {
  if (listening || typeof window === 'undefined') return
  listening = true
  window.addEventListener('storage', (e) => {
    const hit = registry.find((r) => storageKey(r.key) === e.key)
    hit?.reload()
  })
}

export function readJsonKey<T>(key: string, fallback: T): T {
  if (typeof window === 'undefined') return fallback
  try {
    const raw = window.localStorage.getItem(storageKey(key))
    return raw ? (JSON.parse(raw) as T) : fallback
  } catch {
    return fallback
  }
}

export function writeJsonKey(key: string, value: unknown): boolean {
  if (typeof window === 'undefined') return false
  try {
    window.localStorage.setItem(storageKey(key), JSON.stringify(value))
    return true
  } catch {
    return false
  }
}

export function makeCollection<T extends { id: string; workspaceId: string; updatedAt?: string }>(name: string): UseBoundStore<StoreApi<Coll<T>>> {
  const key = `crm:x:${name}`
  let loadedNs: string | null | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  const store = create<Coll<T>>((set, get) => {
    const save = () => {
      clearTimeout(timer)
      timer = setTimeout(() => writeJsonKey(key, get().items), 150)
    }
    const ensure = () => {
      if (typeof window === 'undefined') return
      const ns = getStorageNamespace()
      if (get().loaded && loadedNs === ns) return
      loadedNs = ns
      const items = readJsonKey<T[]>(key, [])
      set({ items: Array.isArray(items) ? items : [], loaded: true })
    }
    return {
      items: [],
      loaded: false,
      ensure,
      add: (item) => {
        ensure()
        set((s) => ({ items: [...s.items, item] }))
        save()
        return item
      },
      update: (id, patch) => {
        ensure()
        let out: T | undefined
        set((s) => ({
          items: s.items.map((x) => {
            if (x.id !== id) return x
            out = { ...x, ...patch, ...('updatedAt' in x ? { updatedAt: nowIso() } : {}) }
            return out
          }),
        }))
        save()
        return out
      },
      remove: (id) => {
        ensure()
        set((s) => ({ items: s.items.filter((x) => x.id !== id) }))
        save()
      },
      removeWhere: (pred) => {
        ensure()
        set((s) => ({ items: s.items.filter((x) => !pred(x)) }))
        save()
      },
      replaceAll: (items) => {
        set({ items, loaded: true })
        save()
      },
    }
  })
  registry.push({
    key,
    reload: () => {
      loadedNs = undefined
      store.setState({ loaded: false })
      store.getState().ensure()
    },
  })
  listenStorage()
  return store
}

export const currentWs = () => useWorkspaceStore.getState().currentId ?? ''

/** Items of the open workspace; loads the collection on first use. */
export function useWsCollection<T extends { id: string; workspaceId: string }>(store: UseBoundStore<StoreApi<Coll<T>>>): T[] {
  const items = store((s) => s.items)
  const ws = useWorkspaceStore((s) => s.currentId) ?? ''
  useEffect(() => store.getState().ensure(), [store, ws])
  return useMemo(() => items.filter((i) => i.workspaceId === ws), [items, ws])
}

/** All items of the open workspace, read imperatively (actions, registries). */
export function wsItems<T extends { id: string; workspaceId: string }>(store: UseBoundStore<StoreApi<Coll<T>>>): T[] {
  store.getState().ensure()
  const ws = currentWs()
  return store.getState().items.filter((i) => i.workspaceId === ws)
}
