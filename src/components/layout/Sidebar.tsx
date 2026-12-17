import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { ChevronDown, ChevronRight, Ellipsis, Hash, PanelLeftClose, Plus, Settings2, Sparkles, X } from 'lucide-react'
import { useWorkspace } from '#/hooks/useData'
import { useUiStore } from '#/stores/uiStore'
import { useSettingsStore } from '#/stores/settingsStore'
import { useWorkspaceStore } from '#/stores/workspaceStore'
import { useModuleStore } from '#/stores/moduleStore'
import { useRecordStore } from '#/stores/recordStore'
import { useUserStore } from '#/stores/userStore'
import { useFormStore } from '#/stores/collections'
import { useStudioStore } from '#/stores/studioStore'
import { isHomeWorkspace } from '#/services/workspaceService'
import { spacesTree } from '#/services/spaces'
import { Icon } from '#/components/ui/Icon'
import { Menu } from '#/components/ui/Popover'
import { Avatar } from '#/components/ui/misc'
import { cn } from '#/utils/id'
import { AppLink, useGo, usePathname } from './AppLink'
import { WorkspaceTile } from './SidebarParts'
import { visibleItems, type SidebarSection } from '#/lib/nav/sidebarLayout'
import { useSidebarLayout } from './sidebar/useSidebarLayout'
import { resolveItem } from './sidebar/sidebarItems'
import { SidebarCustomizer } from './sidebar/SidebarCustomizer'

const row = 'ui-motion group flex h-8 w-full items-center gap-2 rounded-lg px-2 text-left text-[13px] transition-colors focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-primary'
const rowTone = (on: boolean) => (on ? 'bg-subtle font-medium text-fg' : 'text-muted hover:bg-surface hover:text-fg')

/** A quiet "+ New …" row that ends each section. */
function NewRow({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className={cn(row, 'text-muted-2 hover:bg-surface hover:text-fg')}>
      <Plus size={14} aria-hidden className="shrink-0" />
      <span className="truncate">{label}</span>
    </button>
  )
}

/** A section with a muted heading that folds away. */
function Section({ title, children }: { title: string; children: ReactNode }) {
  const [open, setOpen] = useState(true)
  return (
    <section aria-label={title}>
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="ui-motion group mb-0.5 flex h-7 w-full items-center gap-1 rounded-lg px-2 text-left text-xs font-medium text-muted-2 hover:text-fg">
        {open ? <ChevronDown size={12} aria-hidden /> : <ChevronRight size={12} aria-hidden />}
        {title}
      </button>
      {open && <div className="space-y-px">{children}</div>}
    </section>
  )
}

function Count({ n }: { n: number }) {
  return <span className="ml-auto shrink-0 pl-2 text-[11px] text-muted-2 tabular-nums">{n}</span>
}

/**
 * The sidebar next to the icon rail: "Home" with a + menu, quick items, then AI Chats, Spaces (the workspaces, each expandable to its
 * modules with record counts), Channels (forms) and Direct Messages (people). Everything comes from the stores, so a new space or module shows at once.
 */
