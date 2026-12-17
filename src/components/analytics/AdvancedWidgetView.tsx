import { memo, useEffect, useMemo, useState } from 'react'
import { useActivities, useAllModules, useCurrentUser, usePerms, useRecords, useWorkflows, useWsId } from '#/hooks/useData'
import { useRunStore } from '#/stores/collections'
import type { DashboardWidgetShape } from '#/engine/schema'
import { computeAdvanced, advancedWidget, type Tone } from '#/analytics/registry'
import type { AnalyticsInput } from '#/analytics/metrics'
import { Skeleton } from '#/components/ui/misc'
import { AdvancedBody } from './AdvancedCharts'

/** the card look of an advanced widget on the dashboard grid */
export const advancedTone = (w: DashboardWidgetShape): Tone => advancedWidget(w.advanced?.key)?.tone ?? 'graph'

/**
 * One workspace snapshot for every Advanced Analytics widget: modules the viewer may see, their live records, the activity log,
 * workflows and automation runs. Rebuilt when any of them change, and once a minute so rolling windows stay current.
 */
export function useAnalyticsInput(): AnalyticsInput {
  const ws = useWsId()
  const all = useAllModules()
  const perms = usePerms()
  const records = useRecords()
  const activities = useActivities()
  const workflows = useWorkflows()
  const allRuns = useRunStore((s) => s.runs)
  const user = useCurrentUser()
  const [minute, setMinute] = useState(() => Math.floor(Date.now() / 60000))
  useEffect(() => {
    const t = setInterval(() => setMinute(Math.floor(Date.now() / 60000)), 60000)
    return () => clearInterval(t)
  }, [])
  return useMemo(() => {
    const modules = all.filter((m) => !m.archived && perms.canModule(m, 'view'))
    const visible = new Set(modules.map((m) => m.id))
    return {
      modules,
      records: records.filter((r) => visible.has(r.moduleId)),
      activities: activities.filter((a) => !a.moduleId || visible.has(a.moduleId)),
      workflows,
      runs: allRuns.filter((r) => r.workspaceId === ws),
      now: new Date(minute * 60000 + 1),
      userId: user?.id,
    }
  }, [all, perms, records, activities, workflows, allRuns, ws, minute, user?.id])
}

/** an Advanced Analytics widget on a dashboard: always computed from the workspace's real data */
export const AdvancedWidgetView = memo(function AdvancedWidgetView({ widget }: { widget: DashboardWidgetShape }) {
  const input = useAnalyticsInput()
  const [ready, setReady] = useState(false)
  useEffect(() => setReady(true), [])
  const data = useMemo(() => (ready ? computeAdvanced(input, widget.advanced) : null), [ready, input, widget.advanced])
  if (!data) return <div className="space-y-2" aria-busy="true" aria-label="Loading"><Skeleton className="h-8 w-1/2 bg-white/15" /><Skeleton className="h-16 w-full bg-white/10" /></div>
  return <AdvancedBody data={data} />
})
