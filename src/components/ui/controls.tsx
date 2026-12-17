import { forwardRef, useCallback, useEffect, useId, useMemo, useRef, useState, type ChangeEvent, type DragEvent, type InputHTMLAttributes, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from 'react'
import { Check, Minus, Plus, Search, Upload } from 'lucide-react'
import { cn } from '#/utils/id'
import { OPTION_COLORS } from '#/utils/fieldTypes'
import { Popover } from './Popover'
import { SingleSelect, itemsFromChildren, type PickerItem } from './Select'

/** The event a native control would pass to `onChange`, for components that draw their own UI: `e.target.value` and `e.currentTarget.value` hold the new value. */
export function changeEvent<T extends HTMLInputElement | HTMLSelectElement>(value: string, name?: string): ChangeEvent<T> {
  const target = { value, name: name ?? '' }
  return { target, currentTarget: target } as unknown as ChangeEvent<T>
}

export const inputCls =
  'h-9 w-full rounded-lg border border-line bg-app px-3 text-[13.5px] text-fg placeholder:text-muted-2 transition hover:border-line-strong focus:outline-none disabled:cursor-not-allowed disabled:bg-subtle disabled:opacity-70'

/**
 * A text input. `type="number"` renders the custom stepper (`NumberInput`) instead of the browser's spinner;
 * `onChange` still receives an event-shaped object whose `target.value` is the number as a string ('' when empty).
 */
export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(function Input({ className, ...rest }, ref) {
  if (rest.type === 'number') {
    const { value, onChange, min, max, step, disabled, placeholder, id, name, onBlur } = rest
    const toNum = (v: unknown) => (v === undefined || v === null || v === '' || Number.isNaN(Number(v)) ? '' : Number(v))
    return (
      <NumberInput
        id={id}
        value={toNum(value)}
        min={min === undefined ? undefined : Number(min)}
        max={max === undefined ? undefined : Number(max)}
        step={step === undefined || step === 'any' ? 1 : Number(step)}
        disabled={disabled}
        placeholder={placeholder}
        className={className}
        aria-label={rest['aria-label']}
        aria-invalid={rest['aria-invalid'] === true || rest['aria-invalid'] === 'true'}
        onBlur={onBlur ? () => onBlur({} as never) : undefined}
        onChange={(n) => {
          const v = n === '' ? '' : String(n)
          onChange?.(changeEvent<HTMLInputElement>(v, name))
        }}
      />
    )
  }
  return <input ref={ref} className={cn(inputCls, className)} {...rest} />
})

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement>>(function Textarea({ className, ...rest }, ref) {
  return <textarea ref={ref} className={cn(inputCls, 'h-auto min-h-[84px] py-2', className)} {...rest} />
})

type NativeSelectProps = Omit<SelectHTMLAttributes<HTMLSelectElement>, 'onChange' | 'value' | 'defaultValue'> & {
  value?: string | number | readonly string[]
  onChange?: (e: ChangeEvent<HTMLSelectElement>) => void
}

/**
 * The app's select. It is written like a native one (`<Select value onChange><option/>…</Select>`, `onChange` gets `e.target.value`) so
 * every existing form keeps working, but it draws the custom listbox: keyboard navigation, ARIA, a search box on long lists and a
 * bottom sheet on phones. Pass `items` instead of `<option>` children to skip the markup.
 */
export function Select({ className, children, value, onChange, disabled, id, name, onBlur, items, searchable, placeholder, ...rest }: NativeSelectProps & { items?: PickerItem[]; searchable?: boolean; placeholder?: string }) {
  const list = useMemo(() => items ?? itemsFromChildren(children), [items, children])
  const v = Array.isArray(value) ? String(value[0] ?? '') : value == null ? '' : String(value)
  return (
    <SingleSelect
      items={list}
      value={v}
      onValueChange={(next) => onChange?.(changeEvent<HTMLSelectElement>(next, name))}
      disabled={disabled}
      id={id}
      name={name}
      className={className}
      searchable={searchable}
      placeholder={placeholder}
      onBlur={onBlur as (() => void) | undefined}
      aria-label={rest['aria-label']}
      aria-labelledby={rest['aria-labelledby']}
      aria-invalid={rest['aria-invalid'] === true || rest['aria-invalid'] === 'true'}
    />
  )
}

export function SearchInput({ value, onChange, placeholder = 'Search…', className }: { value: string; onChange: (v: string) => void; placeholder?: string; className?: string }) {
  return (
    <div className={cn('relative', className)}>
      <Search size={14} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted" />
      <input aria-label={placeholder} value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} className={cn(inputCls, 'pl-8')} />
    </div>
  )
}

