import { useMemo } from 'react'
import { getPref, usePref } from '#/lib/prefs/userPrefs'
import { currentState, emptyPrefs, normalizePrefs, viewPrefsKey, type SavedView, type ViewPrefsValue, type ViewState } from '#/lib/views'
import { uid } from '#/utils/id'

/**
 * Saved views for one data set, per person (Supabase when set up, this browser otherwise). Changes land in a draft until
 * "Save" writes them to the active view (or "Save as" makes a new one); "Discard" drops the draft.
 */
export function useSavedViews(id: string, fallback: ViewState) {
  const [raw, write, clear] = usePref<ViewPrefsValue>('account', viewPrefsKey(id), emptyPrefs())
  const prefs = useMemo(() => normalizePrefs(raw), [raw])
  const state = currentState(prefs, fallback)
  const active = prefs.views.find((v) => v.id === prefs.activeId) ?? null
  const now = () => new Date().toISOString()
  return {
    state,
    views: prefs.views,
    active,
    dirty: prefs.draft !== null,
    /** change what's on screen (kept as a draft) */
    patch: (p: Partial<ViewState>) => write({ ...prefs, draft: { ...state, ...p } }),
    select: (viewId: string | null) => write({ ...prefs, activeId: viewId, draft: null }),
    save: () => {
      if (!active) return
      write({ ...prefs, draft: null, views: prefs.views.map((v) => (v.id === active.id ? { ...v, state, updatedAt: now() } : v)) })
    },
    saveAs: (name: string) => {
      const v: SavedView = { id: uid('view'), name: name.trim().slice(0, 60) || 'Untitled view', state, updatedAt: now() }
      write({ views: [...prefs.views, v], activeId: v.id, draft: null })
      return v
    },
    rename: (viewId: string, name: string) => write({ ...prefs, views: prefs.views.map((v) => (v.id === viewId ? { ...v, name: name.trim().slice(0, 60) || v.name, updatedAt: now() } : v)) }),
    remove: (viewId: string) => write({ ...prefs, views: prefs.views.filter((v) => v.id !== viewId), activeId: prefs.activeId === viewId ? null : prefs.activeId, draft: prefs.activeId === viewId ? null : prefs.draft }),
    discard: () => write({ ...prefs, draft: null }),
    /** put back a deleted view (Undo); reads the stored value fresh, since it runs after other changes */
    restore: (v: SavedView) => {
      const cur = normalizePrefs(getPref('account', viewPrefsKey(id), emptyPrefs()))
      if (cur.views.some((x) => x.id === v.id)) return
      write({ views: [...cur.views, v], activeId: v.id, draft: null })
    },
    /** forget every saved view and go back to the default */
    reset: () => clear(),
  }
}
