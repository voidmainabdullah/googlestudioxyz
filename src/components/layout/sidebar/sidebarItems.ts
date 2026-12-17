import { EXTRA_PAGES, MAIN_NAV, type NavRoute } from '#/services/navService'
import type { SidebarItem } from '#/lib/nav/sidebarLayout'
import type { Module } from '#/types'

/** Every app page a shortcut can point at (sidebar defaults first), one per path. */
export const SHORTCUT_PAGES: NavRoute[] = (() => {
  const extra: NavRoute[] = [
    { key: 'meetings', label: 'Meetings', icon: 'CalendarClock', path: '/calendar' },
    { key: 'my-tasks', label: 'My Tasks', icon: 'CheckSquare', path: '/tasks' },
    { key: 'planner', label: 'Calendar', icon: 'CalendarRange', path: '/planner' },
    { key: 'bookings', label: 'Bookings', icon: 'CalendarCheck', path: '/bookings' },
    { key: 'genius', label: 'Genius Studio', icon: 'Sparkles', path: '/genius' },
  ]
  const seen = new Set<string>()
  return [...extra, ...MAIN_NAV, ...EXTRA_PAGES].filter((p) => (seen.has(p.path) ? false : (seen.add(p.path), true)))
})()

export interface ResolvedItem {
  label: string
  /** the page / module name, shown next to a renamed item in the customiser */
  original: string
  icon: string
  href: string
  external: boolean
  missing: boolean
}

export function resolveItem(item: SidebarItem, modules: Module[]): ResolvedItem {
  if (item.kind === 'module') {
    const m = modules.find((x) => x.id === item.target)
    const original = m?.name ?? 'Deleted module'
    return { label: item.label || original, original, icon: item.icon || m?.icon || 'Box', href: `/m/${item.target}`, external: false, missing: !m }
  }
  if (item.kind === 'link') {
    let host = item.target
    try { host = new URL(item.target).hostname } catch { /* validated on save */ }
    return { label: item.label || host, original: host, icon: item.icon || 'ExternalLink', href: item.target, external: true, missing: false }
  }
  const p = SHORTCUT_PAGES.find((x) => x.path === item.target)
  const original = p?.label ?? item.target
  return { label: item.label || original, original, icon: item.icon || p?.icon || 'Link', href: item.target, external: false, missing: false }
}
