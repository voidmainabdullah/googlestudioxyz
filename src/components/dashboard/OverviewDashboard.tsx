import { useEffect, useMemo } from 'react'
import { SlidersHorizontal } from 'lucide-react'
import { useCurrentUser, useWsId } from '#/hooks/useData'
import { useEngineStore } from '#/stores/engineStore'
import { useUiStore } from '#/stores/uiStore'
import { ensureDefaultDashboard } from '#/engine/defaultDashboard'
import { activeDashboard } from '#/engine/dashboards'
import { EngineDashboardGrid } from './EngineDashboardGrid'
import { WorkspaceInsights } from './WorkspaceInsights'

/**
 * The project's dashboard on the Dashboard page: the same engine dashboard (and the same per-user layout) the Dashboard section of
 * Account settings edits, with live data from the first open. A project whose dashboard has no widgets yet (no modules) falls
 * back to the per-module analytics.
 */
export function OverviewDashboard() {
  const ws = useWsId()
  const user = useCurrentUser()
  const docs = useEngineStore((s) => s.docs)
  const openSettings = useUiStore((s) => s.openSettings)
  // a project created before the engine existed (or restored from a backup) gets its dashboard here, the first time it is opened
  useEffect(() => { if (ws) ensureDefaultDashboard(ws) }, [ws])
  const dash = useMemo(() => activeDashboard(docs.find((d) => d.id === ws)?.dashboards ?? [], user?.id), [docs, ws, user?.id])
  const widgets = dash?.widgets.filter((w) => w.enabled !== false) ?? []
  if (!dash || widgets.length === 0) return <WorkspaceInsights />
  return (
    <section className="mb-6" aria-label={dash.name}>
      <div className="mb-3 flex items-center justify-between">
        <div>
          <h2 className="text-sm font-semibold">{dash.name}</h2>
          <p className="text-xs text-muted">Live numbers from this project’s records.</p>
        </div>
        <button type="button" onClick={() => openSettings('dashboard')} className="flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs text-link hover:bg-surface hover:underline"><SlidersHorizontal size={12} />Customize dashboard</button>
      </div>
      <EngineDashboardGrid ws={ws} widgets={widgets} editing={false} onChange={() => undefined} onConfigure={() => undefined} />
    </section>
  )
}
