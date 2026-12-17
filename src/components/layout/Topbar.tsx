import { CloudCheck, CloudOff, Menu as MenuIcon, Plus, Search, Settings, Sparkles } from 'lucide-react'
import { format } from 'date-fns'
import { useCurrentUser, useModules, usePerms } from '#/hooks/useData'
import { useUiStore } from '#/stores/uiStore'
import { useAuthStore } from '#/genius/auth/authStore'
import { useSaveStatus } from '#/stores'
import { Menu } from '#/components/ui/Popover'
import { Avatar } from '#/components/ui/misc'
import { cn } from '#/utils/id'
import { useGo } from './AppLink'
import { WorkspaceSwitcher } from './SidebarParts'
import { ThemeMenu } from './ThemeToggle'

const iconBtn = 'ui-motion flex size-8 shrink-0 items-center justify-center rounded-lg text-muted transition-colors hover:bg-surface hover:text-fg focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary'

/**
 * The top navbar: the workspace switcher on the left, a centred search with its Ctrl K hint and the AI Mode pill, and on the right
 * the save status, quick-create, theme, settings and your avatar with its presence dot.
 */
export function Topbar({ onToggleSidebar }: { onToggleSidebar: () => void }) {
  const setCommandOpen = useUiStore((s) => s.setCommandOpen)
  const startNewRecord = useUiStore((s) => s.startNewRecord)
  const openSettings = useUiStore((s) => s.openSettings)
  const modules = useModules()
  const perms = usePerms()
  const save = useSaveStatus()
  const email = useAuthStore((s) => s.email)
  const user = useCurrentUser()
  const go = useGo()
  const saveText = save.failed ? 'Not saved' : save.pending ? 'Saving' : save.savedAt ? `Saved ${format(save.savedAt, 'HH:mm:ss')}` : 'Autosave on'

  return (
    <header className="no-print sticky top-0 z-30 flex h-12 shrink-0 items-center gap-2 border-b border-line bg-app px-2 sm:px-3">
      <button type="button" aria-label="Toggle sidebar" title="Toggle sidebar" onClick={onToggleSidebar} className={iconBtn}>
        <MenuIcon size={17} aria-hidden />
      </button>
      <WorkspaceSwitcher bar />

      <div className="mx-auto flex h-8 w-full max-w-xl min-w-0 flex-1 items-center gap-1 rounded-full border border-line bg-surface pr-1 pl-3 transition-colors focus-within:border-line-strong hover:border-line-strong">
        <button type="button" onClick={() => setCommandOpen(true)} aria-label="Search" className="flex h-full min-w-0 flex-1 items-center gap-2 text-left text-[13px] text-muted outline-none focus-visible:text-fg">
          <Search size={14} aria-hidden className="shrink-0" />
          <span className="min-w-0 flex-1 truncate">Search modules, records, pages</span>
          <kbd className="hidden shrink-0 rounded border border-line px-1.5 py-0.5 text-[10px] leading-none text-muted-2 sm:block">Ctrl K</kbd>
        </button>
        <button type="button" onClick={() => go('/genius')} aria-label="AI Mode" title="Ask AI to build or change things" className="ui-motion flex h-6 shrink-0 items-center gap-1 rounded-full bg-primary-soft px-2 text-[11px] font-medium text-link transition-colors hover:bg-primary/25">
          <Sparkles size={12} aria-hidden />
          <span className="hidden sm:inline">AI Mode</span>
        </button>
      </div>

      <div className="flex shrink-0 items-center gap-0.5">
        <span className={cn('flex size-8 items-center justify-center', save.failed ? 'text-danger' : 'text-muted-2')} title={saveText} role="status" aria-label={saveText}>
          {save.failed ? <CloudOff size={15} aria-hidden /> : <CloudCheck size={15} aria-hidden />}
        </span>

        <Menu
          width={230}
          items={[
            ...modules.slice(0, 8).map((m) => ({ label: `New ${m.name.replace(/s$/, '').toLowerCase()}`, icon: m.icon, disabled: !perms.canModule(m, 'create'), onClick: () => startNewRecord(m.id) })),
            ...(modules.length ? [{ divider: true }] : []),
            { label: 'Open Genius Studio', icon: 'Sparkles', onClick: () => go('/genius') },
            { label: 'New module', icon: 'Box', disabled: !perms.can('manageFields'), onClick: () => go('/module-builder') },
            { label: 'Install template', icon: 'LayoutTemplate', onClick: () => go('/templates') },
          ]}
          trigger={({ toggle, ref }) => (
            <button ref={ref} type="button" onClick={toggle} aria-label="New" title="New" className="ui-motion flex size-8 items-center justify-center rounded-lg bg-primary text-white transition-colors hover:bg-primary-strong focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary">
              <Plus size={16} aria-hidden />
            </button>
          )}
        />
        <ThemeMenu />
        <button type="button" aria-label="Workspace settings" title="Workspace settings" onClick={() => go('/workspace-settings')} className={cn(iconBtn, 'hidden sm:flex')}>
          <Settings size={16} aria-hidden />
        </button>
        <button type="button" onClick={() => openSettings()} aria-label="Account settings" title={email ?? user?.name ?? 'Account settings'} className="ui-motion relative ml-1 flex size-8 shrink-0 items-center justify-center rounded-full transition-colors hover:bg-surface focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary">
          <Avatar name={user?.name ?? email ?? '?'} color={user?.color} size={26} />
          <span aria-hidden className="absolute right-0 bottom-0 size-2.5 rounded-full border-2 border-app bg-success" />
        </button>
      </div>
    </header>
  )
}
