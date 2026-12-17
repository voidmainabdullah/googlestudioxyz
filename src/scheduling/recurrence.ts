/** A deliberately small recurrence model that both Zoom and Google Calendar (RRULE) can express exactly. */
export type Freq = 'daily' | 'weekly' | 'monthly'
export interface Recurrence {
  freq: Freq
  interval: number
  /** total number of occurrences (including the first) */
  count?: number
  /** last date (inclusive), YYYY-MM-DD */
  until?: string
  /** weekly only: 0 = Sunday … 6 = Saturday */
  byWeekday?: number[]
}

const RR_DAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA']
const MAX_INTERVAL: Record<Freq, number> = { daily: 90, weekly: 12, monthly: 3 }

export function parseRecurrence(v: unknown): Recurrence | null {
  if (!v || typeof v !== 'object') return null
  const o = v as Record<string, unknown>
  if (o.freq !== 'daily' && o.freq !== 'weekly' && o.freq !== 'monthly') return null
  const interval = Math.min(MAX_INTERVAL[o.freq], Math.max(1, Math.floor(Number(o.interval) || 1)))
  const out: Recurrence = { freq: o.freq, interval }
  const count = Math.floor(Number(o.count))
  if (count >= 2) out.count = Math.min(count, 60)
  if (typeof o.until === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(o.until)) out.until = o.until
  if (!out.count && !out.until) out.count = 10
  if (o.freq === 'weekly' && Array.isArray(o.byWeekday)) {
    const days = [...new Set(o.byWeekday.map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort()
    if (days.length) out.byWeekday = days
  }
  return out
}

/** RFC 5545 rule for Google Calendar / ICS. */
export function toRRule(r: Recurrence): string {
  const parts = [`FREQ=${r.freq.toUpperCase()}`, `INTERVAL=${r.interval}`]
  if (r.count) parts.push(`COUNT=${r.count}`)
  else if (r.until) parts.push(`UNTIL=${r.until.replace(/-/g, '')}T235959Z`)
  if (r.freq === 'weekly' && r.byWeekday?.length) parts.push(`BYDAY=${r.byWeekday.map((d) => RR_DAYS[d]).join(',')}`)
  return `RRULE:${parts.join(';')}`
}

/** Zoom's recurrence object (type 1 daily, 2 weekly, 3 monthly; weekly_days 1 = Sunday … 7 = Saturday). */
export function toZoomRecurrence(r: Recurrence, start: Date) {
  const out: Record<string, unknown> = { type: r.freq === 'daily' ? 1 : r.freq === 'weekly' ? 2 : 3, repeat_interval: r.interval }
  if (r.freq === 'weekly') out.weekly_days = (r.byWeekday?.length ? r.byWeekday : [start.getUTCDay()]).map((d) => d + 1).join(',')
  if (r.freq === 'monthly') out.monthly_day = start.getUTCDate()
  if (r.count) out.end_times = Math.min(r.count, 60)
  else if (r.until) out.end_date_time = `${r.until}T23:59:59Z`
  return out
}

export function describeRecurrence(r: Recurrence | null | undefined): string {
  if (!r) return 'Does not repeat'
  const unit = r.freq === 'daily' ? 'day' : r.freq === 'weekly' ? 'week' : 'month'
  const every = r.interval === 1 ? `Every ${unit}` : `Every ${r.interval} ${unit}s`
  const days = r.freq === 'weekly' && r.byWeekday?.length ? ` on ${r.byWeekday.map((d) => ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d]).join(', ')}` : ''
  const end = r.count ? `, ${r.count} times` : r.until ? `, until ${r.until}` : ''
  return every + days + end
}

/**
 * Occurrence starts of a recurring series that overlap [rangeStart, rangeEnd). Weekly steps use the browser's local week, which
 * is what the calendar draws. Capped so a bad rule can never hang the page.
 */
export function expandOccurrences(start: Date, durationMs: number, r: Recurrence | null | undefined, rangeStart: Date, rangeEnd: Date, max = 400): Date[] {
  if (!r) return start.getTime() < rangeEnd.getTime() && start.getTime() + durationMs > rangeStart.getTime() ? [start] : []
  const until = r.until ? new Date(`${r.until}T23:59:59`).getTime() : Infinity
  const limit = r.count ?? Infinity
  const out: Date[] = []
  let n = 0
  const push = (d: Date) => {
    n++
    const t = d.getTime()
    if (t + durationMs > rangeStart.getTime() && t < rangeEnd.getTime()) out.push(d)
  }
  if (r.freq === 'weekly' && r.byWeekday?.length) {
    const weekStart = new Date(start)
    weekStart.setDate(start.getDate() - start.getDay())
    for (let w = 0; n < limit && out.length < max && w < 2000; w += r.interval) {
      for (const day of r.byWeekday) {
        const d = new Date(weekStart)
        d.setDate(weekStart.getDate() + w * 7 + day)
        d.setHours(start.getHours(), start.getMinutes(), 0, 0)
        if (d.getTime() < start.getTime()) continue
        if (d.getTime() > until || n >= limit || d.getTime() >= rangeEnd.getTime()) return out
        push(d)
      }
    }
    return out
  }
  for (let i = 0; n < limit && out.length < max && i < 5000; i++) {
    const d = new Date(start)
    if (r.freq === 'daily') d.setDate(start.getDate() + i * r.interval)
    else if (r.freq === 'weekly') d.setDate(start.getDate() + i * 7 * r.interval)
    else d.setMonth(start.getMonth() + i * r.interval)
    if (d.getTime() > until || d.getTime() >= rangeEnd.getTime()) break
    push(d)
  }
  return out
}
