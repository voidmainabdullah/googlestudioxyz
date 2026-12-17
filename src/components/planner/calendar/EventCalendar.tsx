import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { addDays, addMinutes, differenceInCalendarDays, format, isSameDay, isToday, startOfDay } from 'date-fns'
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Plus, Repeat, Video } from 'lucide-react'
import { cn } from '#/utils/id'
import type { CalEvent } from '#/planner/model'
import { eventsOnDay, inMonth, layoutDay, rowBars, snapMinutes, stepDate, viewRange, viewTitle, type CalView, type WeekStart } from './calendarLib'

export interface MoveTarget { start: Date; end: Date; allDay: boolean }

export interface EventCalendarProps {
  events: CalEvent[]
  view: CalView
  onViewChange: (v: CalView) => void
  date: Date
  onDateChange: (d: Date) => void
  onEventClick?: (ev: CalEvent) => void
  onEventMove?: (ev: CalEvent, to: MoveTarget) => void
  onSlotClick?: (start: Date, allDay: boolean) => void
  onSelectSlot?: (start: Date, end: Date) => void
  weekStartsOn?: WeekStart
  dayCount?: number
  toolbar?: ReactNode
  className?: string
  /** pixels per hour in the time grid */
  hourHeight?: number
}

const VIEWS: { id: CalView; label: string; key: string }[] = [
  { id: 'month', label: 'Month', key: 'm' },
  { id: 'week', label: 'Week', key: 'w' },
  { id: 'days', label: '3 days', key: 'x' },
  { id: 'day', label: 'Day', key: 'd' },
  { id: 'agenda', label: 'Agenda', key: 'a' },
]
const BAR_H = 20

type Drag = {
  ev: CalEvent
  mode: 'move' | 'resize'
  x: number
  y: number
  /** minutes between the pointer and the event start when it was grabbed (time grid) */
  grab: number
  moved: boolean
  target: MoveTarget | null
}
type Sel = { day: Date; from: number; to: number }

const chipStyle = (ev: CalEvent) => ({ background: `color-mix(in srgb, ${ev.color} 16%, var(--surface))`, borderLeftColor: ev.color })

/** Hit test: the calendar cell under the pointer and, for time columns, the minute. */
function cellAt(x: number, y: number, hourHeight: number): { day: Date; kind: 'month' | 'allday' | 'time'; minute: number } | null {
  const el = (document.elementFromPoint(x, y) as HTMLElement | null)?.closest<HTMLElement>('[data-cal-day]')
  if (!el) return null
  const day = new Date(el.dataset.calDay!)
  const kind = (el.dataset.calKind ?? 'month') as 'month' | 'allday' | 'time'
  const minute = kind === 'time' ? Math.max(0, Math.min(1439, ((y - el.getBoundingClientRect().top) / hourHeight) * 60)) : 0
  return { day, kind, minute }
}

