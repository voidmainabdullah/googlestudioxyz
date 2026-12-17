import type { ID, NavItem } from '#/types'
import { useSettingsStore } from '#/stores/settingsStore'

export interface NavRoute { key: string; label: string; icon: string; path: string }
const route = (key: string, label: string, icon: string, path: string): NavRoute => ({ key, label, icon, path })

/** The only pages in the main sidebar, in order. Everything else is reached from Settings, the command palette or a link. */
export const MAIN_NAV: NavRoute[] = [
  route('overview', 'Dashboard', 'LayoutDashboard', '/overview'),
  route('modules', 'Modules', 'Boxes', '/modules'),
  route('workflows', 'Workflow', 'Workflow', '/workflows'),
  route('data-flow', 'Data flow', 'Network', '/data-flow'),
  route('integrations', 'Integration', 'Plug', '/integrations'),
  route('projects', 'Projects', 'FolderKanban', '/projects'),
  route('history', 'History', 'History', '/history'),
  route('templates', 'Templates', 'LayoutTemplate', '/templates'),
  route('forms', 'Create forms', 'FormInput', '/forms'),
]

/** Sales & billing pages (products, invoices, quotes, contracts, payments) and documents; the default sidebar groups them. */
export const BILLING_PAGES: NavRoute[] = [
  route('products', 'Products', 'Package', '/products'),
  route('invoices', 'Invoices', 'FileSpreadsheet', '/invoices'),
  route('quotes', 'Quotes', 'Receipt', '/quotes'),
  route('contracts', 'Contracts', 'PenLine', '/contracts'),
  route('payments', 'Payments', 'Banknote', '/payments'),
  route('documents', 'Documents', 'Folder', '/documents'),
]

/** Pages that are not in the sidebar but are still worth finding from the command palette. */
export const EXTRA_PAGES: NavRoute[] = [
  route('recent', 'Recent', 'History', '/recent'),
  route('favourites', 'Favourites', 'Star', '/favourites'),
  route('tasks', 'Tasks', 'CheckSquare', '/tasks'),
  route('calendar', 'Calendar', 'CalendarDays', '/calendar'),
  route('planner', 'Planner calendar', 'CalendarRange', '/planner'),
  route('bookings', 'Bookings & availability', 'CalendarCheck', '/bookings'),
  route('video-meetings', 'Zoom & Meet', 'CalendarClock', '/meetings'),
  route('fields', 'Field manager', 'Rows3', '/fields'),
  route('module-builder', 'Module builder', 'Hammer', '/module-builder'),
  route('whatsapp', 'WhatsApp inbox', 'MessageSquare', '/whatsapp'),
  route('support', 'Support tickets', 'LifeBuoy', '/support'),
  ...BILLING_PAGES,
]

/** A page of the Account settings popup. */
export interface SettingsSection { id: string; label: string; icon: string; /** a short line the palette shows */ about?: string }

/** The Account settings popup's left menu. The first entry is drawn as the person's own row (their email). */
export const ACCOUNT_SECTIONS: SettingsSection[] = [
  { id: 'account', label: 'Account', icon: 'User', about: 'Profile, plan and sign-in' },
  { id: 'preferences', label: 'Preferences', icon: 'SlidersHorizontal', about: 'Theme, density and shortcuts' },
  { id: 'instructions', label: 'Personal instructions', icon: 'NotebookText', about: 'Standing instructions for Genius' },
  { id: 'security', label: 'Security', icon: 'ShieldCheck', about: 'Password and sign-in methods' },
  { id: 'devices', label: 'Devices & apps', icon: 'MonitorSmartphone', about: 'This device, saved data and connected apps' },
  { id: 'dashboard', label: 'Dashboard', icon: 'PieChart', about: 'Build and arrange your dashboards' },
  { id: 'reports', label: 'Reports', icon: 'FileBarChart', about: 'Saved reports on your records' },
  { id: 'analytics', label: 'Analytics', icon: 'LineChart', about: 'Charts and trends for every module' },
  { id: 'import-export', label: 'Import / Export', icon: 'ArrowUpDown', about: 'Bring data in or take a copy out' },
]

