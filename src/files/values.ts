/** Value checks shared by the file profiler and the import validator. Pure, strict where it matters (a typo must not become data). */

const EMAIL = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/

export const normalizeEmail = (s: string) => s.trim().toLowerCase()

export function isEmail(s: string): boolean {
  const v = s.trim()
  return v.length <= 254 && EMAIL.test(v) && !v.includes('..')
}

/** Digits of a phone number, with a leading + kept. "(415) 555-0100 ext 3" -> "4155550100". */
export function phoneDigits(s: string): string {
  const main = s.replace(/\b(?:ext|x|extension)\.?\s*\d+\s*$/i, '')
  const plus = main.trim().startsWith('+') ? '+' : ''
  return plus + main.replace(/\D/g, '')
}

/** A plausible phone number: 7-15 digits (E.164 maximum), with only the punctuation people actually type. */
export function isPhone(s: string): boolean {
  const v = s.trim()
  if (!/^\+?[\d\s().\-/]+(?:\s*(?:ext|x|extension)\.?\s*\d+)?$/i.test(v)) return false
  const d = phoneDigits(v).replace('+', '')
  return d.length >= 7 && d.length <= 15
}

/** Comparable form for duplicate matching: digits only, and the last 10 when longer (so +1 and 1- prefixes still match). */
export function phoneKey(s: string): string {
  const d = phoneDigits(s).replace('+', '')
  return d.length > 10 ? d.slice(-10) : d
}

export function isNumeric(s: string): boolean {
  const v = s.trim().replace(/[$€£¥,%\s]/g, '')
  return v !== '' && v !== '-' && !Number.isNaN(Number(v)) && /^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(v)
}

export function isUrl(s: string): boolean {
  const v = s.trim()
  if (/\s/.test(v)) return false
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(v) ? v : `https://${v}`)
    return /^https?:$/.test(u.protocol) && /\.[a-z]{2,}$/i.test(u.hostname)
  } catch {
    return false
  }
}

export type DateOrder = 'mdy' | 'dmy' | 'unknown'

const pad = (n: number) => String(n).padStart(2, '0')
const validYmd = (y: number, m: number, d: number) => {
  if (m < 1 || m > 12 || d < 1) return false
  const dim = new Date(Date.UTC(y, m, 0)).getUTCDate()
  return d <= dim
}
const fullYear = (y: number, digits: number) => (digits <= 2 ? (y < 70 ? 2000 + y : 1900 + y) : y)

export interface LooseDate {
  /** yyyy-mm-dd */
  date: string
  /** hh:mm when the text had a time */
  time?: string
  /** day and month could be either way round (both 12 or less) */
  ambiguous: boolean
}

/**
 * Read a date written as text. ISO (2024-03-05), y/m/d, d.m.y and m/d/y are understood; month names too (5 Mar 2024).
 * `order` says how to read 03/05/2024: month first (US) or day first. Returns null when it is not a real calendar date.
 */
export function parseLooseDate(input: string, order: DateOrder = 'unknown'): LooseDate | null {
  const s = input.trim()
  if (!s) return null
  let time: string | undefined
  let body = s
  const t = /(?:[T\s])(\d{1,2}):(\d{2})(?::\d{2}(?:\.\d+)?)?\s*(am|pm)?\s*(?:Z|[+-]\d{2}:?\d{2})?$/i.exec(s)
  if (t) {
    let h = Number(t[1])
    if (t[3]) h = (h % 12) + (t[3].toLowerCase() === 'pm' ? 12 : 0)
    if (h > 23 || Number(t[2]) > 59) return null
    time = `${pad(h)}:${t[2]}`
    body = s.slice(0, t.index).trim()
  }
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(body)
  if (m) {
    const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])]
    return validYmd(y, mo, d) ? { date: `${y}-${pad(mo)}-${pad(d)}`, time, ambiguous: false } : null
  }
  m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})$/.exec(body)
  if (m) {
    const a = Number(m[1])
    const b = Number(m[2])
    const y = fullYear(Number(m[3]), m[3].length)
    let month: number
    let day: number
    let ambiguous = false
    if (a > 12 && b <= 12) [day, month] = [a, b]
    else if (b > 12 && a <= 12) [month, day] = [a, b]
    else if (a > 12 && b > 12) return null
    else {
      ambiguous = a !== b && order === 'unknown'
      if (order === 'dmy') [day, month] = [a, b]
      else [month, day] = [a, b]
    }
    return validYmd(y, month, day) ? { date: `${y}-${pad(month)}-${pad(day)}`, time, ambiguous } : null
  }
  const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
  m = /^(\d{1,2})(?:st|nd|rd|th)?[\s-]+([A-Za-z]{3,9})\.?,?[\s-]+(\d{2}|\d{4})$/.exec(body) ?? null
  if (m) {
    const mi = MONTHS.indexOf(m[2].slice(0, 3).toLowerCase())
    const y = fullYear(Number(m[3]), m[3].length)
    return mi >= 0 && validYmd(y, mi + 1, Number(m[1])) ? { date: `${y}-${pad(mi + 1)}-${pad(Number(m[1]))}`, time, ambiguous: false } : null
  }
  m = /^([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{2}|\d{4})$/.exec(body)
  if (m) {
    const mi = MONTHS.indexOf(m[1].slice(0, 3).toLowerCase())
    const y = fullYear(Number(m[3]), m[3].length)
    return mi >= 0 && validYmd(y, mi + 1, Number(m[2])) ? { date: `${y}-${pad(mi + 1)}-${pad(Number(m[2]))}`, time, ambiguous: false } : null
  }
  return null
}

/** Which way round a column of slash dates is written, decided by any value that can only be read one way. */
export function detectDateOrder(values: string[]): DateOrder {
  let mdy = false
  let dmy = false
  for (const v of values) {
    const m = /^\s*(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})\s*$/.exec(v)
    if (!m) continue
    const a = Number(m[1])
    const b = Number(m[2])
    if (a > 12 && b <= 12) dmy = true
    else if (b > 12 && a <= 12) mdy = true
  }
  return dmy && !mdy ? 'dmy' : mdy && !dmy ? 'mdy' : 'unknown'
}