export function Field({ label, hint, error, required, children, className }: { label?: string; hint?: string; error?: string; required?: boolean; children: ReactNode; className?: string }) {
  const id = useId()
  return (
    <div className={cn('space-y-1.5', className)}>
      {label && (
        <label htmlFor={id} className="block text-[13px] font-medium">
          {label}
          {required && <span className="ml-0.5 text-danger">*</span>}
        </label>
      )}
      <div id={id}>{children}</div>
      {hint && !error && <p className="text-xs text-muted">{hint}</p>}
      {error && <p className="text-xs text-danger">{error}</p>}
    </div>
  )
}

const ring = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary'

export function Switch({ checked, onChange, label, disabled, ...aria }: { checked: boolean; onChange: (v: boolean) => void; label?: string; disabled?: boolean; 'aria-label'?: string }) {
  return (
    <label className={cn('inline-flex cursor-pointer items-center gap-2 text-[13px]', disabled && 'cursor-not-allowed opacity-50')}>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={aria['aria-label'] ?? label ?? 'toggle'}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={cn('ui-motion relative h-5 w-9 shrink-0 rounded-full transition-colors duration-150 disabled:cursor-not-allowed', ring, checked ? 'bg-primary' : 'bg-line-strong')}
      >
        <span className={cn('ui-motion absolute top-0.5 left-0.5 size-4 rounded-full bg-white shadow-sm transition-transform duration-150', checked && 'translate-x-4')} />
      </button>
      {label && <span>{label}</span>}
    </label>
  )
}

/** The tick box. A button with role=checkbox (Space toggles), not the browser's checkbox; supports the mixed state. */
export function Checkbox({ checked, onChange, label, disabled, indeterminate, className, ...aria }: { checked: boolean; onChange: (v: boolean) => void; label?: ReactNode; disabled?: boolean; indeterminate?: boolean; className?: string; 'aria-label'?: string }) {
  const mixed = !!indeterminate && !checked
  return (
    <label className={cn('inline-flex cursor-pointer items-center gap-2 text-[13px]', disabled && 'cursor-not-allowed opacity-50', className)}>
      <button
        type="button"
        role="checkbox"
        aria-checked={mixed ? 'mixed' : checked}
        aria-label={aria['aria-label']}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={cn('ui-motion flex size-4 shrink-0 items-center justify-center rounded border text-white transition-colors duration-150 disabled:cursor-not-allowed', ring, checked || mixed ? 'border-primary bg-primary' : 'border-line-strong bg-app hover:border-muted')}
      >
        {checked ? <Check size={11} strokeWidth={3.2} aria-hidden /> : mixed ? <Minus size={11} strokeWidth={3.2} aria-hidden /> : null}
      </button>
      {label}
    </label>
  )
}

/** The round dot of a radio button, for cards that draw their own frame. Decorative: the card carries role="radio". */
export function RadioMark({ checked, className }: { checked: boolean; className?: string }) {
  return (
    <span aria-hidden className={cn('ui-motion flex size-4 shrink-0 items-center justify-center rounded-full border transition-colors duration-150', checked ? 'border-primary' : 'border-line-strong', className)}>
      <span className={cn('ui-motion size-2 rounded-full bg-primary transition-transform duration-150', checked ? 'scale-100' : 'scale-0')} />
    </span>
  )
}

export interface RadioOption { value: string; label: ReactNode; description?: ReactNode; disabled?: boolean }

