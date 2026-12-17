/**
 * The person's sidebar layout: which sections show, in what order, under which names, plus shortcuts and their own groups.
 * Pure data + pure edits (no stores), so the sidebar, the customiser and the tests share one implementation.
 *
 * Built-in sections keep drawing their live content (spaces, chats, forms, people); only their name, order and visibility
 * are the person's. The Shortcuts section and custom groups hold items: app pages, modules and links.
 */
export type BuiltinSection = 'shortcuts' | 'ai' | 'spaces' | 'channels' | 'dms'

export type SidebarItemKind = 'page' | 'module' | 'link'

export interface SidebarItem {
  id: string
  kind: SidebarItemKind
  /** page: app path; module: module id; link: https URL */
  target: string
  /** the person's name for it (absent = the page / module name) */
  label?: string
  icon?: string
  hidden?: boolean
}

export interface SidebarSection {
  id: string
  /** a built-in section; absent = a group the person created */
  builtin?: BuiltinSection
  label: string
  hidden?: boolean
  /** shortcuts and custom groups only */
  items: SidebarItem[]
}

export interface SidebarLayout {
  version: 1
  sections: SidebarSection[]
}

export const BUILTIN_LABELS: Record<BuiltinSection, string> = {
  shortcuts: 'Shortcuts',
  ai: 'AI Chats',
  spaces: 'Spaces',
  channels: 'Channels',
  dms: 'Direct Messages',
}

const BUILTIN_ORDER: BuiltinSection[] = ['shortcuts', 'ai', 'spaces', 'channels', 'dms']

/** Sections that hold items. */
export const holdsItems = (s: SidebarSection) => !s.builtin || s.builtin === 'shortcuts'

export function defaultLayout(): SidebarLayout {
  return {
    version: 1,
    sections: BUILTIN_ORDER.map((b): SidebarSection => ({
      id: `sec_${b}`,
      builtin: b,
      label: BUILTIN_LABELS[b],
      items: b === 'shortcuts'
        ? [
            { id: 'itm_meetings', kind: 'page', target: '/calendar', label: 'Meetings', icon: 'CalendarClock' },
            { id: 'itm_tasks', kind: 'page', target: '/tasks', label: 'My Tasks', icon: 'CheckSquare' },
            { id: 'itm_planner', kind: 'page', target: '/planner', label: 'Calendar', icon: 'CalendarRange' },
            { id: 'itm_bookings', kind: 'page', target: '/bookings', label: 'Bookings', icon: 'CalendarCheck' },
          ] satisfies SidebarItem[]
        : [],
    })).flatMap((s) => (s.builtin === 'shortcuts' ? [s, billingGroup()] : [s])),
  }
}

/** The default "Sales & billing" group: a normal custom group, so people can rename, reorder or remove it. */
function billingGroup(): SidebarSection {
  const page = (key: string, label: string, icon: string): SidebarItem => ({ id: `itm_${key}`, kind: 'page', target: `/${key}`, label, icon })
  return {
    id: 'sec_billing',
    label: 'Sales & billing',
    items: [
      page('products', 'Products', 'Package'),
      page('invoices', 'Invoices', 'FileSpreadsheet'),
      page('quotes', 'Quotes', 'Receipt'),
      page('contracts', 'Contracts', 'PenLine'),
      page('payments', 'Payments', 'Banknote'),
      page('documents', 'Documents', 'Folder'),
    ],
  }
}

/** app pages that no longer exist; saved shortcuts to them are dropped (the Board is now a view inside each module) */
const REMOVED_PAGES = new Set(['/board'])

const str = (v: unknown, max = 200) => (typeof v === 'string' ? v.slice(0, max) : '')
const isKind = (v: unknown): v is SidebarItemKind => v === 'page' || v === 'module' || v === 'link'
const isBuiltin = (v: unknown): v is BuiltinSection => typeof v === 'string' && (BUILTIN_ORDER as string[]).includes(v)

/** Only same-app paths and https links ever become sidebar targets. */
export function validTarget(kind: SidebarItemKind, target: string): boolean {
  if (kind === 'page') return /^\/(?!\/)[\w\-./?=&%]*$/.test(target)
  if (kind === 'module') return /^[\w-]{1,80}$/.test(target)
  try {
    return new URL(target).protocol === 'https:'
  } catch {
    return false
  }
}

/**
 * Repairs anything read from storage or the server: unknown shapes are dropped, every built-in section appears exactly
 * once (a section added in a later release shows up at its default place), ids are unique.
 */
