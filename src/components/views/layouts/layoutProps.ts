import type { ViewField, ViewState } from '#/lib/views'
import type { ViewAdapter } from '../adapter'

export interface LayoutProps<T> {
  adapter: ViewAdapter<T>
  /** filtered, searched and sorted */
  rows: T[]
  /** visible fields in display order */
  fields: ViewField<T>[]
  state: ViewState
  patch: (p: Partial<ViewState>) => void
  /** the field rows are grouped by (Kanban columns, list / table sections) */
  groupField?: ViewField<T>
  preview: (row: T) => void
}
