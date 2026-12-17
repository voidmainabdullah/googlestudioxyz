import { useCallback, useEffect, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { CalendarDays, Flag, MoreHorizontal, Plus, Tag } from 'lucide-react'
import { cn } from '#/utils/id'
import { Menu, type MenuItem } from '#/components/ui/Menu'
import './planner.css'

/**
 * A horizontally scrolling board of columns you drag cards between (after kanban.txt). The drag runs on raw pointer events:
 * the card lifts into an overlay that follows the cursor, a placeholder opens where it would land, and the insert position is
 * computed from a snapshot of the layout taken WITHOUT the dragged card, so the placeholder can never push cards past the
 * pointer and flicker. Keyboard: focus a card, Space to pick up, arrows to move, Space to drop, Escape to put it back.
 */
export type CardPriority = 'urgent' | 'high' | 'normal' | 'low'
export interface KanbanPerson { name: string; color?: string }
export interface KanbanCard {
  id: string
  title: string
  note?: string
  priority?: CardPriority
  category?: string
  tags?: string[]
  assignees?: KanbanPerson[]
  due?: string
  dueSoon?: boolean
  overdue?: boolean
  progress?: number
  done?: boolean
  /** extra label / value rows under the title (record fields) */
  fields?: { id: string; label: string; value: ReactNode }[]
}
export interface KanbanCol { id: string; name: string; color?: string; cards: KanbanCard[] }

const GAP = 8
const PRIORITY_STYLES: Record<CardPriority, string> = {
  urgent: 'bg-rose-50 text-rose-600 dark:bg-rose-500/12 dark:text-rose-300',
  high: 'bg-amber-50 text-amber-700 dark:bg-amber-500/12 dark:text-amber-300',
  normal: 'bg-blue-50 text-blue-600 dark:bg-blue-500/12 dark:text-blue-300',
  low: 'bg-subtle text-muted',
}
const PRIORITY_LABELS: Record<CardPriority, string> = { urgent: 'Urgent', high: 'High', normal: 'Normal', low: 'Low' }
const CHIP = 'inline-flex h-[22px] items-center gap-1 rounded-[7px] px-2 text-[11px] leading-none'

type Slot = { col: string; index: number }
type Drag = { cardId: string; fromCol: string; width: number; height: number; offsetX: number; offsetY: number }

export interface KanbanBoardProps {
  columns: KanbanCol[]
  onMove: (cardId: string, colId: string, index: number) => void
  onOpen?: (cardId: string) => void
  onAdd?: (colId: string) => void
  columnMenu?: (col: KanbanCol) => MenuItem[]
  label?: string
  /** text of each column's add button */
  addLabel?: string
  /** a small control in the card's top-right corner (a row menu); pressing it never starts a drag or opens the card */
  renderActions?: (card: KanbanCard) => ReactNode
  /** drawn after the last column, inside the scrolling track (an "Add group" button) */
  trailing?: ReactNode
  /** the column's heading in place of its plain name (a name that can be renamed in place) */
  renderColumnName?: (col: KanbanCol) => ReactNode
  /** cards drawn per column before a "Show more" button */
  pageSize?: number
  disabled?: boolean
  className?: string
}

export function KanbanBoard({ columns, onMove, onOpen, onAdd, columnMenu, label = 'Task board', addLabel = 'Add task', renderActions, trailing, renderColumnName, pageSize = 60, disabled, className }: KanbanBoardProps) {
  const [limits, setLimits] = useState<Record<string, number>>({})
  const [cols, setCols] = useState(columns)
  const [drag, setDrag] = useState<Drag | null>(null)
  const [slot, setSlot] = useState<Slot | null>(null)
  const [grabbed, setGrabbed] = useState<string | null>(null)
  const [announcement, setAnnouncement] = useState('')
  const [edges, setEdges] = useState({ start: true, end: true })

  const trackRef = useRef<HTMLDivElement>(null)
  const ghostRef = useRef<HTMLDivElement>(null)
  const listRefs = useRef(new Map<string, HTMLDivElement>())
  const colRefs = useRef(new Map<string, HTMLDivElement>())
  const cardRefs = useRef(new Map<string, HTMLDivElement>())
  const dragRef = useRef<Drag | null>(null)
  const slotRef = useRef<Slot | null>(null)
  const pending = useRef<{ x: number; y: number; card: KanbanCard; col: string; index: number; el: HTMLElement } | null>(null)
  const snapRef = useRef(new Map<string, number[]>())
  const autoScroll = useRef(0)
  const originRef = useRef<Slot | null>(null)

  // the store is the source of truth; follow it whenever nothing is being carried
  useEffect(() => { if (!dragRef.current && !grabbed) setCols(columns) }, [columns, grabbed])

  const syncEdges = useCallback(() => {
    const el = trackRef.current
    if (el) setEdges({ start: el.scrollLeft < 8, end: el.scrollLeft + el.clientWidth >= el.scrollWidth - 8 })
  }, [])
  useEffect(() => {
    syncEdges()
    const el = trackRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(syncEdges)
    ro.observe(el)
    return () => ro.disconnect()
  }, [syncEdges, cols.length])

  useEffect(() => {
    if (!grabbed) return
    const el = cardRefs.current.get(grabbed)
    if (el && document.activeElement !== el) el.focus({ preventScroll: true })
  }, [cols, grabbed])

  const locate = (list: KanbanCol[], id: string) => {
    for (const c of list) {
      const i = c.cards.findIndex((t) => t.id === id)
      if (i > -1) return { col: c.id, index: i, card: c.cards[i]! }
    }
    return null
  }

  /** local reorder, used while a card is carried by keyboard */
  const moveLocal = (id: string, to: Slot) =>
    setCols((prev) => {
      const at = locate(prev, id)
      if (!at || (at.col === to.col && at.index === to.index)) return prev
      const next = prev.map((c) => ({ ...c, cards: [...c.cards] }))
      next.find((c) => c.id === at.col)!.cards.splice(at.index, 1)
      const dest = next.find((c) => c.id === to.col)!
      dest.cards.splice(Math.min(to.index, dest.cards.length), 0, at.card)
      return next
    })

  const commit = (id: string, to: Slot) => {
    moveLocal(id, to)
    onMove(id, to.col, to.index)
  }

  const snapshot = (cardId: string, fromCol: string) => {
    const map = new Map<string, number[]>()
    listRefs.current.forEach((list, colId) => {
      const top = list.getBoundingClientRect().top
      const rows = Array.from(list.querySelectorAll<HTMLElement>('[data-kanban-card]')).map((el) => {
        const r = el.getBoundingClientRect()
        return { top: r.top - top, h: r.height, dragged: colId === fromCol && el.dataset.kanbanCard === cardId }
      })
      const removed = rows.findIndex((r) => r.dragged)
      const removedH = removed > -1 ? rows[removed]!.h : 0
      map.set(colId, rows.filter((r) => !r.dragged).map((r, i) => r.top - (removed > -1 && i >= removed ? removedH + GAP : 0) + r.h / 2))
    })
    snapRef.current = map
  }

  const slotAt = (x: number, y: number): Slot | null => {
    let inside = ''
    let nearestId = ''
    let nearest = Infinity
    colRefs.current.forEach((el, id) => {
      const r = el.getBoundingClientRect()
      if (x >= r.left && x <= r.right) inside = id
      const dx = Math.abs(x - (r.left + r.width / 2))
      if (dx < nearest) { nearest = dx; nearestId = id }
    })
    const colId = inside || nearestId
    if (!colId) return null
    const list = listRefs.current.get(colId)
    if (!list) return { col: colId, index: 0 }
    const top = list.getBoundingClientRect().top
    const mids = snapRef.current.get(colId) ?? []
    let index = mids.length
    for (let i = 0; i < mids.length; i++) if (y < top + mids[i]!) { index = i; break }
    return { col: colId, index }
  }

  const placeGhost = (x: number, y: number) => {
    const d = dragRef.current
    if (d && ghostRef.current) ghostRef.current.style.transform = `translate(${x - d.offsetX}px, ${y - d.offsetY}px) rotate(1.6deg) scale(1.03)`
  }

  useEffect(() => {
    const onMovePtr = (e: PointerEvent) => {
      const p = pending.current
      if (p && !dragRef.current) {
        if (Math.hypot(e.clientX - p.x, e.clientY - p.y) < 5) return
        const r = p.el.getBoundingClientRect()
        const st: Drag = { cardId: p.card.id, fromCol: p.col, width: r.width, height: r.height, offsetX: p.x - r.left, offsetY: p.y - r.top }
        snapshot(p.card.id, p.col)
        dragRef.current = st
        slotRef.current = { col: p.col, index: p.index }
        setDrag(st)
        setSlot({ col: p.col, index: p.index })
        setGrabbed(null)
      }
      if (!dragRef.current) return
      placeGhost(e.clientX, e.clientY)
      const next = slotAt(e.clientX, e.clientY)
      const cur = slotRef.current
      if (next && (!cur || cur.col !== next.col || cur.index !== next.index)) {
        slotRef.current = next
        setSlot(next)
      }
      const track = trackRef.current
      if (track) {
        const r = track.getBoundingClientRect()
        autoScroll.current = e.clientX < r.left + 72 ? -14 : e.clientX > r.right - 72 ? 14 : 0
      }
    }
    const onUp = () => {
      const p = pending.current
      pending.current = null
      const d = dragRef.current
      const s = slotRef.current
      dragRef.current = null
      slotRef.current = null
      autoScroll.current = 0
      if (d && s) {
        commit(d.cardId, s)
        setDrag(null)
        setSlot(null)
      } else if (p) onOpen?.(p.card.id)
    }
    window.addEventListener('pointermove', onMovePtr)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
    let raf = 0
    const tick = () => {
      if (autoScroll.current && trackRef.current) trackRef.current.scrollLeft += autoScroll.current
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => {
      window.removeEventListener('pointermove', onMovePtr)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
      cancelAnimationFrame(raf)
    }
  })

  useEffect(() => {
    if (drag && pending.current) placeGhost(pending.current.x, pending.current.y)
  }, [drag])

  const startPointer = (e: ReactPointerEvent, card: KanbanCard, col: string, index: number) => {
    if (e.button !== 0) return
    if (disabled) {
      pending.current = null
      return void onOpen?.(card.id)
    }
    pending.current = { x: e.clientX, y: e.clientY, card, col, index, el: e.currentTarget as HTMLElement }
  }

  const name = (id: string) => cols.find((c) => c.id === id)?.name ?? id

  const onCardKeyDown = (e: ReactKeyboardEvent, card: KanbanCard) => {
    const isGrabbed = grabbed === card.id
    if (e.key === 'Enter' && !isGrabbed) {
      e.preventDefault()
      return void onOpen?.(card.id)
    }
    if (e.key === ' ' || (e.key === 'Enter' && isGrabbed)) {
      e.preventDefault()
      if (disabled) return
      const at = locate(cols, card.id)
      if (isGrabbed) {
        setGrabbed(null)
        if (at) {
          onMove(card.id, at.col, at.index)
          setAnnouncement(`Dropped ${card.title} in ${name(at.col)}, position ${at.index + 1}.`)
        }
      } else {
        originRef.current = at ? { col: at.col, index: at.index } : null
        setGrabbed(card.id)
        setAnnouncement(`Picked up ${card.title}. Use the arrow keys to move it.`)
      }
      return
    }
    if (e.key === 'Escape' && isGrabbed) {
      e.preventDefault()
      if (originRef.current) moveLocal(card.id, originRef.current)
      setGrabbed(null)
      setAnnouncement(`Cancelled. ${card.title} is back where it started.`)
      return
    }
    if (!isGrabbed) return
    const at = locate(cols, card.id)
    if (!at) return
    const ci = cols.findIndex((c) => c.id === at.col)
    let to: Slot | null = null
    if (e.key === 'ArrowUp') to = { col: at.col, index: Math.max(0, at.index - 1) }
    if (e.key === 'ArrowDown') to = { col: at.col, index: Math.min(cols[ci]!.cards.length - 1, at.index + 1) }
    if (e.key === 'ArrowLeft' && ci > 0) to = { col: cols[ci - 1]!.id, index: Math.min(at.index, cols[ci - 1]!.cards.length) }
    if (e.key === 'ArrowRight' && ci < cols.length - 1) to = { col: cols[ci + 1]!.id, index: Math.min(at.index, cols[ci + 1]!.cards.length) }
    if (to) {
      e.preventDefault()
      moveLocal(card.id, to)
      setAnnouncement(`${card.title} moved to ${name(to.col)}, position ${to.index + 1}.`)
    }
  }

  const dragged = drag ? locate(cols, drag.cardId) : null
  const fade = '24px'
  const mask = edges.start && edges.end ? undefined : `linear-gradient(to right, transparent 0%, #000 ${edges.start ? '0%' : fade}, #000 ${edges.end ? '100%' : `calc(100% - ${fade})`}, transparent 100%)`

  return (
    <div className={cn('w-full select-none', className)}>
      <div ref={trackRef} role="group" aria-label={label} onScroll={syncEdges} style={mask ? ({ maskImage: mask, WebkitMaskImage: mask } as CSSProperties) : undefined} className="flex items-start gap-3 overflow-x-auto pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {cols.map((col) => {
          const isTarget = !!drag && slot?.col === col.id
          const limit = limits[col.id] ?? pageSize
          const remaining = col.cards.filter((t) => t.id !== drag?.cardId)
          const visible = remaining.slice(0, limit)
          const more = remaining.length - visible.length
          const count = col.cards.length - (drag && drag.fromCol === col.id ? 1 : 0) + (isTarget ? 1 : 0)
          return (
            <div key={col.id} data-kanban-column={col.id} ref={(el) => { if (el) colRefs.current.set(col.id, el); else colRefs.current.delete(col.id) }} className={cn('w-[286px] shrink-0 rounded-[16px] p-3 transition-colors duration-200', isTarget ? 'bg-line/70' : 'bg-subtle/70')}>
              <div className="flex items-center gap-2 px-1">
                <span className="size-2 shrink-0 rounded-full" style={{ background: col.color ?? '#9aa0a6' }} />
                <h3 className="m-0 flex min-w-0 truncate text-[13px] font-medium">{renderColumnName ? renderColumnName(col) : col.name}</h3>
                <span key={count} className="grid h-[18px] min-w-[18px] animate-[kanban-pop_.25s_ease-out] place-items-center rounded-[6px] bg-black/[0.06] px-1 text-[11px] font-medium text-muted tabular-nums dark:bg-white/[0.09]">{count}</span>
                {columnMenu && (
                  <span className="ml-auto">
                    <Menu items={columnMenu(col)} width={200} trigger={({ toggle, ref, open }) => (
                      <button ref={ref} type="button" onClick={toggle} aria-expanded={open} aria-label={`More options for ${col.name}`} className="grid size-6 place-items-center rounded-[7px] text-muted-2 transition-colors hover:bg-black/[0.06] hover:text-fg"><MoreHorizontal size={14} aria-hidden /></button>
                    )} />
                  </span>
                )}
              </div>
              <div ref={(el) => { if (el) listRefs.current.set(col.id, el); else listRefs.current.delete(col.id) }} className="mt-3 flex min-h-8 flex-col gap-2">
                {visible.map((card, i) => (
                  <Placed key={card.id} before={isTarget && slot!.index === i ? <Placeholder height={drag!.height} /> : null}>
                    <div
                      ref={(el) => { if (el) cardRefs.current.set(card.id, el); else cardRefs.current.delete(card.id) }}
                      data-kanban-card={card.id}
                      tabIndex={0}
                      role="button"
                      aria-roledescription="Draggable card"
                      aria-pressed={grabbed === card.id}
                      aria-label={`${card.title}. Press Enter to open, Space to pick up.`}
                      onPointerDown={(e) => startPointer(e, card, col.id, i)}
                      onKeyDown={(e) => onCardKeyDown(e, card)}
                      className={cn('rounded-[12px] transition-transform duration-150 hover:-translate-y-px focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:outline-none', disabled ? 'cursor-pointer' : 'cursor-grab touch-none active:cursor-grabbing', grabbed === card.id && 'ring-2 ring-primary/60')}
                    >
                      <CardShell card={card} actions={renderActions?.(card)} />
                    </div>
                  </Placed>
                ))}
                {isTarget && slot!.index >= visible.length && <Placeholder height={drag!.height} />}
                {!isTarget && visible.length === 0 && <div className="rounded-[12px] border border-dashed border-line py-5 text-center text-[12px] text-muted-2">{disabled ? 'Nothing here' : 'Drop cards here'}</div>}
                {more > 0 && (
                  <button type="button" onClick={() => setLimits((l) => ({ ...l, [col.id]: limit + pageSize }))} className="w-full rounded-[10px] py-1.5 text-center text-[12px] font-medium text-link transition-colors hover:bg-black/[0.04] dark:hover:bg-white/[0.06]">
                    Show more ({more})
                  </button>
                )}
              </div>
              {onAdd && (
                <button type="button" onClick={() => onAdd(col.id)} className="mt-2 flex w-full items-center gap-1.5 rounded-[10px] px-2 py-2 text-[12.5px] font-medium text-muted transition-colors hover:bg-black/[0.04] hover:text-fg dark:hover:bg-white/[0.06]">
                  <Plus size={14} aria-hidden /> {addLabel}
                </button>
              )}
            </div>
          )
        })}
        {trailing}
      </div>
      <ScrollRail trackRef={trackRef} />
      {drag && dragged && (
        <div ref={ghostRef} style={{ width: drag.width }} className="pointer-events-none fixed top-0 left-0 z-50 origin-top-left">
          <CardShell card={dragged.card} floating />
        </div>
      )}
      <p className="sr-only" role="status" aria-live="polite">{announcement}</p>
    </div>
  )
}

