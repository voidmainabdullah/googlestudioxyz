import { useRef } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate } from '@tanstack/react-router'
import { Building2, X } from 'lucide-react'
import { useAuthStore } from '#/genius/auth/authStore'
import { useCurrentUser } from '#/hooks/useData'
import { useUiStore } from '#/stores/uiStore'
import { ACCOUNT_SECTIONS, resolveAccountSection } from '#/services/navService'
import { useDialogFocus, useEsc } from '#/components/ui/Modal'
import { Avatar } from '#/components/ui/misc'
import { Icon } from '#/components/ui/Icon'
import { usePathname } from '#/components/layout/AppLink'
import { DashboardsPage } from '#/pages/DashboardsPage'
import { ReportsPage } from '#/pages/ReportsPage'
import { AnalyticsPage } from '#/pages/AnalyticsPage'
import { ImportExportPage } from '#/pages/ImportExportPage'
import { cn } from '#/utils/id'
import { AccountPane, DevicesPane, PersonalInstructionsPane, PreferencesPane, SecurityPane } from './AccountPanes'

/** Sections whose content is a whole page (wide); the rest are narrow stacks of cards. */
const WIDE = new Set(['dashboard', 'reports', 'analytics', 'import-export'])

function Pane({ id }: { id: string }) {
  switch (id) {
    case 'preferences': return <PreferencesPane />
    case 'instructions': return <PersonalInstructionsPane />
    case 'security': return <SecurityPane />
    case 'devices': return <DevicesPane />
    case 'dashboard': return <DashboardsPage />
    case 'reports': return <ReportsPage />
    case 'analytics': return <AnalyticsPage />
    case 'import-export': return <ImportExportPage />
    default: return <AccountPane />
  }
}

/**
 * Account settings as a popup: a left menu (you first, then the settings sections) and the section on the right in rounded cards,
 * with "Workspace settings" pinned at the bottom of the menu. Opened by the avatar, the command palette or the /settings?section= link.
 */
export function AccountSettingsModal() {
  const raw = useUiStore((s) => s.settingsSection)
  const setSection = useUiStore((s) => s.setSettingsSection)
  const close = useUiStore((s) => s.closeSettings)
  const path = usePathname()
  const navigate = useNavigate()
  const email = useAuthStore((s) => s.email)
  const user = useCurrentUser()
  const box = useRef<HTMLDivElement | null>(null)
  const open = raw !== null && typeof document !== 'undefined'
  const onSettingsRoute = path === '/settings'
  const dismiss = () => {
    close()
    // /settings is only a way to open this popup: closing it leaves that address too
    if (onSettingsRoute) void navigate({ to: '/overview', replace: true })
  }
  useEsc(open, dismiss)
  useDialogFocus(open, box)
  if (raw === null || typeof document === 'undefined') return null
  const section = resolveAccountSection(raw)
  const wide = WIDE.has(section)
  const pick = (id: string) => {
    setSection(id)
    if (onSettingsRoute) void navigate({ to: '/settings', search: { section: id }, replace: true })
  }
  const label = ACCOUNT_SECTIONS.find((s) => s.id === section)?.label ?? 'Account'
  const who = email ?? user?.name ?? 'Account'

  return createPortal(
    <div className="fixed inset-0 z-[65] flex items-center justify-center p-0 sm:p-5" role="dialog" aria-modal="true" aria-label="Account settings">
      <div className="ui-fade absolute inset-0 bg-black/60" onClick={dismiss} />
      <div ref={box} tabIndex={-1} className="ui-dialog relative flex h-full w-full max-w-[1180px] flex-col overflow-hidden border border-line bg-app shadow-pop outline-none sm:h-[min(860px,calc(100vh-2.5rem))] sm:rounded-[22px] md:flex-row">
        <nav aria-label="Account settings sections" className="flex shrink-0 flex-col border-b border-line bg-side md:w-[252px] md:border-r md:border-b-0">
          <div className="flex items-center justify-between px-5 pt-4 pb-2 md:pt-5">
            <h2 className="text-[13px] font-medium text-muted">Account settings</h2>
            <button type="button" aria-label="Close" onClick={dismiss} className="rounded-lg p-1.5 text-muted transition-colors hover:bg-subtle hover:text-fg md:hidden"><X size={16} /></button>
          </div>
          <ul className="scroll-thin flex gap-1 overflow-x-auto px-3 pb-2 md:flex-1 md:flex-col md:gap-0.5 md:overflow-y-auto md:px-3 md:pb-3">
            {ACCOUNT_SECTIONS.map((s, i) => {
              const on = s.id === section
              return (
                <li key={s.id} className="shrink-0">
                  <button type="button" aria-current={on ? 'page' : undefined} onClick={() => pick(s.id)} className={cn('ui-motion flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-[13.5px] whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary', on ? 'bg-subtle font-medium text-fg' : 'text-muted hover:bg-surface hover:text-fg')}>
                    {i === 0 ? <Avatar name={user?.name ?? who} color={user?.color} size={22} /> : <Icon name={s.icon} size={16} className="shrink-0" />}
                    <span className="min-w-0 max-w-[190px] truncate">{i === 0 ? who : s.label}</span>
                  </button>
                </li>
              )
            })}
          </ul>
          <div className="hidden p-3 md:block">
            <button type="button" onClick={() => { close(); void navigate({ to: '/workspace-settings' }) }} className="ui-motion flex h-10 w-full items-center justify-center gap-2 rounded-xl border border-line bg-surface text-[13px] font-medium transition-colors hover:border-line-strong hover:bg-subtle focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary">
              <Building2 size={15} className="text-muted" /> Workspace settings
            </button>
          </div>
        </nav>

        <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
          <button type="button" aria-label="Close" onClick={dismiss} className="absolute top-4 right-4 z-10 hidden rounded-lg p-1.5 text-muted transition-colors hover:bg-subtle hover:text-fg md:block"><X size={18} /></button>
          <div className="scroll-thin min-h-0 flex-1 overflow-y-auto px-4 py-5 sm:px-8 md:px-10 md:py-8">
            <div role="region" aria-label={label} className={cn('mx-auto w-full', wide ? 'max-w-none' : 'max-w-[720px]')}>
              <Pane id={section} />
            </div>
          </div>
          <div className="border-t border-line p-3 md:hidden">
            <button type="button" onClick={() => { close(); void navigate({ to: '/workspace-settings' }) }} className="flex h-10 w-full items-center justify-center gap-2 rounded-xl border border-line bg-surface text-[13px] font-medium"><Building2 size={15} className="text-muted" /> Workspace settings</button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  )
}
