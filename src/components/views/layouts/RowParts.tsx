import { Eye } from 'lucide-react'
import { cn } from '#/utils/id'
import type { ViewField } from '#/lib/views'
import type { ViewAdapter } from '../adapter'
import { HoverDetails } from '../HoverDetails'
import { renderCell, titleOf } from '../QuickPreview'

/** A row's title: lead visual, hover details, opens the quick preview. */
export function RowTitle<T>({ adapter, row, fields, preview, className }: { adapter: ViewAdapter<T>; row: T; fields: ViewField<T>[]; preview: (row: T) => void; className?: string }) {
  const title = titleOf(adapter, row)
  const details = fields.filter((f) => f.id !== adapter.config.titleField)
  return (
    <span className={cn('flex min-w-0 items-center gap-2', className)}>
      {adapter.renderLead?.(row)}
      <HoverDetails row={row} fields={details} title={title} render={(f, r) => renderCell(adapter, f, r)}>
        <button type="button" onClick={(e) => { e.stopPropagation(); preview(row) }} className="block max-w-full truncate text-left font-medium text-fg hover:underline focus-visible:outline-2 focus-visible:outline-primary">
          {title}
        </button>
      </HoverDetails>
    </span>
  )
}

/** Preview + the row's three-dot actions, shown on hover (always on touch screens). */
export function RowActions<T>({ adapter, row, preview, className }: { adapter: ViewAdapter<T>; row: T; preview: (row: T) => void; className?: string }) {
  return (
    <span onClick={(e) => e.stopPropagation()} onPointerDown={(e) => e.stopPropagation()} className={cn('flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover/row:opacity-100 focus-within:opacity-100 [@media(hover:none)]:opacity-100', className)}>
      <button type="button" aria-label="Quick preview" title="Quick preview" onClick={() => preview(row)} className="rounded-md p-1 text-muted hover:bg-subtle hover:text-fg focus-visible:outline-2 focus-visible:outline-primary">
        <Eye size={14} aria-hidden />
      </button>
      {adapter.renderActions?.(row)}
    </span>
  )
}

export function Cell<T>({ adapter, field, row }: { adapter: ViewAdapter<T>; field: ViewField<T>; row: T }) {
  const editor = field.editable ? adapter.renderEditor?.(field, row) : null
  return <>{editor ?? renderCell(adapter, field, row)}</>
}
