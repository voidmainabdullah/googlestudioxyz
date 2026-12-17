import { useMemo, useSyncExternalStore } from 'react'
import { usePref } from '#/lib/prefs/userPrefs'
import { actionsFor, defaultPrefs, prefsKey, registryVersion, resolveActions, subscribeRegistry, type ActionPrefs, type ContextKind, type ResolvedAction } from '#/lib/actions'

/** The person's menu setup for a context kind, resolved against the live registry. */
export function useActionPrefs(kind: ContextKind): { list: ResolvedAction[]; prefs: ActionPrefs; save: (p: ActionPrefs) => void; reset: () => void; customised: boolean } {
  const v = useSyncExternalStore(subscribeRegistry, registryVersion, registryVersion)
  const fallback = useMemo(() => defaultPrefs(kind), [kind])
  const [prefs, save, reset] = usePref<ActionPrefs>('account', prefsKey(kind), fallback)
  const list = useMemo(() => resolveActions(kind, prefs, actionsFor(kind)), [kind, prefs, v]) // eslint-disable-line react-hooks/exhaustive-deps
  return { list, prefs, save, reset, customised: prefs !== fallback }
}
