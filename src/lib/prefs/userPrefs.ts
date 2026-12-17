import { useCallback, useEffect } from 'react'
import { create } from 'zustand'
import { getSupabase, isSupabaseConfigured, missingSupabaseVars, useAuthStore } from '#/genius/auth/authStore'
import { readJson, writeJson } from '#/services/storage/storageService'

/**
 * Per-user UI preferences (sidebar layout, saved views, actions-menu setup, favicon overrides ...).
 *
 * Every value is written to this browser first (namespaced per signed-in user by storageService), so the UI never waits
 * on the network. When the user is signed in it is also mirrored to `public.user_ui_preferences` (migration 0100) and the
 * newest copy wins on the next load, so the layout follows the person to another device. Nothing here is a secret.
 */
export type PrefScope = string
export type PrefSync = 'idle' | 'local' | 'syncing' | 'synced' | 'setup_required' | 'error'

interface Entry {
  value: unknown
  updatedAt: string
  /** deleted (reset to default): kept as a tombstone until the server agrees */
  deleted?: boolean
}

interface PrefsState {
  entries: Record<string, Entry>
  status: PrefSync
  /** what is missing when status is setup_required (variable or migration names) */
  missing: string[]
  message?: string
}

const LOCAL_KEY = 'ui-prefs'
const TABLE = 'user_ui_preferences'
export const PREFS_MIGRATION = 'supabase/migrations/0100_user_ui_preferences.sql'

export const usePrefsStore = create<PrefsState>(() => ({ entries: {}, status: 'idle', missing: [] }))

export const prefId = (scope: PrefScope, key: string) => `${scope}::${key}`
const splitId = (id: string) => {
  const at = id.indexOf('::')
  return { scope: id.slice(0, at), key: id.slice(at + 2) }
}

let loadedLocal = false
let localCache: Record<string, Entry> | null = null
/** What this browser holds, read once without touching the store (safe to call while rendering). */
function localSnapshot(): Record<string, Entry> {
  if (localCache === null) {
    const saved = typeof window === 'undefined' ? {} : readJson<Record<string, Entry>>(LOCAL_KEY, {})
    localCache = saved && typeof saved === 'object' ? saved : {}
  }
  return localCache
}
function ensureLocal() {
  if (loadedLocal || typeof window === 'undefined') return
  loadedLocal = true
  const saved = localSnapshot()
  usePrefsStore.setState((s) => ({ entries: { ...saved, ...s.entries } }))
}

function persistLocal() {
  writeJson(LOCAL_KEY, usePrefsStore.getState().entries)
}

/** The current value, or `fallback` when the user never changed it. */
export function getPref<T>(scope: PrefScope, key: string, fallback: T): T {
  ensureLocal()
  const e = usePrefsStore.getState().entries[prefId(scope, key)]
  return e && !e.deleted && e.value !== undefined ? (e.value as T) : fallback
}

export function setPref<T>(scope: PrefScope, key: string, value: T) {
  ensureLocal()
  const id = prefId(scope, key)
  usePrefsStore.setState((s) => ({ entries: { ...s.entries, [id]: { value, updatedAt: new Date().toISOString() } } }))
  persistLocal()
  schedulePush(id)
}

/** Back to the default: the stored value is dropped here and on the server. */
export function resetPref(scope: PrefScope, key: string) {
  ensureLocal()
  const id = prefId(scope, key)
  usePrefsStore.setState((s) => ({ entries: { ...s.entries, [id]: { value: null, updatedAt: new Date().toISOString(), deleted: true } } }))
  persistLocal()
  schedulePush(id)
}

/** React binding: `[value, set, reset]`. The first use also starts the one-time sync with the account. */
export function usePref<T>(scope: PrefScope, key: string, fallback: T): [T, (v: T) => void, () => void] {
  useEffect(() => {
    ensureLocal()
    void ensureSynced()
  }, [])
  const id = prefId(scope, key)
  const entry = usePrefsStore((s) => s.entries[id] ?? (loadedLocal ? undefined : localSnapshot()[id]))
  const value = entry && !entry.deleted && entry.value !== undefined ? (entry.value as T) : fallback
  const set = useCallback((v: T) => setPref(scope, key, v), [scope, key])
  const reset = useCallback(() => resetPref(scope, key), [scope, key])
  return [value, set, reset]
}

export function usePrefSync(): Pick<PrefsState, 'status' | 'missing' | 'message'> {
  const status = usePrefsStore((s) => s.status)
  const missing = usePrefsStore((s) => s.missing)
  const message = usePrefsStore((s) => s.message)
  return { status, missing, message }
}

// ---------------------------------------------------------------- account sync

