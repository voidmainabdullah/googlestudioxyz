import { useMemo } from 'react'
import { usePref } from '#/lib/prefs/userPrefs'
import { defaultLayout, normalizeLayout, type SidebarLayout } from '#/lib/nav/sidebarLayout'
import { useWsId } from '#/hooks/useData'

const KEY = 'sidebar.layout'
const DEFAULT = defaultLayout()

/**
 * The sidebar layout for the signed-in person: a layout saved for this workspace wins, otherwise their account-wide one,
 * otherwise the default. `save` writes to whichever level `scope` says; `reset` clears it.
 */
export function useSidebarLayout() {
  const ws = useWsId()
  const [account, saveAccount, resetAccount] = usePref<SidebarLayout | null>('account', KEY, null)
  const [workspace, saveWorkspace, resetWorkspace] = usePref<SidebarLayout | null>(ws || 'none', KEY, null)
  const scope: 'workspace' | 'account' = ws && workspace ? 'workspace' : 'account'
  const layout = useMemo(() => normalizeLayout(workspace ?? account ?? DEFAULT), [workspace, account])
  return {
    layout,
    scope,
    customised: !!(workspace ?? account),
    save: (l: SidebarLayout, to: 'workspace' | 'account' = scope) => (to === 'workspace' && ws ? saveWorkspace(l) : saveAccount(l)),
    /** move the layout between "this workspace only" and "every workspace" */
    setScope: (to: 'workspace' | 'account') => {
      if (to === scope || !ws) return
      if (to === 'workspace') saveWorkspace(layout)
      else {
        saveAccount(layout)
        resetWorkspace()
      }
    },
    reset: () => {
      if (scope === 'workspace') resetWorkspace()
      else resetAccount()
    },
  }
}
