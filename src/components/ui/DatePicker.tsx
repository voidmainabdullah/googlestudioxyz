import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { CalendarDays, ChevronLeft, ChevronRight, Clock } from 'lucide-react'
import { cn } from '#/utils/id'
import {
  MONTHS,
  addDays,
  addMonths,
  clampYMD,
  compareYMD,
  displayDate,
  formatDate,
  formatDateTime,
  formatTime,
  isOutOfRange,
  monthGrid,
  parseDate,
  parseDateTime,
  parseTime,
  todayYMD,
  weekdayLabels,
  type HM,
  type YMD,
} from '#/utils/dateParts'
import { FloatingPanel } from './Floating'

/**
 * DatePicker, TimePicker and DateTimePicker: a calendar / time-column popover (a bottom sheet on phones) instead of the browser's
 * native date inputs. The values are the same strings the native inputs used: "YYYY-MM-DD", "HH:mm" and "YYYY-MM-DDTHH:mm".
 */
interface PickerBase {
  disabled?: boolean
  placeholder?: string
  className?: string
  id?: string
  'aria-label'?: string
  'aria-invalid'?: boolean
  clearable?: boolean
  onBlur?: () => void
}

const triggerCls =
  'ui-motion flex h-9 w-full items-center gap-2 rounded-lg border border-line bg-app px-3 text-left text-[13.5px] text-fg transition hover:border-line-strong focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary disabled:cursor-not-allowed disabled:bg-subtle disabled:opacity-70 aria-[invalid=true]:border-danger'

const textBtn = 'rounded-md px-2 py-1 text-[13px] font-medium text-link transition hover:bg-subtle disabled:opacity-40'

// ---- calendar ------------------------------------------------------------------------------------------------------------

interface CalendarProps {
  value?: YMD
  onSelect: (d: YMD) => void
  min?: YMD
  max?: YMD
  weekStart?: 0 | 1
  /** focus the grid when it appears */
  autoFocus?: boolean
}

type Mode = 'days' | 'months' | 'years'

