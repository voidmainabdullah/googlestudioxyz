import type { LayoutKind, SavedView, ViewField, ViewFilter, ViewPrefsValue, ViewSetConfig, ViewSort, ViewState } from './types'

export const LAYOUT_META: Record<LayoutKind, { label: string; icon: string }> = {
  table: { label: 'Table', icon: 'Table2' },
  list: { label: 'List', icon: 'LayoutList' },
  kanban: { label: 'Kanban', icon: 'KanbanSquare' },
  card: { label: 'Cards', icon: 'Grid2x2' },
  gallery: { label: 'Gallery', icon: 'GalleryHorizontal' },
}

const EMPTY = Symbol('empty')

export function fieldText<T>(f: ViewField<T>, row: T): string {
  if (f.text) return f.text(row)
  const v = f.get(row)
  if (v == null) return ''
  if (Array.isArray(v)) return v.map((x) => f.options?.find((o) => o.id === String(x))?.label ?? String(x)).join(', ')
  if ((f.kind === 'choice' || f.kind === 'user') && f.options) return f.options.find((o) => o.id === String(v))?.label ?? String(v)
  if (typeof v === 'boolean') return v ? 'Yes' : 'No'
  return String(v)
}

const isEmptyValue = (v: unknown) => v == null || v === '' || (Array.isArray(v) && v.length === 0)

/** Layouts that make sense for these fields: a Kanban needs a choice or person field to make columns from. */
export function relevantLayouts<T>(fields: ViewField<T>[], wanted: LayoutKind[]): LayoutKind[] {
  const hasChoice = fields.some((f) => f.kind === 'choice' || f.kind === 'user')
  return wanted.filter((l) => l !== 'kanban' || hasChoice)
}

export function defaultViewState<T>(fields: ViewField<T>[], cfg: ViewSetConfig): ViewState {
  const layouts = relevantLayouts(fields, cfg.layouts)
  const layout = cfg.defaultLayout && layouts.includes(cfg.defaultLayout) ? cfg.defaultLayout : (layouts[0] ?? 'table')
  const board = cfg.boardField ?? fields.find((f) => f.kind === 'choice')?.id
  return {
    layout,
    order: [],
    hidden: [...(cfg.defaultHidden ?? []), ...fields.filter((f) => f.hiddenByDefault).map((f) => f.id)],
    filters: [],
    sorts: [],
    ...(layout === 'kanban' && board ? { groupBy: board } : {}),
  }
}

/** Fields in the view's order; `includeHidden` keeps hidden ones (for the fields picker). */
export function orderFields<T>(fields: ViewField<T>[], state: Pick<ViewState, 'order' | 'hidden'>, includeHidden = false): ViewField<T>[] {
  const byId = new Map(fields.map((f) => [f.id, f]))
  const ordered = [...state.order.map((id) => byId.get(id)).filter((f): f is ViewField<T> => !!f), ...fields.filter((f) => !state.order.includes(f.id))]
  return includeHidden ? ordered : ordered.filter((f) => !state.hidden.includes(f.id))
}

export function moveField(order: string[], allIds: string[], from: string, to: string): string[] {
  const full = [...order.filter((id) => allIds.includes(id)), ...allIds.filter((id) => !order.includes(id))]
  const a = full.indexOf(from)
  const b = full.indexOf(to)
  if (a < 0 || b < 0 || a === b) return full
  const next = [...full]
  next.splice(a, 1)
  next.splice(b, 0, from)
  return next
}

export function matches<T>(f: ViewField<T>, row: T, flt: ViewFilter): boolean {
  const raw = f.get(row)
  const text = fieldText(f, row).toLowerCase()
  const val = (flt.value ?? '').toLowerCase()
  switch (flt.op) {
    case 'empty': return isEmptyValue(raw)
    case 'not_empty': return !isEmptyValue(raw)
    case 'contains': return text.includes(val)
    case 'not_contains': return !text.includes(val)
    case 'is':
      if (Array.isArray(raw)) return raw.map(String).includes(flt.value ?? '')
      return String(raw ?? '').toLowerCase() === val || text === val
    case 'is_not':
      if (Array.isArray(raw)) return !raw.map(String).includes(flt.value ?? '')
      return String(raw ?? '').toLowerCase() !== val && text !== val
    case 'gt':
    case 'lt': {
      const a = f.kind === 'date' ? Date.parse(String(raw ?? '')) : Number(raw)
      const b = f.kind === 'date' ? Date.parse(flt.value ?? '') : Number(flt.value)
      if (Number.isNaN(a) || Number.isNaN(b) || isEmptyValue(raw)) return false
      return flt.op === 'gt' ? a > b : a < b
    }
  }
}

export function filterRows<T>(rows: T[], fields: ViewField<T>[], filters: ViewFilter[]): T[] {
  const active = filters.map((x) => ({ x, f: fields.find((f) => f.id === x.fieldId) })).filter((p) => p.f && (p.x.op === 'empty' || p.x.op === 'not_empty' || (p.x.value ?? '') !== ''))
  if (!active.length) return rows
  return rows.filter((r) => active.every(({ x, f }) => matches(f!, r, x)))
}

export function searchRows<T>(rows: T[], fields: ViewField<T>[], q: string): T[] {
  const terms = q.trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (!terms.length) return rows
  return rows.filter((r) => {
    const hay = fields.map((f) => fieldText(f, r)).join(' \u0000 ').toLowerCase()
    return terms.every((t) => hay.includes(t))
  })
}

