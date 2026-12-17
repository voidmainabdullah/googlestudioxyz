import { formatDistanceToNow } from 'date-fns'
import { Megaphone } from 'lucide-react'
import { useCurrentUser, useModules, useWorkspace, useWsId } from '#/hooks/useData'
import { useSettingsStore } from '#/stores/settingsStore'
import { Page } from '#/components/layout/Page'
import { useGo } from '#/components/layout/AppLink'
import { Button } from '#/components/ui/Button'
import { Icon } from '#/components/ui/Icon'
import { OverviewDashboard } from '#/components/dashboard/OverviewDashboard'

/** Pinned workspace announcements (written in Workspace settings → Announcements), newest first. */
function Announcements() {
  const ws = useWsId()
  const list = useSettingsStore((s) => s.settings.announcements?.[ws])
  const pinned = (list ?? []).filter((a) => a.pinned).slice(0, 3)
  if (pinned.length === 0) return null
  return (
    <section aria-label="Announcements" className="mb-6 space-y-2">
      {pinned.map((a) => (
        <div key={a.id} className="flex items-start gap-3 rounded-xl border border-line bg-surface p-3.5">
          <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/15 text-link"><Megaphone size={15} /></span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-baseline gap-x-2">
              <h2 className="text-[14px] font-semibold">{a.title}</h2>
              <span className="text-[11px] text-muted-2">{formatDistanceToNow(new Date(a.createdAt), { addSuffix: true })}</span>
            </div>
            {a.body && <p className="mt-0.5 text-[13px] whitespace-pre-wrap text-muted">{a.body}</p>}
          </div>
        </div>
      ))}
    </section>
  )
}

/** Dashboard (/overview): a greeting, pinned announcements, and the project's one dashboard. */
export function OverviewPage() {
  const ws = useWorkspace()
  const user = useCurrentUser()
  const modules = useModules()
  const go = useGo()
  const hour = new Date().getHours()
  const greeting = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening'

  return (
    <Page title="Dashboard">
      <div className="mb-6">
        <p className="section-label">{ws?.name}</p>
        <h1 className="mt-1 text-xl font-medium tracking-tight">{greeting}, {user?.name ?? 'there'}</h1>
        <p className="mt-1 text-[13px] text-muted">Everything here is stored privately in this browser.</p>
      </div>

      <Announcements />

      {modules.length === 0 && (
        <div className="mb-6 flex flex-col items-center rounded-xl border border-line bg-surface px-6 py-14 text-center">
          <span className="flex size-10 items-center justify-center rounded-lg border border-line text-muted"><Icon name="Sparkles" size={18} /></span>
          <h2 className="mt-4 text-[15px] font-medium">Describe your CRM</h2>
          <p className="mt-1 max-w-sm text-[13px] text-muted">Nothing is here yet. Tell Studio what your business tracks and it designs the modules, fields and dashboard for you.</p>
          <div className="mt-5 flex flex-wrap justify-center gap-2">
            <Button variant="primary" icon="Sparkles" onClick={() => go('/genius')}>Open Studio</Button>
            <Button icon="LayoutTemplate" onClick={() => go('/templates')}>Start from a template</Button>
          </div>
        </div>
      )}

      <OverviewDashboard />
    </Page>
  )
}
