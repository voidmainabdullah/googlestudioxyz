import { DndContext, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core'
import { SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { GripVertical, Plus, X } from 'lucide-react'
import { Input, Select, Switch } from '#/components/ui/controls'
import { Button } from '#/components/ui/Button'
import { cn, uid } from '#/utils/id'
import { moveField, orderFields, type ViewField, type ViewFilter, type ViewFilterOp, type ViewSort, type ViewState } from '#/lib/views'

function FieldRow<T>({ f, shown, locked, onToggle }: { f: ViewField<T>; shown: boolean; locked: boolean; onToggle: (v: boolean) => void }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: f.id })
  return (
    <li ref={setNodeRef} style={{ transform: CSS.Transform.toString(transform), transition }} className={cn('flex items-center gap-2 rounded-lg px-1.5 py-1 text-[13px] hover:bg-subtle', isDragging && 'relative z-10 bg-surface shadow-pop')}>
      <button type="button" aria-label={`Reorder ${f.label}`} {...attributes} {...listeners} className="cursor-grab touch-none rounded p-0.5 text-muted hover:text-fg"><GripVertical size={13} aria-hidden /></button>
      <span className={cn('min-w-0 flex-1 truncate', !shown && 'text-muted')}>{f.label}</span>
      <Switch checked={shown} disabled={locked} onChange={onToggle} aria-label={`Show ${f.label}`} />
    </li>
  )
}

/** Show / hide fields and drag them into order. The title field always shows. */
export function FieldsPanel<T>({ fields, state, titleId, patch }: { fields: ViewField<T>[]; state: ViewState; titleId: string; patch: (p: Partial<ViewState>) => void }) {
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }), useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }))
  const all = orderFields(fields, state, true)
  const ids = all.map((f) => f.id)
  const onDragEnd = (e: DragEndEvent) => {
    if (!e.over || e.active.id === e.over.id) return
    patch({ order: moveField(state.order, ids, String(e.active.id), String(e.over.id)) })
  }
  const toggle = (id: string, show: boolean) => patch({ hidden: show ? state.hidden.filter((x) => x !== id) : [...state.hidden, id] })
  return (
    <div className="w-72 p-2">
      <div className="mb-1 flex items-center justify-between px-1.5 text-xs text-muted">
        <span>Fields</span>
        <span className="flex gap-2">
          <button type="button" className="hover:text-fg" onClick={() => patch({ hidden: [] })}>Show all</button>
          <button type="button" className="hover:text-fg" onClick={() => patch({ hidden: ids.filter((i) => i !== titleId) })}>Hide all</button>
        </span>
      </div>
      <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
        <SortableContext items={ids} strategy={verticalListSortingStrategy}>
          <ul className="scroll-thin max-h-80 overflow-y-auto">
            {all.map((f) => <FieldRow key={f.id} f={f} shown={!state.hidden.includes(f.id)} locked={f.id === titleId} onToggle={(v) => toggle(f.id, v)} />)}
          </ul>
        </SortableContext>
      </DndContext>
    </div>
  )
}

const OPS: { id: ViewFilterOp; label: string; needs: boolean; kinds?: string[] }[] = [
  { id: 'contains', label: 'contains', needs: true },
  { id: 'not_contains', label: 'does not contain', needs: true },
  { id: 'is', label: 'is', needs: true },
  { id: 'is_not', label: 'is not', needs: true },
  { id: 'gt', label: 'is after / more than', needs: true, kinds: ['number', 'date'] },
  { id: 'lt', label: 'is before / less than', needs: true, kinds: ['number', 'date'] },
  { id: 'empty', label: 'is empty', needs: false },
  { id: 'not_empty', label: 'is not empty', needs: false },
]