function sortKey<T>(f: ViewField<T>, row: T): number | string | typeof EMPTY {
  const raw = f.get(row)
  if (isEmptyValue(raw)) return EMPTY
  if (f.kind === 'number') return Number(raw)
  if (f.kind === 'date') { const t = Date.parse(String(raw)); return Number.isNaN(t) ? EMPTY : t }
  if (f.kind === 'boolean') return raw ? 1 : 0
  if (f.kind === 'choice' && f.options) { const i = f.options.findIndex((o) => o.id === String(raw)); return i < 0 ? fieldText(f, row).toLowerCase() : i }
  return fieldText(f, row).toLowerCase()
}

/** Stable multi-key sort; empty values always last. */
export function sortRows<T>(rows: T[], fields: ViewField<T>[], sorts: ViewSort[]): T[] {
  const keys = sorts.map((s) => ({ s, f: fields.find((f) => f.id === s.fieldId) })).filter((k) => k.f)
  if (!keys.length) return rows
  return rows
    .map((r, i) => ({ r, i, k: keys.map(({ f }) => sortKey(f!, r)) }))
    .sort((a, b) => {
      for (let j = 0; j < keys.length; j++) {
        const x = a.k[j]!
        const y = b.k[j]!
        if (x === y) continue
        if (x === EMPTY) return 1
        if (y === EMPTY) return -1
        const c = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), undefined, { numeric: true })
        if (c) return keys[j]!.s.dir === 'desc' ? -c : c
      }
      return a.i - b.i
    })
    .map((x) => x.r)
}

export interface RowGroup<T> {
  id: string
  label: string
  color?: string
  rows: T[]
}

export const NO_VALUE = '__none'

/**
 * Groups rows by a field. Choice-like fields keep every option as a group (even empty ones, so a Kanban shows all its
 * columns) in option order; "No value" comes first when anything lacks one. Other fields group by their text.
 */
export function groupRows<T>(rows: T[], field: ViewField<T> | undefined, opts: { keepEmpty?: boolean } = {}): RowGroup<T>[] {
  if (!field) return [{ id: 'all', label: 'All', rows }]
  const groups = new Map<string, RowGroup<T>>()
  const none: RowGroup<T> = { id: NO_VALUE, label: 'No value', rows: [] }
  if (field.options && (field.kind === 'choice' || field.kind === 'user' || field.kind === 'multi')) {
    for (const o of field.options) groups.set(o.id, { id: o.id, label: o.label, ...(o.color ? { color: o.color } : {}), rows: [] })
  }
  for (const r of rows) {
    const raw = field.get(r)
    const ids = Array.isArray(raw) ? raw.map(String) : isEmptyValue(raw) ? [] : [field.kind === 'choice' || field.kind === 'user' ? String(raw) : fieldText(field, r)]
    if (!ids.length) { none.rows.push(r); continue }
    for (const id of ids) {
      if (!groups.has(id)) groups.set(id, { id, label: field.options?.find((o) => o.id === id)?.label ?? id, rows: [] })
      groups.get(id)!.rows.push(r)
    }
  }
  const list = [...groups.values()].filter((g) => opts.keepEmpty || g.rows.length)
  return none.rows.length ? [none, ...list] : list
}

export function applyView<T>(rows: T[], fields: ViewField<T>[], state: ViewState, search = ''): T[] {
  return sortRows(filterRows(searchRows(rows, fields, search), fields, state.filters), fields, state.sorts)
}

// ---------------------------------------------------------------- saved views

export const emptyPrefs = (): ViewPrefsValue => ({ views: [], activeId: null, draft: null })

/** Repairs a stored value so a bad write never breaks the page. */
export function normalizePrefs(raw: unknown): ViewPrefsValue {
  if (!raw || typeof raw !== 'object') return emptyPrefs()
  const o = raw as Partial<ViewPrefsValue>
  const views = Array.isArray(o.views) ? o.views.filter((v): v is SavedView => !!v && typeof v.id === 'string' && typeof v.name === 'string' && !!v.state && typeof v.state === 'object').map((v) => ({ ...v, state: normalizeState(v.state) })) : []
  const activeId = typeof o.activeId === 'string' && views.some((v) => v.id === o.activeId) ? o.activeId : null
  return { views, activeId, draft: o.draft ? normalizeState(o.draft) : null }
}

const LAYOUTS: LayoutKind[] = ['table', 'list', 'kanban', 'card', 'gallery']

export function normalizeState(s: Partial<ViewState>): ViewState {
  const arr = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
  return {
    layout: LAYOUTS.includes(s.layout as LayoutKind) ? (s.layout as LayoutKind) : 'table',
    order: arr(s.order),
    hidden: arr(s.hidden),
    filters: Array.isArray(s.filters) ? s.filters.filter((f) => f && typeof f.fieldId === 'string' && typeof f.op === 'string') : [],
    sorts: Array.isArray(s.sorts) ? s.sorts.filter((x) => x && typeof x.fieldId === 'string' && (x.dir === 'asc' || x.dir === 'desc')) : [],
    ...(typeof s.groupBy === 'string' && s.groupBy ? { groupBy: s.groupBy } : {}),
    ...(s.widths && typeof s.widths === 'object' ? { widths: s.widths } : {}),
  }
}

/** The state on screen: the draft, else the active saved view, else the default. */
export function currentState(p: ViewPrefsValue, fallback: ViewState): ViewState {
  return p.draft ?? p.views.find((v) => v.id === p.activeId)?.state ?? fallback
}

export function isDirty(p: ViewPrefsValue): boolean {
  return p.draft !== null
}

/** Keys the server accepts: lowercase letters, digits and `_.:-`. */
export const viewPrefsKey = (id: string) => `views.${id.toLowerCase().replace(/[^a-z0-9_.:-]/g, '-')}`.slice(0, 160)
