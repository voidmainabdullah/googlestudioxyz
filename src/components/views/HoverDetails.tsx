import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { ViewField } from '#/lib/views'
import { fieldText } from '#/lib/views'

const OPEN_DELAY = 450

/**
 * A details card that appears after resting the pointer on a row title (or focusing it), listing the row's first
 * fields. It never takes focus and never blocks a click.
 */
export function HoverDetails<T>({ row, fields, title, children, render }: { row: T; fields: ViewField<T>[]; title: string; children: ReactNode; render?: (f: ViewField<T>, row: T) => ReactNode }) {
  const ref = useRef<HTMLSpanElement | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null)
  const show = () => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => {
      const r = ref.current?.getBoundingClientRect()
      if (!r) return
      const w = 280
      setPos({ top: Math.min(r.bottom + 6, window.innerHeight - 220), left: Math.max(8, Math.min(r.left, window.innerWidth - w - 8)) })
    }, OPEN_DELAY)
  }
  const hide = () => {
    if (timer.current) clearTimeout(timer.current)
    setPos(null)
  }
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current) }, [])
  const shown = fields.filter((f) => fieldText(f, row)).slice(0, 6)
  return (
    <span ref={ref} onMouseEnter={show} onMouseLeave={hide} onFocus={show} onBlur={hide} onPointerDown={hide} className="min-w-0">
      {children}
      {pos && shown.length > 0 && typeof document !== 'undefined' && createPortal(
        <div role="tooltip" style={{ top: pos.top, left: pos.left, width: 280 }} className="pointer-events-none fixed z-[70] rounded-xl border border-line bg-surface p-3 text-[12px] shadow-pop">
          <p className="mb-2 truncate text-[13px] font-medium text-fg">{title}</p>
          <dl className="space-y-1">
            {shown.map((f) => (
              <div key={f.id} className="flex gap-2">
                <dt className="w-24 shrink-0 truncate text-muted">{f.label}</dt>
                <dd className="min-w-0 flex-1 truncate">{render ? render(f, row) : fieldText(f, row)}</dd>
              </div>
            ))}
          </dl>
        </div>,
        document.body,
      )}
    </span>
  )
}
