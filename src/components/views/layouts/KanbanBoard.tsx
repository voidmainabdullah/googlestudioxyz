import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type RefObject } from 'react'
import { CalendarDays, Flag, MoreHorizontal, Plus } from 'lucide-react'
import { cn } from '#/utils/id'
import { Avatar } from '#/components/ui/misc'
import { Menu } from '#/components/ui/Popover'
import { NO_VALUE, fieldText, groupRows, type RowGroup, type ViewField } from '#/lib/views'
import type { LayoutProps } from './layoutProps'
import { renderCell, titleOf } from '../QuickPreview'
import { HoverDetails } from '../HoverDetails'

/** Vertical space between cards, in px (used in the drop maths, not only in CSS). */
const GAP = 8
const CHIP = 'inline-flex h-[22px] items-center gap-1 rounded-[7px] px-2 text-[11px] leading-none'
const ACCENTS = ['#94a3b8', '#8b5cf6', '#3b82f6', '#f59e0b', '#10b981', '#f43f5e', '#14b8a6']

const PRIORITY: { re: RegExp; cls: string }[] = [
  { re: /urgent|critical|highest|p0/i, cls: 'bg-rose-50 text-rose-600 dark:bg-rose-500/12 dark:text-rose-300' },
  { re: /high|p1/i, cls: 'bg-amber-50 text-amber-700 dark:bg-amber-500/12 dark:text-amber-300' },
  { re: /normal|medium|p2/i, cls: 'bg-blue-50 text-blue-600 dark:bg-blue-500/12 dark:text-blue-300' },
  { re: /.*/, cls: 'bg-subtle text-muted' },
]

type Slot = { col: string; index: number }
type Drag = { id: string; fromCol: string; width: number; height: number; offsetX: number; offsetY: number }

interface CardParts<T> {
  priority?: ViewField<T>
  category?: ViewField<T>
  note?: ViewField<T>
  due?: ViewField<T>
  progress?: ViewField<T>
  people?: ViewField<T>
}

/** Which of the visible fields fill the card's chips, note and footer. */
function cardParts<T>(fields: ViewField<T>[], titleId: string, groupId: string | undefined, subtitleId?: string): CardParts<T> {
  const rest = fields.filter((f) => f.id !== titleId && f.id !== groupId)
  const priority = rest.find((f) => f.kind === 'choice' && /priority|urgency|severity/i.test(f.label))
  return {
    priority,
    category: rest.find((f) => f.kind === 'choice' && f !== priority),
    note: rest.find((f) => f.id === subtitleId) ?? rest.find((f) => f.kind === 'text'),
    due: rest.find((f) => f.kind === 'date'),
    progress: rest.find((f) => f.kind === 'number' && /progress|probability|percent|complete/i.test(f.label)),
    people: rest.find((f) => f.kind === 'user'),
  }
}

function dueLabel(raw: unknown): { text: string; soon: boolean } | null {
  if (!raw) return null
  const d = new Date(String(raw))
  if (Number.isNaN(d.getTime())) return null
  const today = new Date(); today.setHours(0, 0, 0, 0)
  const day = new Date(d); day.setHours(0, 0, 0, 0)
  const diff = Math.round((day.getTime() - today.getTime()) / 86_400_000)
  const text = diff === 0 ? 'Today' : diff === 1 ? 'Tomorrow' : diff === -1 ? 'Yesterday' : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
  return { text, soon: diff <= 1 }
}

function ProgressRing({ value }: { value: number }) {
  const v = Math.max(0, Math.min(100, Math.round(value)))
  const r = 6
  const c = 2 * Math.PI * r
  return (
    <span className="inline-flex items-center gap-1">
      <svg viewBox="0 0 16 16" aria-hidden className="size-[14px] -rotate-90">
        <circle cx="8" cy="8" r={r} fill="none" strokeWidth="2" className="stroke-black/[0.09] dark:stroke-white/15" />
        <circle cx="8" cy="8" r={r} fill="none" strokeWidth="2" strokeLinecap="round" strokeDasharray={c} strokeDashoffset={c - (c * v) / 100} className={cn('transition-[stroke-dashoffset] duration-500', v >= 100 ? 'stroke-emerald-500' : 'stroke-fg')} />
      </svg>
      <span className="text-[11.5px] tabular-nums text-muted">{v}%</span>
    </span>
  )
}