/** A group of radio buttons with a roving focus: Tab enters the group once, arrow keys move and select, like the native control. */
export function RadioGroup({ value, onChange, options, disabled, orientation = 'horizontal', className, ...aria }: { value: string; onChange: (v: string) => void; options: RadioOption[]; disabled?: boolean; orientation?: 'horizontal' | 'vertical'; className?: string; 'aria-label'?: string; 'aria-labelledby'?: string }) {
  const refs = useRef<(HTMLButtonElement | null)[]>([])
  const enabled = options.map((o, i) => (o.disabled || disabled ? -1 : i)).filter((i) => i >= 0)
  const current = options.findIndex((o) => o.value === value)
  const tabbable = current >= 0 && enabled.includes(current) ? current : enabled[0]
  const move = (e: ReactKeyboardEvent, from: number) => {
    const fwd = e.key === 'ArrowRight' || e.key === 'ArrowDown'
    const back = e.key === 'ArrowLeft' || e.key === 'ArrowUp'
    if (!fwd && !back) return
    e.preventDefault()
    const at = enabled.indexOf(from)
    const to = enabled[(at + (fwd ? 1 : -1) + enabled.length) % enabled.length]
    if (to === undefined) return
    onChange(options[to]!.value)
    refs.current[to]?.focus()
  }
  return (
    <div role="radiogroup" aria-label={aria['aria-label']} aria-labelledby={aria['aria-labelledby']} aria-orientation={orientation} className={cn('flex gap-x-4 gap-y-1.5', orientation === 'vertical' ? 'flex-col' : 'flex-wrap', className)}>
      {options.map((o, i) => {
        const on = o.value === value
        const off = disabled || o.disabled
        return (
          <label key={o.value} className={cn('inline-flex cursor-pointer items-start gap-2 text-[13px]', off && 'cursor-not-allowed opacity-50')}>
            <button
              ref={(el) => { refs.current[i] = el }}
              type="button"
              role="radio"
              aria-checked={on}
              disabled={off}
              tabIndex={i === tabbable ? 0 : -1}
              onClick={() => onChange(o.value)}
              onKeyDown={(e) => move(e, i)}
              className={cn('mt-px rounded-full', ring)}
            >
              <RadioMark checked={on} />
            </button>
            <span>
              {o.label}
              {o.description && <span className="block text-xs text-muted">{o.description}</span>}
            </span>
          </label>
        )
      })}
    </div>
  )
}

// ---- number stepper -------------------------------------------------------------------------------------------------------

const decimalsOf = (n: number) => {
  const s = String(n)
  if (s.includes('e-')) return Number(s.split('e-')[1])
  return s.includes('.') ? s.split('.')[1]!.length : 0
}

/** Step a number by `delta` steps, keeping the step's decimals (0.1 + 0.2 stays 0.3) and staying inside [min, max]. Pure. */
export function stepNumber(current: number | '' | undefined, step: number, delta: number, min?: number, max?: number): number {
  const base = typeof current === 'number' && Number.isFinite(current) ? current : delta > 0 ? (min !== undefined && min > 0 ? min - step : 0) : (max !== undefined && max < 0 ? max + step : 0)
  const dec = Math.max(decimalsOf(step), decimalsOf(base))
  let next = Number((base + step * delta).toFixed(dec))
  if (min !== undefined && next < min) next = min
  if (max !== undefined && next > max) next = max
  return next
}

/** What was typed, as a number ('' when empty or not a number yet: "-", "1.", "abc"). */
export function parseTypedNumber(text: string): number | '' {
  const t = text.trim().replace(',', '.')
  if (t === '' || t === '-' || t === '.' || t === '-.') return ''
  const n = Number(t)
  return Number.isFinite(n) ? n : ''
}

export interface NumberInputProps {
  value: number | '' | undefined | null
  onChange: (v: number | '') => void
  min?: number
  max?: number
  /** the size of one click of − / + and of the arrow keys (Shift = ×10) */
  step?: number
  disabled?: boolean
  placeholder?: string
  className?: string
  id?: string
  'aria-label'?: string
  'aria-invalid'?: boolean
  /** short text drawn inside the field: a currency code, "%" */
  prefix?: ReactNode
  suffix?: ReactNode
  onBlur?: () => void
}