export function FilterPanel<T>({ fields, filters, onChange }: { fields: ViewField<T>[]; filters: ViewFilter[]; onChange: (f: ViewFilter[]) => void }) {
  const set = (id: string, p: Partial<ViewFilter>) => onChange(filters.map((f) => (f.id === id ? { ...f, ...p } : f)))
  return (
    <div className="w-[26rem] max-w-[90vw] space-y-2 p-3">
      {filters.length === 0 && <p className="text-[13px] text-muted">No filters. Showing everything.</p>}
      {filters.map((flt) => {
        const f = fields.find((x) => x.id === flt.fieldId)
        const ops = OPS.filter((o) => !o.kinds || (f && o.kinds.includes(f.kind)))
        const op = OPS.find((o) => o.id === flt.op)
        return (
          <div key={flt.id} className="flex flex-wrap items-center gap-1.5">
            <Select aria-label="Field" value={flt.fieldId} onChange={(e) => set(flt.id, { fieldId: e.target.value, value: '' })} className="w-32" items={fields.map((x) => ({ value: x.id, label: x.label }))} searchable />
            <Select aria-label="Condition" value={flt.op} onChange={(e) => set(flt.id, { op: e.target.value as ViewFilterOp })} className="w-36" items={ops.map((o) => ({ value: o.id, label: o.label }))} />
            {op?.needs && (f?.options && (flt.op === 'is' || flt.op === 'is_not')
              ? <Select aria-label="Value" value={flt.value ?? ''} onChange={(e) => set(flt.id, { value: e.target.value })} className="min-w-28 flex-1" items={f.options.map((o) => ({ value: o.id, label: o.label }))} placeholder="Choose…" />
              : <Input aria-label="Value" type={f?.kind === 'date' ? 'date' : f?.kind === 'number' ? 'number' : 'text'} value={flt.value ?? ''} onChange={(e) => set(flt.id, { value: e.target.value })} className="h-8 min-w-24 flex-1 text-[13px]" placeholder="Value" />)}
            <button type="button" aria-label="Remove filter" onClick={() => onChange(filters.filter((x) => x.id !== flt.id))} className="rounded p-1 text-muted hover:bg-subtle hover:text-fg"><X size={14} aria-hidden /></button>
          </div>
        )
      })}
      <div className="flex justify-between pt-1">
        <Button size="sm" variant="ghost" icon="Plus" disabled={!fields.length} onClick={() => onChange([...filters, { id: uid('flt'), fieldId: fields[0]!.id, op: 'contains', value: '' }])}>Add filter</Button>
        {filters.length > 0 && <Button size="sm" variant="ghost" onClick={() => onChange([])}>Clear all</Button>}
      </div>
    </div>
  )
}

export function SortPanel<T>({ fields, sorts, onChange }: { fields: ViewField<T>[]; sorts: ViewSort[]; onChange: (s: ViewSort[]) => void }) {
  const set = (i: number, p: Partial<ViewSort>) => onChange(sorts.map((s, j) => (j === i ? { ...s, ...p } : s)))
  const free = fields.filter((f) => !sorts.some((s) => s.fieldId === f.id))
  return (
    <div className="w-80 max-w-[90vw] space-y-2 p-3">
      {sorts.length === 0 && <p className="text-[13px] text-muted">No sort. Rows keep their natural order.</p>}
      {sorts.map((s, i) => (
        <div key={s.fieldId} className="flex items-center gap-1.5">
          <span className="w-10 text-xs text-muted">{i === 0 ? 'Sort' : 'then'}</span>
          <Select aria-label="Sort field" value={s.fieldId} onChange={(e) => set(i, { fieldId: e.target.value })} className="min-w-0 flex-1" items={fields.filter((f) => f.id === s.fieldId || free.includes(f)).map((f) => ({ value: f.id, label: f.label }))} searchable />
          <Select aria-label="Direction" value={s.dir} onChange={(e) => set(i, { dir: e.target.value as 'asc' | 'desc' })} className="w-24" items={[{ value: 'asc', label: 'A → Z' }, { value: 'desc', label: 'Z → A' }]} />
          <button type="button" aria-label="Remove sort" onClick={() => onChange(sorts.filter((_, j) => j !== i))} className="rounded p-1 text-muted hover:bg-subtle hover:text-fg"><X size={14} aria-hidden /></button>
        </div>
      ))}
      {free.length > 0 && (
        <button type="button" onClick={() => onChange([...sorts, { fieldId: free[0]!.id, dir: 'asc' }])} className="flex items-center gap-1 rounded-lg px-2 py-1 text-[13px] text-muted hover:bg-subtle hover:text-fg"><Plus size={13} aria-hidden /> Add sort</button>
      )}
    </div>
  )
}
