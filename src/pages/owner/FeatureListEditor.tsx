import { useEffect, useRef, useState } from 'react'
import { DndContext, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core'
import { SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { ArrowDown, ArrowUp, Copy, GripVertical, Plus, Trash2 } from 'lucide-react'
import { PricingIconView } from '#/components/pricing/pricingIcons'
import { Input } from '#/components/ui/controls'
import { PRICING_ICONS, reorder } from '#/lib/pricingConfig'
import { cn, uid } from '#/utils/id'
import type { FeatureRowForm } from './draft'
import { OwnerSelect } from './ui'

const ICON_OPTIONS = PRICING_ICONS.map((i) => ({ value: i as string, text: i, label: <span className="flex items-center gap-2"><PricingIconView name={i} size={14} />{i}</span> }))
const MAX_ROWS = 40

interface RowProps {
  row: FeatureRowForm
  index: number
  count: number
  resolved: string | null
  onChange: (p: Partial<FeatureRowForm>) => void
  onRemove: () => void
  onDuplicate: () => void
  onMove: (dir: -1 | 1) => void
  onEnter: () => void
  onFocus: () => void
  register: (el: HTMLInputElement | null) => void
}

const iconBtn = 'grid size-8 shrink-0 place-items-center rounded-md text-muted transition hover:bg-subtle hover:text-fg focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 disabled:pointer-events-none disabled:opacity-30'

function Row({ row, index, count, resolved, onChange, onRemove, onDuplicate, onMove, onEnter, onFocus, register }: RowProps) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: row.uid })
  const n = index + 1
  return (
    <li ref={setNodeRef} style={{ transform: CSS.Transform.toString(transform), transition }} className={cn('rounded-xl border border-line bg-surface p-2', isDragging && 'relative z-10 shadow-pop')}>
      <div className="flex flex-wrap items-center gap-1.5 sm:flex-nowrap">
        <button type="button" className={cn(iconBtn, 'cursor-grab touch-none active:cursor-grabbing')} aria-label={`Drag to reorder feature ${n} (or focus and press space, then arrow keys)`} {...attributes} {...listeners}><GripVertical size={15} /></button>
        <div className="w-36 shrink-0"><OwnerSelect size="sm" aria-label={`Icon for feature ${n}`} value={row.icon} options={ICON_OPTIONS} onChange={(icon) => onChange({ icon })} /></div>
        <Input
          ref={register}
          aria-label={`Text of feature ${n}`}
          className="min-w-40 flex-1"
          value={row.label}
          maxLength={160}
          placeholder="e.g. {credits} credits every month"
          onFocus={onFocus}
          onChange={(e) => onChange({ label: e.target.value })}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); onEnter() } }}
        />
        <button type="button" role="switch" aria-checked={row.highlight} aria-label={`Highlight feature ${n} (bold)`} title="Highlight (bold) this row" onClick={() => onChange({ highlight: !row.highlight })} className={cn(iconBtn, 'w-8 text-[13px] font-bold', row.highlight && 'bg-primary/10 text-primary')}>B</button>
        <div className="flex shrink-0 items-center">
          <button type="button" className={iconBtn} aria-label={`Move feature ${n} up`} disabled={index === 0} onClick={() => onMove(-1)}><ArrowUp size={14} /></button>
          <button type="button" className={iconBtn} aria-label={`Move feature ${n} down`} disabled={index === count - 1} onClick={() => onMove(1)}><ArrowDown size={14} /></button>
          <button type="button" className={iconBtn} aria-label={`Duplicate feature ${n}`} disabled={count >= MAX_ROWS} onClick={onDuplicate}><Copy size={14} /></button>
          <button type="button" className={cn(iconBtn, 'hover:text-danger')} aria-label={`Delete feature ${n}`} onClick={onRemove}><Trash2 size={14} /></button>
        </div>
      </div>
      {resolved !== null && <p className="mt-1.5 pl-1 text-xs text-muted">Shows as: <span className={cn('text-fg', row.highlight && 'font-semibold')}>{resolved || '—'}</span></p>}
    </li>
  )
}

/**
 * The list of feature rows on one pricing card: add, edit inline, delete, duplicate, reorder (drag handle, or the up/down buttons),
 * highlight per row. {tokens} in a row are replaced by the plan's saved values (credits, storage, limits) when the page renders.
 */
