import { Fragment, useEffect, useState } from 'react'
import { DndContext, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core'
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { GripVertical, Pin, PinOff, RotateCcw } from 'lucide-react'
import { Modal } from '#/components/ui/Modal'
import { Button } from '#/components/ui/Button'
import { Select, Switch, SearchInput } from '#/components/ui/controls'
import { Icon } from '#/components/ui/Icon'
import { PrefSyncNotice } from '#/components/prefs/PrefSyncNotice'
import { ACTION_GROUPS, searchActions, type ContextKind, type ResolvedAction } from '#/lib/actions'
import { cn } from '#/utils/id'
import { useActionPrefs } from './useActionPrefs'

const KINDS: { id: ContextKind; label: string }[] = [
  { id: 'contact', label: 'Contacts' },
  { id: 'company', label: 'Companies' },
  { id: 'deal', label: 'Deals' },
  { id: 'invoice', label: 'Invoices' },
  { id: 'quote', label: 'Quotes' },
  { id: 'contract', label: 'Contracts' },
  { id: 'document', label: 'Documents' },
  { id: 'task', label: 'Tasks' },
  { id: 'meeting', label: 'Meetings' },
  { id: 'ticket', label: 'Tickets' },
  { id: 'product', label: 'Products' },
  { id: 'record', label: 'Other modules' },
]

export const kindLabel = (k: ContextKind) => KINDS.find((x) => x.id === k)?.label ?? 'Records'

function Row({ a, onToggle, onPin, dragDisabled }: { a: ResolvedAction; onToggle: (v: boolean) => void; onPin: () => void; dragDisabled: boolean }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: a.id, disabled: dragDisabled })
  const group = ACTION_GROUPS.find((g) => g.id === a.group)?.label
  return (
    <li ref={setNodeRef} style={{ transform: CSS.Transform.toString(transform), transition }} className={cn('flex items-center gap-2 rounded-lg border border-line bg-surface px-2 py-1.5 text-[13px]', isDragging && 'relative z-10 shadow-pop', !a.enabled && 'opacity-60')}>
      <button type="button" aria-label={`Reorder ${a.label}`} disabled={dragDisabled} {...attributes} {...listeners} className="cursor-grab touch-none rounded p-0.5 text-muted hover:text-fg disabled:cursor-default disabled:opacity-30">
        <GripVertical size={14} aria-hidden />
      </button>
      <Icon name={a.icon} size={14} className="text-muted" />
      <span className="min-w-0 flex-1 truncate">{a.label}</span>
      <span className="hidden shrink-0 text-[11px] text-muted-2 sm:inline">{group}</span>
      <button type="button" aria-pressed={a.pinned} aria-label={a.pinned ? `Unpin ${a.label}` : `Pin ${a.label}`} title={a.pinned ? 'Unpin' : 'Pin to the top'} onClick={onPin} disabled={!a.enabled} className={cn('rounded p-1 hover:bg-subtle disabled:opacity-30', a.pinned ? 'text-link' : 'text-muted')}>
        {a.pinned ? <Pin size={13} aria-hidden className="fill-current" /> : <PinOff size={13} aria-hidden />}
      </button>
      <Switch checked={a.enabled} onChange={onToggle} aria-label={`Show ${a.label}`} />
    </li>
  )
}

/** Choose which actions a menu shows, their order, and which are pinned; per context kind, with Reset to defaults. */
export function ActionsCustomizer({ open, onClose, kind: initialKind }: { open: boolean; onClose: () => void; kind: ContextKind }) {
  const [kind, setKind] = useState<ContextKind>(initialKind)
  const [q, setQ] = useState('')
  useEffect(() => { if (open) { setKind(initialKind); setQ('') } }, [open, initialKind])
  const { list, prefs, save, reset, customised } = useActionPrefs(kind)
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }), useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }))
  const shown = searchActions(list, q)

  const write = (next: ResolvedAction[]) => save({ order: next.map((a) => a.id), disabled: next.filter((a) => !a.enabled).map((a) => a.id), pinned: next.filter((a) => a.pinned && a.enabled).map((a) => a.id) })
  const onDragEnd = (e: DragEndEvent) => {
    if (!e.over || e.active.id === e.over.id) return
    const from = list.findIndex((a) => a.id === e.active.id)
    const to = list.findIndex((a) => a.id === e.over!.id)
    const moved = arrayMove(list, from, to)
    // dragging across the pinned boundary pins / unpins
    const pinnedCount = list.filter((a) => a.pinned).length
    const item = moved[to]!
    if (!item.pinned && to < pinnedCount) item.pinned = true
    else if (item.pinned && to >= pinnedCount) item.pinned = false
    write(moved.map((a) => ({ ...a })))
  }
  const patch = (id: string, p: Partial<ResolvedAction>) => write(list.map((a) => (a.id === id ? { ...a, ...p, ...(p.enabled === false ? { pinned: false } : {}) } : a)))

  return (
    <Modal open={open} onClose={onClose} title="Customize actions menu" description="Show, hide, reorder and pin the actions of the three-dot menu." size="md"
      footer={<>
        <Button variant="ghost" icon="RotateCcw" disabled={!customised} onClick={() => reset()}>Restore defaults</Button>
        <Button variant="primary" onClick={onClose}>Done</Button>
      </>}
    >
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-2 text-[13px]">
            <span className="text-muted">Menu for</span>
            <Select value={kind} onChange={(e) => setKind(e.target.value as ContextKind)} className="w-44">
              {KINDS.map((k) => <option key={k.id} value={k.id}>{k.label}</option>)}
            </Select>
          </label>
          <SearchInput value={q} onChange={setQ} placeholder="Find an action…" className="min-w-40 flex-1" />
        </div>
        <p className="text-xs text-muted">Pinned actions show as buttons at the top of the menu. Drag to reorder; drag above the line to pin.{prefs.disabled.length ? ` ${prefs.disabled.length} hidden.` : ''}</p>
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
          <SortableContext items={shown.map((a) => a.id)} strategy={verticalListSortingStrategy}>
            <ul className="space-y-1">
              {shown.map((a, i) => (
                <Fragment key={a.id}>
                  {!q && i > 0 && shown[i - 1]!.pinned && !a.pinned && <li role="separator" aria-label="End of pinned actions" className="my-2 h-px bg-line-strong" />}
                  <Row a={a} dragDisabled={!!q} onToggle={(v) => patch(a.id, { enabled: v })} onPin={() => patch(a.id, { pinned: !a.pinned })} />
                </Fragment>
              ))}
            </ul>
          </SortableContext>
        </DndContext>
        {shown.length === 0 && <p className="py-4 text-center text-[13px] text-muted">No action matches “{q}”.</p>}
        {customised && <p className="flex items-center gap-1 text-xs text-muted"><RotateCcw size={11} aria-hidden /> Customised for {kindLabel(kind).toLowerCase()}.</p>}
        <PrefSyncNotice what="Your menu setup" />
      </div>
    </Modal>
  )
}
