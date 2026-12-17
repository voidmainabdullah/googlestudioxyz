import { useNavigate } from '@tanstack/react-router'
import { ArrowLeft, User } from 'lucide-react'
import { usePageTitle } from '#/hooks/useData'
import { useUiStore } from '#/stores/uiStore'
import { WORKSPACE_SECTIONS, resolveWorkspaceSection } from '#/services/navService'
import { Icon } from '#/components/ui/Icon'
import { Select } from '#/components/ui/controls'
import { cn } from '#/utils/id'
import { BillingPage } from './BillingPage'
import { CustomisationPage } from './CustomisationPage'
import { FilesPage } from './FilesPage'
import { HistoryPage } from './HistoryPage'
import { ImportExportPage } from './ImportExportPage'
import { TemplatesPage } from './TemplatesPage'
import { UsagePage } from './UsagePage'
import { AnnouncementsPane, GeneralPane, InstructionsPane, PeoplePane, PrivacyPane, TeamsPane } from './workspace/WorkspacePanes'
import { IntegrationsSettingsPane } from '#/components/integrations/IntegrationsSettingsPane'

function Pane({ id, tab }: { id: string; tab?: string }) {
  switch (id) {
    case 'general': return <GeneralPane />
    case 'billing': return <BillingPage />
    case 'usage': return <UsagePage />
    case 'people': return <PeoplePane initialTab={tab} />
    case 'teams': return <TeamsPane />
    case 'instructions': return <InstructionsPane />
    case 'files': return <FilesPage />
    case 'templates': return <TemplatesPage />
    case 'announcements': return <AnnouncementsPane />
    case 'privacy': return <PrivacyPane />
    case 'audit': return <HistoryPage />
    case 'data': return <ImportExportPage />
    case 'integrations': return <IntegrationsSettingsPane />
    default: return <CustomisationPage />
  }
}

/**
 * Workspace settings: a full page (not a popup) with its own left menu. The section is the `?section=` of the address, so every
 * section can be linked to. The pages of the old Tools and Settings areas that belong to the workspace live here.
 */
export function WorkspaceSettingsPage({ section }: { section?: string }) {
  const navigate = useNavigate()
  const openSettings = useUiStore((s) => s.openSettings)
  const { id, tab } = resolveWorkspaceSection(section)
  const current = WORKSPACE_SECTIONS.find((s) => s.id === id)
  usePageTitle(`${current?.label ?? 'Workspace settings'} · Workspace settings · Zedue`)
  const pick = (next: string) => void navigate({ to: '/workspace-settings', search: { section: next }, replace: true })

  return (
    <div className="flex h-full min-h-0 flex-col bg-app md:flex-row">
      <aside className="no-print flex shrink-0 flex-col border-b border-line bg-side md:w-[272px] md:border-r md:border-b-0">
        <div className="flex items-center gap-2 px-3 pt-3 md:px-4 md:pt-4">
          <button type="button" onClick={() => void navigate({ to: '/overview' })} className="ui-motion flex h-9 items-center gap-2 rounded-lg px-2 text-[13px] text-muted transition-colors hover:bg-surface hover:text-fg focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary">
            <ArrowLeft size={15} /> Back to app
          </button>
        </div>
        <h1 className="px-5 pt-3 pb-2 text-[17px] font-semibold tracking-tight md:pt-4">Workspace settings</h1>

        <div className="px-3 pb-3 md:hidden">
          <Select aria-label="Settings section" value={id} onChange={(e) => pick(e.target.value)}>
            {WORKSPACE_SECTIONS.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
          </Select>
        </div>
        <nav aria-label="Workspace settings sections" className="scroll-thin hidden min-h-0 flex-1 overflow-y-auto px-3 pb-3 md:block">
          <ul className="space-y-0.5">
            {WORKSPACE_SECTIONS.map((s) => {
              const on = s.id === id
              return (
                <li key={s.id}>
                  <button type="button" aria-current={on ? 'page' : undefined} onClick={() => pick(s.id)} className={cn('ui-motion flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-[13.5px] transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary', on ? 'bg-subtle font-medium text-fg' : 'text-muted hover:bg-surface hover:text-fg')}>
                    <Icon name={s.icon} size={16} className="shrink-0" />
                    <span className="min-w-0 flex-1 truncate">{s.label}</span>
                  </button>
                </li>
              )
            })}
          </ul>
        </nav>
        <div className="hidden p-3 md:block">
          <button type="button" onClick={() => openSettings('account')} className="ui-motion flex h-10 w-full items-center justify-center gap-2 rounded-xl border border-line bg-surface text-[13px] font-medium transition-colors hover:border-line-strong hover:bg-subtle focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary">
            <User size={15} className="text-muted" /> Account settings
          </button>
        </div>
      </aside>

      <main className="scroll-thin min-h-0 min-w-0 flex-1 overflow-y-auto px-4 py-6 sm:px-8 md:px-10 md:py-8">
        <div role="region" aria-label={current?.label} className="mx-auto w-full max-w-5xl">
          <Pane id={id} tab={tab} />
        </div>
      </main>
    </div>
  )
}