export function normalizeLayout(raw: unknown): SidebarLayout {
  const base = defaultLayout()
  if (!raw || typeof raw !== 'object' || !Array.isArray((raw as SidebarLayout).sections)) return base
  const seenSections = new Set<string>()
  const seenBuiltin = new Set<BuiltinSection>()
  const seenItems = new Set<string>()
  const sections: SidebarSection[] = []
  for (const s of (raw as SidebarLayout).sections as unknown[]) {
    if (!s || typeof s !== 'object') continue
    const o = s as Record<string, unknown>
    const id = str(o.id, 80)
    if (!id || seenSections.has(id)) continue
    const builtin = isBuiltin(o.builtin) ? o.builtin : undefined
    if (builtin && seenBuiltin.has(builtin)) continue
    if (o.builtin !== undefined && !builtin) continue
    seenSections.add(id)
    if (builtin) seenBuiltin.add(builtin)
    const items: SidebarItem[] = []
    if (!builtin || builtin === 'shortcuts') {
      for (const it of Array.isArray(o.items) ? (o.items as unknown[]) : []) {
        if (!it || typeof it !== 'object') continue
        const i = it as Record<string, unknown>
        const iid = str(i.id, 80)
        const target = str(i.target, 2048)
        if (!iid || seenItems.has(iid) || !isKind(i.kind) || !validTarget(i.kind, target)) continue
        if (i.kind === 'page' && REMOVED_PAGES.has(target.split(/[?#]/)[0]!)) continue
        seenItems.add(iid)
        items.push({ id: iid, kind: i.kind, target, ...(str(i.label, 80) ? { label: str(i.label, 80) } : {}), ...(str(i.icon, 40) ? { icon: str(i.icon, 40) } : {}), ...(i.hidden === true ? { hidden: true } : {}) })
      }
    }
    sections.push({ id, ...(builtin ? { builtin } : {}), label: str(o.label, 60).trim() || (builtin ? BUILTIN_LABELS[builtin] : 'Group'), ...(o.hidden === true ? { hidden: true } : {}), items })
  }
  // built-ins missing from the saved layout go back where the default has them
  for (const def of base.sections) {
    if (!def.builtin || seenBuiltin.has(def.builtin)) continue
    const at = BUILTIN_ORDER.indexOf(def.builtin!)
    const after = sections.findIndex((s) => s.builtin && BUILTIN_ORDER.indexOf(s.builtin) > at)
    sections.splice(after < 0 ? sections.length : after, 0, { ...def, id: seenSections.has(def.id) ? `${def.id}_${sections.length}` : def.id })
  }
  return { version: 1, sections }
}

// ---------------------------------------------------------------- edits (all return a new layout)

const mapSection = (l: SidebarLayout, id: string, f: (s: SidebarSection) => SidebarSection): SidebarLayout => ({ ...l, sections: l.sections.map((s) => (s.id === id ? f(s) : s)) })

export function moveSection(l: SidebarLayout, from: number, to: number): SidebarLayout {
  if (from === to || from < 0 || to < 0 || from >= l.sections.length || to >= l.sections.length) return l
  const sections = [...l.sections]
  const [s] = sections.splice(from, 1)
  sections.splice(to, 0, s!)
  return { ...l, sections }
}

export const renameSection = (l: SidebarLayout, id: string, label: string): SidebarLayout =>
  mapSection(l, id, (s) => ({ ...s, label: label.trim().slice(0, 60) || (s.builtin ? BUILTIN_LABELS[s.builtin] : s.label) }))

export const toggleSection = (l: SidebarLayout, id: string, hidden?: boolean): SidebarLayout => mapSection(l, id, (s) => ({ ...s, hidden: hidden ?? !s.hidden }))

let seq = 0
const newId = (p: string) => `${p}_${Date.now().toString(36)}${(seq++).toString(36)}${Math.random().toString(36).slice(2, 5)}`

export function addGroup(l: SidebarLayout, label = 'New group'): { layout: SidebarLayout; id: string } {
  const id = newId('sec')
  return { id, layout: { ...l, sections: [...l.sections, { id, label: label.trim().slice(0, 60) || 'New group', items: [] }] } }
}

/** Custom groups can be removed (their shortcuts go with them); built-in sections can only be hidden. */
export function removeGroup(l: SidebarLayout, id: string): SidebarLayout {
  const s = l.sections.find((x) => x.id === id)
  if (!s || s.builtin) return l
  return { ...l, sections: l.sections.filter((x) => x.id !== id) }
}

export function addItem(l: SidebarLayout, sectionId: string, item: Omit<SidebarItem, 'id'>): SidebarLayout {
  const s = l.sections.find((x) => x.id === sectionId)
  if (!s || !holdsItems(s) || !validTarget(item.kind, item.target)) return l
  if (s.items.some((i) => i.kind === item.kind && i.target === item.target)) return l
  return mapSection(l, sectionId, (x) => ({ ...x, items: [...x.items, { ...item, id: newId('itm') }] }))
}

const mapItem = (l: SidebarLayout, itemId: string, f: (i: SidebarItem) => SidebarItem | null): SidebarLayout => ({
  ...l,
  sections: l.sections.map((s) => ({ ...s, items: s.items.flatMap((i) => (i.id === itemId ? (f(i) ? [f(i)!] : []) : [i])) })),
})

export const renameItem = (l: SidebarLayout, itemId: string, label: string): SidebarLayout => mapItem(l, itemId, (i) => {
  const t = label.trim().slice(0, 80)
  const { label: _old, ...rest } = i
  return t ? { ...rest, label: t } : rest
})
export const toggleItem = (l: SidebarLayout, itemId: string, hidden?: boolean): SidebarLayout => mapItem(l, itemId, (i) => ({ ...i, hidden: hidden ?? !i.hidden }))
export const removeItem = (l: SidebarLayout, itemId: string): SidebarLayout => mapItem(l, itemId, () => null)

/** Moves an item within its section or into another item-holding section, at `index`. */
export function moveItem(l: SidebarLayout, itemId: string, toSectionId: string, index: number): SidebarLayout {
  const from = l.sections.find((s) => s.items.some((i) => i.id === itemId))
  const to = l.sections.find((s) => s.id === toSectionId)
  if (!from || !to || !holdsItems(to)) return l
  const item = from.items.find((i) => i.id === itemId)!
  const sections = l.sections.map((s) => ({ ...s, items: s.items.filter((i) => i.id !== itemId) }))
  const target = sections.find((s) => s.id === toSectionId)!
  if (target.items.some((i) => i.kind === item.kind && i.target === item.target)) return l
  target.items.splice(Math.max(0, Math.min(index, target.items.length)), 0, item)
  return { ...l, sections }
}

/** Modules that were deleted leave their shortcuts behind: drop those when drawing. */
export function visibleItems(s: SidebarSection, moduleExists: (id: string) => boolean): SidebarItem[] {
  return s.items.filter((i) => !i.hidden && (i.kind !== 'module' || moduleExists(i.target)))
}
