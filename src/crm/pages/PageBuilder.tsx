import { useMemo, useState, type ReactNode } from 'react'
import { closestCenter, DndContext, DragOverlay, KeyboardSensor, PointerSensor, useDraggable, useDroppable, useSensor, useSensors, type DragEndEvent, type DragStartEvent } from '@dnd-kit/core'
import { rectSortingStrategy, SortableContext, sortableKeyboardCoordinates, useSortable } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { ArrowDown, ArrowUp, GripVertical, Plus, Trash2, X } from 'lucide-react'
import type { Field, Module } from '#/types'
import { FIELD_TYPE_MAP } from '#/utils/fieldTypes'
import { cn, uid } from '#/utils/id'
import { confirmDialog, toast } from '#/utils/toast'
import { Modal } from '#/components/ui/Modal'
import { Button } from '#/components/ui/Button'
import { Field as FormField, Input, SearchInput, Switch } from '#/components/ui/controls'
import { Segmented } from '#/components/ui/misc'
import { Icon } from '#/components/ui/Icon'
import type { CustomPage, PageSection } from '../types'
import { cleanSections, saveCustomPage } from './store'

/** Pure: move field `fieldId` to `sectionId` at `index` (removing it from wherever it was). */
export function placeField(sections: PageSection[], fieldId: string, sectionId: string, index: number): PageSection[] {
  const stripped = sections.map((s) => ({ ...s, fieldIds: s.fieldIds.filter((f) => f !== fieldId) }))
  return stripped.map((s) => {
    if (s.id !== sectionId) return s
    const ids = [...s.fieldIds]
    ids.splice(Math.max(0, Math.min(index, ids.length)), 0, fieldId)
    return { ...s, fieldIds: ids }
  })
}

function PaletteItem({ field, onAdd }: { field: Field; onAdd: () => void }) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({ id: `p:${field.id}` })
  return (
    <div ref={setNodeRef} className={cn('flex items-center gap-2 rounded-lg border border-line bg-surface px-2 py-1.5 text-[13px]', isDragging && 'opacity-40')}>
      <button type="button" aria-label={`Drag ${field.label}`} className="cursor-grab touch-none text-muted/60 hover:text-fg" {...attributes} {...listeners}><GripVertical size={14} /></button>
      <Icon name={FIELD_TYPE_MAP[field.type]?.icon ?? 'Type'} size={14} className="text-link" />
      <span className="min-w-0 flex-1 truncate">{field.label}</span>
      <button type="button" aria-label={`Add ${field.label}`} onClick={onAdd} className="rounded p-0.5 text-muted hover:bg-subtle hover:text-link"><Plus size={14} /></button>
    </div>
  )
}

function PlacedField({ field, onRemove }: { field: Field; onRemove: () => void }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: `f:${field.id}` })
  return (
    <div ref={setNodeRef} style={{ transform: CSS.Transform.toString(transform), transition }} className={cn('group flex items-center gap-2 rounded-lg border border-line bg-surface px-2 py-2', isDragging && 'opacity-50 shadow-pop')}>
      <button type="button" aria-label={`Move ${field.label}`} className="cursor-grab touch-none text-muted/60 hover:text-fg" {...attributes} {...listeners}><GripVertical size={15} /></button>
      <Icon name={FIELD_TYPE_MAP[field.type]?.icon ?? 'Type'} size={14} className="text-link" />
      <div className="min-w-0 flex-1">
        <div className="truncate text-[13px] font-medium">{field.label}</div>
        <div className="truncate text-[11px] text-muted">{FIELD_TYPE_MAP[field.type]?.label ?? field.type}</div>
      </div>
      <button type="button" aria-label={`Remove ${field.label} from the page`} onClick={onRemove} className="rounded p-1 text-muted opacity-60 group-hover:opacity-100 hover:bg-danger/10 hover:text-danger"><X size={13} /></button>
    </div>
  )
}

function SectionDrop({ id, active, children, onFocus }: { id: string; active: boolean; children: ReactNode; onFocus: () => void }) {
  const { setNodeRef, isOver } = useDroppable({ id: `sec:${id}` })
  return <section ref={setNodeRef} onClickCapture={onFocus} className={cn('rounded-xl border bg-subtle/40 p-3 transition', isOver ? 'border-primary' : active ? 'border-line-strong' : 'border-line')}>{children}</section>
}

