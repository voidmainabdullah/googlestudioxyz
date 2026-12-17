import type { LucideIcon } from 'lucide-react'
import { CalendarDays, Ellipsis, FlaskConical, Home, LayoutDashboard, Sparkles, Target, UserPlus, Users, Zap } from 'lucide-react'
import { Menu } from '#/components/ui/Popover'
import { EXTRA_PAGES, MAIN_NAV } from '#/services/navService'
import { useSettingsStore } from '#/stores/settingsStore'
import { copyText } from '#/utils/download'
import { toast } from '#/utils/toast'
import { cn } from '#/utils/id'
import { AppLink, useGo, usePathname } from './AppLink'
import { Brand } from './SidebarParts'

export interface RailItem {
  key: string
  label: string
  icon: LucideIcon
  to: string
  /** other paths that keep this item lit */
  also?: string[]
}

/** The icon rail's pages, mapped onto what the app really has. */
export const RAIL_ITEMS: RailItem[] = [
  { key: 'home', label: 'Home', icon: Home, to: '/overview' },
  { key: 'planner', label: 'Planner', icon: CalendarDays, to: '/calendar', also: ['/tasks', '/planner', '/bookings', '/meetings'] },
  { key: 'ai', label: 'AI', icon: Sparkles, to: '/genius' },
  { key: 'teams', label: 'Teams', icon: Users, to: '/team' },
  { key: 'dashboard', label: 'Dashboard', icon: LayoutDashboard, to: '/dashboards' },
  { key: 'goals', label: 'Goals', icon: Target, to: '/reports', also: ['/analytics'] },
]

export const railActive = (pathname: string, item: Pick<RailItem, 'to' | 'also'>) => [item.to, ...(item.also ?? [])].some((p) => pathname === p || pathname.startsWith(p + '/'))

const cell = 'ui-motion flex w-[52px] flex-col items-center gap-1 rounded-lg px-1 py-2 text-[10px] leading-none font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary'
const tone = (on: boolean) => (on ? 'bg-subtle text-fg' : 'text-muted hover:bg-surface hover:text-fg')

function RailLink({ item, onNavigate, active }: { item: RailItem; onNavigate?: () => void; active: boolean }) {
  const I = item.icon
  return (
    <AppLink to={item.to} onClick={onNavigate} title={item.label} className={cn(cell, tone(active))}>
      <I size={19} strokeWidth={1.75} aria-hidden />
      <span>{item.label}</span>
    </AppLink>
  )
}

/** The far-left icon rail: the product's main areas with a tiny label under each, and Labs / Invite / Upgrade pinned at the bottom. */
export function IconRail({ onNavigate }: { onNavigate?: () => void }) {
  const pathname = usePathname()
  const go = useGo()
  const brandName = useSettingsStore((s) => s.settings.brand.brandName)
  const moreItems = [...MAIN_NAV, ...EXTRA_PAGES].filter((p, i, all) => all.findIndex((x) => x.path === p.path) === i)
  const moreOn = moreItems.some((p) => pathname === p.path || pathname.startsWith(p.path + '/') || (p.path === '/modules' && pathname.startsWith('/m/'))) && !RAIL_ITEMS.some((r) => railActive(pathname, r))
  const invite = async () => {
    const ok = await copyText(window.location.origin)
    if (ok) toast.success('Invite link copied', `Send it to a teammate to try ${brandName}.`)
    else toast.error('Could not copy the link')
  }
  return (
    <nav aria-label="Areas" className="flex h-full w-16 shrink-0 flex-col items-center border-r border-line bg-side py-2">
      <Brand />
      <div className="scroll-thin mt-2 flex min-h-0 flex-1 flex-col items-center gap-1 overflow-y-auto">
        {RAIL_ITEMS.map((i) => <RailLink key={i.key} item={i} active={railActive(pathname, i)} onNavigate={onNavigate} />)}
        <Menu
          width={230}
          align="left"
          items={moreItems.map((p) => ({ label: p.label, icon: p.icon, onClick: () => { onNavigate?.(); go(p.path) } }))}
          trigger={({ toggle, ref, open }) => (
            <button ref={ref} type="button" onClick={toggle} aria-label="More" aria-expanded={open} title="More" className={cn(cell, tone(moreOn || open))}>
              <Ellipsis size={19} strokeWidth={1.75} aria-hidden />
              <span>More</span>
            </button>
          )}
        />
      </div>
      <div className="flex shrink-0 flex-col items-center gap-1 pt-2">
        <AppLink to="/templates" onClick={onNavigate} title="Labs" className={cn(cell, tone(pathname === '/templates'))}>
          <FlaskConical size={19} strokeWidth={1.75} aria-hidden />
          <span>Labs</span>
        </AppLink>
        <button type="button" onClick={() => void invite()} title="Copy an invite link" className={cn(cell, tone(false))}>
          <UserPlus size={19} strokeWidth={1.75} aria-hidden />
          <span>Invite</span>
        </button>
        <AppLink to="/pricing" onClick={onNavigate} title="See plans" className={cn(cell, 'text-link hover:bg-primary-soft')}>
          <Zap size={19} strokeWidth={1.75} aria-hidden />
          <span>Upgrade</span>
        </AppLink>
      </div>
    </nav>
  )
}