/**
 * A number field with a stepper (− / + buttons, ArrowUp / ArrowDown, Shift for ×10) instead of the browser's spin buttons. It
 * emits a number or '' and never changes what was typed on the way: min and max are for the validation messages, stepping
 * stops at them.
 */
export function NumberInput({ value, onChange, min, max, step = 1, disabled, placeholder, className, id, prefix, suffix, onBlur, ...aria }: NumberInputProps) {
  const external = value === undefined || value === null ? '' : String(value)
  const [text, setText] = useState(external)
  const focused = useRef(false)
  // follow the value from outside (a reset, a stepper click) unless the person is mid-typing the same number
  useEffect(() => {
    if (!focused.current || parseTypedNumber(text) !== (value ?? '')) setText(external)
  }, [external]) // eslint-disable-line react-hooks/exhaustive-deps
  const num = typeof value === 'number' ? value : ''
  const bump = useCallback(
    (delta: number) => {
      const next = stepNumber(num, step, delta, min, max)
      setText(String(next))
      onChange(next)
    },
    [num, step, min, max, onChange],
  )
  const btn = 'ui-motion flex h-full w-7 items-center justify-center text-muted transition-colors hover:bg-subtle hover:text-fg disabled:opacity-40 disabled:hover:bg-transparent'
  return (
    <div className={cn('relative flex h-9 w-full items-center overflow-hidden rounded-lg border border-line bg-app transition focus-within:border-primary hover:border-line-strong aria-[disabled=true]:bg-subtle aria-[disabled=true]:opacity-70', aria['aria-invalid'] && 'border-danger', className)} aria-disabled={disabled || undefined}>
      {prefix && <span className="pointer-events-none pl-3 text-xs text-muted">{prefix}</span>}
      <input
        id={id}
        type="text"
        inputMode={step % 1 === 0 && (min ?? 0) >= 0 ? 'numeric' : 'decimal'}
        role="spinbutton"
        aria-valuenow={typeof value === 'number' ? value : undefined}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-label={aria['aria-label']}
        aria-invalid={aria['aria-invalid'] || undefined}
        autoComplete="off"
        disabled={disabled}
        placeholder={placeholder}
        value={text}
        onFocus={() => { focused.current = true }}
        onBlur={() => { focused.current = false; setText(external); onBlur?.() }}
        onChange={(e) => {
          const t = e.target.value
          if (!/^-?\d*[.,]?\d*$/.test(t)) return
          setText(t)
          onChange(parseTypedNumber(t))
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault()
            bump((e.key === 'ArrowUp' ? 1 : -1) * (e.shiftKey ? 10 : 1))
          }
        }}
        className="h-full min-w-0 flex-1 bg-transparent px-3 text-[13.5px] text-fg outline-none placeholder:text-muted-2 disabled:cursor-not-allowed"
        style={{ paddingLeft: prefix ? 8 : undefined }}
      />
      {suffix && <span className="pointer-events-none pr-1 text-xs text-muted">{suffix}</span>}
      {!disabled && (
        <div className="flex h-full shrink-0 border-l border-line">
          <button type="button" tabIndex={-1} aria-label="Decrease" onClick={() => bump(-1)} disabled={min !== undefined && typeof value === 'number' && value <= min} className={btn}><Minus size={13} /></button>
          <button type="button" tabIndex={-1} aria-label="Increase" onClick={() => bump(1)} disabled={max !== undefined && typeof value === 'number' && value >= max} className={cn(btn, 'border-l border-line')}><Plus size={13} /></button>
        </div>
      )}
    </div>
  )
}

// ---- slider ---------------------------------------------------------------------------------------------------------------