export function EventCalendar({ events, view, onViewChange, date, onDateChange, onEventClick, onEventMove, onSlotClick, onSelectSlot, weekStartsOn = 1, dayCount = 3, toolbar, className, hourHeight = 48 }: EventCalendarProps) {
  const range = useMemo(() => viewRange(view, date, weekStartsOn, dayCount), [view, date, weekStartsOn, dayCount])
  const [drag, setDrag] = useState<Drag | null>(null)
  const dragRef = useRef<Drag | null>(null)
  const [sel, setSel] = useState<Sel | null>(null)
  const selRef = useRef<Sel | null>(null)
  const [announce, setAnnounce] = useState('')

  useEffect(() => {
    if (!drag && !sel) return
    const move = (e: PointerEvent) => {
      const d = dragRef.current
      if (d) {
        if (!d.moved && Math.hypot(e.clientX - d.x, e.clientY - d.y) < 4) return
        const hit = cellAt(e.clientX, e.clientY, hourHeight)
        let target = d.target
        if (hit) {
          const dur = d.ev.end.getTime() - d.ev.start.getTime()
          if (d.mode === 'resize') {
            const dayStart = startOfDay(d.ev.start)
            const end = addMinutes(hit.kind === 'time' ? startOfDay(hit.day) : dayStart, snapMinutes(hit.minute))
            target = { start: d.ev.start, end: end.getTime() - d.ev.start.getTime() < 15 * 60000 ? addMinutes(d.ev.start, 15) : end, allDay: false }
          } else if (hit.kind === 'time') {
            const start = addMinutes(startOfDay(hit.day), snapMinutes(hit.minute - d.grab))
            target = { start, end: new Date(start.getTime() + (d.ev.allDay ? 3600000 : dur)), allDay: false }
          } else {
            const shift = differenceInCalendarDays(hit.day, d.ev.start)
            if (d.ev.allDay || hit.kind === 'month') target = { start: addDays(d.ev.start, shift), end: addDays(d.ev.end, shift), allDay: d.ev.allDay }
            else target = { start: startOfDay(hit.day), end: addDays(startOfDay(hit.day), 1), allDay: true }
          }
        }
        const next = { ...d, moved: true, target }
        dragRef.current = next
        setDrag(next)
        return
      }
      const s = selRef.current
      if (s) {
        const hit = cellAt(e.clientX, e.clientY, hourHeight)
        if (hit?.kind === 'time' && isSameDay(hit.day, s.day)) {
          const next = { ...s, to: Math.max(s.from + 15, snapMinutes(hit.minute + 7.5)) }
          selRef.current = next
          setSel(next)
        }
      }
    }
    const up = () => {
      const d = dragRef.current
      dragRef.current = null
      setDrag(null)
      if (d) {
        if (!d.moved) onEventClick?.(d.ev)
        else if (d.target && (d.target.start.getTime() !== d.ev.start.getTime() || d.target.end.getTime() !== d.ev.end.getTime() || d.target.allDay !== d.ev.allDay)) {
          onEventMove?.(d.ev, d.target)
          setAnnounce(`${d.ev.title} moved to ${format(d.target.start, d.target.allDay ? 'EEEE MMM d' : 'EEEE MMM d, h:mm a')}.`)
        }
        return
      }
      const s = selRef.current
      selRef.current = null
      setSel(null)
      if (s) {
        if (s.to - s.from > 15) onSelectSlot?.(addMinutes(startOfDay(s.day), s.from), addMinutes(startOfDay(s.day), s.to))
        else onSlotClick?.(addMinutes(startOfDay(s.day), s.from), false)
      }
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', up)
    return () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', up)
    }
  }, [drag, sel, hourHeight, onEventClick, onEventMove, onSelectSlot, onSlotClick])

  const startDrag = (e: ReactPointerEvent, ev: CalEvent, mode: 'move' | 'resize' = 'move') => {
    if (e.button !== 0) return
    e.stopPropagation()
    let grab = 0
    const hit = cellAt(e.clientX, e.clientY, hourHeight)
    if (hit?.kind === 'time') grab = hit.minute - (ev.start.getTime() - startOfDay(hit.day).getTime()) / 60000
    const d: Drag = { ev, mode, x: e.clientX, y: e.clientY, grab, moved: false, target: null }
    if (ev.readOnly || ev.recurring || !onEventMove) d.mode = 'move'
    dragRef.current = d
    setDrag(d)
  }
  const pick = (ev: CalEvent) => (e: ReactPointerEvent) => (ev.readOnly || !onEventMove ? (e.button === 0 && (e.stopPropagation(), onEventClick?.(ev))) : startDrag(e, ev))

  const onKey = (e: KeyboardEvent) => {
    const t = e.target as HTMLElement
    if (t.closest('input,textarea,select,[contenteditable=true]') || e.metaKey || e.ctrlKey || e.altKey) return
    const v = VIEWS.find((x) => x.key === e.key.toLowerCase())
    if (v) { e.preventDefault(); onViewChange(v.id) }
    else if (e.key === 't') { e.preventDefault(); onDateChange(new Date()) }
    else if (e.key === 'j' || e.key === 'n') { e.preventDefault(); onDateChange(stepDate(view, date, 1, dayCount)) }
    else if (e.key === 'k' || e.key === 'p') { e.preventDefault(); onDateChange(stepDate(view, date, -1, dayCount)) }
  }

  const dragKey = drag?.moved ? drag.ev.key : null
  const shown = dragKey && drag?.target ? events.map((ev) => (ev.key === dragKey ? { ...ev, ...drag.target!, key: `${ev.key}#ghost` } : ev)) : events

  return (
    <div className={cn('flex min-h-0 flex-col overflow-hidden rounded-xl border border-line bg-surface text-xs', drag?.moved && 'cursor-grabbing select-none', className)} onKeyDown={onKey}>
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-2">
        <div className="flex items-center gap-1">
          <button type="button" onClick={() => onDateChange(new Date())} title="Today (T)" className="h-8 rounded-lg border border-line px-3 text-[13px] font-medium hover:bg-subtle">Today</button>
          <button type="button" aria-label="Previous" title="Previous (K)" onClick={() => onDateChange(stepDate(view, date, -1, dayCount))} className="grid size-8 place-items-center rounded-lg text-muted hover:bg-subtle hover:text-fg"><ChevronLeft size={16} /></button>
          <button type="button" aria-label="Next" title="Next (J)" onClick={() => onDateChange(stepDate(view, date, 1, dayCount))} className="grid size-8 place-items-center rounded-lg text-muted hover:bg-subtle hover:text-fg"><ChevronRight size={16} /></button>
        </div>
        <h2 className="min-w-0 flex-1 truncate text-[15px] font-semibold" aria-live="polite">{viewTitle(view, date, range)}</h2>
        {toolbar}
        <div className="inline-flex rounded-lg border border-line bg-subtle p-0.5" role="tablist" aria-label="Calendar view">
          {VIEWS.map((v) => (
            <button key={v.id} type="button" role="tab" aria-selected={view === v.id} title={`${v.label} (${v.key.toUpperCase()})`} onClick={() => onViewChange(v.id)} className={cn('rounded-md px-2.5 py-1 text-[12.5px] font-medium transition', view === v.id ? 'bg-surface text-fg' : 'text-muted hover:text-fg')}>{v.label}</button>
          ))}
        </div>
      </div>
      <div className="min-h-0 flex-1" tabIndex={-1}>
        {view === 'month' && <MonthView date={date} days={range.days} events={shown} pick={pick} onOpen={onEventClick} onSlotClick={onSlotClick} dragKey={dragKey} />}
        {(view === 'week' || view === 'day' || view === 'days') && (
          <TimeGrid days={range.days} events={shown} pick={pick} startDrag={onEventMove ? startDrag : undefined} dragKey={dragKey} hourHeight={hourHeight} sel={sel}
            onBackgroundDown={(day, minute) => { const s = { day, from: Math.floor(minute / 15) * 15, to: Math.floor(minute / 15) * 15 + 15 }; selRef.current = s; setSel(s) }}
            onAllDayClick={(day) => onSlotClick?.(day, true)} />
        )}
        {view === 'agenda' && <AgendaView days={range.days} events={events} onEventClick={onEventClick} onAdd={(d) => onSlotClick?.(d, true)} />}
      </div>
      <p className="sr-only" role="status" aria-live="polite">{announce}</p>
    </div>
  )
}