/** Edit one custom page: name, sections (title, columns, collapsed), and which fields go where — by drag and drop or the + buttons. */
export function PageBuilder({ page, module, onClose }: { page: CustomPage; module: Module; onClose: () => void }) {
  const [name, setName] = useState(page.name)
  const [sections, setSections] = useState<PageSection[]>(() => cleanSections(page.sections, module))
  const [activeSec, setActiveSec] = useState(sections[0]?.id ?? '')
  const [q, setQ] = useState('')
  const [dragging, setDragging] = useState<string | null>(null)
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }), useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }))
  const byId = useMemo(() => new Map(module.fields.map((f) => [f.id, f])), [module.fields])
  const placed = new Set(sections.flatMap((s) => s.fieldIds))
  const available = module.fields.filter((f) => !placed.has(f.id) && f.label.toLowerCase().includes(q.toLowerCase())).sort((a, b) => a.order - b.order)

  const patch = (id: string, p: Partial<PageSection>) => setSections((ss) => ss.map((s) => (s.id === id ? { ...s, ...p } : s)))
  const addSection = () => {
    const s: PageSection = { id: uid('sec'), title: 'New section', columns: 2, fieldIds: [] }
    setSections((ss) => [...ss, s])
    setActiveSec(s.id)
  }
  const move = (i: number, d: -1 | 1) => setSections((ss) => {
    const j = i + d
    if (j < 0 || j >= ss.length) return ss
    const n = [...ss]
    ;[n[i], n[j]] = [n[j]!, n[i]!]
    return n
  })
  const addField = (fieldId: string) => {
    setSections((ss) => {
      const target = ss.find((s) => s.id === activeSec) ?? ss[0]
      if (!target) {
        const s: PageSection = { id: uid('sec'), title: 'Details', columns: 2, fieldIds: [fieldId] }
        setActiveSec(s.id)
        return [s]
      }
      return placeField(ss, fieldId, target.id, target.fieldIds.length)
    })
  }

  const onStart = (e: DragStartEvent) => setDragging(String(e.active.id).slice(2))
  const onEnd = (e: DragEndEvent) => {
    setDragging(null)
    const fieldId = String(e.active.id).slice(2)
    const over = e.over ? String(e.over.id) : null
    if (!over) return
    if (over.startsWith('sec:')) {
      const sid = over.slice(4)
      const sec = sections.find((s) => s.id === sid)
      if (sec) setSections((ss) => placeField(ss, fieldId, sid, sec.fieldIds.filter((f) => f !== fieldId).length))
      return
    }
    if (over.startsWith('f:')) {
      const overId = over.slice(2)
      if (overId === fieldId) return
      const sec = sections.find((s) => s.fieldIds.includes(overId))
      if (!sec) return
      const from = sec.fieldIds.indexOf(fieldId)
      const to = sec.fieldIds.indexOf(overId)
      // dropping below an item in the same section lands after it, like a normal sortable list
      const index = from >= 0 && from < to ? to : sec.fieldIds.filter((f) => f !== fieldId).indexOf(overId)
      setSections((ss) => placeField(ss, fieldId, sec.id, index))
    }
  }

  const save = () => {
    if (!name.trim()) return void toast.warning('Give the page a name')
    saveCustomPage(page.id, { name: name.trim(), sections: sections.map((s) => ({ ...s, title: s.title.trim() || 'Untitled section' })) })
    toast.success('Page saved', name.trim())
    onClose()
  }
  const close = async () => {
    const dirty = name !== page.name || JSON.stringify(sections) !== JSON.stringify(cleanSections(page.sections, module))
    if (dirty && !(await confirmDialog({ title: 'Discard changes to this page?', confirmLabel: 'Discard', danger: true }))) return
    onClose()
  }

  return (
    <Modal open onClose={() => void close()} size="xl" title={`Edit page · ${module.name}`} description="Pick fields, drag them into sections and order them. Values always come from the record and edits save back to it."
      footer={<><Button onClick={() => void close()}>Cancel</Button><Button variant="primary" onClick={save}>Save page</Button></>}>
      <DndContext sensors={sensors} collisionDetection={closestCenter} onDragStart={onStart} onDragEnd={onEnd} onDragCancel={() => setDragging(null)}>
        <div className="grid gap-4 md:grid-cols-[240px_1fr]">
          <aside className="space-y-2">
            <FormField label="Page name"><Input value={name} onChange={(e) => setName(e.target.value)} /></FormField>
            <div className="pt-1 text-xs font-semibold tracking-wider text-muted uppercase">Fields</div>
            <SearchInput value={q} onChange={setQ} placeholder="Find a field…" />
            <div className="scroll-thin max-h-[50vh] space-y-1 overflow-y-auto pr-1">
              {available.length === 0 ? <p className="py-3 text-center text-xs text-muted">{q ? 'No match.' : 'Every field is on the page.'}</p> : available.map((f) => <PaletteItem key={f.id} field={f} onAdd={() => addField(f.id)} />)}
            </div>
            {available.length > 0 && <Button size="xs" variant="ghost" onClick={() => { for (const f of available) addField(f.id) }}>Add all to the selected section</Button>}
          </aside>
          <div className="space-y-3">
            {sections.map((s, i) => (
              <SectionDrop key={s.id} id={s.id} active={s.id === activeSec} onFocus={() => setActiveSec(s.id)}>
                <div className="mb-2 flex flex-wrap items-center gap-2">
                  <Input aria-label="Section title" value={s.title} onChange={(e) => patch(s.id, { title: e.target.value })} className="h-8 max-w-[240px] flex-1 font-medium" />
                  <Segmented value={String(s.columns) as '1' | '2' | '3'} onChange={(v) => patch(s.id, { columns: Number(v) as 1 | 2 | 3 })} options={[{ id: '1', label: '1 col' }, { id: '2', label: '2 col' }, { id: '3', label: '3 col' }]} />
                  <Switch checked={!!s.collapsed} onChange={(v) => patch(s.id, { collapsed: v })} label="Start collapsed" />
                  <span className="ml-auto flex items-center gap-0.5">
                    <button type="button" aria-label="Move section up" disabled={i === 0} onClick={() => move(i, -1)} className="rounded p-1 text-muted hover:bg-subtle disabled:opacity-30"><ArrowUp size={14} /></button>
                    <button type="button" aria-label="Move section down" disabled={i === sections.length - 1} onClick={() => move(i, 1)} className="rounded p-1 text-muted hover:bg-subtle disabled:opacity-30"><ArrowDown size={14} /></button>
                    <button type="button" aria-label="Delete section" onClick={() => setSections((ss) => ss.filter((x) => x.id !== s.id))} className="rounded p-1 text-muted hover:bg-danger/10 hover:text-danger"><Trash2 size={14} /></button>
                  </span>
                </div>
                <SortableContext items={s.fieldIds.map((id) => `f:${id}`)} strategy={rectSortingStrategy}>
                  <div className={cn('grid min-h-12 gap-1.5', s.columns === 2 && 'sm:grid-cols-2', s.columns === 3 && 'sm:grid-cols-3')}>
                    {s.fieldIds.map((id) => byId.get(id)).filter(Boolean).map((f) => <PlacedField key={f!.id} field={f!} onRemove={() => patch(s.id, { fieldIds: s.fieldIds.filter((x) => x !== f!.id) })} />)}
                    {s.fieldIds.length === 0 && <p className="col-span-full rounded-lg border border-dashed border-line py-3 text-center text-xs text-muted">Drag fields here, or select this section and press + on a field.</p>}
                  </div>
                </SortableContext>
              </SectionDrop>
            ))}
            <Button icon="Plus" onClick={addSection}>Add section</Button>
          </div>
        </div>
        <DragOverlay>{dragging && byId.get(dragging) ? <div className="rounded-lg border border-primary bg-surface px-3 py-2 text-[13px] font-medium shadow-pop">{byId.get(dragging)!.label}</div> : null}</DragOverlay>
      </DndContext>
    </Modal>
  )
}
