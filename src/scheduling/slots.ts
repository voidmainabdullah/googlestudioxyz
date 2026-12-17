import { addDaysYmd, hmToMinutes, isHm, isYmd, minutesToHm, wallParts, weekdayOfYmd, zonedWallToUtc } from './tz'

/** One working window on a weekday (0 = Sunday). Several windows on one day leave breaks between them. */
export interface WeeklyRule { day: number; start: string; end: string }
/** A specific date with its own windows; an empty list means "not available that day". */
export interface DateOverride { date: string; intervals: { start: string; end: string }[] }

export interface Availability {
  timezone: string
  weekly: WeeklyRule[]
  overrides: DateOverride[]
  minNoticeMinutes: number
  maxWindowDays: number
  bufferBefore: number
  bufferAfter: number
  /** minutes between slot starts; defaults to the meeting duration */
  slotInterval?: number | null
  /** max confirmed bookings per host day; null = no limit */
  dailyLimit?: number | null
}

export interface Interval { start: Date; end: Date }
export interface Slot { start: string; end: string }

export const DEFAULT_WEEKLY: WeeklyRule[] = [1, 2, 3, 4, 5].flatMap((day) => [
  { day, start: '09:00', end: '12:00' },
  { day, start: '13:00', end: '17:00' },
])

const overlaps = (a0: number, a1: number, b0: number, b1: number) => a0 < b1 && b0 < a1

/** The windows (minutes after midnight, host wall clock) that apply on one host date. */
export function windowsFor(av: Availability, ymd: string): { start: number; end: number }[] {
  const ov = av.overrides.find((o) => o.date === ymd)
  const list = ov ? ov.intervals : av.weekly.filter((r) => r.day === weekdayOfYmd(ymd))
  return list
    .map((w) => ({ start: hmToMinutes(w.start), end: w.end === '24:00' ? 1440 : hmToMinutes(w.end) }))
    .filter((w) => Number.isFinite(w.start) && Number.isFinite(w.end) && w.end > w.start)
    .sort((a, b) => a.start - b.start)
}

export interface SlotQuery {
  availability: Availability
  durationMinutes: number
  /** busy time: other bookings (already widened by their buffers) and calendar events */
  busy: Interval[]
  now: Date
  from: Date
  to: Date
  /** confirmed bookings per host date, for the daily limit */
  perDayCount?: Record<string, number>
}

/**
 * Bookable start times between `from` and `to`. A slot is offered when it sits fully inside a working window, respects the
 * minimum notice and the booking window, and — widened by the buffers — does not touch any busy interval.
 */
export function generateSlots(q: SlotQuery): Slot[] {
  const { availability: av, durationMinutes: dur } = q
  if (!(dur > 0)) return []
  const step = Math.max(5, av.slotInterval || dur)
  const earliest = q.now.getTime() + Math.max(0, av.minNoticeMinutes) * 60000
  const latest = q.now.getTime() + Math.max(1, av.maxWindowDays) * 86400000
  const lo = Math.max(q.from.getTime(), earliest)
  const hi = Math.min(q.to.getTime(), latest)
  if (hi <= lo) return []
  const busy = q.busy.map((b) => [b.start.getTime(), b.end.getTime()] as const)
  const bb = Math.max(0, av.bufferBefore) * 60000
  const ba = Math.max(0, av.bufferAfter) * 60000
  const out: Slot[] = []
  const seen = new Set<number>()
  // host dates that can contain a slot in [lo, hi): one day of slack each side covers every UTC offset
  let ymd = addDaysYmd(wallParts(new Date(lo), av.timezone).ymd, -1)
  const lastYmd = addDaysYmd(wallParts(new Date(hi), av.timezone).ymd, 1)
  for (let guard = 0; ymd <= lastYmd && guard < 400; guard++, ymd = addDaysYmd(ymd, 1)) {
    if (av.dailyLimit && (q.perDayCount?.[ymd] ?? 0) >= av.dailyLimit) continue
    for (const w of windowsFor(av, ymd)) {
      for (let m = w.start; m + dur <= w.end; m += step) {
        const s = zonedWallToUtc(ymd, minutesToHm(m), av.timezone).getTime()
        const e = s + dur * 60000
        if (s < lo || s >= hi || seen.has(s)) continue
        if (busy.some(([b0, b1]) => overlaps(s - bb, e + ba, b0, b1))) continue
        seen.add(s)
        out.push({ start: new Date(s).toISOString(), end: new Date(e).toISOString() })
      }
    }
  }
  return out.sort((a, b) => a.start.localeCompare(b.start))
}