function Chip({ ev, onPointerDown, onOpen, ghost, compact }: { ev: CalEvent; onPointerDown: (e: ReactPointerEvent) => void; onOpen?: (ev: CalEvent) => void; ghost?: boolean; compact?: boolean }) {
  return (
    <div role="button" tabIndex={0} onPointerDown={onPointerDown} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpen?.(ev) } }}
      title={`${ev.title}${ev.allDay ? '' : ` · ${format(ev.start, 'h:mm a')}`}${ev.subtitle ? ` · ${ev.subtitle}` : ''}`}
      style={chipStyle(ev)}
      className={cn('flex h-[18px] min-w-0 items-center gap-1 truncate rounded-[5px] border-l-[3px] px-1.5 text-[11px] leading-none', ev.readOnly ? 'cursor-pointer' : 'cursor-grab touch-none', ev.done && 'text-muted line-through', ghost && 'opacity-90 ring-2 ring-primary/50')}>
      {!ev.allDay && !compact && <span className="shrink-0 text-muted tabular-nums">{format(ev.start, 'h:mm')}</span>}
      {ev.kind === 'meeting' && <Video size={10} className="shrink-0" aria-hidden />}
      {ev.recurring && <Repeat size={10} className="shrink-0" aria-hidden />}
      <span className="truncate font-medium">{ev.title}</span>
    </div>
  )
}

