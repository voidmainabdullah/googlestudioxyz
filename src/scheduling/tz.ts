/** Time zone maths on top of Intl only (no extra dependency). Works the same in the browser and in the Worker. */

const fmtCache = new Map<string, Intl.DateTimeFormat>()
function partsFormatter(tz: string): Intl.DateTimeFormat {
  let f = fmtCache.get(tz)
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', weekday: 'short' })
    fmtCache.set(tz, f)
  }
  return f
}

export function isValidTimeZone(tz: unknown): tz is string {
  if (typeof tz !== 'string' || !tz || tz.length > 64) return false
  try {
    partsFormatter(tz)
    return true
  } catch {
    return false
  }
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const pad = (n: number) => String(n).padStart(2, '0')

export interface WallParts { ymd: string; hm: string; weekday: number; minutes: number }

/** The wall clock in `tz` at `date`. */
export function wallParts(date: Date, tz: string): WallParts {
  const p: Record<string, string> = {}
  for (const x of partsFormatter(tz).formatToParts(date)) p[x.type] = x.value
  const hour = Number(p.hour) % 24
  return { ymd: `${p.year}-${p.month}-${p.day}`, hm: `${pad(hour)}:${p.minute}`, weekday: WEEKDAYS.indexOf(p.weekday ?? 'Sun'), minutes: hour * 60 + Number(p.minute) }
}

/** Minutes `tz` is ahead of UTC at `date` (e.g. +60 for Europe/Paris in winter). */
export function tzOffsetMinutes(date: Date, tz: string): number {
  const p: Record<string, string> = {}
  for (const x of partsFormatter(tz).formatToParts(date)) p[x.type] = x.value
  const asUtc = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour) % 24, Number(p.minute), Number(p.second))
  return Math.round((asUtc - Math.floor(date.getTime() / 1000) * 1000) / 60000)
}

export const hmToMinutes = (hm: string) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hm)
  return m ? Number(m[1]) * 60 + Number(m[2]) : NaN
}
export const minutesToHm = (n: number) => `${pad(Math.floor(n / 60))}:${pad(n % 60)}`

/**
 * The instant at which the wall clock in `tz` reads `ymd hm`. A wall time skipped by a DST jump resolves to the
 * nearest earlier valid instant; an ambiguous one (clocks going back) resolves to the first occurrence.
 */
export function zonedWallToUtc(ymd: string, hm: string, tz: string): Date {
  const [y, mo, d] = ymd.split('-').map(Number) as [number, number, number]
  const mins = hmToMinutes(hm)
  const guess = Date.UTC(y, mo - 1, d, Math.floor(mins / 60), mins % 60)
  let t = guess - tzOffsetMinutes(new Date(guess), tz) * 60000
  const second = guess - tzOffsetMinutes(new Date(t), tz) * 60000
  if (second !== t) t = Math.min(t, second)
  return new Date(t)
}

export function addDaysYmd(ymd: string, n: number): string {
  const [y, m, d] = ymd.split('-').map(Number) as [number, number, number]
  const dt = new Date(Date.UTC(y, m - 1, d + n))
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`
}

export function weekdayOfYmd(ymd: string): number {
  const [y, m, d] = ymd.split('-').map(Number) as [number, number, number]
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay()
}

export const isYmd = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)
export const isHm = (v: unknown): v is string => typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v)

/** "Tue, Dec 1, 2026 · 3:30 PM" in `tz`, for emails and confirmation screens. */
export function formatInZone(date: Date, tz: string, opts: Intl.DateTimeFormatOptions = { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }): string {
  return new Intl.DateTimeFormat('en-US', { ...opts, timeZone: tz }).format(date)
}

export function browserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  } catch {
    return 'UTC'
  }
}

/** A short, common list for pickers; any valid IANA zone is still accepted. */
export const COMMON_TIME_ZONES = [
  'UTC', 'America/Los_Angeles', 'America/Denver', 'America/Chicago', 'America/New_York', 'America/Toronto', 'America/Sao_Paulo', 'America/Mexico_City',
  'Europe/London', 'Europe/Dublin', 'Europe/Lisbon', 'Europe/Paris', 'Europe/Berlin', 'Europe/Madrid', 'Europe/Rome', 'Europe/Amsterdam', 'Europe/Istanbul', 'Europe/Moscow',
  'Africa/Cairo', 'Africa/Lagos', 'Africa/Johannesburg', 'Asia/Dubai', 'Asia/Karachi', 'Asia/Kolkata', 'Asia/Dhaka', 'Asia/Bangkok', 'Asia/Singapore', 'Asia/Hong_Kong',
  'Asia/Shanghai', 'Asia/Tokyo', 'Asia/Seoul', 'Australia/Perth', 'Australia/Sydney', 'Pacific/Auckland',
]