export function Sidebar({ mobile, onHide }: { mobile?: boolean; onHide?: () => void }) {
  const pathname = usePathname()
  const go = useGo()
  const ws = useWorkspace()
  const workspaces = useWorkspaceStore((s) => s.workspaces)
  const currentId = useWorkspaceStore((s) => s.currentId)
  const setCurrent = useWorkspaceStore((s) => s.setCurrent)
  const modules = useModuleStore((s) => s.modules)
  const records = useRecordStore((s) => s.records)
  const users = useUserStore((s) => s.users)
  const currentUserId = useSettingsStore((s) => s.settings.currentUserId)
  const forms = useFormStore((s) => s.items)
  const session = useStudioStore((s) => (currentId ? s.sessions[currentId] : undefined))
  const setMobile = useUiStore((s) => s.setMobileNav)
  const setNewProject = useUiStore((s) => s.setNewProjectOpen)
  const close = mobile ? () => setMobile(false) : undefined
  const inProject = !!ws && !isHomeWorkspace(ws, workspaces)

  const spaces = useMemo(() => spacesTree(workspaces, modules, records, currentId), [workspaces, modules, records, currentId])
  // the open space is always unfolded; the others fold and unfold with their chevron
  const [open, setOpen] = useState<Set<string>>(() => new Set(currentId ? [currentId] : []))
  useEffect(() => { if (currentId) setOpen((s) => (s.has(currentId) ? s : new Set(s).add(currentId))) }, [currentId])
  const toggle = (id: string) => setOpen((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n })

  useEffect(() => {
    // projects built earlier kept their modules in a folder called "AI-built": name it after the project instead
    if (!ws || !inProject) return
    const st = useSettingsStore.getState()
    const old = st.getNav(ws.id).find((i) => i.type === 'category' && i.label === 'AI-built')
    if (old) st.updateNavItem(ws.id, old.id, { label: ws.name })
  }, [ws, inProject])

  const chatTitle = session?.chat.find((c) => c.kind === 'user')
  const channels = forms.filter((f) => f.workspaceId === currentId).slice(0, 6)
  const newChat = () => {
    if (currentId) useStudioStore.getState().reset(currentId)
    close?.()
    go('/genius')
  }
  const { layout } = useSidebarLayout()
  const [customizing, setCustomizing] = useState(false)
  const moduleExists = (id: string) => modules.some((m) => m.id === id)
  const itemRows = (s: SidebarSection) => visibleItems(s, moduleExists).map((item) => {
    const r = resolveItem(item, modules)
    return (
      <li key={item.id}>
        {r.external ? (
          <a href={r.href} target="_blank" rel="noopener noreferrer" onClick={close} className={cn(row, rowTone(false))}><Icon name={r.icon} size={15} className="shrink-0" /><span className="truncate">{r.label}</span></a>
        ) : (
          <AppLink to={r.href} onClick={close} className={cn(row, rowTone(pathname === r.href))}><Icon name={r.icon} size={15} className="shrink-0" /><span className="truncate">{r.label}</span></AppLink>
        )}
      </li>
    )
  })

  return (
    <div className="flex h-full flex-col bg-side">
      <div className="flex h-14 shrink-0 items-center gap-1 px-3">
        <h2 className="flex-1 truncate text-[15px] font-semibold">Home</h2>
        <Menu
          width={220}
          label="Create"
          items={[
            { label: 'New space', icon: 'FolderKanban', onClick: () => { close?.(); setNewProject(true) } },
            { label: 'New module', icon: 'Box', onClick: () => { close?.(); go('/module-builder') } },
            { label: 'New form', icon: 'FormInput', onClick: () => { close?.(); go('/forms') } },
            { divider: true },
            { label: 'New AI chat', icon: 'Sparkles', onClick: newChat },
            { label: 'Install a template', icon: 'LayoutTemplate', onClick: () => { close?.(); go('/templates') } },
            { divider: true },
            { label: 'Customize sidebar', icon: 'Settings2', onClick: () => setCustomizing(true) },
          ]}
          trigger={({ toggle: t, ref, open: o }) => (
            <button ref={ref} type="button" onClick={t} aria-label="Create" aria-expanded={o} title="Create" className="ui-motion flex size-7 items-center justify-center rounded-lg text-muted transition-colors hover:bg-surface hover:text-fg">
              <Plus size={16} aria-hidden />
            </button>
          )}
        />
        {mobile ? (
          <button type="button" aria-label="Close menu" onClick={() => setMobile(false)} className="flex size-7 items-center justify-center rounded-lg text-muted hover:bg-surface hover:text-fg"><X size={16} /></button>
        ) : (
          onHide && <button type="button" aria-label="Collapse sidebar" title="Collapse sidebar" onClick={onHide} className="flex size-7 items-center justify-center rounded-lg text-muted transition-colors hover:bg-surface hover:text-fg"><PanelLeftClose size={16} /></button>
        )}
      </div>

      <nav aria-label="Main navigation" className="scroll-thin min-h-0 flex-1 space-y-4 overflow-y-auto px-2 pb-4">
        {layout.sections.filter((s) => !s.hidden).map((s) => {
          const body = s.builtin ? builtinBody(s) : <ul className="space-y-px">{itemRows(s)}{visibleItems(s, moduleExists).length === 0 && <li className="px-2 py-1 text-xs text-muted-2">No shortcuts yet.</li>}</ul>
          return s.builtin === 'shortcuts' ? <div key={s.id}>{body}</div> : <Section key={s.id} title={s.label}>{body}</Section>
        })}
        <button type="button" onClick={() => setCustomizing(true)} className={cn(row, 'text-muted-2 hover:bg-surface hover:text-fg')}>
          <Settings2 size={14} aria-hidden className="shrink-0" />
          <span className="truncate">Customize sidebar</span>
        </button>
      </nav>
      <SidebarCustomizer open={customizing} onClose={() => setCustomizing(false)} />
    </div>
  )

  function builtinBody(s: SidebarSection): ReactNode {
    switch (s.builtin) {
      case 'shortcuts': return (
        <ul className="space-y-px">
          {itemRows(s)}
          <li>
            <Menu
              width={200}
              align="left"
              items={[
                { label: 'Favourites', icon: 'Star', onClick: () => { close?.(); go('/favourites') } },
                { label: 'Recent', icon: 'History', onClick: () => { close?.(); go('/recent') } },
                { label: 'History', icon: 'History', onClick: () => { close?.(); go('/history') } },
                { label: 'Workflows', icon: 'Workflow', onClick: () => { close?.(); go('/workflows') } },
              ]}
              trigger={({ toggle: t, ref, open: o }) => (
                <button ref={ref} type="button" onClick={t} aria-expanded={o} className={cn(row, rowTone(o))}><Ellipsis size={15} aria-hidden /><span>More</span></button>
              )}
            />
          </li>
        </ul>
      )
      case 'ai': return (<>
          <AppLink to="/genius" onClick={close} className={cn(row, rowTone(pathname === '/genius'))}>
            <Sparkles size={14} aria-hidden className="shrink-0 text-link" />
            <span className="truncate">{chatTitle && chatTitle.kind === 'user' ? chatTitle.text : 'Genius Studio'}</span>
          </AppLink>
          <NewRow label="New chat" onClick={newChat} />
      </>)
      case 'spaces': return (<>
          {spaces.length === 0 && <p className="px-2 py-1 text-xs text-muted-2">No spaces yet.</p>}
          {spaces.map(({ workspace: w, current, modules: mods }) => {
            const expanded = open.has(w.id)
            const label = isHomeWorkspace(w, workspaces) ? 'Home' : w.name
            return (
              <div key={w.id}>
                <div className={cn(row, 'pr-1', rowTone(current && !pathname.startsWith('/m/')))}>
                  <button type="button" aria-label={`${expanded ? 'Collapse' : 'Expand'} ${label}`} aria-expanded={expanded} onClick={() => toggle(w.id)} className="flex size-5 shrink-0 items-center justify-center rounded text-muted-2 hover:text-fg">
                    {expanded ? <ChevronDown size={13} aria-hidden /> : <ChevronRight size={13} aria-hidden />}
                  </button>
                  <button type="button" aria-current={current ? 'true' : undefined} onClick={() => { setCurrent(w.id); setOpen((s) => new Set(s).add(w.id)); close?.(); go('/overview') }} className="flex min-w-0 flex-1 items-center gap-2 text-left outline-none">
                    <WorkspaceTile ws={w} size={18} />
                    <span className="min-w-0 flex-1 truncate">{label}</span>
                  </button>
                  <Count n={mods.length} />
                </div>
                {expanded && (
                  <ul className="mt-px mb-1 space-y-px">
                    {mods.length === 0 && <li className="px-9 py-1 text-xs text-muted-2">No modules yet</li>}
                    {mods.map(({ module: m, count, depth }) => (
                      <li key={m.id}>
                        <AppLink to={`/m/${m.id}`} onClick={close} className={cn(row, 'pl-7', depth === 1 && 'pl-11', rowTone(pathname === `/m/${m.id}`))}>
                          <Icon name={m.icon || 'Box'} size={14} strokeWidth={1.75} className="shrink-0" />
                          <span className="min-w-0 flex-1 truncate">{m.name}</span>
                          <Count n={count} />
                        </AppLink>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )
          })}
          <NewRow label="New space" onClick={() => { close?.(); setNewProject(true) }} />
      </>)
      case 'channels': return (<>
          {channels.map((f) => (
            <AppLink key={f.id} to="/forms" onClick={close} className={cn(row, rowTone(false))}><Hash size={14} aria-hidden className="shrink-0" /><span className="truncate">{f.name}</span></AppLink>
          ))}
          {channels.length === 0 && <p className="px-2 py-1 text-xs text-muted-2">Forms you create show up here.</p>}
          <NewRow label="New channel" onClick={() => { close?.(); go('/forms') }} />
      </>)
      case 'dms': return (<>
          {users.slice(0, 8).map((u) => (
            <AppLink key={u.id} to="/team" onClick={close} className={cn(row, rowTone(false))}>
              <span className="relative shrink-0">
                <Avatar name={u.name} color={u.color} size={18} />
                {u.id === currentUserId && <span aria-hidden className="absolute -right-0.5 -bottom-0.5 size-2 rounded-full border border-side bg-success" />}
              </span>
              <span className="min-w-0 flex-1 truncate">{u.name}{u.id === currentUserId ? ' (you)' : ''}</span>
            </AppLink>
          ))}
          <NewRow label="New message" onClick={() => { close?.(); go('/team') }} />
      </>)
      default: return null
    }
  }
}
