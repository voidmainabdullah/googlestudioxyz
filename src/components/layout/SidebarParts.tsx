import { useMemo, type ReactNode } from 'react'
import { Check, ChevronDown, Gift, Plus, Zap } from 'lucide-react'
import type { Workspace } from '#/types'
import { useCurrentUser, useModules, useWorkspace } from '#/hooks/useData'
import { useUiStore } from '#/stores/uiStore'
import { useSettingsStore } from '#/stores/settingsStore'
import { useWorkspaceStore } from '#/stores/workspaceStore'
import { useAccountStore } from '#/stores/accountStore'
import { useAuthStore } from '#/genius/auth/authStore'
import { isHomeWorkspace } from '#/services/workspaceService'
import { copyText } from '#/utils/download'
import { toast } from '#/utils/toast'
import { cn } from '#/utils/id'
import { Icon } from '#/components/ui/Icon'
import { Popover } from '#/components/ui/Popover'
import { Avatar } from '#/components/ui/misc'
import { LogoIcon } from '#/components/brand/Logo'
import { AppLink, useGo, usePathname } from './AppLink'

export const isActive = (pathname: string, path: string) => (path === '/' ? pathname === '/' : pathname === path || pathname.startsWith(path + '/'))

/** Modules own the /m/<id> pages too. */
export const navActive = (pathname: string, path: string) => (path === '/modules' ? pathname === '/modules' || pathname.startsWith('/m/') : isActive(pathname, path))

/** The Zedue mark (or the logo the workspace uploaded), linking home. */
export function Brand({ size = 28 }: { size?: number }) {
  const brand = useSettingsStore((s) => s.settings.brand)
  return (
    <AppLink to="/" title={brand.brandName} className="flex size-9 shrink-0 items-center justify-center rounded-lg transition hover:bg-surface">
      {brand.logo ? <img src={brand.logo} alt={brand.brandName} style={{ width: size, height: size }} className="rounded-lg object-contain" /> : <LogoIcon size={size} title={brand.brandName} />}
    </AppLink>
  )
}

/** A workspace's coloured initial tile. */
export function WorkspaceTile({ ws, size = 24 }: { ws?: Pick<Workspace, 'name' | 'color'> | null; size?: number }) {
  const initial = (ws?.name ?? 'G').trim().charAt(0).toUpperCase() || 'G'
  return (
    <span aria-hidden className="flex shrink-0 items-center justify-center rounded-md font-semibold text-white" style={{ width: size, height: size, fontSize: size * 0.5, background: ws?.color || 'var(--primary)' }}>{initial}</span>
  )
}

/** The workspace pill: initial, name and a chevron; opens the list of projects. `compact` is the avatar-only version for the icon rail. */
export function WorkspaceSwitcher({ compact, bar, onDone }: { compact?: boolean; /** the navbar version: avatar badge, name and chevron in one slim button */ bar?: boolean; onDone?: () => void }) {
  const ws = useWorkspace()
  const workspaces = useWorkspaceStore((s) => s.workspaces)
  const setCurrent = useWorkspaceStore((s) => s.setCurrent)
  const setNewProject = useUiStore((s) => s.setNewProjectOpen)
  const go = useGo()
  const home = workspaces.find((w) => isHomeWorkspace(w, workspaces))
  const projects = workspaces.filter((w) => !isHomeWorkspace(w, workspaces))
  const label = ws && home && ws.id === home.id ? 'Home' : (ws?.name ?? 'Project')
  const row = (w: Workspace, name: string, close: () => void) => (
    <button key={w.id} type="button" onClick={() => { setCurrent(w.id); close(); onDone?.(); go('/overview') }} className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-[13px] hover:bg-subtle">
      <WorkspaceTile ws={w} size={20} />
      <span className="flex-1 truncate">{name}</span>
      {w.id === ws?.id && <Check size={14} className="text-link" />}
    </button>
  )
  return (
    <Popover
      width={264}
      label="Switch project"
      trigger={({ toggle, ref, open }) =>
        bar ? (
          <button ref={ref} type="button" onClick={toggle} aria-label="Switch project" aria-expanded={open} className={cn('ui-motion flex h-8 max-w-[220px] min-w-0 items-center gap-2 rounded-lg px-1.5 pr-2 text-left transition-colors hover:bg-surface', open && 'bg-surface')}>
            <WorkspaceTile ws={ws} size={22} />
            <span className="hidden min-w-0 truncate text-[13px] font-semibold sm:block">{label}</span>
            <ChevronDown size={14} className={cn('shrink-0 text-muted transition-transform duration-150', open && 'rotate-180')} aria-hidden />
          </button>
        ) : compact ? (
          <button ref={ref} type="button" onClick={toggle} aria-label="Switch project" aria-expanded={open} title={label} className="flex size-10 shrink-0 items-center justify-center rounded-xl transition hover:bg-surface">
            <WorkspaceTile ws={ws} size={26} />
          </button>
        ) : (
          <button ref={ref} type="button" onClick={toggle} aria-label="Switch project" aria-expanded={open} className={cn('ui-motion flex h-11 w-full items-center gap-2.5 rounded-xl border bg-surface px-2.5 text-left transition-colors hover:border-line-strong focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary', open ? 'border-line-strong' : 'border-line')}>
            <WorkspaceTile ws={ws} size={26} />
            <span className="min-w-0 flex-1 truncate text-[14px] font-semibold">{label}</span>
            <ChevronDown size={15} className={cn('shrink-0 text-muted transition-transform duration-150', open && 'rotate-180')} />
          </button>
        )
      }
    >
      {(close) => (
        <div>
          {home && (
            <>
              <div className="section-label px-2.5 py-1.5">Home</div>
              {row(home, 'Home', close)}
            </>
          )}
          <div className="section-label px-2.5 pt-2 pb-1.5">Projects</div>
          {projects.length === 0 && <p className="px-2.5 pb-1.5 text-xs text-muted-2">No projects yet.</p>}
          {projects.map((w) => row(w, w.name, close))}
          <div className="my-1 h-px bg-line" />
          <button type="button" onClick={() => { close(); onDone?.(); setNewProject(true) }} className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[13px] hover:bg-subtle"><Plus size={14} className="text-muted" />New project</button>
          <button type="button" onClick={() => { close(); onDone?.(); go('/projects') }} className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[13px] hover:bg-subtle"><Icon name="FolderKanban" size={14} className="text-muted" />All projects</button>
        </div>
      )}
    </Popover>
  )
}