/** A table that is not there yet means the migration was not run: that is a setup step, not an error. */
export function isMissingTable(err: { code?: string; message?: string } | null | undefined): boolean {
  if (!err) return false
  return err.code === '42P01' || err.code === 'PGRST205' || err.code === 'PGRST202' || /does not exist|could not find the table|schema cache/i.test(err.message ?? '')
}

function setupRequired(missing: string[], message: string) {
  usePrefsStore.setState({ status: 'setup_required', missing, message })
}

function canSync(): boolean {
  if (typeof window === 'undefined') return false
  if (!isSupabaseConfigured()) {
    setupRequired(missingSupabaseVars(), 'Preferences are kept in this browser until Supabase is configured.')
    return false
  }
  const auth = useAuthStore.getState()
  if (auth.status !== 'signedIn' || !auth.userId) {
    if (usePrefsStore.getState().status !== 'setup_required') usePrefsStore.setState({ status: 'local', missing: [], message: 'Sign in to keep your layout on every device.' })
    return false
  }
  return usePrefsStore.getState().status !== 'setup_required'
}

let syncing: Promise<void> | null = null
let syncedFor: string | undefined

/** Pull the account's preferences once per signed-in user, keep whichever copy is newer, push what only exists here. */
export function ensureSynced(): Promise<void> {
  const uid = useAuthStore.getState().userId
  if (syncing || (uid && syncedFor === uid)) return syncing ?? Promise.resolve()
  if (!canSync()) return Promise.resolve()
  syncedFor = uid
  syncing = (async () => {
    usePrefsStore.setState({ status: 'syncing' })
    try {
      const { data, error } = await getSupabase().from(TABLE).select('scope, pref_key, value, updated_at')
      if (error) {
        if (isMissingTable(error)) return setupRequired([PREFS_MIGRATION], 'Run the preferences migration to keep layouts on your account.')
        throw error
      }
      const local = usePrefsStore.getState().entries
      const merged: Record<string, Entry> = { ...local }
      const remoteIds = new Set<string>()
      for (const row of (data ?? []) as { scope: string; pref_key: string; value: unknown; updated_at: string }[]) {
        const id = prefId(row.scope, row.pref_key)
        remoteIds.add(id)
        const mine = local[id]
        if (!mine || mine.updatedAt < row.updated_at) merged[id] = { value: row.value, updatedAt: row.updated_at }
        else if (mine.updatedAt > row.updated_at) schedulePush(id)
      }
      for (const id of Object.keys(local)) if (!remoteIds.has(id) && !local[id]!.deleted) schedulePush(id)
      usePrefsStore.setState({ entries: merged, status: 'synced', missing: [], message: undefined })
      persistLocal()
    } catch (e) {
      usePrefsStore.setState({ status: 'error', message: e instanceof Error ? e.message : 'Could not reach your account.' })
      syncedFor = undefined
    } finally {
      syncing = null
    }
  })()
  return syncing
}

const timers = new Map<string, ReturnType<typeof setTimeout>>()
function schedulePush(id: string) {
  if (typeof window === 'undefined') return
  const prev = timers.get(id)
  if (prev) clearTimeout(prev)
  timers.set(id, setTimeout(() => { timers.delete(id); void push(id) }, 600))
}

async function push(id: string) {
  if (!canSync()) return
  const uid = useAuthStore.getState().userId!
  const entry = usePrefsStore.getState().entries[id]
  if (!entry) return
  const { scope, key } = splitId(id)
  const sb = getSupabase()
  const res = entry.deleted
    ? await sb.from(TABLE).delete().eq('user_id', uid).eq('scope', scope).eq('pref_key', key)
    : await sb.from(TABLE).upsert({ user_id: uid, scope, pref_key: key, value: entry.value, updated_at: entry.updatedAt }, { onConflict: 'user_id,scope,pref_key' })
  if (res.error) {
    if (isMissingTable(res.error)) return setupRequired([PREFS_MIGRATION], 'Run the preferences migration to keep layouts on your account.')
    usePrefsStore.setState({ status: 'error', message: res.error.message })
    return
  }
  if (entry.deleted) {
    usePrefsStore.setState((s) => {
      const { [id]: _gone, ...rest } = s.entries
      return { entries: rest }
    })
    persistLocal()
  }
  if (usePrefsStore.getState().status !== 'syncing') usePrefsStore.setState({ status: 'synced', message: undefined })
}

if (typeof window !== 'undefined') {
  useAuthStore.subscribe((s, prev) => {
    if (s.status === 'signedIn' && prev.status !== 'signedIn' && loadedLocal) void ensureSynced()
  })
}

/** Tests only: forget everything loaded in memory. */
export function resetPrefsForTests() {
  loadedLocal = false
  localCache = null
  syncedFor = undefined
  syncing = null
  usePrefsStore.setState({ entries: {}, status: 'idle', missing: [], message: undefined })
}