function Placed({ before, children }: { before: ReactNode; children: ReactNode }) {
  return <>{before}{children}</>
}

function Placeholder({ height }: { height: number }) {
  return <div data-kanban-placeholder style={{ height }} className="animate-[kanban-open_.18s_ease-out] origin-top rounded-[12px] border border-dashed border-line-strong bg-black/[0.02] dark:bg-white/[0.03]" />
}

function ScrollRail({ trackRef }: { trackRef: React.RefObject<HTMLDivElement | null> }) {
  const railRef = useRef<HTMLDivElement>(null)
  const [geom, setGeom] = useState({ ratio: 1, offset: 0 })
  const [held, setHeld] = useState(false)
  const sync = useCallback(() => {
    const el = trackRef.current
    if (!el) return
    const max = el.scrollWidth - el.clientWidth
    setGeom({ ratio: el.clientWidth / Math.max(1, el.scrollWidth), offset: max > 0 ? el.scrollLeft / max : 0 })
  }, [trackRef])
  useEffect(() => {
    const el = trackRef.current
    if (!el) return
    sync()
    el.addEventListener('scroll', sync, { passive: true })
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(sync) : null
    ro?.observe(el)
    Array.from(el.children).forEach((c) => ro?.observe(c))
    return () => { el.removeEventListener('scroll', sync); ro?.disconnect() }
  }, [sync, trackRef])
  const scrollTo = useCallback((x: number) => {
    const rail = railRef.current
    const el = trackRef.current
    if (!rail || !el) return
    const r = rail.getBoundingClientRect()
    const thumb = r.width * geom.ratio
    const p = (x - r.left - thumb / 2) / Math.max(1, r.width - thumb)
    el.scrollLeft = Math.max(0, Math.min(1, p)) * (el.scrollWidth - el.clientWidth)
  }, [geom.ratio, trackRef])
  useEffect(() => {
    if (!held) return
    const mv = (e: PointerEvent) => scrollTo(e.clientX)
    const up = () => setHeld(false)
    window.addEventListener('pointermove', mv)
    window.addEventListener('pointerup', up)
    return () => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up) }
  }, [held, scrollTo])
  if (geom.ratio >= 0.999) return null
  return (
    <div ref={railRef} onPointerDown={(e) => { setHeld(true); scrollTo(e.clientX) }} className="mt-3 h-[6px] w-full cursor-pointer rounded-full bg-black/[0.05] dark:bg-white/[0.07]" aria-hidden>
      <div style={{ width: `${geom.ratio * 100}%`, marginLeft: `${geom.offset * (100 - geom.ratio * 100)}%` }} className={cn('h-full rounded-full transition-colors', held ? 'bg-black/40 dark:bg-white/50' : 'bg-black/20 hover:bg-black/30 dark:bg-white/25')} />
    </div>
  )
}