function CardBody<T>({ props, row, parts, floating }: { props: LayoutProps<T>; row: T; parts: CardParts<T>; floating?: boolean }) {
  const { adapter } = props
  const pri = parts.priority ? fieldText(parts.priority, row) : ''
  const cat = parts.category ? fieldText(parts.category, row) : ''
  const note = parts.note ? fieldText(parts.note, row) : ''
  const due = parts.due ? dueLabel(parts.due.get(row)) : null
  const progRaw = parts.progress?.get(row)
  const progress = progRaw === '' || progRaw == null || Number.isNaN(Number(progRaw)) ? null : Number(progRaw)
  const peopleRaw = parts.people?.get(row)
  const people = (Array.isArray(peopleRaw) ? peopleRaw : peopleRaw ? [peopleRaw] : []).map((id) => parts.people!.options?.find((o) => o.id === String(id))?.label ?? String(id))
  const title = titleOf(adapter, row)
  return (
    <div className={cn('rounded-[12px] border border-line bg-surface p-3', floating ? 'shadow-[0_16px_32px_-12px_rgb(0_0_0/0.28)]' : 'shadow-[0_1px_2px_rgb(0_0_0/0.05)]')}>
      {(pri || cat || adapter.renderActions) && (
        <div className="flex flex-wrap items-center gap-1.5">
          {pri && <span className={cn(CHIP, 'font-medium', PRIORITY.find((p) => p.re.test(pri))!.cls)}><Flag aria-hidden className="size-3 shrink-0" strokeWidth={2.25} />{pri}</span>}
          {cat && <span className={cn(CHIP, 'bg-subtle text-muted')}>{adapter.renderLead?.(row)}<span className="truncate">{cat}</span></span>}
          {!floating && adapter.renderActions && <span className="ml-auto" onClick={(e) => e.stopPropagation()} onPointerDown={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>{adapter.renderActions(row)}</span>}
        </div>
      )}
      <p className="mt-2.5 flex items-center gap-1.5 text-[14px] leading-snug font-medium tracking-[-0.005em]">
        {!cat && adapter.renderLead?.(row)}
        {floating ? <span className="min-w-0 truncate">{title}</span> : (
          <HoverDetails row={row} fields={adapter.fields.filter((f) => f.id !== adapter.config.titleField)} title={title} render={(f, r) => renderCell(adapter, f, r)}>
            <span className="block min-w-0 truncate">{title}</span>
          </HoverDetails>
        )}
      </p>
      {note && <p className="mt-1 line-clamp-2 text-[12px] leading-snug text-muted">{note}</p>}
      {(people.length > 0 || due || progress != null) && (
        <>
          <div className="mt-3 h-px bg-line" />
          <div className="mt-2.5 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              {due && <span className={cn('inline-flex items-center gap-1 text-[11.5px] tabular-nums', due.soon ? 'text-amber-600 dark:text-amber-400' : 'text-muted')}><CalendarDays aria-hidden className="size-3 shrink-0" strokeWidth={2.25} />{due.text}</span>}
              {progress != null && <ProgressRing value={progress} />}
            </div>
            <span className="flex items-center" aria-label={people.length ? `Assigned to ${people.join(', ')}` : undefined}>
              {people.slice(0, 3).map((n, i) => <span key={n + i} title={n} className={cn('rounded-full ring-2 ring-surface', i > 0 && '-ml-1.5')}><Avatar name={n} size={22} /></span>)}
              {people.length > 3 && <span title={people.slice(3).join(', ')} className="-ml-1.5 grid size-[22px] place-items-center rounded-full bg-subtle text-[10px] font-medium text-muted ring-2 ring-surface">+{people.length - 3}</span>}
            </span>
          </div>
        </>
      )}
    </div>
  )
}

/** Our own horizontal scrollbar: always visible while there is somewhere to scroll, and draggable. */
function ScrollRail({ trackRef }: { trackRef: RefObject<HTMLDivElement | null> }) {
  const railRef = useRef<HTMLDivElement>(null)
  const [geom, setGeom] = useState({ ratio: 1, offset: 0 })
  const [held, setHeld] = useState(false)
  const sync = useCallback(() => {
    const el = trackRef.current
    if (!el) return
    const max = el.scrollWidth - el.clientWidth
    setGeom({ ratio: el.scrollWidth ? el.clientWidth / el.scrollWidth : 1, offset: max > 0 ? el.scrollLeft / max : 0 })
  }, [trackRef])
  useEffect(() => {
    const el = trackRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    sync()
    el.addEventListener('scroll', sync, { passive: true })
    const ro = new ResizeObserver(sync)
    ro.observe(el)
    Array.from(el.children).forEach((c) => ro.observe(c))
    return () => { el.removeEventListener('scroll', sync); ro.disconnect() }
  }, [sync, trackRef])
  const scrollTo = useCallback((clientX: number) => {
    const rail = railRef.current
    const el = trackRef.current
    if (!rail || !el) return
    const r = rail.getBoundingClientRect()
    const thumb = r.width * geom.ratio
    const p = (clientX - r.left - thumb / 2) / (r.width - thumb)
    el.scrollLeft = Math.max(0, Math.min(1, p)) * (el.scrollWidth - el.clientWidth)
  }, [geom.ratio, trackRef])
  useEffect(() => {
    if (!held) return
    const move = (e: PointerEvent) => scrollTo(e.clientX)
    const up = () => setHeld(false)
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    return () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up) }
  }, [held, scrollTo])
  if (geom.ratio >= 0.999) return null
  return (
    <div ref={railRef} aria-hidden onPointerDown={(e) => { setHeld(true); scrollTo(e.clientX) }} className="mt-3 h-[6px] w-full cursor-pointer rounded-full bg-black/[0.05] dark:bg-white/[0.07]">
      <div style={{ width: `${geom.ratio * 100}%`, marginLeft: `${geom.offset * (100 - geom.ratio * 100)}%` }} className={cn('h-full rounded-full transition-colors', held ? 'bg-black/40 dark:bg-white/50' : 'bg-black/20 hover:bg-black/30 dark:bg-white/25 dark:hover:bg-white/40')} />
    </div>
  )
}

