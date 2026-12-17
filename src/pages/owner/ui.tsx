import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronDown } from 'lucide-react'
import { Input } from '#/components/ui/controls'
import { cn } from '#/utils/id'

/**
 * Small controls local to the owner console. They are native-control-free (no <select>, no <input type="checkbox">) so they look
 * the same in light and dark themes, and they are keyboard accessible (listbox / checkbox roles).
 */

export interface Opt<T extends string | number> {
  value: T
  label: ReactNode
  /** plain text used for the trigger's accessible name and type-ahead */
  text?: string
  hint?: string
  disabled?: boolean
}

interface SelectProps<T extends string | number> {
  value: T
  onChange: (v: T) => void
  options: Opt<T>[]
  'aria-label': string
  disabled?: boolean
  className?: string
  placeholder?: string
  size?: 'sm' | 'md'
}

export function OwnerSelect<T extends string | number>({ value, onChange, options, disabled, className, placeholder = 'Select…', size = 'md', ...rest }: SelectProps<T>) {
  const id = useId()
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const [pos, setPos] = useState({ top: 0, left: 0, width: 160, maxH: 280, up: false })
  const trigger = useRef<HTMLButtonElement | null>(null)
  const list = useRef<HTMLDivElement | null>(null)
  const selected = options.findIndex((o) => o.value === value)

  const place = useCallback(() => {
    const el = trigger.current
    if (!el) return
    const r = el.getBoundingClientRect()
    const below = window.innerHeight - r.bottom - 12
    const above = r.top - 12
    const up = below < 180 && above > below
    const width = Math.max(r.width, 160)
    const left = Math.max(8, Math.min(r.left, window.innerWidth - width - 8))
    setPos({ top: up ? r.top - 4 : r.bottom + 4, left, width, maxH: Math.max(140, Math.min(320, up ? above : below)), up })
  }, [])

  useLayoutEffect(() => { if (open) place() }, [open, place])

  useEffect(() => {
    if (!open) return
    setActive(selected >= 0 ? selected : 0)
    const raf = requestAnimationFrame(() => list.current?.focus())
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node
      if (list.current?.contains(t) || trigger.current?.contains(t)) return
      setOpen(false)
    }
    const onMove = () => place()
    document.addEventListener('mousedown', onDown)
    window.addEventListener('resize', onMove)
    window.addEventListener('scroll', onMove, true)
    return () => {
      cancelAnimationFrame(raf)
      document.removeEventListener('mousedown', onDown)
      window.removeEventListener('resize', onMove)
      window.removeEventListener('scroll', onMove, true)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  useEffect(() => {
    if (open) document.getElementById(`${id}-${active}`)?.scrollIntoView({ block: 'nearest' })
  }, [active, open, id])

  const choose = (i: number) => {
    const o = options[i]
    if (!o || o.disabled) return
    setOpen(false)
    trigger.current?.focus()
    if (o.value !== value) onChange(o.value)
  }

  const step = (from: number, dir: 1 | -1) => {
    for (let n = 1; n <= options.length; n++) {
      const i = (from + dir * n + options.length * n) % options.length
      if (!options[i]?.disabled) return i
    }
    return from
  }

  const onListKey = (e: ReactKeyboardEvent) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => step(a, 1)) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => step(a, -1)) }
    else if (e.key === 'Home') { e.preventDefault(); setActive(0) }
    else if (e.key === 'End') { e.preventDefault(); setActive(options.length - 1) }
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); choose(active) }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setOpen(false); trigger.current?.focus() }
    else if (e.key === 'Tab') setOpen(false)
    else if (e.key.length === 1) {
      const q = e.key.toLowerCase()
      const i = options.findIndex((o, idx) => idx > active && (o.text ?? String(o.label)).toLowerCase().startsWith(q))
      const j = i >= 0 ? i : options.findIndex((o) => (o.text ?? String(o.label)).toLowerCase().startsWith(q))
      if (j >= 0) setActive(j)
    }
  }

  const current = selected >= 0 ? options[selected] : undefined
  return (
    <>
      <button
        ref={trigger}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? `${id}-list` : undefined}
        aria-label={`${rest['aria-label']}: ${current?.text ?? (typeof current?.label === 'string' ? current.label : placeholder)}`}
        disabled={disabled}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => { if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setOpen(true) } }}
        className={cn(
          'flex w-full min-w-0 items-center justify-between gap-2 rounded-lg border border-line bg-app px-3 text-left text-[13.5px] text-fg transition hover:border-line-strong focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 disabled:cursor-not-allowed disabled:bg-subtle disabled:opacity-70',
          size === 'sm' ? 'h-8' : 'h-9',
          className,
        )}
      >
        <span className={cn('min-w-0 flex-1 truncate', !current && 'text-muted-2')}>{current ? current.label : placeholder}</span>
        <ChevronDown size={14} className={cn('shrink-0 text-muted transition', open && 'rotate-180')} aria-hidden />
      </button>
      {open &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={list}
            id={`${id}-list`}
            role="listbox"
            tabIndex={-1}
            aria-label={rest['aria-label']}
            aria-activedescendant={`${id}-${active}`}
            onKeyDown={onListKey}
            style={{ position: 'fixed', left: pos.left, width: pos.width, maxHeight: pos.maxH, ...(pos.up ? { bottom: window.innerHeight - pos.top } : { top: pos.top }) }}
            className="pop-in scroll-thin z-[95] overflow-auto rounded-xl border border-line bg-surface p-1 shadow-pop focus:outline-none"
          >
            {options.map((o, i) => (
              <div
                key={String(o.value)}
                id={`${id}-${i}`}
                role="option"
                aria-selected={i === selected}
                aria-disabled={o.disabled || undefined}
                onMouseEnter={() => setActive(i)}
                onClick={() => choose(i)}
                className={cn('flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-[13px]', i === active && 'bg-subtle', o.disabled && 'cursor-not-allowed opacity-40')}
              >
                <span className="min-w-0 flex-1 truncate">{o.label}</span>
                {o.hint && <span className="shrink-0 text-[11px] text-muted">{o.hint}</span>}
                {i === selected && <Check size={14} className="shrink-0 text-link" aria-hidden />}
              </div>
            ))}
          </div>,
          document.body,
        )}
    </>
  )
}