/** One navigation row: a line icon and a label, with a rounded highlight on the page you are on. */
export function NavRow({ to, icon, label, active, onClick }: { to: string; icon: string; label: string; active: boolean; onClick?: () => void }) {
  return (
    <AppLink to={to} onClick={onClick} className={cn('ui-motion group flex h-9 items-center gap-3 rounded-xl px-3 text-[14px] transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary', active ? 'bg-subtle font-medium text-fg' : 'text-muted hover:bg-surface hover:text-fg')} >
      <Icon name={icon} size={18} strokeWidth={1.75} className="shrink-0" />
      <span className="min-w-0 flex-1 truncate">{label}</span>
    </AppLink>
  )
}

/** The most recently changed projects, newest first (Home is not a project). */
export function recentProjects(workspaces: Workspace[], currentId: string | null | undefined, limit = 6): Workspace[] {
  const sorted = workspaces.filter((w) => !isHomeWorkspace(w, workspaces)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  const top = sorted.slice(0, limit)
  // the project that is open is always in the list, however long ago it changed
  const open = sorted.find((w) => w.id === currentId)
  return open && !top.some((w) => w.id === open.id) ? [...top.slice(0, Math.max(0, limit - 1)), open] : top
}

export function useRecentProjects(limit = 6) {
  const workspaces = useWorkspaceStore((s) => s.workspaces)
  const currentId = useWorkspaceStore((s) => s.currentId)
  return useMemo(() => recentProjects(workspaces, currentId, limit), [workspaces, currentId, limit])
}

/** The modules of the workspace that is open, so a project's modules are one click away from anywhere. Nested modules sit under their parent. */
export function WorkspaceModules({ onNavigate }: { onNavigate?: () => void }) {
  const modules = useModules()
  const pathname = usePathname()
  if (!modules.length) return null
  const top = modules.filter((m) => !m.parentId || !modules.some((p) => p.id === m.parentId))
  const row = (m: (typeof modules)[number], nested: boolean) => {
    const active = pathname === `/m/${m.id}`
    return (
      <li key={m.id}>
        <AppLink to={`/m/${m.id}`} onClick={onNavigate} className={cn('ui-motion flex h-9 items-center gap-3 rounded-xl px-3 text-[14px] transition-colors', nested && 'ml-4', active ? 'bg-subtle font-medium text-fg' : 'text-muted hover:bg-surface hover:text-fg')}>
          <Icon name={m.icon || 'Box'} size={16} strokeWidth={1.75} className="shrink-0" />
          <span className="min-w-0 flex-1 truncate">{m.name}</span>
        </AppLink>
      </li>
    )
  }
  return (
    <section aria-label="Modules in this project" className="px-1">
      <h3 className="px-3 pb-1.5 text-[13px] text-muted-2">Modules</h3>
      <ul>{top.flatMap((m) => [row(m, false), ...modules.filter((c) => c.parentId === m.id).map((c) => row(c, true))])}</ul>
    </section>
  )
}

/** The "Projects" section of the sidebar: a few recent projects and View all. */
export function RecentProjects({ onNavigate }: { onNavigate?: () => void }) {
  const current = useWorkspace()
  const setCurrent = useWorkspaceStore((s) => s.setCurrent)
  const setNewProject = useUiStore((s) => s.setNewProjectOpen)
  const recent = useRecentProjects()
  const go = useGo()
  return (
    <section aria-label="Recent projects" className="px-1">
      <h3 className="px-3 pb-1.5 text-[13px] text-muted-2">Projects</h3>
      {recent.length === 0 ? (
        <button type="button" onClick={() => { onNavigate?.(); setNewProject(true) }} className="flex h-9 w-full items-center gap-3 rounded-xl px-3 text-left text-[14px] text-muted transition hover:bg-surface hover:text-fg"><Plus size={16} />New project</button>
      ) : (
        <ul>
          {recent.map((w) => (
            <li key={w.id}>
              <button type="button" onClick={() => { setCurrent(w.id); onNavigate?.(); go('/overview') }} aria-current={w.id === current?.id ? 'true' : undefined} className={cn('ui-motion flex h-9 w-full items-center gap-3 rounded-xl px-3 text-left text-[14px] transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary', w.id === current?.id ? 'text-fg' : 'text-muted hover:bg-surface hover:text-fg')}>
                <WorkspaceTile ws={w} size={20} />
                <span className="min-w-0 flex-1 truncate">{w.name}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <AppLink to="/projects" onClick={onNavigate} className="mt-0.5 flex h-9 items-center rounded-xl px-3 text-[14px] text-muted transition hover:bg-surface hover:text-fg">View all</AppLink>
    </section>
  )
}

/** Plan card: an upgrade prompt on the free plan, otherwise a quiet pointer to the plan and credits. The round button goes to the plans. */
export function UpgradeCard({ onNavigate }: { onNavigate?: () => void }) {
  const plan = useAccountStore((s) => s.data?.plan)
  const credits = useAccountStore((s) => s.data?.wallet.available)
  const paid = !!plan && !plan.is_free
  return (
    <div className="flex items-center gap-3 rounded-xl border border-line bg-surface p-3.5">
      <div className="min-w-0 flex-1">
        <div className="truncate text-[14px] font-semibold">{paid ? plan.display_name : 'Upgrade your plan'}</div>
        <div className="truncate text-xs text-muted">{paid ? (credits != null ? `${credits} credits available` : 'Plan & credits') : 'Unlock more features'}</div>
      </div>
      <AppLink to="/pricing" onClick={onNavigate} title="See plans" className="flex size-9 shrink-0 items-center justify-center rounded-full bg-primary/15 text-link transition hover:bg-primary/25 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary">
        <span className="sr-only">See plans</span>
        <Zap size={16} aria-hidden />
      </AppLink>
    </div>
  )
}

/** A share card: copies the app's address so a teammate can be invited. */
export function ShareCard() {
  const brandName = useSettingsStore((s) => s.settings.brand.brandName)
  const share = async () => {
    const ok = await copyText(window.location.origin)
    if (ok) toast.success('Link copied', `Send it to a teammate to try ${brandName}.`)
    else toast.error('Could not copy the link')
  }
  return (
    <button type="button" onClick={() => void share()} className="ui-motion group relative flex w-full items-center overflow-hidden rounded-xl border border-line bg-surface p-3.5 text-left transition-colors hover:border-line-strong focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary">
      <span className="min-w-0 flex-1 pr-14">
        <span className="block truncate text-[14px] font-semibold">Share {brandName}</span>
        <span className="block truncate text-xs text-muted">Copy a link for a teammate</span>
      </span>
      <span aria-hidden className="absolute -right-1 bottom-2 flex h-10 w-12 items-center justify-center rounded-l-xl bg-gradient-to-br from-indigo-400 via-fuchsia-500 to-orange-400 text-white transition-transform duration-200 group-hover:-translate-x-0.5">
        <Gift size={18} />
      </span>
    </button>
  )
}

/** Your avatar: opens Account settings. */
export function UserButton({ onNavigate, trailing }: { onNavigate?: () => void; trailing?: ReactNode }) {
  const email = useAuthStore((s) => s.email)
  const user = useCurrentUser()
  const openSettings = useUiStore((s) => s.openSettings)
  return (
    <div className="flex items-center gap-1">
      <button type="button" onClick={() => { onNavigate?.(); openSettings() }} aria-label="Account settings" title={email ?? user?.name ?? 'Account settings'} className="flex size-10 shrink-0 items-center justify-center rounded-full transition hover:bg-surface focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary">
        <Avatar name={user?.name ?? email ?? '?'} color={user?.color} size={28} />
      </button>
      {trailing}
    </div>
  )
}