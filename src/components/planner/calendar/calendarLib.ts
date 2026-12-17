import { addDays, addMonths, addWeeks, differenceInCalendarDays, endOfMonth, format, isSameMonth, startOfDay, startOfMonth, startOfWeek } from 'date-fns'
import type { CalEvent } from '#/planner/model'

/** Pure calendar maths (ranges, navigation, layout). The equivalents of the reference's missing event-calendar-lib helpers. */
export type CalView = 'month' | 'week' | 'day' | 'days' | 'agenda'
export type WeekStart = 0 | 1

export interface ViewRange { start: Date; end: Date; days: Date[] }

export function viewRange(view: CalView, date: Date, weekStartsOn: WeekStart = 1, dayCount = 3, agendaDays = 30): ViewRange {
  let start: Date
  let n: number
  if (view === 'month') {
    // always six rows so the grid does not jump between months
    start = startOfWeek(startOfMonth(date), { weekStartsOn })
    n = 42
  } else if (view === 'week') {
    start = startOfWeek(date, { weekStartsOn })
    n = 7
  } else if (view === 'day') {
    start = startOfDay(date)
    n = 1
  } else if (view === 'days') {
    start = startOfDay(date)
    n = Math.max(1, dayCount)
  } else {
    start = startOfDay(date)
    n = agendaDays
  }
  const days = Array.from({ length: n }, (_, i) => addDays(start, i))
  return { start, end: addDays(start, n), days }
}

export function stepDate(view: CalView, date: Date, dir: 1 | -1, dayCount = 3, agendaDays = 30): Date {
  if (view === 'month') return addMonths(date, dir)
  if (view === 'week') return addWeeks(date, dir)
  if (view === 'day') return addDays(date, dir)
  if (view === 'days') return addDays(date, dir * dayCount)
  return addDays(date, dir * agendaDays)
}

export function viewTitle(view: CalView, date: Date, range: ViewRange): string {
  if (view === 'month') return format(date, 'MMMM yyyy')
  if (view === 'day') return format(date, 'EEEE, MMMM d, yyyy')
  const a = range.start
  const b = addDays(range.end, -1)
  if (isSameMonth(a, b)) return `${format(a, 'MMM d')} – ${format(b, 'd, yyyy')}`
  if (a.getFullYear() === b.getFullYear()) return `${format(a, 'MMM d')} – ${format(b, 'MMM d, yyyy')}`
  return `${format(a, 'MMM d, yyyy')} – ${format(b, 'MMM d, yyyy')}`
}

export const overlaps = (a: { start: Date; end: Date }, s: Date, e: Date) => a.start < e && a.end > s

/** Lays out as "bars" every all-day or multi-day event that crosses [rowStart, rowStart + days). */
export interface Bar { ev: CalEvent; colStart: number; span: number; lane: number; before: boolean; after: boolean }

export const isBarEvent = (ev: CalEvent) => ev.allDay || differenceInCalendarDays(new Date(ev.end.getTime() - 1), ev.start) >= 1

export function rowBars(events: CalEvent[], rowStart: Date, days: number): { bars: Bar[]; lanes: number } {
  const rowEnd = addDays(rowStart, days)
  const list = events
    .filter((e) => isBarEvent(e) && overlaps(e, rowStart, rowEnd))
    .sort((a, b) => a.start.getTime() - b.start.getTime() || b.end.getTime() - a.end.getTime() || a.title.localeCompare(b.title))
  const laneEnds: number[] = []
  const bars: Bar[] = []
  for (const ev of list) {
    const colStart = Math.max(0, differenceInCalendarDays(ev.start, rowStart))
    const lastDay = new Date(ev.end.getTime() - 1)
    const colEnd = Math.min(days - 1, differenceInCalendarDays(lastDay, rowStart))
    let lane = laneEnds.findIndex((end) => end < colStart)
    if (lane === -1) {
      lane = laneEnds.length
      laneEnds.push(colEnd)
    } else laneEnds[lane] = colEnd
    bars.push({ ev, colStart, span: colEnd - colStart + 1, lane, before: ev.start < rowStart, after: ev.end > rowEnd })
  }
  return { bars, lanes: laneEnds.length }
}

/** Timed events of one day positioned in minutes, overlapping ones side by side (greedy column packing per cluster). */
export interface Positioned { ev: CalEvent; top: number; height: number; col: number; cols: number }

export function layoutDay(events: CalEvent[], day: Date, minHeight = 20): Positioned[] {
  const dayStart = startOfDay(day)
  const dayEnd = addDays(dayStart, 1)
  const list = events
    .filter((e) => !isBarEvent(e) && overlaps(e, dayStart, dayEnd))
    .map((ev) => {
      const s = Math.max(0, (ev.start.getTime() - dayStart.getTime()) / 60000)
      const e = Math.min(1440, (ev.end.getTime() - dayStart.getTime()) / 60000)
      return { ev, top: s, bottom: Math.max(e, s + minHeight) }
    })
    .sort((a, b) => a.top - b.top || b.bottom - a.bottom)
  const out: Positioned[] = []
  let cluster: typeof list = []
  let clusterEnd = -1
  const flush = () => {
    const colEnds: number[] = []
    const placed = cluster.map((x) => {
      let col = colEnds.findIndex((end) => end <= x.top)
      if (col === -1) {
        col = colEnds.length
        colEnds.push(x.bottom)
      } else colEnds[col] = x.bottom
      return { ...x, col }
    })
    for (const p of placed) out.push({ ev: p.ev, top: p.top, height: p.bottom - p.top, col: p.col, cols: colEnds.length })
    cluster = []
  }
  for (const x of list) {
    if (cluster.length && x.top >= clusterEnd) flush()
    cluster.push(x)
    clusterEnd = Math.max(clusterEnd, x.bottom)
  }
  if (cluster.length) flush()
  return out
}

export const eventsOnDay = (events: CalEvent[], day: Date) => {
  const s = startOfDay(day)
  return events.filter((e) => overlaps(e, s, addDays(s, 1))).sort((a, b) => Number(b.allDay) - Number(a.allDay) || a.start.getTime() - b.start.getTime())
}

export const snapMinutes = (m: number, snap = 15) => Math.round(m / snap) * snap
export const inMonth = (d: Date, date: Date) => d >= startOfMonth(date) && d <= endOfMonth(date)