function MonthView({ date, days, events, pick, onOpen, onSlotClick, dragKey }: { date: Date; days: Date[]; events: CalEvent[]; pick: (ev: CalEvent) => (e: ReactPointerEvent) => void; onOpen?: (ev: CalEvent) => void; onSlotClick?: (d: Date, allDay: boolean) => void; dragKey: string | null }) {
  const [more, setMore] = useState<string | null>(null)
  const weeks = Array.from({ length: days.length / 7 }, (_, i) => days.slice(i * 7, i * 7 + 7))
  const MAX_LINES = 3
  return (
    <div className="flex h-full min-h-[560px] flex-col">
      <div className="grid grid-cols-7 border-b border-line">
        {weeks[0]!.map((d) => <div key={d.toISOString()} className="px-2 py-1.5 text-[11px] font-medium text-muted uppercase">{format(d, 'EEE')}</div>)}
      </div>
      <div className="grid flex-1 grid-rows-6">
        {weeks.map((week) => {
          const { bars, lanes } = rowBars(events, week[0]!, 7)
          return (
            <div key={week[0]!.toISOString()} className="relative grid min-h-[92px] grid-cols-7 border-b border-line last:border-b-0">
              {week.map((d, col) => {
                const dayEvents = eventsOnDay(events, d)
                const singles = dayEvents.filter((e) => !bars.some((b) => b.ev.key === e.key))
                const visibleLanes = Math.min(lanes, MAX_LINES)
                const room = MAX_LINES - visibleLanes
                const hiddenBars = bars.filter((b) => b.lane >= MAX_LINES && b.colStart <= col && col < b.colStart + b.span).length
                const hidden = Math.max(0, singles.length - room) + hiddenBars
                const k = d.toISOString()
                return (
                  <div key={k} data-cal-day={k} data-cal-kind="month" onClick={(e) => { if (e.target === e.currentTarget || (e.target as HTMLElement).dataset.calBg) onSlotClick?.(d, true) }}
                    className={cn('group relative min-w-0 border-r border-line p-1 last:border-r-0', !inMonth(d, date) && 'bg-subtle/40 text-muted-2', isToday(d) && 'bg-primary-soft/40')}>
                    <div data-cal-bg="1" className="flex items-center justify-between">
                      <span className={cn('grid size-6 place-items-center rounded-full text-[12px] tabular-nums', isToday(d) && 'bg-primary font-semibold text-white')}>{format(d, 'd')}</span>
                      {onSlotClick && <button type="button" aria-label={`Add on ${format(d, 'MMM d')}`} onClick={() => onSlotClick(d, true)} className="grid size-5 place-items-center rounded text-muted opacity-0 group-hover:opacity-100 hover:bg-subtle hover:text-fg focus:opacity-100"><Plus size={12} /></button>}
                    </div>
                    <div data-cal-bg="1" style={{ marginTop: visibleLanes * (BAR_H + 2) }} className="space-y-0.5">
                      {singles.slice(0, room).map((ev) => <Chip key={ev.key} ev={ev} onPointerDown={pick(ev)} onOpen={onOpen} ghost={dragKey !== null && ev.key.endsWith('#ghost')} />)}
                      {hidden > 0 && <button type="button" onClick={() => setMore(more === k ? null : k)} className="px-1 text-[11px] font-medium text-muted hover:text-fg">+{hidden} more</button>}
                    </div>
                    {more === k && (
                      <div className="absolute top-1 left-1 z-30 w-56 rounded-lg border border-line bg-surface p-2 shadow-pop" onPointerDown={(e) => e.stopPropagation()}>
                        <div className="mb-1 flex items-center justify-between text-[12px] font-medium">{format(d, 'EEE, MMM d')}<button type="button" aria-label="Close" onClick={() => setMore(null)} className="text-muted hover:text-fg">×</button></div>
                        <div className="max-h-64 space-y-0.5 overflow-y-auto">{dayEvents.map((ev) => <Chip key={ev.key} ev={ev} onPointerDown={pick(ev)} onOpen={onOpen} />)}</div>
                      </div>
                    )}
                  </div>
                )
              })}
              <div className="pointer-events-none absolute inset-x-0 top-8">
                {bars.filter((b) => b.lane < MAX_LINES).map((b) => (
                  <div key={b.ev.key} className="pointer-events-auto absolute px-0.5" style={{ left: `${(b.colStart / 7) * 100}%`, width: `${(b.span / 7) * 100}%`, top: b.lane * (BAR_H + 2) }}>
                    <div role="button" tabIndex={0} onPointerDown={pick(b.ev)} title={b.ev.title} style={chipStyle(b.ev)}
                      className={cn('flex h-[20px] items-center gap-1 truncate border-l-[3px] px-1.5 text-[11px] font-medium', b.before ? 'rounded-l-none border-l-0' : 'rounded-l-[5px]', b.after ? 'rounded-r-none' : 'rounded-r-[5px]', b.ev.readOnly ? 'cursor-pointer' : 'cursor-grab touch-none', b.ev.done && 'text-muted line-through', b.ev.key.endsWith('#ghost') && 'ring-2 ring-primary/50')}>
                      {b.ev.kind === 'meeting' && <Video size={10} aria-hidden />}
                      <span className="truncate">{b.ev.title}</span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}

function TimeGrid({ days, events, pick, startDrag, dragKey, hourHeight, sel, onBackgroundDown, onAllDayClick }: {
  days: Date[]; events: CalEvent[]; pick: (ev: CalEvent) => (e: ReactPointerEvent) => void; startDrag?: (e: ReactPointerEvent, ev: CalEvent, mode: 'move' | 'resize') => void
  dragKey: string | null; hourHeight: number; sel: Sel | null; onBackgroundDown: (day: Date, minute: number) => void; onAllDayClick: (day: Date) => void
}) {
  const scroller = useRef<HTMLDivElement>(null)
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 30000)
    return () => clearInterval(t)
  }, [])
  useEffect(() => {
    if (scroller.current) scroller.current.scrollTop = hourHeight * 7
  }, [hourHeight])
  const { bars, lanes } = rowBars(events, days[0]!, days.length)
  const cols = `3.5rem repeat(${days.length}, minmax(0, 1fr))`
  return (
    <div className="flex h-full min-h-[560px] flex-col">
      <div className="grid border-b border-line" style={{ gridTemplateColumns: cols }}>
        <div />
        {days.map((d) => (
          <div key={d.toISOString()} className={cn('border-l border-line px-2 py-1.5 text-center', isToday(d) && 'text-primary')}>
            <div className="text-[11px] font-medium text-muted uppercase">{format(d, 'EEE')}</div>
            <div className={cn('mx-auto mt-0.5 grid size-7 place-items-center rounded-full text-[15px] tabular-nums', isToday(d) && 'bg-primary font-semibold text-white')}>{format(d, 'd')}</div>
          </div>
        ))}
      </div>
      <div className="relative grid border-b border-line" style={{ gridTemplateColumns: cols, minHeight: Math.max(1, lanes) * (BAR_H + 2) + 8 }}>
        <div className="self-center pr-2 text-right text-[10px] text-muted-2">all-day</div>
        {days.map((d) => <div key={d.toISOString()} data-cal-day={d.toISOString()} data-cal-kind="allday" onClick={(e) => { if (e.target === e.currentTarget) onAllDayClick(d) }} className="border-l border-line" />)}
        <div className="pointer-events-none absolute inset-y-1 right-0 left-14">
          {bars.map((b) => (
            <div key={b.ev.key} className="pointer-events-auto absolute px-0.5" style={{ left: `${(b.colStart / days.length) * 100}%`, width: `${(b.span / days.length) * 100}%`, top: b.lane * (BAR_H + 2) }}>
              <div role="button" tabIndex={0} onPointerDown={pick(b.ev)} title={b.ev.title} style={chipStyle(b.ev)} className={cn('flex h-[20px] items-center truncate rounded-[5px] border-l-[3px] px-1.5 text-[11px] font-medium', b.ev.readOnly ? 'cursor-pointer' : 'cursor-grab touch-none', b.ev.done && 'text-muted line-through', b.ev.key.endsWith('#ghost') && 'ring-2 ring-primary/50')}>
                <span className="truncate">{b.ev.title}</span>
              </div>
            </div>
          ))}
        </div>
      </div>
      <div ref={scroller} className="scroll-thin relative min-h-0 flex-1 overflow-y-auto" style={{ maxHeight: 640 }}>
        <div className="grid" style={{ gridTemplateColumns: cols, height: hourHeight * 24 }}>
          <div className="relative">
            {Array.from({ length: 23 }, (_, h) => <div key={h} className="absolute right-2 -translate-y-1/2 text-[10px] text-muted-2 tabular-nums" style={{ top: (h + 1) * hourHeight }}>{format(new Date(2000, 0, 1, h + 1), 'h a')}</div>)}
          </div>
          {days.map((d) => {
            const k = d.toISOString()
            const placed = layoutDay(events, d)
            return (
              <div key={k} data-cal-day={k} data-cal-kind="time" className={cn('relative border-l border-line', isToday(d) && 'bg-primary-soft/20')}
                onPointerDown={(e) => { if (e.button === 0 && e.target === e.currentTarget) onBackgroundDown(d, ((e.clientY - e.currentTarget.getBoundingClientRect().top) / hourHeight) * 60) }}>
                {Array.from({ length: 24 }, (_, h) => <div key={h} className="pointer-events-none absolute inset-x-0 border-t border-line/70" style={{ top: h * hourHeight }} />)}
                {sel && isSameDay(sel.day, d) && <div className="pointer-events-none absolute inset-x-1 rounded-md border border-primary/50 bg-primary/15 px-1.5 py-0.5 text-[11px] font-medium text-primary" style={{ top: (sel.from / 60) * hourHeight, height: ((sel.to - sel.from) / 60) * hourHeight }}>{format(addMinutes(startOfDay(d), sel.from), 'h:mm')} – {format(addMinutes(startOfDay(d), sel.to), 'h:mm a')}</div>}
                {placed.map((p) => {
                  const short = p.height < 45
                  return (
                    <div key={p.ev.key} role="button" tabIndex={0} onPointerDown={pick(p.ev)} title={`${p.ev.title} · ${format(p.ev.start, 'h:mm a')} – ${format(p.ev.end, 'h:mm a')}`}
                      style={{ ...chipStyle(p.ev), top: (p.top / 60) * hourHeight, height: Math.max(18, (p.height / 60) * hourHeight - 2), left: `calc(${(p.col / p.cols) * 100}% + 2px)`, width: `calc(${100 / p.cols}% - 4px)` }}
                      className={cn('absolute overflow-hidden rounded-md border-l-[3px] px-1.5 py-0.5 text-[11px] leading-tight shadow-[0_1px_2px_rgb(0_0_0/0.06)]', p.ev.readOnly ? 'cursor-pointer' : 'cursor-grab touch-none', p.ev.done && 'text-muted line-through', p.ev.key.endsWith('#ghost') && 'z-20 ring-2 ring-primary/50', dragKey && p.ev.key === dragKey && 'opacity-40')}>
                      <div className={cn('flex items-center gap-1 font-medium', short && 'truncate')}>{p.ev.kind === 'meeting' && <Video size={10} aria-hidden />}{p.ev.recurring && <Repeat size={10} aria-hidden />}<span className="truncate">{p.ev.title}</span>{short && <span className="shrink-0 font-normal text-muted">{format(p.ev.start, 'h:mm')}</span>}</div>
                      {!short && <div className="text-muted tabular-nums">{format(p.ev.start, 'h:mm')} – {format(p.ev.end, 'h:mm a')}</div>}
                      {!short && p.ev.subtitle && <div className="truncate text-muted">{p.ev.subtitle}</div>}
                      {startDrag && !p.ev.readOnly && !p.ev.recurring && <div aria-hidden onPointerDown={(e) => startDrag(e, p.ev, 'resize')} className="absolute inset-x-0 bottom-0 h-1.5 cursor-ns-resize" />}
                    </div>
                  )
                })}
                {isToday(d) && <div className="pointer-events-none absolute inset-x-0 z-10 border-t-2 border-danger" style={{ top: ((now.getHours() * 60 + now.getMinutes()) / 60) * hourHeight }}><span className="absolute -top-[5px] -left-[5px] size-2 rounded-full bg-danger" /></div>}
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}

function AgendaView({ days, events, onEventClick, onAdd }: { days: Date[]; events: CalEvent[]; onEventClick?: (ev: CalEvent) => void; onAdd: (d: Date) => void }) {
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
  const withEvents = days.map((d) => ({ d, list: eventsOnDay(events, d) })).filter((x) => x.list.length)
  if (!withEvents.length) return <div className="grid min-h-[320px] place-items-center p-8 text-center text-[13px] text-muted">Nothing scheduled in the next {days.length} days.</div>
  return (
    <div className="scroll-thin max-h-[720px] divide-y divide-line overflow-y-auto">
      {withEvents.map(({ d, list }) => {
        const k = d.toISOString()
        const closed = collapsed.has(k)
        return (
          <div key={k} className="flex gap-4 px-4 py-3">
            <div className="w-24 shrink-0">
              <button type="button" aria-expanded={!closed} onClick={() => setCollapsed((s) => { const n = new Set(s); if (n.has(k)) n.delete(k); else n.add(k); return n })} className="flex items-center gap-2 text-left">
                <span className={cn('grid size-9 place-items-center rounded-full text-[15px] font-semibold tabular-nums', isToday(d) ? 'bg-primary text-white' : 'bg-subtle')}>{format(d, 'd')}</span>
                <span className="text-[12px] leading-tight"><span className="block font-medium">{format(d, 'EEE')}</span><span className="text-muted">{format(d, 'MMM')}</span></span>
                {closed ? <ChevronDown size={14} className="text-muted" /> : <ChevronUp size={14} className="text-muted" />}
              </button>
            </div>
            <div className="min-w-0 flex-1 space-y-1">
              {closed ? (
                <button type="button" onClick={() => setCollapsed((s) => { const n = new Set(s); n.delete(k); return n })} className="flex items-center gap-1.5 py-1.5 text-[12px] text-muted">
                  {list.slice(0, 6).map((ev) => <span key={ev.key} className="size-2 rounded-full" style={{ background: ev.color }} />)}
                  {list.length} {list.length === 1 ? 'item' : 'items'}
                </button>
              ) : (
                list.map((ev) => (
                  <button key={ev.key} type="button" onClick={() => onEventClick?.(ev)} style={chipStyle(ev)} className="flex w-full items-center gap-3 rounded-md border-l-[3px] px-3 py-2 text-left text-[13px] hover:brightness-95">
                    <span className="w-28 shrink-0 text-[12px] text-muted tabular-nums">{ev.allDay ? 'All day' : `${format(ev.start, 'h:mm a')} – ${format(ev.end, 'h:mm a')}`}</span>
                    <span className={cn('min-w-0 flex-1 truncate font-medium', ev.done && 'text-muted line-through')}>{ev.title}</span>
                    {ev.kind === 'meeting' && <Video size={13} className="shrink-0 text-muted" aria-hidden />}
                    {ev.subtitle && <span className="shrink-0 text-[12px] text-muted">{ev.subtitle}</span>}
                  </button>
                ))
              )}
              {!closed && <button type="button" onClick={() => onAdd(d)} className="flex items-center gap-1 px-3 py-1 text-[12px] text-muted hover:text-fg"><Plus size={12} />Add</button>}
            </div>
          </div>
        )
      })}
    </div>
  )
}
