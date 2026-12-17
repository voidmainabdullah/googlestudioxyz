/**
 * The generic view system: any list of rows plus a description of its fields can be shown as a Table, List, Kanban,
 * Card or Gallery layout, with field show/hide/reorder, filter, sort, group and saved views. Nothing here knows about
 * CRM modules; module records use `RecordsView`, which offers only the views in `relevantViewTypes(module)`.
 */
export type LayoutKind = 'table' | 'list' | 'kanban' | 'card' | 'gallery'

export type ViewFieldKind = 'text' | 'number' | 'date' | 'choice' | 'multi' | 'boolean' | 'url' | 'user' | 'image' | 'other'

export interface ViewOption {
  id: string
  label: string
  color?: string
}

export interface ViewField<T> {
  id: string
  label: string
  kind: ViewFieldKind
  /** choice / multi / user: the values a field can take (Kanban columns, group headings, filter pickers) */
  options?: ViewOption[]
  /** the raw value (choice: option id; multi: option ids; date: ISO string) */
  get: (row: T) => unknown
  /** plain text used for search, sort and hover details; defaults to a string of `get` */
  text?: (row: T) => string
  /** inline editing is possible on this field */
  editable?: boolean
  /** never offered as a column (still searchable) */
  hiddenByDefault?: boolean
}

export type ViewFilterOp = 'contains' | 'not_contains' | 'is' | 'is_not' | 'gt' | 'lt' | 'empty' | 'not_empty'

export interface ViewFilter {
  id: string
  fieldId: string
  op: ViewFilterOp
  value?: string
}

export interface ViewSort {
  fieldId: string
  dir: 'asc' | 'desc'
}

/** Everything about how one view looks; this is what a saved view stores. */
export interface ViewState {
  layout: LayoutKind
  /** field ids in display order; fields not listed follow in their natural order */
  order: string[]
  hidden: string[]
  filters: ViewFilter[]
  sorts: ViewSort[]
  groupBy?: string
  /** table column widths in px */
  widths?: Record<string, number>
}

export interface SavedView {
  id: string
  name: string
  state: ViewState
  updatedAt: string
}

/** What a view set offers for one kind of data. */
export interface ViewSetConfig {
  /** layouts offered, in the switcher's order; the first is the default unless `defaultLayout` says otherwise */
  layouts: LayoutKind[]
  defaultLayout?: LayoutKind
  titleField: string
  subtitleField?: string
  imageField?: string
  /** a choice field the Kanban groups by when the view has no group yet */
  boardField?: string
  /** fields hidden until the person shows them */
  defaultHidden?: string[]
}

export interface ViewPrefsValue {
  views: SavedView[]
  activeId: string | null
  /** unsaved changes to the active view (or the default view when no saved view is active) */
  draft: ViewState | null
}
