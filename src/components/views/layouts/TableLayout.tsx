import { Fragment, useState } from 'react'
import { DndContext, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core'
import { SortableContext, horizontalListSortingStrategy, sortableKeyboardCoordinates, useSortable } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { ArrowDown, ArrowUp, GripVertical } from 'lucide-react'
import { cn } from '#/utils/id'
import { groupRows, moveField, type ViewField } from '#/lib/views'
import type { LayoutProps } from './layoutProps'
import { Cell, RowActions, RowTitle } from './RowParts'
import { InlineText } from '#/components/fields/InlineText'
import { cleanLabel } from '#/components/fields/inlineEdit'

const PAGE = 100

function HeaderCell<T>({ field, sort, onSort, onRename, title }: { field: ViewField<T>; sort?: 'asc' | 'desc'; onSort: () => void; onRename?: (label: string) => void; title?: boolean }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: field.id })
  return (
    <th ref={setNodeRef} scope="col" style={{ transform: CSS.Translate.toString(transform), transition }} aria-sort={sort === 'asc' ? 'ascending' : sort === 'desc' ? 'descending' : 'none'}
      className={cn('group/th h-9 whitespace-nowrap border-b border-line bg-surface px-2 text-left text-[12px] font-medium text-muted', title && 'sticky left-0 z-[2] min-w-56', isDragging && 'relative z-10 bg-subtle shadow-pop')}
    >
      <span className="flex items-center gap-1">
        <button type="button" aria-label={`Move column ${field.label}`} {...attributes} {...listeners} className="cursor-grab touch-none rounded p-0.5 text-muted-2 opacity-0 group-hover/th:opacity-100 focus-visible:opacity-100">
          <GripVertical size={12} aria-hidden />
        </button>
        {onRename && <InlineText value={field.label} label={`Rename field ${field.label}`} title="Click to rename" inputClassName="h-6 text-xs font-medium" onSave={(v) => { if (cleanLabel(v)) onRename(cleanLabel(v)) }} />}
        <button type="button" onClick={onSort} className={cn('flex min-w-0 items-center gap-1 hover:text-fg', onRename && 'min-h-4 min-w-4 flex-1')} title={`Sort by ${field.label}`} aria-label={onRename ? `Sort by ${field.label}` : undefined}>
          {!onRename && <span className="truncate">{field.label}</span>}
          {sort === 'asc' && <ArrowUp size={12} aria-hidden />}
          {sort === 'desc' && <ArrowDown size={12} aria-hidden />}
        </button>
      </span>
    </th>
  )
}

/** Rows and columns: drag a header to reorder, click it to sort, edit cells in place. */
export function TableLayout<T>({ adapter, rows, fields, state, patch, groupField, preview }: LayoutProps<T>) {
  const [limit, setLimit] = useState(PAGE)
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }), useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }))
  const titleId = adapter.config.titleField
  const cols = [...fields.filter((f) => f.id === titleId), ...fields.filter((f) => f.id !== titleId)]
  const onDragEnd = (e: DragEndEvent) => {
    if (!e.over || e.active.id === e.over.id) return
    patch({ order: moveField(state.order, adapter.fields.map((f) => f.id), String(e.active.id), String(e.over.id)) })
  }
  const toggleSort = (id: string) => {
    const cur = state.sorts.find((s) => s.fieldId === id)
    patch({ sorts: !cur ? [{ fieldId: id, dir: 'asc' }] : cur.dir === 'asc' ? [{ fieldId: id, dir: 'desc' }] : [] })
  }
  const groups = groupField ? groupRows(rows, groupField) : [{ id: 'all', label: '', rows }]
  let budget = limit
  return (
    <div className="scroll-thin overflow-x-auto rounded-xl border border-line bg-surface">
      <table className="w-full border-separate border-spacing-0 text-[13px]">
        <thead className="sticky top-0 z-[3]">
          <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
            <SortableContext items={cols.map((f) => f.id)} strategy={horizontalListSortingStrategy}>
              <tr>
                {cols.map((f) => <HeaderCell key={f.id} field={f} title={f.id === titleId} sort={state.sorts.find((s) => s.fieldId === f.id)?.dir} onSort={() => toggleSort(f.id)} onRename={adapter.onRenameField ? (label) => adapter.onRenameField!(f.id, label) : undefined} />)}
                <th scope="col" className="w-16 border-b border-line bg-surface"><span className="sr-only">Actions</span></th>
              </tr>
            </SortableContext>
          </DndContext>
        </thead>
        <tbody>
          {groups.map((g) => {
            const shown = g.rows.slice(0, Math.max(0, budget))
            budget -= shown.length
            return (
              <Fragment key={g.id}>
                {groupField && (
                  <tr><th colSpan={cols.length + 1} scope="colgroup" className="border-b border-line bg-subtle/60 px-3 py-1.5 text-left text-[12px] font-medium">
                    <span className="inline-flex items-center gap-1.5">{g.color && <span className="size-2 rounded-full" style={{ background: g.color }} />}{g.label}<span className="text-muted-2 tabular-nums">{g.rows.length}</span></span>
                  </th></tr>
                )}
                {shown.map((r) => (
                  <tr key={adapter.rowId(r)} className="group/row hover:bg-subtle/50">
                    {cols.map((f) => (
                      <td key={f.id} className={cn('h-10 max-w-72 border-b border-line px-2 align-middle', f.id === titleId && 'sticky left-0 z-[1] bg-surface group-hover/row:bg-subtle')}>
                        {f.id === titleId ? <RowTitle adapter={adapter} row={r} fields={adapter.fields} preview={preview} /> : <div className="truncate"><Cell adapter={adapter} field={f} row={r} /></div>}
                      </td>
                    ))}
                    <td className="border-b border-line px-1 text-right"><RowActions adapter={adapter} row={r} preview={preview} className="justify-end" /></td>
                  </tr>
                ))}
              </Fragment>
            )
          })}
        </tbody>
      </table>
      {rows.length > limit && (
        <button type="button" onClick={() => setLimit((l) => l + PAGE)} className="w-full py-2 text-center text-xs font-medium text-link hover:bg-subtle">Show more ({rows.length - limit})</button>
      )}
    </div>
  )
}