export function Slider({ value, onChange, min = 0, max = 100, step = 1, disabled, ...aria }: { value: number; onChange: (v: number) => void; min?: number; max?: number; step?: number; disabled?: boolean; 'aria-label'?: string }) {
  const track = useRef<HTMLDivElement | null>(null)
  const clamp = (n: number) => Math.min(max, Math.max(min, Math.round((n - min) / step) * step + min))
  const pct = max === min ? 0 : ((value - min) / (max - min)) * 100
  const fromPointer = (clientX: number) => {
    const r = track.current?.getBoundingClientRect()
    if (!r || r.width === 0) return
    onChange(clamp(min + ((clientX - r.left) / r.width) * (max - min)))
  }
  return (
    <div
      ref={track}
      className={cn('relative flex h-6 w-full touch-none items-center', disabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer')}
      onPointerDown={(e) => {
        if (disabled) return
        e.currentTarget.setPointerCapture(e.pointerId)
        fromPointer(e.clientX)
      }}
      onPointerMove={(e) => e.currentTarget.hasPointerCapture(e.pointerId) && fromPointer(e.clientX)}
    >
      <div className="h-1.5 w-full rounded-full bg-line-strong">
        <div className="h-full rounded-full bg-primary" style={{ width: `${pct}%` }} />
      </div>
      <div
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-label={aria['aria-label']}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={value}
        aria-disabled={disabled || undefined}
        onKeyDown={(e) => {
          const big = Math.max(step, (max - min) / 10)
          const d: Record<string, number | undefined> = { ArrowRight: step, ArrowUp: step, ArrowLeft: -step, ArrowDown: -step, PageUp: big, PageDown: -big }
          if (e.key === 'Home') onChange(min)
          else if (e.key === 'End') onChange(max)
          else if (d[e.key] !== undefined) onChange(clamp(value + d[e.key]!))
          else return
          e.preventDefault()
        }}
        className={cn('ui-motion absolute top-1/2 size-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-primary bg-white shadow-sm transition-shadow hover:shadow-md', ring)}
        style={{ left: `${pct}%` }}
      />
    </div>
  )
}

// ---- colour ---------------------------------------------------------------------------------------------------------------

const HEX = /^#[0-9a-f]{6}$/i
const EXTRA_COLORS = ['#ef4444', '#f97316', '#f59e0b', '#eab308', '#84cc16', '#22c55e', '#14b8a6', '#06b6d4', '#3b82f6', '#6366f1', '#8b5cf6', '#d946ef', '#ec4899', '#64748b', '#334155', '#111827']

/** A colour field: a swatch that opens a palette plus a hex box. No browser colour dialog. Emits "#rrggbb". */
export function ColorInput({ value, onChange, disabled, className, ...aria }: { value: string; onChange: (v: string) => void; disabled?: boolean; className?: string; 'aria-label'?: string }) {
  const valid = HEX.test(value)
  const [hex, setHex] = useState(value)
  useEffect(() => setHex(value), [value])
  const palette = useMemo(() => [...new Set([...OPTION_COLORS, ...EXTRA_COLORS].map((c) => c.toLowerCase()))], [])
  return (
    <Popover
      width={232}
      sheet
      label={aria['aria-label'] ?? 'Choose a colour'}
      trigger={({ toggle, ref, open }) => (
        <button
          ref={ref}
          type="button"
          disabled={disabled}
          aria-label={aria['aria-label'] ?? 'Choose a colour'}
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={toggle}
          className={cn('ui-motion size-9 shrink-0 rounded-lg border border-line p-1 transition hover:border-line-strong disabled:cursor-not-allowed disabled:opacity-60', ring, className)}
        >
          <span className="block size-full rounded-md border border-black/10" style={{ background: valid ? value : '#8ab4f8' }} />
        </button>
      )}
    >
      {(close) => (
        <div className="space-y-2 p-1.5">
          <div className="grid grid-cols-8 gap-1.5">
            {palette.map((c) => (
              <button key={c} type="button" aria-label={`Colour ${c}`} aria-pressed={value.toLowerCase() === c} onClick={() => { onChange(c); close() }} className={cn('ui-motion size-6 rounded-full border-2 transition-transform hover:scale-110', value.toLowerCase() === c ? 'border-fg' : 'border-transparent')} style={{ background: c }} />
            ))}
          </div>
          <input
            aria-label="Hex colour"
            value={hex}
            maxLength={7}
            placeholder="#8ab4f8"
            onChange={(e) => {
              const t = e.target.value.startsWith('#') || e.target.value === '' ? e.target.value : `#${e.target.value}`
              setHex(t)
              if (HEX.test(t)) onChange(t.toLowerCase())
            }}
            className={cn(inputCls, 'h-8 font-mono text-xs')}
          />
        </div>
      )}
    </Popover>
  )
}

// ---- files ----------------------------------------------------------------------------------------------------------------

/** Does a dropped file match an `accept` string (".csv,text/csv,image/*")? Empty accept takes everything. Pure. */
export function acceptsFile(file: { name: string; type: string }, accept?: string): boolean {
  if (!accept?.trim()) return true
  const name = file.name.toLowerCase()
  return accept.split(',').map((a) => a.trim().toLowerCase()).filter(Boolean).some((a) => (a.startsWith('.') ? name.endsWith(a) : a.endsWith('/*') ? file.type.toLowerCase().startsWith(a.slice(0, -1)) : file.type.toLowerCase() === a))
}

/**
 * A drop area that also opens the file chooser (click, Enter or Space). The real file input stays hidden behind it. Files that
 * do not match `accept` are skipped (and reported through `onReject`).
 */
export function Dropzone({ onFiles, onReject, accept, multiple, disabled, title = 'Drop files here or click to browse', hint, compact, className, children, ...aria }: { onFiles: (files: File[]) => void; onReject?: (files: File[]) => void; accept?: string; multiple?: boolean; disabled?: boolean; title?: ReactNode; hint?: ReactNode; compact?: boolean; className?: string; children?: ReactNode; 'aria-label'?: string }) {
  const input = useRef<HTMLInputElement | null>(null)
  const [over, setOver] = useState(false)
  const depth = useRef(0)
  const take = (list: FileList | File[] | null | undefined) => {
    const all = [...(list ?? [])]
    if (!all.length) return
    const ok = all.filter((f) => acceptsFile(f, accept))
    const bad = all.filter((f) => !ok.includes(f))
    if (bad.length) onReject?.(bad)
    if (ok.length) onFiles(multiple ? ok : ok.slice(0, 1))
  }
  const stop = (e: DragEvent) => {
    e.preventDefault()
    e.stopPropagation()
  }
  return (
    <div
      role="button"
      tabIndex={disabled ? -1 : 0}
      aria-disabled={disabled || undefined}
      aria-label={aria['aria-label'] ?? (typeof title === 'string' ? title : 'Choose files')}
      onClick={() => !disabled && input.current?.click()}
      onKeyDown={(e) => {
        if (disabled) return
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          input.current?.click()
        }
      }}
      onDragEnter={(e) => { stop(e); depth.current++; if (!disabled) setOver(true) }}
      onDragOver={(e) => { stop(e); if (e.dataTransfer) e.dataTransfer.dropEffect = disabled ? 'none' : 'copy' }}
      onDragLeave={(e) => { stop(e); depth.current = Math.max(0, depth.current - 1); if (!depth.current) setOver(false) }}
      onDrop={(e) => { stop(e); depth.current = 0; setOver(false); if (!disabled) take(e.dataTransfer?.files) }}
      className={cn(
        'ui-motion flex cursor-pointer flex-col items-center justify-center rounded-xl border border-dashed text-center transition-colors',
        ring,
        compact ? 'gap-1 px-4 py-4' : 'gap-1.5 px-6 py-8',
        over ? 'border-primary bg-primary/10' : 'border-line-strong bg-subtle/40 hover:border-muted hover:bg-subtle',
        disabled && 'cursor-not-allowed opacity-50',
        className,
      )}
    >
      {children ?? (
        <>
          <span className={cn('flex items-center justify-center rounded-lg bg-subtle text-muted', compact ? 'size-7' : 'size-9')}><Upload size={compact ? 14 : 16} aria-hidden /></span>
          <span className="text-[13px] font-medium">{title}</span>
          {hint && <span className="text-xs text-muted">{hint}</span>}
        </>
      )}
      <input
        ref={input}
        type="file"
        accept={accept}
        multiple={multiple}
        disabled={disabled}
        tabIndex={-1}
        aria-hidden
        className="sr-only"
        onClick={(e) => e.stopPropagation()}
        onChange={(e) => {
          take(e.target.files)
          e.target.value = ''
        }}
      />
    </div>
  )
}