function CardShell({ card, floating, actions }: { card: KanbanCard; floating?: boolean; actions?: ReactNode }) {
  const hasChips = !!(card.priority || card.category || card.tags?.length)
  const actionSlot = actions && !floating ? (
    <span className="-mt-1 -mr-1.5 ml-auto shrink-0" onPointerDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>{actions}</span>
  ) : null
  return (
    <div className={cn('group/row rounded-[12px] border border-line bg-surface p-3', floating ? 'shadow-[0_16px_32px_-12px_rgb(0_0_0/0.28)]' : 'shadow-[0_1px_2px_rgb(0_0_0/0.05)]')}>
      {hasChips && (
        <div className="flex flex-wrap items-center gap-1.5">
          {card.priority && <span className={cn(CHIP, 'font-medium', PRIORITY_STYLES[card.priority])}><Flag size={12} strokeWidth={2.25} aria-hidden />{PRIORITY_LABELS[card.priority]}</span>}
          {card.category && <span className={cn(CHIP, 'bg-subtle text-muted')}>{card.category}</span>}
          {card.tags?.slice(0, 2).map((t) => <span key={t} className={cn(CHIP, 'bg-subtle text-muted')}><Tag size={11} aria-hidden />{t}</span>)}
          {actionSlot}
        </div>
      )}
      <div className={cn('flex items-start gap-1', hasChips && 'mt-2.5')}>
        <p className={cn('m-0 min-w-0 flex-1 text-[14px] leading-snug font-medium break-words', card.done && 'text-muted line-through')}>{card.title}</p>
        {!hasChips && actionSlot}
      </div>
      {card.note && <p className="m-0 mt-1 line-clamp-2 text-[12px] leading-snug text-muted">{card.note}</p>}
      {card.fields && card.fields.length > 0 && (
        <div className="mt-2 space-y-1">
          {card.fields.map((f) => (
            <div key={f.id} className="flex items-center gap-1.5 text-[12px]">
              <span className="w-16 shrink-0 truncate text-muted">{f.label}</span>
              <span className="min-w-0 flex-1 truncate">{f.value}</span>
            </div>
          ))}
        </div>
      )}
      {(card.assignees?.length || card.due || card.progress != null) && (
        <>
          <div className="mt-3 h-px bg-line" />
          <div className="mt-2.5 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              {card.due && <span className={cn('inline-flex items-center gap-1 text-[11.5px] tabular-nums', card.overdue ? 'font-medium text-danger' : card.dueSoon ? 'text-amber-600 dark:text-amber-400' : 'text-muted')}><CalendarDays size={12} strokeWidth={2.25} aria-hidden />{card.due}</span>}
              {card.progress != null && <ProgressRing value={card.progress} />}
            </div>
            <AvatarStack people={card.assignees ?? []} />
          </div>
        </>
      )}
    </div>
  )
}