function Placeholder({ height }: { height: number }) {
  return <div data-kanban-placeholder style={{ height }} className="animate-[kanban-open_180ms_ease-out] rounded-[12px] border border-dashed border-line-strong bg-black/[0.02] dark:bg-white/[0.03]" />
}

const reducedMotion = () => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches

/**
 * A horizontally scrolling board of columns (one per option of the group field). Drag a card to another column to
 * change its value; or focus a card, press Space to pick it up, ←/→ to move between columns, Space to drop and Escape
 * to put it back. Every move is announced. Order inside a column follows the view's sort.
 */
export function KanbanBoard<T>(props: LayoutProps<T>) {
  const { adapter, rows, groupField, fields, preview } = props
  const cols = useMemo<RowGroup<T>[]>(() => (groupField ? groupRows(rows, groupField, { keepEmpty: true }) : []), [rows, groupField])
  const parts = useMemo(() => cardParts(fields, adapter.config.titleField, groupField?.id, adapter.config.subtitleField), [fields, adapter.config.titleField, adapter.config.subtitleField, groupField?.id])
  const [drag, setDrag] = useState<Drag | null>(null)
  const [slot, setSlot] = useState<Slot | null>(null)
  const [grabbed, setGrabbed] = useState<string | null>(null)
  const [announcement, setAnnouncement] = useState('')
  const [edges, setEdges] = useState({ start: true, end: true })
  const trackRef = useRef<HTMLDivElement>(null)
  const overlayRef = useRef<HTMLDivElement>(null)
  const listRefs = useRef(new Map<string, HTMLDivElement>())
  const colRefs = useRef(new Map<string, HTMLDivElement>())
  const cardRefs = useRef(new Map<string, HTMLDivElement>())
  const dragRef = useRef<Drag | null>(null)
  const slotRef = useRef<Slot | null>(null)
  const snapRef = useRef(new Map<string, number[]>())
  const autoScroll = useRef(0)
  const originRef = useRef<string | null>(null)
  const justDropped = useRef(false)
  const pending = useRef<{ id: string; x: number; y: number; col: string; index: number; el: HTMLElement } | null>(null)

  const colName = (id: string) => cols.find((c) => c.id === id)?.label ?? id
  const locate = useCallback((id: string) => {
    for (const c of cols) { const i = c.rows.findIndex((r) => adapter.rowId(r) === id); if (i > -1) return { col: c.id, index: i, row: c.rows[i]! } }
    return null
  }, [cols, adapter])

  const syncEdges = useCallback(() => {
    const el = trackRef.current
    if (!el) return
    setEdges({ start: el.scrollLeft < 8, end: el.scrollLeft + el.clientWidth >= el.scrollWidth - 8 })
  }, [])
  useEffect(() => {
    syncEdges()
    const el = trackRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(syncEdges)
    ro.observe(el)
    return () => ro.disconnect()
  }, [syncEdges, cols.length])

  // a keyboard move re-mounts the card in another column: keep focus on the card being carried
  useEffect(() => {
    if (!grabbed) return
    const el = cardRefs.current.get(grabbed)
    if (el && document.activeElement !== el) el.focus({ preventScroll: true })
  }, [cols, grabbed])

  const moveTo = useCallback((id: string, col: string) => {
    const at = locate(id)
    if (!at || !groupField || at.col === col) return false
    const ok = adapter.onMove?.(at.row, groupField.id, col === NO_VALUE ? '' : col)
    return ok !== false
  }, [locate, groupField, adapter])

  /**
   * Card midpoints per column, measured once at drag start, as offsets from the top of each list and with the dragged
   * card taken out. Measuring live is wrong twice over: the placeholder pushes cards past the pointer and the slot flickers.
   */
  const snapshot = useCallback((id: string, fromCol: string) => {
    const map = new Map<string, number[]>()
    listRefs.current.forEach((list, colId) => {
      const top = list.getBoundingClientRect().top
      const cards = Array.from(list.querySelectorAll<HTMLElement>('[data-kanban-card]'))
      let removed = -1
      let removedH = 0
      const boxes = cards.map((el, i) => {
        const r = el.getBoundingClientRect()
        const isDragged = colId === fromCol && el.dataset.kanbanCard === id
        if (isDragged) { removed = i; removedH = r.height }
        return { top: r.top - top, h: r.height, isDragged }
      })
      map.set(colId, boxes.filter((b) => !b.isDragged).map((b, i) => b.top - (removed > -1 && i >= removed ? removedH + GAP : 0) + b.h / 2))
    })
    snapRef.current = map
  }, [])

  const slotAt = useCallback((x: number, y: number): Slot | null => {
    let inside = ''
    let nearestId = ''
    let nearest = Infinity
    colRefs.current.forEach((el, id) => {
      const r = el.getBoundingClientRect()
      if (x >= r.left && x <= r.right) inside = id
      const dx = Math.abs(x - (r.left + r.width / 2))
      if (dx < nearest) { nearest = dx; nearestId = id }
    })
    const col = inside || nearestId
    if (!col) return null
    const list = listRefs.current.get(col)
    if (!list) return { col, index: 0 }
    const top = list.getBoundingClientRect().top
    const mids = snapRef.current.get(col) ?? []
    let index = mids.length
    for (let i = 0; i < mids.length; i++) if (y < top + mids[i]!) { index = i; break }
    return { col, index }
  }, [])

  const placeOverlay = (x: number, y: number) => {
    const d = dragRef.current
    const el = overlayRef.current
    if (!d || !el) return
    el.style.transform = `translate3d(${x - d.offsetX}px, ${y - d.offsetY}px, 0)`
  }

  const endDrag = useCallback(() => {
    const d = dragRef.current
    const s = slotRef.current
    if (d && s && s.col !== d.fromCol) {
      const title = locate(d.id) ? titleOf(adapter, locate(d.id)!.row) : 'Card'
      if (moveTo(d.id, s.col)) setAnnouncement(`Moved ${title} to ${colName(s.col)}.`)
    }
    if (d) {
      // the pointerup that ends a drag is followed by a click on the card: don't open the preview for it
      justDropped.current = true
      setTimeout(() => { justDropped.current = false }, 0)
    }
    dragRef.current = null
    slotRef.current = null
    autoScroll.current = 0
    setDrag(null)
    setSlot(null)
  }, [moveTo, locate, adapter, cols])

  useEffect(() => {
    if (!drag) return
    let raf = 0
    const onMove = (e: PointerEvent) => {
      placeOverlay(e.clientX, e.clientY)
      const next = slotAt(e.clientX, e.clientY)
      const cur = slotRef.current
      if (next && (!cur || cur.col !== next.col || cur.index !== next.index)) { slotRef.current = next; setSlot(next) }
      const track = trackRef.current
      if (track) {
        const r = track.getBoundingClientRect()
        autoScroll.current = e.clientX < r.left + 72 ? -14 : e.clientX > r.right - 72 ? 14 : 0
      }
    }
    const onUp = () => endDrag()
    const onKey = (e: globalThis.KeyboardEvent) => { if (e.key === 'Escape') { slotRef.current = null; endDrag() } }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
    window.addEventListener('keydown', onKey)
    const tick = () => { if (autoScroll.current && trackRef.current) trackRef.current.scrollLeft += autoScroll.current; raf = requestAnimationFrame(tick) }
    raf = requestAnimationFrame(tick)
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
      window.removeEventListener('keydown', onKey)
      cancelAnimationFrame(raf)
    }
  }, [drag, endDrag, slotAt])

  // a press only becomes a drag after the pointer travels a few px, so a click still opens the preview
  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const p = pending.current
      if (!p || Math.hypot(e.clientX - p.x, e.clientY - p.y) < 5) return
      pending.current = null
      const r = p.el.getBoundingClientRect()
      const d: Drag = { id: p.id, fromCol: p.col, width: r.width, height: r.height, offsetX: p.x - r.left, offsetY: p.y - r.top }
      snapshot(p.id, p.col)
      dragRef.current = d
      slotRef.current = { col: p.col, index: p.index }
      setDrag(d)
      setSlot({ col: p.col, index: p.index })
      setGrabbed(null)
      requestAnimationFrame(() => placeOverlay(e.clientX, e.clientY))
    }
    const onUp = () => { pending.current = null }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    return () => { window.removeEventListener('pointermove', onMove); window.removeEventListener('pointerup', onUp) }
  }, [snapshot])

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>, id: string, col: string, index: number) => {
    if (e.button !== 0 || !adapter.onMove) return
    pending.current = { id, x: e.clientX, y: e.clientY, col, index, el: e.currentTarget }
  }

  const onCardKey = (e: KeyboardEvent, id: string) => {
    const at = locate(id)
    if (!at) return
    const title = titleOf(adapter, at.row)
    if (e.key === 'Enter' && grabbed !== id) { e.preventDefault(); preview(at.row); return }
    if (e.key === ' ' || e.key === 'Enter') {
      e.preventDefault()
      if (!adapter.onMove) return
      if (grabbed === id) { setGrabbed(null); setAnnouncement(`Dropped ${title} in ${colName(at.col)}.`) }
      else { originRef.current = at.col; setGrabbed(id); setAnnouncement(`Picked up ${title}. Use the left and right arrow keys to move it.`) }
      return
    }
    if (grabbed !== id) return
    if (e.key === 'Escape') {
      e.preventDefault()
      if (originRef.current && originRef.current !== at.col) moveTo(id, originRef.current)
      setGrabbed(null)
      setAnnouncement(`Cancelled. ${title} is back where it started.`)
      return
    }
    const ci = cols.findIndex((c) => c.id === at.col)
    const to = e.key === 'ArrowLeft' ? cols[ci - 1] : e.key === 'ArrowRight' ? cols[ci + 1] : undefined
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); setAnnouncement('Cards in a column follow the view’s sort.') }
    if (to) {
      e.preventDefault()
      if (moveTo(id, to.id)) setAnnouncement(`${title} moved to ${to.label}.`)
      else setAnnouncement(`${title} can’t move to ${to.label}.`)
    }
  }

  if (!groupField) return <p className="rounded-xl border border-dashed border-line p-8 text-center text-[13px] text-muted">Pick a field to make columns from (Group by).</p>

  const fade = '24px'
  const mask = edges.start && edges.end ? undefined : `linear-gradient(to right, transparent 0%, #000 ${edges.start ? '0%' : fade}, #000 ${edges.end ? '100%' : `calc(100% - ${fade})`}, transparent 100%)`
  const dragged = drag ? locate(drag.id) : null
  const lift = reducedMotion() ? '' : 'scale-[1.03] rotate-[1.6deg]'

  return (
    <div className={cn('w-full', drag && 'select-none')}>
      <style>{'@keyframes kanban-open{from{opacity:0;transform:scaleY(.7)}to{opacity:1;transform:scaleY(1)}}'}</style>
      <div ref={trackRef} role="group" aria-label={`${adapter.noun} board`} onScroll={syncEdges} style={mask ? ({ maskImage: mask, WebkitMaskImage: mask } as CSSProperties) : undefined} className="flex items-start gap-3 overflow-x-auto pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {cols.map((col, ci) => {
          const isTarget = !!drag && slot?.col === col.id
          const visible = col.rows.filter((r) => adapter.rowId(r) !== drag?.id)
          const count = col.rows.length - (drag && drag.fromCol === col.id ? 1 : 0) + (isTarget ? 1 : 0)
          return (
            <div key={col.id} data-kanban-column={col.id} ref={(el) => { if (el) colRefs.current.set(col.id, el); else colRefs.current.delete(col.id) }}
              className={cn('group/col w-[286px] shrink-0 rounded-[16px] p-3 transition-colors duration-200', isTarget ? 'bg-subtle' : 'bg-subtle/60')}
            >
              <div className="flex items-center gap-2 px-1">
                <span className="size-2 shrink-0 rounded-full" style={{ background: col.color ?? (col.id === NO_VALUE ? 'var(--color-muted-2, #9ca3af)' : ACCENTS[ci % ACCENTS.length]) }} />
                <h3 className="m-0 truncate text-[13px] font-medium tracking-[-0.005em]">{col.label}</h3>
                <span key={count} className="grid h-[18px] min-w-[18px] animate-[kanban-open_180ms_ease-out] place-items-center rounded-[6px] bg-black/[0.06] px-1 text-[11px] font-medium tabular-nums text-muted dark:bg-white/[0.09]">{count}</span>
                <span className="ml-auto flex items-center">
                  <Menu width={200} align="right" label={`More options for ${col.label}`}
                    items={[
                      ...(adapter.canAdd && adapter.onAdd ? [{ label: `Add ${adapter.noun} here`, icon: 'Plus', onClick: () => adapter.onAdd!(col.id === NO_VALUE ? undefined : { fieldId: groupField.id, value: col.id }) }] : []),
                      { label: 'Sort by title', icon: 'ArrowUpDown', onClick: () => props.patch({ sorts: [{ fieldId: adapter.config.titleField, dir: 'asc' }] }) },
                    ]}
                    trigger={({ toggle, ref, open }) => (
                      <button ref={ref} type="button" aria-label={`More options for ${col.label}`} aria-expanded={open} onClick={toggle} className="grid size-6 place-items-center rounded-[7px] text-muted-2 transition-colors hover:bg-black/[0.06] hover:text-fg focus-visible:outline-2 focus-visible:outline-primary dark:hover:bg-white/[0.1]">
                        <MoreHorizontal aria-hidden className="size-3.5" />
                      </button>
                    )}
                  />
                </span>
              </div>
              <div ref={(el) => { if (el) listRefs.current.set(col.id, el); else listRefs.current.delete(col.id) }} className="mt-3 flex min-h-10 flex-col gap-2">
                {/* the card in the air is out of the list, so the placeholder is placed against the list without it */}
                {visible.map((r, i) => {
                  const id = adapter.rowId(r)
                  return (
                    <Fragment key={id}>
                      {isTarget && slot!.index === i && <Placeholder height={drag!.height} />}
                      <div
                        ref={(el) => { if (el) cardRefs.current.set(id, el); else cardRefs.current.delete(id) }}
                        data-kanban-card={id}
                        tabIndex={0}
                        role="button"
                        aria-roledescription="Draggable card"
                        aria-pressed={grabbed === id}
                        aria-label={`${titleOf(adapter, r)}. Press Enter to preview${adapter.onMove ? ', Space to pick up' : ''}.`}
                        onPointerDown={(e) => onPointerDown(e, id, col.id, i)}
                        onClick={() => { if (!dragRef.current && !justDropped.current) preview(r) }}
                        onKeyDown={(e) => onCardKey(e, id)}
                        className={cn('rounded-[12px] transition-transform duration-150 hover:-translate-y-px focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40', adapter.onMove && 'cursor-grab touch-none active:cursor-grabbing', grabbed === id && 'ring-2 ring-primary/60')}
                      >
                        <CardBody props={props} row={r} parts={parts} />
                      </div>
                    </Fragment>
                  )
                })}
                {isTarget && slot!.index >= visible.length && <Placeholder height={drag!.height} />}
                {visible.length === 0 && !isTarget && <div className="rounded-[12px] border border-dashed border-line py-5 text-center text-[12px] text-muted-2">No {adapter.noun}s</div>}
              </div>
              {adapter.canAdd && adapter.onAdd && (
                <button type="button" onClick={() => adapter.onAdd!(col.id === NO_VALUE ? undefined : { fieldId: groupField.id, value: col.id })} className="mt-2 flex w-full items-center gap-1.5 rounded-[10px] px-2 py-2 text-[12.5px] font-medium text-muted transition-colors hover:bg-black/[0.04] hover:text-fg dark:hover:bg-white/[0.06]">
                  <Plus aria-hidden className="size-3.5" /> Add {adapter.noun}
                </button>
              )}
            </div>
          )
        })}
      </div>
      <ScrollRail trackRef={trackRef} />
      {drag && dragged && (
        <div ref={overlayRef} style={{ width: drag.width }} className="pointer-events-none fixed top-0 left-0 z-50">
          <div className={cn('origin-top-left transition-transform duration-200', lift)}><CardBody props={props} row={dragged.row} parts={parts} floating /></div>
        </div>
      )}
      <p className="sr-only" role="status" aria-live="polite">{announcement}</p>
    </div>
  )
}