/** True when `start` is exactly one of the offered slots (the server re-checks every booking with this). */
export function isSlotOffered(q: Omit<SlotQuery, 'from' | 'to'>, start: Date): boolean {
  const from = new Date(start.getTime() - 60000)
  const to = new Date(start.getTime() + 60000)
  return generateSlots({ ...q, from, to }).some((s) => new Date(s.start).getTime() === start.getTime())
}

/** Strict parsing of availability coming from a request body. Throws with a readable message. */
export function parseAvailability(v: Record<string, unknown>): Omit<Availability, 'timezone'> {
  const int = (x: unknown, lo: number, hi: number, name: string, fallback?: number) => {
    if ((x === undefined || x === null || x === '') && fallback !== undefined) return fallback
    const n = Number(x)
    if (!Number.isInteger(n) || n < lo || n > hi) throw new Error(`${name} must be a whole number between ${lo} and ${hi}`)
    return n
  }
  const weekly = Array.isArray(v.weekly) ? v.weekly : []
  if (weekly.length > 70) throw new Error('Too many weekly windows')
  const rules: WeeklyRule[] = weekly.map((r) => {
    const o = (r ?? {}) as Record<string, unknown>
    const day = int(o.day, 0, 6, 'day')
    if (!isHm(o.start) || !(isHm(o.end) || o.end === '24:00')) throw new Error('Times must look like 09:00')
    if (hmToMinutes(String(o.end)) <= hmToMinutes(o.start) && o.end !== '24:00') throw new Error('Each window must end after it starts')
    return { day, start: o.start, end: String(o.end) }
  })
  const ovs = Array.isArray(v.overrides) ? v.overrides : []
  if (ovs.length > 366) throw new Error('Too many date overrides')
  const overrides: DateOverride[] = ovs.map((r) => {
    const o = (r ?? {}) as Record<string, unknown>
    if (!isYmd(o.date)) throw new Error('Override dates must look like 2026-12-24')
    const iv = Array.isArray(o.intervals) ? o.intervals : []
    return {
      date: o.date,
      intervals: iv.slice(0, 10).map((w) => {
        const x = (w ?? {}) as Record<string, unknown>
        if (!isHm(x.start) || !isHm(x.end) || hmToMinutes(x.end) <= hmToMinutes(x.start)) throw new Error('Override windows must look like 09:00–12:00')
        return { start: x.start, end: x.end }
      }),
    }
  })
  return {
    weekly: rules,
    overrides,
    minNoticeMinutes: int(v.minNoticeMinutes, 0, 60 * 24 * 60, 'Minimum notice', 240),
    maxWindowDays: int(v.maxWindowDays, 1, 365, 'Booking window', 60),
    bufferBefore: int(v.bufferBefore, 0, 240, 'Buffer before', 0),
    bufferAfter: int(v.bufferAfter, 0, 240, 'Buffer after', 0),
    slotInterval: v.slotInterval === null || v.slotInterval === '' || v.slotInterval === undefined ? null : int(v.slotInterval, 5, 240, 'Slot interval'),
    dailyLimit: v.dailyLimit === null || v.dailyLimit === '' || v.dailyLimit === undefined ? null : int(v.dailyLimit, 1, 50, 'Daily limit'),
  }
}