const TINTS = ['#7b68ee', '#3ea1ff', '#2dd4a7', '#ffa800', '#ff5c8a', '#00c2e0']
function Initials({ p }: { p: KanbanPerson }) {
  let h = 0
  for (let i = 0; i < p.name.length; i++) h = (h * 31 + p.name.charCodeAt(i)) >>> 0
  const initials = p.name.split(' ').slice(0, 2).map((x) => x[0]).join('').toUpperCase()
  return <span className="grid size-full place-items-center text-[9.5px] font-medium text-white" style={{ background: p.color ?? TINTS[h % TINTS.length] }}>{initials}</span>
}

function AvatarStack({ people }: { people: KanbanPerson[] }) {
  const shown = people.slice(0, 3)
  const rest = people.slice(3)
  return (
    <div className="flex items-center">
      {shown.map((p, i) => <span key={p.name + i} title={p.name} className={cn('grid size-[22px] place-items-center overflow-hidden rounded-full ring-2 ring-surface', i > 0 && '-ml-1.5')}><Initials p={p} /></span>)}
      {rest.length > 0 && <span title={rest.map((p) => p.name).join(', ')} className="-ml-1.5 grid size-[22px] place-items-center rounded-full bg-line text-[10px] font-medium text-muted ring-2 ring-surface">+{rest.length}</span>}
    </div>
  )
}

function ProgressRing({ value }: { value: number }) {
  const v = Math.max(0, Math.min(100, value))
  const r = 6
  const c = 2 * Math.PI * r
  return (
    <span className="inline-flex items-center gap-1">
      <svg viewBox="0 0 16 16" aria-hidden className="size-[14px] -rotate-90">
        <circle cx="8" cy="8" r={r} fill="none" strokeWidth="2" className="stroke-black/[0.09] dark:stroke-white/15" />
        <circle cx="8" cy="8" r={r} fill="none" strokeWidth="2" strokeLinecap="round" strokeDasharray={c} strokeDashoffset={c - (c * v) / 100} className={cn('transition-[stroke-dashoffset] duration-300', v >= 100 ? 'stroke-emerald-500' : 'stroke-fg')} />
      </svg>
      <span className="text-[11.5px] text-muted tabular-nums">{v}%</span>
    </span>
  )
}
