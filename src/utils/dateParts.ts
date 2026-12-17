/**
 * Calendar maths for the date, time and date-time pickers. Pure functions on plain strings so the stored formats never change:
 *   date      "YYYY-MM-DD"
 *   time      "HH:mm"
 *   datetime  "YYYY-MM-DDTHH:mm" (local wall clock; the field layer turns it into an ISO instant, as the native input did)
 * Dates are handled as year / month (0-11) / day numbers, never through `new Date(string)`, so a timezone can never move a day.
 */
export interface YMD { y: number; m: number; d: number }
export interface HM { h: number; min: number }

const pad = (n: number, w = 2) => String(n).padStart(w, '0')

export const daysInMonth = (y: number, m: number): number => new Date(Date.UTC(y, m + 1, 0)).getUTCDate()

/** Parse "YYYY-MM-DD" (a longer ISO string is cut to its date part). Undefined for anything that is not a real calendar day. */
export function parseDate(v: unknown): YMD | undefined {
  if (typeof v !== 'string') return undefined
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(v.trim())
  if (!m) return undefined
  const y = Number(m[1])
  const mo = Number(m[2]) - 1
  const d = Number(m[3])
  if (mo < 0 || mo > 11 || d < 1 || d > daysInMonth(y, mo)) return undefined
  return { y, m: mo, d }
}

export const formatDate = (p: YMD): string => `${pad(p.y, 4)}-${pad(p.m + 1)}-${pad(p.d)}`

/** Parse "HH:mm" (seconds are ignored). */
export function parseTime(v: unknown): HM | undefined {
  if (typeof v !== 'string') return undefined
  const m = /^(\d{1,2}):(\d{2})/.exec(v.trim())
  if (!m) return undefined
  const h = Number(m[1])
  const min = Number(m[2])
  if (h > 23 || min > 59) return undefined
  return { h, min }
}

export const formatTime = (p: HM): string => `${pad(p.h)}:${pad(p.min)}`

/** "YYYY-MM-DDTHH:mm" into its two parts. */
export function parseDateTime(v: unknown): { date?: YMD; time?: HM } {
  if (typeof v !== 'string') return {}
  const [d, t] = v.split('T')
  return { date: parseDate(d), time: parseTime(t) }
}

export function formatDateTime(date: YMD | undefined, time: HM | undefined): string {
  if (!date) return ''
  return `${formatDate(date)}T${formatTime(time ?? { h: 0, min: 0 })}`
}

/** The local wall-clock "YYYY-MM-DDTHH:mm" of a stored ISO instant ('' when it is not a date). */
export function isoToLocalDateTime(iso: unknown): string {
  if (typeof iso !== 'string' || !iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return `${pad(d.getFullYear(), 4)}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** The ISO instant of a local wall-clock "YYYY-MM-DDTHH:mm" ('' when empty or invalid). */
export function localDateTimeToIso(local: string): string {
  const { date, time } = parseDateTime(local)
  if (!date) return ''
  const d = new Date(date.y, date.m, date.d, time?.h ?? 0, time?.min ?? 0, 0, 0)
  return Number.isNaN(d.getTime()) ? '' : d.toISOString()
}

export const todayYMD = (now: Date = new Date()): YMD => ({ y: now.getFullYear(), m: now.getMonth(), d: now.getDate() })

/** -1, 0 or 1 */
export function compareYMD(a: YMD, b: YMD): number {
  return a.y !== b.y ? Math.sign(a.y - b.y) : a.m !== b.m ? Math.sign(a.m - b.m) : Math.sign(a.d - b.d)
}

export function addDays(p: YMD, n: number): YMD {
  const d = new Date(Date.UTC(p.y, p.m, p.d + n))
  return { y: d.getUTCFullYear(), m: d.getUTCMonth(), d: d.getUTCDate() }
}

/** Move by whole months, keeping the day when the target month has it and clamping to its last day otherwise (31 Jan + 1 month = 28/29 Feb). */
export function addMonths(p: YMD, n: number): YMD {
  const total = p.y * 12 + p.m + n
  const y = Math.floor(total / 12)
  const m = ((total % 12) + 12) % 12
  return { y, m, d: Math.min(p.d, daysInMonth(y, m)) }
}

/** Is the day outside [min, max]? */
export const isOutOfRange = (p: YMD, min?: YMD, max?: YMD): boolean => (!!min && compareYMD(p, min) < 0) || (!!max && compareYMD(p, max) > 0)

/** Pull a day back inside [min, max]. */
export function clampYMD(p: YMD, min?: YMD, max?: YMD): YMD {
  if (min && compareYMD(p, min) < 0) return min
  if (max && compareYMD(p, max) > 0) return max
  return p
}

/** The weeks of a month for a calendar grid: always 6 rows of 7 days, starting on `weekStart` (0 = Sunday, 1 = Monday). */
export function monthGrid(y: number, m: number, weekStart: 0 | 1 = 1): { day: YMD; inMonth: boolean }[][] {
  const first = new Date(Date.UTC(y, m, 1)).getUTCDay()
  const lead = (first - weekStart + 7) % 7
  const start = addDays({ y, m, d: 1 }, -lead)
  const weeks: { day: YMD; inMonth: boolean }[][] = []
  for (let w = 0; w < 6; w++) {
    const row: { day: YMD; inMonth: boolean }[] = []
    for (let i = 0; i < 7; i++) {
      const day = addDays(start, w * 7 + i)
      row.push({ day, inMonth: day.y === y && day.m === m })
    }
    weeks.push(row)
  }
  return weeks
}

export const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
export const WEEKDAYS_SUN = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa']

export const weekdayLabels = (weekStart: 0 | 1 = 1): string[] => [...WEEKDAYS_SUN.slice(weekStart), ...WEEKDAYS_SUN.slice(0, weekStart)]

/** "14 Nov 2026" */
export function displayDate(p: YMD, locale?: string): string {
  return new Date(Date.UTC(p.y, p.m, p.d)).toLocaleDateString(locale, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
}

/** "3:05 PM" or "15:05" */
export function displayTime(p: HM, h12 = false): string {
  if (!h12) return formatTime(p)
  const h = p.h % 12 === 0 ? 12 : p.h % 12
  return `${h}:${pad(p.min)} ${p.h < 12 ? 'AM' : 'PM'}`
}
