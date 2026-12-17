import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { PanelLeft } from 'lucide-react'
import { GeniSelection, parseSelections } from '#/genius/selection'
import { worldFromProject } from '#/genius/preview/world'
import { readConfig } from '#/genius/config/storePort'
import { SelectLayer } from '#/components/preview/SelectLayer'
import { isToFrame, type FromFrame } from '#/components/preview/protocol'
import { Sidebar } from '#/components/layout/Sidebar'
import { usePathname, useGo } from '#/components/layout/AppLink'
import { RecordDrawer } from '#/components/records/RecordDrawer'
import { NewRecordModal } from '#/components/records/NewRecordModal'
import { CrmDialogHost } from '#/crm/components/CrmDialogHost'
import { useModuleStore } from '#/stores/moduleStore'
import { useRecordStore } from '#/stores/recordStore'
import { useWorkspaceStore } from '#/stores/workspaceStore'
import { cn } from '#/utils/id'
import { embedPathOk } from './embed'

/**
 * The app as it looks inside Studio's preview panel: the real sidebar (spaces, modules, pages) and the real page next to it, with no
 * icon rail, top bar or Genius launcher. Everything in it is live: records, fields, views and forms are the person's own and an edit
 * is saved like anywhere else (and reaches Studio through the app's cross-window sync).
 */
export function EmbedShell({ children }: { children: ReactNode }) {
  const [navOpen, setNavOpen] = useState(true)
  const path = usePathname()
  if (path === '/genius') {
    return <div className="flex h-screen items-center justify-center bg-app px-6 text-center text-[13px] text-muted">Genius is the chat next to this panel.</div>
  }
  return (
    <div className="flex h-screen min-h-0 bg-app" data-testid="workspace-embed">
      <aside aria-label="Sidebar" aria-hidden={!navOpen} className={cn('h-screen shrink-0 overflow-hidden border-r border-line bg-side transition-[width] duration-200 ease-out motion-reduce:transition-none', navOpen ? 'w-[240px]' : 'w-0 border-r-0')}>
        <div className="h-full w-[240px]" inert={!navOpen}><Sidebar onHide={() => setNavOpen(false)} /></div>
      </aside>
      <div className="relative flex min-w-0 flex-1 flex-col">
        {!navOpen && (
          <button type="button" data-geni-ui aria-label="Show sidebar" title="Show sidebar" onClick={() => setNavOpen(true)} className="absolute left-2 top-2 z-20 flex size-8 items-center justify-center rounded-lg border border-line bg-surface text-muted transition hover:text-fg"><PanelLeft size={15} /></button>
        )}
        <main className={cn('scroll-thin relative z-[1] min-h-0 min-w-0 flex-1 overflow-y-auto p-4 sm:p-5', !navOpen && 'pt-12')}>{children}</main>
      </div>
      <RecordDrawer />
      <NewRecordModal />
      <CrmDialogHost />
      <EmbedBridge path={path} />
    </div>
  )
}

/** the project as a preview "world" (store ids are the AI's ids too), rebuilt shortly after anything changes so a selection always resolves */
function useLiveWorld() {
  const ws = useWorkspaceStore((s) => s.currentId)
  const name = useWorkspaceStore((s) => s.workspaces.find((w) => w.id === s.currentId)?.name ?? 'Workspace')
  const modules = useModuleStore((s) => s.modules)
  const records = useRecordStore((s) => s.records)
  const [tick, setTick] = useState(0)
  useEffect(() => {
    const t = setTimeout(() => setTick((n) => n + 1), 250)
    return () => clearTimeout(t)
  }, [modules, records])
  return useMemo(() => {
    if (!ws) return null
    try {
      return worldFromProject(name, readConfig(ws), records.filter((r) => r.workspaceId === ws))
    } catch {
      return null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ws, name, tick])
}

/** Talks to Studio: navigation in, location out, and Select mode (the same layer the generated preview uses). */
function EmbedBridge({ path }: { path: string }) {
  const go = useGo()
  const world = useLiveWorld()
  const [selectOn, setSelectOn] = useState(false)
  const [held, setHeld] = useState<GeniSelection[]>([])
  const [clearTick, setClearTick] = useState(0)
  const post = useCallback((m: FromFrame) => {
    if (window.parent !== window) window.parent.postMessage(m, window.location.origin)
  }, [])

  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (e.origin !== window.location.origin || e.source !== window.parent || !isToFrame(e.data)) return
      const m = e.data
      if (m.t === 'geni:navigate') { if (embedPathOk(m.to)) go(m.to) }
      else if (m.t === 'geni:select-mode') setSelectOn(m.on)
      else if (m.t === 'geni:selection') setHeld(parseSelections(m.selections))
      else if (m.t === 'geni:clear') setClearTick((n) => n + 1)
    }
    window.addEventListener('message', onMessage)
    post({ t: 'geni:ready' })
    return () => window.removeEventListener('message', onMessage)
  }, [go, post])

  useEffect(() => { post({ t: 'geni:location', path }) }, [path, post])

  return <SelectLayer key={clearTick} world={world} on={selectOn} held={held} post={post} />
}