export function Calendar({ value, onSelect, min, max, weekStart = 1, autoFocus }: CalendarProps) {
  const today = useMemo(() => todayYMD(), [])
  const start = clampYMD(value ?? today, min, max)
  const [focus, setFocus] = useState<YMD>(start)
  const [mode, setMode] = useState<Mode>('days')
  const grid = useRef<HTMLDivElement | null>(null)
  const wantFocus = useRef(!!autoFocus)
  const titleId = useId()
  const weeks = useMemo(() => monthGrid(focus.y, focus.m, weekStart), [focus.y, focus.m, weekStart])
  const heads = useMemo(() => weekdayLabels(weekStart), [weekStart])
  const yearBase = Math.floor(focus.y / 12) * 12

  useEffect(() => {
    if (!wantFocus.current || mode !== 'days') return
    wantFocus.current = false
    grid.current?.querySelector<HTMLElement>('[data-focus="true"]')?.focus({ preventScroll: true })
  }, [focus, mode])

  const move = (to: YMD) => {
    wantFocus.current = true
    setFocus(to)
  }

  const onKey = (e: ReactKeyboardEvent) => {
    const k = e.key
    const step: Record<string, YMD | undefined> = {
      ArrowLeft: addDays(focus, -1),
      ArrowRight: addDays(focus, 1),
      ArrowUp: addDays(focus, -7),
      ArrowDown: addDays(focus, 7),
      PageUp: e.shiftKey ? addMonths(focus, -12) : addMonths(focus, -1),
      PageDown: e.shiftKey ? addMonths(focus, 12) : addMonths(focus, 1),
    }
    let to = step[k]
    if (k === 'Home' || k === 'End') {
      const idx = weeks.flat().findIndex((c) => compareYMD(c.day, focus) === 0)
      const col = idx % 7
      to = addDays(focus, k === 'Home' ? -col : 6 - col)
    }
    if (!to) return
    e.preventDefault()
    move(to)
  }

  const prev = () => (mode === 'days' ? setFocus(addMonths(focus, -1)) : mode === 'months' ? setFocus(addMonths(focus, -12)) : setFocus({ ...focus, y: focus.y - 12 }))
  const next = () => (mode === 'days' ? setFocus(addMonths(focus, 1)) : mode === 'months' ? setFocus(addMonths(focus, 12)) : setFocus({ ...focus, y: focus.y + 12 }))
  const title = mode === 'days' ? `${MONTHS[focus.m]} ${focus.y}` : mode === 'months' ? String(focus.y) : `${yearBase} – ${yearBase + 11}`
  const nav = 'flex size-8 items-center justify-center rounded-lg text-muted transition hover:bg-subtle hover:text-fg'

  return (
    <div className="w-full max-w-[320px] select-none" data-testid="calendar">
      <div className="mb-1 flex items-center gap-1">
        <button type="button" aria-label={mode === 'days' ? 'Previous month' : mode === 'months' ? 'Previous year' : 'Previous years'} onClick={prev} className={nav}><ChevronLeft size={16} /></button>
        <button
          type="button"
          id={titleId}
          aria-live="polite"
          onClick={() => setMode(mode === 'days' ? 'months' : mode === 'months' ? 'years' : 'days')}
          className="h-8 min-w-0 flex-1 rounded-lg text-[13.5px] font-semibold transition hover:bg-subtle"
        >
          {title}
        </button>
        <button type="button" aria-label={mode === 'days' ? 'Next month' : mode === 'months' ? 'Next year' : 'Next years'} onClick={next} className={nav}><ChevronRight size={16} /></button>
      </div>

      {mode === 'days' && (
        <div ref={grid} role="grid" aria-labelledby={titleId} onKeyDown={onKey}>
          <div role="row" className="grid grid-cols-7 pb-1">
            {heads.map((h) => <div key={h} role="columnheader" className="py-1 text-center text-[11px] font-medium text-muted-2">{h}</div>)}
          </div>
          {weeks.map((w, wi) => (
            <div key={wi} role="row" className="grid grid-cols-7">
              {w.map(({ day, inMonth }) => {
                const sel = !!value && compareYMD(day, value) === 0
                const isToday = compareYMD(day, today) === 0
                const off = isOutOfRange(day, min, max)
                const isFocus = compareYMD(day, focus) === 0
                return (
                  <button
                    key={formatDate(day)}
                    type="button"
                    role="gridcell"
                    data-focus={isFocus}
                    data-date={formatDate(day)}
                    tabIndex={isFocus ? 0 : -1}
                    aria-selected={sel}
                    aria-current={isToday ? 'date' : undefined}
                    aria-label={displayDate(day)}
                    disabled={off}
                    onClick={() => onSelect(day)}
                    className={cn(
                      'ui-motion m-px flex h-9 items-center justify-center rounded-lg text-[13px] transition-colors sm:h-8',
                      sel ? 'bg-primary font-semibold text-white' : inMonth ? 'text-fg hover:bg-subtle' : 'text-muted-2 hover:bg-subtle',
                      isToday && !sel && 'ring-1 ring-primary/60 ring-inset',
                      off && 'cursor-not-allowed opacity-30 hover:bg-transparent',
                    )}
                  >
                    {day.d}
                  </button>
                )
              })}
            </div>
          ))}
        </div>
      )}

      {mode === 'months' && (
        <div className="grid grid-cols-3 gap-1 py-1">
          {MONTHS.map((m, i) => {
            const on = value ? value.y === focus.y && value.m === i : false
            return (
              <button key={m} type="button" onClick={() => { setFocus(addMonths({ ...focus, m: i }, 0)); setMode('days') }} className={cn('h-10 rounded-lg text-[13px] transition-colors', on ? 'bg-primary font-semibold text-white' : 'hover:bg-subtle')}>
                {m.slice(0, 3)}
              </button>
            )
          })}
        </div>
      )}

      {mode === 'years' && (
        <div className="grid grid-cols-3 gap-1 py-1">
          {Array.from({ length: 12 }, (_, i) => yearBase + i).map((y) => (
            <button key={y} type="button" onClick={() => { setFocus(addMonths({ ...focus, y }, 0)); setMode('months') }} className={cn('h-10 rounded-lg text-[13px] transition-colors', value?.y === y ? 'bg-primary font-semibold text-white' : y === today.y ? 'ring-1 ring-primary/60 ring-inset' : 'hover:bg-subtle')}>
              {y}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

// ---- time columns --------------------------------------------------------------------------------------------------------

function Column({ label, items, value, onPick }: { label: string; items: number[]; value?: number; onPick: (n: number) => void }) {
  const ref = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    ref.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView({ block: 'center' })
  }, [])
  const onKey = (e: ReactKeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    e.preventDefault()
    const i = value === undefined ? -1 : items.indexOf(value)
    const to = items[Math.max(0, Math.min(items.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))]
    if (to === undefined) return
    onPick(to)
    requestAnimationFrame(() => ref.current?.querySelector<HTMLElement>(`[data-n="${to}"]`)?.focus())
  }
  return (
    <div ref={ref} role="listbox" aria-label={label} onKeyDown={onKey} className="scroll-thin h-[210px] w-16 overflow-y-auto rounded-lg border border-line p-1">
      {items.map((n) => (
        <button
          key={n}
          type="button"
          role="option"
          data-n={n}
          aria-selected={value === n}
          tabIndex={value === n || (value === undefined && n === items[0]) ? 0 : -1}
          onClick={() => onPick(n)}
          className={cn('ui-motion flex h-8 w-full items-center justify-center rounded-md text-[13px] tabular-nums transition-colors', value === n ? 'bg-primary font-semibold text-white' : 'hover:bg-subtle')}
        >
          {String(n).padStart(2, '0')}
        </button>
      ))}
    </div>
  )
}

export function TimeColumns({ value, onChange, step = 5 }: { value?: HM; onChange: (t: HM) => void; step?: number }) {
  const hours = useMemo(() => Array.from({ length: 24 }, (_, i) => i), [])
  const minutes = useMemo(() => {
    const base = Array.from({ length: Math.ceil(60 / step) }, (_, i) => i * step).filter((m) => m < 60)
    return value && !base.includes(value.min) ? [...base, value.min].sort((a, b) => a - b) : base
  }, [step, value])
  return (
    <div className="flex justify-center gap-2" data-testid="time-columns">
      <Column label="Hour" items={hours} value={value?.h} onPick={(h) => onChange({ h, min: value?.min ?? 0 })} />
      <Column label="Minute" items={minutes} value={value?.min} onPick={(min) => onChange({ h: value?.h ?? 0, min })} />
    </div>
  )
}

// ---- the three pickers ---------------------------------------------------------------------------------------------------

function useOpen() {
  const [open, setOpen] = useState(false)
  const close = useCallback(() => setOpen(false), [])
  return { open, setOpen, close }
}

export interface DatePickerProps extends PickerBase {
  /** "YYYY-MM-DD" (a longer ISO string is read by its date part); '' for empty */
  value: string
  onChange: (v: string) => void
  min?: string
  max?: string
  weekStart?: 0 | 1
}

export function DatePicker({ value, onChange, min, max, weekStart, disabled, placeholder = 'Pick a date', className, id, clearable = true, onBlur, ...aria }: DatePickerProps) {
  const anchor = useRef<HTMLButtonElement | null>(null)
  const { open, setOpen, close } = useOpen()
  const date = parseDate(value)
  const lo = parseDate(min)
  const hi = parseDate(max)
  const choose = (d: YMD) => {
    onChange(formatDate(d))
    close()
    anchor.current?.focus()
  }
  return (
    <>
      <button ref={anchor} id={id} type="button" aria-haspopup="dialog" aria-expanded={open} aria-label={aria['aria-label'] ? `${aria['aria-label']}${date ? `: ${displayDate(date)}` : ''}` : undefined} aria-invalid={aria['aria-invalid'] || undefined} disabled={disabled} onClick={() => setOpen(!open)} onBlur={onBlur} className={cn(triggerCls, open && 'border-primary hover:border-primary', className)}>
        <CalendarDays size={14} className="shrink-0 text-muted" aria-hidden />
        <span className={cn('min-w-0 flex-1 truncate', !date && 'text-muted-2')}>{date ? displayDate(date) : placeholder}</span>
      </button>
      <FloatingPanel anchor={anchor} open={open} onClose={close} label={aria['aria-label'] ?? 'Choose a date'} className="p-2">
        <Calendar value={date} min={lo} max={hi} weekStart={weekStart} onSelect={choose} autoFocus />
        <div className="mt-1 flex items-center justify-between border-t border-line pt-1.5">
          <button type="button" className={textBtn} disabled={isOutOfRange(todayYMD(), lo, hi)} onClick={() => choose(todayYMD())}>Today</button>
          {clearable && <button type="button" className={cn(textBtn, 'text-muted')} disabled={!date} onClick={() => { onChange(''); close(); anchor.current?.focus() }}>Clear</button>}
        </div>
      </FloatingPanel>
    </>
  )
}

export interface TimePickerProps extends PickerBase {
  /** "HH:mm"; '' for empty */
  value: string
  onChange: (v: string) => void
  /** minutes between the choices in the minute column */
  step?: number
}

export function TimePicker({ value, onChange, step = 5, disabled, placeholder = 'Pick a time', className, id, clearable = true, onBlur, ...aria }: TimePickerProps) {
  const anchor = useRef<HTMLButtonElement | null>(null)
  const { open, setOpen, close } = useOpen()
  const time = parseTime(value)
  return (
    <>
      <button ref={anchor} id={id} type="button" aria-haspopup="dialog" aria-expanded={open} aria-label={aria['aria-label'] ? `${aria['aria-label']}${time ? `: ${formatTime(time)}` : ''}` : undefined} aria-invalid={aria['aria-invalid'] || undefined} disabled={disabled} onClick={() => setOpen(!open)} onBlur={onBlur} className={cn(triggerCls, open && 'border-primary hover:border-primary', className)}>
        <Clock size={14} className="shrink-0 text-muted" aria-hidden />
        <span className={cn('min-w-0 flex-1 truncate tabular-nums', !time && 'text-muted-2')}>{time ? formatTime(time) : placeholder}</span>
      </button>
      <FloatingPanel anchor={anchor} open={open} onClose={close} label={aria['aria-label'] ?? 'Choose a time'} className="p-2">
        <TimeColumns value={time} step={step} onChange={(t) => onChange(formatTime(t))} />
        <div className="mt-1.5 flex items-center justify-between border-t border-line pt-1.5">
          <button type="button" className={textBtn} onClick={() => { const n = new Date(); onChange(formatTime({ h: n.getHours(), min: n.getMinutes() })) }}>Now</button>
          <div className="flex items-center gap-1">
            {clearable && <button type="button" className={cn(textBtn, 'text-muted')} disabled={!time} onClick={() => { onChange(''); close(); anchor.current?.focus() }}>Clear</button>}
            <button type="button" className={textBtn} onClick={() => { close(); anchor.current?.focus() }}>Done</button>
          </div>
        </div>
      </FloatingPanel>
    </>
  )
}

export interface DateTimePickerProps extends PickerBase {
  /** local wall clock "YYYY-MM-DDTHH:mm"; '' for empty */
  value: string
  onChange: (v: string) => void
  min?: string
  max?: string
  step?: number
  weekStart?: 0 | 1
}

export function DateTimePicker({ value, onChange, min, max, step = 5, weekStart, disabled, placeholder = 'Pick a date and time', className, id, clearable = true, onBlur, ...aria }: DateTimePickerProps) {
  const anchor = useRef<HTMLButtonElement | null>(null)
  const { open, setOpen, close } = useOpen()
  const { date, time } = parseDateTime(value)
  const lo = parseDate(min)
  const hi = parseDate(max)
  const text = date ? `${displayDate(date)}, ${formatTime(time ?? { h: 0, min: 0 })}` : ''
  return (
    <>
      <button ref={anchor} id={id} type="button" aria-haspopup="dialog" aria-expanded={open} aria-label={aria['aria-label'] ? `${aria['aria-label']}${text ? `: ${text}` : ''}` : undefined} aria-invalid={aria['aria-invalid'] || undefined} disabled={disabled} onClick={() => setOpen(!open)} onBlur={onBlur} className={cn(triggerCls, open && 'border-primary hover:border-primary', className)}>
        <CalendarDays size={14} className="shrink-0 text-muted" aria-hidden />
        <span className={cn('min-w-0 flex-1 truncate', !date && 'text-muted-2')}>{text || placeholder}</span>
      </button>
      <FloatingPanel anchor={anchor} open={open} onClose={close} label={aria['aria-label'] ?? 'Choose a date and time'} className="p-2">
        <div className="flex flex-col items-center gap-2 sm:flex-row sm:items-start">
          <Calendar value={date} min={lo} max={hi} weekStart={weekStart} onSelect={(d) => onChange(formatDateTime(d, time))} autoFocus />
          <TimeColumns value={time} step={step} onChange={(t) => onChange(formatDateTime(date ?? todayYMD(), t))} />
        </div>
        <div className="mt-1.5 flex items-center justify-between border-t border-line pt-1.5">
          <button type="button" className={textBtn} onClick={() => { const n = new Date(); onChange(formatDateTime(todayYMD(n), { h: n.getHours(), min: n.getMinutes() })) }}>Now</button>
          <div className="flex items-center gap-1">
            {clearable && <button type="button" className={cn(textBtn, 'text-muted')} disabled={!date} onClick={() => { onChange(''); close(); anchor.current?.focus() }}>Clear</button>}
            <button type="button" className={textBtn} onClick={() => { close(); anchor.current?.focus() }}>Done</button>
          </div>
        </div>
      </FloatingPanel>
    </>
  )
}
