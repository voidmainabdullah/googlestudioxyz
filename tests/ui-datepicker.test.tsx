import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { DatePicker, DateTimePicker, TimePicker } from '#/components/ui/DatePicker'
import {
  addDays, addMonths, clampYMD, compareYMD, daysInMonth, formatDate, formatDateTime, formatTime, isOutOfRange, isoToLocalDateTime,
  localDateTimeToIso, monthGrid, parseDate, parseDateTime, parseTime, weekdayLabels,
} from '#/utils/dateParts'

describe('date and time parsing keeps the stored formats', () => {
  it('round-trips YYYY-MM-DD without ever shifting the day', () => {
    for (const s of ['2026-01-01', '2026-02-28', '2024-02-29', '2026-12-31', '0999-06-15']) expect(formatDate(parseDate(s)!)).toBe(s)
    // a stored ISO instant keeps its date part
    expect(formatDate(parseDate('2026-03-05T23:59:59.000Z')!)).toBe('2026-03-05')
  })

  it('rejects things that are not dates', () => {
    for (const v of ['', 'nope', '2026-13-01', '2026-02-30', '2025-02-29', 42, null, undefined]) expect(parseDate(v)).toBeUndefined()
  })

  it('round-trips HH:mm and rejects bad times', () => {
    for (const s of ['00:00', '09:05', '23:59']) expect(formatTime(parseTime(s)!)).toBe(s)
    for (const v of ['24:00', '12:60', 'ab:cd', '', 5, undefined]) expect(parseTime(v)).toBeUndefined()
  })

  it('round-trips the local date-time and defaults a missing time to midnight', () => {
    const p = parseDateTime('2026-07-04T15:30')
    expect(formatDateTime(p.date, p.time)).toBe('2026-07-04T15:30')
    expect(formatDateTime(parseDate('2026-07-04'), undefined)).toBe('2026-07-04T00:00')
    expect(formatDateTime(undefined, parseTime('10:00'))).toBe('')
  })

  it('stores a datetime as an ISO instant and reads it back as the same wall-clock time', () => {
    const local = '2026-05-17T08:45'
    const iso = localDateTimeToIso(local)
    expect(iso).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
    expect(isoToLocalDateTime(iso)).toBe(local)
    expect(localDateTimeToIso('')).toBe('')
    expect(localDateTimeToIso('garbage')).toBe('')
    expect(isoToLocalDateTime('')).toBe('')
    expect(isoToLocalDateTime('not a date')).toBe('')
    expect(isoToLocalDateTime(undefined)).toBe('')
  })
})

describe('calendar maths', () => {
  it('knows month lengths, including leap years', () => {
    expect(daysInMonth(2024, 1)).toBe(29)
    expect(daysInMonth(2026, 1)).toBe(28)
    expect(daysInMonth(2026, 3)).toBe(30)
  })

  it('moves by days and months, clamping the day at month ends', () => {
    expect(formatDate(addDays(parseDate('2026-12-31')!, 1))).toBe('2027-01-01')
    expect(formatDate(addDays(parseDate('2026-03-01')!, -1))).toBe('2026-02-28')
    expect(formatDate(addMonths(parseDate('2026-01-31')!, 1))).toBe('2026-02-28')
    expect(formatDate(addMonths(parseDate('2024-01-31')!, 1))).toBe('2024-02-29')
    expect(formatDate(addMonths(parseDate('2026-01-15')!, -1))).toBe('2025-12-15')
    expect(formatDate(addMonths(parseDate('2026-11-15')!, 14))).toBe('2028-01-15')
  })

  it('builds a 6x7 grid that starts on the chosen weekday', () => {
    const monday = monthGrid(2026, 10, 1) // November 2026 starts on a Sunday
    expect(monday.length).toBe(6)
    expect(monday.every((w) => w.length === 7)).toBe(true)
    expect(formatDate(monday[0]![0]!.day)).toBe('2026-10-26')
    expect(monday[0]![6]!.day).toEqual({ y: 2026, m: 10, d: 1 })
    const sunday = monthGrid(2026, 10, 0)
    expect(formatDate(sunday[0]![0]!.day)).toBe('2026-11-01')
    expect(sunday[0]![0]!.inMonth).toBe(true)
    expect(monday[0]![0]!.inMonth).toBe(false)
    expect(monday.flat().filter((c) => c.inMonth).length).toBe(30)
    expect(weekdayLabels(1)[0]).toBe('Mo')
    expect(weekdayLabels(0)[0]).toBe('Su')
  })

  it('respects min and max', () => {
    const lo = parseDate('2026-05-10')
    const hi = parseDate('2026-05-20')
    expect(isOutOfRange(parseDate('2026-05-09')!, lo, hi)).toBe(true)
    expect(isOutOfRange(parseDate('2026-05-10')!, lo, hi)).toBe(false)
    expect(isOutOfRange(parseDate('2026-05-21')!, lo, hi)).toBe(true)
    expect(isOutOfRange(parseDate('2030-01-01')!, undefined, undefined)).toBe(false)
    expect(formatDate(clampYMD(parseDate('2026-06-01')!, lo, hi))).toBe('2026-05-20')
    expect(compareYMD(lo!, hi!)).toBe(-1)
  })
})

describe('pickers show their value (no native date inputs)', () => {
  it('DatePicker shows the formatted date, or the placeholder when empty', () => {
    const filled = renderToStaticMarkup(<DatePicker value="2026-03-05" onChange={() => {}} aria-label="Due" />)
    expect(filled).toContain('2026')
    expect(filled).toContain('aria-haspopup="dialog"')
    expect(filled).not.toContain('type="date"')
    const empty = renderToStaticMarkup(<DatePicker value="" onChange={() => {}} placeholder="No date" />)
    expect(empty).toContain('No date')
  })

  it('TimePicker shows HH:mm', () => {
    expect(renderToStaticMarkup(<TimePicker value="09:05" onChange={() => {}} />)).toContain('09:05')
    expect(renderToStaticMarkup(<TimePicker value="" onChange={() => {}} placeholder="Any time" />)).toContain('Any time')
  })

  it('DateTimePicker shows the date and the time of the local value', () => {
    const html = renderToStaticMarkup(<DateTimePicker value="2026-03-05T14:30" onChange={() => {}} />)
    expect(html).toContain('14:30')
    expect(html).not.toContain('datetime-local')
  })

  it('an unparseable value is shown as empty rather than crashing', () => {
    expect(() => renderToStaticMarkup(<DatePicker value="garbage" onChange={() => {}} placeholder="Pick" />)).not.toThrow()
    expect(renderToStaticMarkup(<DatePicker value="garbage" onChange={() => {}} placeholder="Pick" />)).toContain('Pick')
  })
})