export function FeatureListEditor({ rows, onChange, tokens, resolve }: { rows: FeatureRowForm[]; onChange: (rows: FeatureRowForm[]) => void; tokens: { token: string; label: string }[]; resolve: (label: string) => string }) {
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }), useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }))
  const inputs = useRef(new Map<string, HTMLInputElement>())
  const [focused, setFocused] = useState<string | null>(null)
  const [focusNext, setFocusNext] = useState<string | null>(null)

  useEffect(() => {
    if (!focusNext) return
    inputs.current.get(focusNext)?.focus()
    setFocusNext(null)
  }, [focusNext, rows])

  const blank = (): FeatureRowForm => ({ uid: uid('row'), icon: 'Check', label: '', highlight: false })
  const insertAfter = (index: number, row: FeatureRowForm) => {
    if (rows.length >= MAX_ROWS) return
    const next = [...rows]
    next.splice(index + 1, 0, row)
    onChange(next)
    setFocusNext(row.uid)
  }
  const patch = (id: string, p: Partial<FeatureRowForm>) => onChange(rows.map((r) => (r.uid === id ? { ...r, ...p } : r)))
  const onDragEnd = (e: DragEndEvent) => {
    if (!e.over || e.active.id === e.over.id) return
    onChange(reorder(rows, rows.findIndex((r) => r.uid === e.active.id), rows.findIndex((r) => r.uid === e.over!.id)))
  }
  const addToken = (token: string) => {
    const target = rows.find((r) => r.uid === focused) ?? rows[rows.length - 1]
    if (!target) {
      const row = { ...blank(), label: `{${token}}` }
      onChange([row])
      return
    }
    const sep = target.label && !target.label.endsWith(' ') ? ' ' : ''
    patch(target.uid, { label: `${target.label}${sep}{${token}}` })
  }

  return (
    <div>
      {rows.length === 0 ? (
        <div className="rounded-xl border border-dashed border-line px-4 py-6 text-center">
          <p className="text-[13px] font-medium">No feature rows yet</p>
          <p className="mt-0.5 text-xs text-muted">Add the things this plan includes. They appear as a checklist on the pricing card.</p>
        </div>
      ) : (
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
          <SortableContext items={rows.map((r) => r.uid)} strategy={verticalListSortingStrategy}>
            <ul className="space-y-1.5" aria-label="Feature rows">
              {rows.map((r, i) => (
                <Row
                  key={r.uid}
                  row={r}
                  index={i}
                  count={rows.length}
                  resolved={r.label.includes('{') ? resolve(r.label) : null}
                  onChange={(p) => patch(r.uid, p)}
                  onRemove={() => onChange(rows.filter((x) => x.uid !== r.uid))}
                  onDuplicate={() => insertAfter(i, { ...r, uid: uid('row') })}
                  onMove={(dir) => onChange(reorder(rows, i, i + dir))}
                  onEnter={() => insertAfter(i, blank())}
                  onFocus={() => setFocused(r.uid)}
                  register={(el) => { if (el) inputs.current.set(r.uid, el); else inputs.current.delete(r.uid) }}
                />
              ))}
            </ul>
          </SortableContext>
        </DndContext>
      )}

      <div className="mt-2 flex flex-wrap items-center gap-2">
        <button type="button" disabled={rows.length >= MAX_ROWS} onClick={() => insertAfter(rows.length - 1, blank())} className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-dashed border-line-strong px-3 text-[13px] font-medium text-muted transition hover:border-primary hover:text-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 disabled:opacity-40"><Plus size={14} />Add feature</button>
        <span className="text-xs text-muted">{rows.length} / {MAX_ROWS}. Press Enter in a row to add the next one.</span>
      </div>

      {tokens.length > 0 && (
        <div className="mt-3 rounded-lg bg-subtle px-3 py-2">
          <p className="text-xs text-muted">Live values: click to insert into the selected row. They always show what the plan currently has, so changing credits or limits updates the page.</p>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {tokens.map((t) => (
              <button key={t.token} type="button" title={t.label} onClick={() => addToken(t.token)} className="rounded-md border border-line bg-surface px-1.5 py-0.5 font-mono text-[11px] text-fg transition hover:border-primary hover:text-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40">{`{${t.token}}`}</button>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