/** A checkbox without the native control: a button with role="checkbox". */
export function OwnerCheck({ checked, onChange, label, disabled, hint }: { checked: boolean; onChange: (v: boolean) => void; label: ReactNode; disabled?: boolean; hint?: string }) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn('group inline-flex items-start gap-2 rounded-md text-left text-[13px] focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 disabled:cursor-not-allowed disabled:opacity-50')}
    >
      <span className={cn('mt-px grid size-4 shrink-0 place-items-center rounded border transition', checked ? 'border-primary bg-primary text-white' : 'border-line-strong bg-app group-hover:border-fg/40')}>
        {checked && <Check size={12} strokeWidth={3} aria-hidden />}
      </span>
      <span>
        <span className="block">{label}</span>
        {hint && <span className="block text-xs text-muted">{hint}</span>}
      </span>
    </button>
  )
}

/** Whole-number input that keeps `null` as "empty" (for limits: empty = unlimited). Typing anything but digits is ignored. */
export function NumField({ value, onChange, placeholder, disabled, className, max, ...rest }: { value: number | null; onChange: (v: number | null) => void; placeholder?: string; disabled?: boolean; className?: string; max?: number; 'aria-label': string }) {
  return (
    <Input
      inputMode="numeric"
      aria-label={rest['aria-label']}
      className={cn('tabular-nums', className)}
      placeholder={placeholder}
      disabled={disabled}
      value={value === null ? '' : String(value)}
      onChange={(e) => {
        const t = e.target.value.replace(/[^\d]/g, '').replace(/^0+(?=\d)/, '')
        if (t === '') return onChange(null)
        const n = Number(t)
        onChange(max !== undefined ? Math.min(n, max) : n)
      }}
    />
  )
}

/** A small dot + count that shows a section has unsaved work. */
export function DirtyDot({ n }: { n: number }) {
  if (!n) return null
  return <span className="inline-flex min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-semibold text-white" aria-label={`${n} unsaved`}>{n}</span>
}

export function ProblemList({ problems }: { problems: string[] }) {
  if (!problems.length) return null
  return (
    <ul role="alert" className="mt-3 space-y-0.5 rounded-lg border border-danger/40 bg-danger/5 px-3 py-2 text-xs text-danger">
      {problems.map((p) => <li key={p}>{p}</li>)}
    </ul>
  )
}