/** The Workspace settings page's left menu. */
export const WORKSPACE_SECTIONS: SettingsSection[] = [
  { id: 'customization', label: 'Customization', icon: 'Paintbrush', about: 'Brand name, logo and look' },
  { id: 'general', label: 'General', icon: 'Settings', about: 'Workspaces and their details' },
  { id: 'billing', label: 'Plan & Billing', icon: 'CreditCard', about: 'Your plan, invoices and upgrades' },
  { id: 'usage', label: 'Usage & Credits', icon: 'Coins', about: 'Credits and what used them' },
  { id: 'people', label: 'People', icon: 'Users', about: 'Members and roles' },
  { id: 'teams', label: 'Teams', icon: 'UsersRound', about: 'Group people into teams' },
  { id: 'instructions', label: 'Instructions', icon: 'NotebookText', about: 'Standing instructions for this workspace' },
  { id: 'files', label: 'Cloud files', icon: 'HardDrive', about: 'Files stored in your account' },
  { id: 'templates', label: 'Templates', icon: 'LayoutTemplate', about: 'Install or save templates' },
  { id: 'announcements', label: 'Announcements', icon: 'Megaphone', about: 'Notes pinned to the dashboard' },
  { id: 'privacy', label: 'Privacy & Security', icon: 'Lock', about: 'Where your data lives' },
  { id: 'audit', label: 'Audit log', icon: 'ScrollText', about: 'Every applied change, with undo' },
  { id: 'data', label: 'Data import/export', icon: 'ArrowUpDown', about: 'Backups, CSV and Excel' },
  { id: 'integrations', label: 'Integrations', icon: 'Plug', about: 'Email, WhatsApp, support tickets and auto-replies' },
]

/** Section ids older links and bookmarks may use, mapped onto the current ones. */
const WORKSPACE_ALIASES: Record<string, { id: string; tab?: string }> = {
  roles: { id: 'people', tab: 'roles' },
  team: { id: 'people' },
  customisation: { id: 'customization' },
  plans: { id: 'billing' },
  history: { id: 'audit' },
  'import-export': { id: 'data' },
}

export function resolveAccountSection(id: unknown): string {
  return typeof id === 'string' && ACCOUNT_SECTIONS.some((s) => s.id === id) ? id : 'account'
}

export function resolveWorkspaceSection(id: unknown): { id: string; tab?: string } {
  if (typeof id !== 'string') return { id: WORKSPACE_SECTIONS[0]!.id }
  if (WORKSPACE_SECTIONS.some((s) => s.id === id)) return { id }
  return WORKSPACE_ALIASES[id] ?? { id: WORKSPACE_SECTIONS[0]!.id }
}

/** Bumped whenever the shape of a workspace's stored navigation changes. 5: tools left the navigation. */
export const NAV_REV = 5

/** Route keys / paths that older workspaces stored as sidebar items; the sidebar no longer reads a workspace's stored pages. */
const LEGACY_TOOL_KEYS = new Set(['overview', 'search', 'my-workspace', 'recent', 'favourites', 'tasks', 'calendar', 'genius', 'modules', 'module-builder', 'forms', 'fields', 'views', 'workflows', 'data-flow', 'templates', 'dashboards', 'reports', 'analytics', 'team', 'roles', 'customisation', 'integrations', 'import-export', 'settings'])
const LEGACY_CATEGORY_KEYS = new Set(['workspace', 'builder', 'analytics', 'admin', 'business'])

/** One-time cleanup of a workspace saved before the Tools section existed: drops the old default pages and empty default categories. */
export function stripLegacyToolNav(ws: ID) {
  const st = useSettingsStore.getState()
  const nav = st.getNav(ws)
  if (!nav.length) return
  const keep = nav.filter((i) => !(i.type === 'route' && i.key && LEGACY_TOOL_KEYS.has(i.key)))
  const hasChild = (id: ID) => keep.some((i) => i.parentId === id)
  const next = keep.filter((i) => !(i.type === 'category' && i.key && LEGACY_CATEGORY_KEYS.has(i.key) && !hasChild(i.id)))
  if (next.length !== nav.length) st.setNav(ws, next)
}

/** A new workspace has no default navigation: modules add their own entries as they are created. */
export function buildDefaultNav(): NavItem[] {
  return []
}

/** Finds a top-level category by label (case-insensitive) or creates it. */
export function ensureCategory(ws: ID, label: string, icon = 'Folder'): NavItem {
  const st = useSettingsStore.getState()
  const found = st.getNav(ws).find((i) => i.type === 'category' && i.label.toLowerCase() === label.toLowerCase())
  if (found) return found
  return st.addNavItem(ws, { label, icon, type: 'category', parentId: null })
}

export function addModuleNav(ws: ID, moduleId: ID, label: string, icon: string, parentId: ID | null) {
  const st = useSettingsStore.getState()
  if (st.getNav(ws).some((i) => i.moduleId === moduleId)) return
  st.addNavItem(ws, { label, icon, type: 'module', moduleId, parentId })
}
