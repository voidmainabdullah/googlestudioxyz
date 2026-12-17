import type { ReactNode } from 'react'
import type { ViewField, ViewSetConfig } from '#/lib/views'

/** What a data source hands the view system: rows, fields, and how to draw / edit / act on them. */
export interface ViewAdapter<T> {
  /** unique per data set; saved views are stored under it */
  id: string
  /** what a row is called ("deal", "document") */
  noun: string
  rows: T[]
  rowId: (row: T) => string
  fields: ViewField<T>[]
  config: ViewSetConfig
  /** a field's display (falls back to its text) */
  renderValue?: (field: ViewField<T>, row: T) => ReactNode
  /** an inline editor for a cell; return null when the field can't be edited here */
  renderEditor?: (field: ViewField<T>, row: T) => ReactNode | null
  /** rename a field's label in place (its id stays); absent when the data set's fields cannot be renamed */
  onRenameField?: (fieldId: string, label: string) => void
  /** a small leading visual for the row (favicon, file icon, avatar) */
  renderLead?: (row: T) => ReactNode
  /** the gallery picture */
  imageOf?: (row: T) => string | undefined
  /** the row's three-dot quick actions */
  renderActions?: (row: T) => ReactNode
  /** open the full record */
  onOpen?: (row: T) => void
  /** move a row into another group (Kanban drop); return false to refuse */
  onMove?: (row: T, fieldId: string, groupId: string) => boolean | void
  /** add a row, optionally prefilled into a group */
  onAdd?: (prefill?: { fieldId: string; value: string }) => void
  canAdd?: boolean
  /** "Setup required" or other notice drawn above the view */
  notice?: ReactNode
}
