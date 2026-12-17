import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { cn } from '#/utils/id'

/** True on narrow screens (phones): pickers become bottom sheets there. SSR-safe (false until mounted). */
export function useNarrow(maxWidth = 640): boolean {
  const [narrow, setNarrow] = useState(false)
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return
    const q = window.matchMedia(`(max-width: ${maxWidth}px)`)
    const on = () => setNarrow(q.matches)
    on()
    q.addEventListener('change', on)
    return () => q.removeEventListener('change', on)
  }, [maxWidth])
  return narrow
}

export interface FloatingPanelProps {
  anchor: RefObject<HTMLElement | null>
  open: boolean
  onClose: () => void
  children: ReactNode
  /** accessible name of the panel (dialog label on the sheet) */
  label?: string
  /** fixed width in px; by default the panel is as wide as its content */
  width?: number
  /** make the panel at least as wide as the anchor */
  matchWidth?: boolean
  align?: 'left' | 'right'
  /** narrow screens show a bottom sheet (default true) */
  sheet?: boolean
  className?: string
  role?: string
  id?: string
  /** keep focus where it is (a combobox keeps focus in its input) */
  focusable?: boolean
}

/**
 * The one floating surface behind every picker and menu: a portal panel that flips above the anchor when there is no room below,
 * stays inside the viewport, closes on an outside press or Escape, fades and scales in (see .ui-pop in styles.css), and turns into
 * a bottom sheet with a backdrop on narrow screens.
 */
export function FloatingPanel({ anchor, open, onClose, children, label, width, matchWidth, align = 'left', sheet = true, className, role, id }: FloatingPanelProps) {
  const panel = useRef<HTMLDivElement | null>(null)
  const narrow = useNarrow()
  const asSheet = sheet && narrow
  const [pos, setPos] = useState<{ top: number; left: number; maxH: number; minW: number; up: boolean } | null>(null)

  const place = useCallback(() => {
    const el = anchor.current
    if (!el || asSheet) return
    const r = el.getBoundingClientRect()
    const p = panel.current
    const w = Math.max(width ?? 0, p?.offsetWidth ?? 0, matchWidth ? r.width : 0)
    const h = p?.offsetHeight ?? 220
    let left = align === 'right' ? r.right - w : r.left
    left = Math.max(8, Math.min(left, window.innerWidth - w - 8))
    const below = window.innerHeight - r.bottom - 12
    const above = r.top - 12
    const up = below < Math.min(h, 280) && above > below
    const top = up ? Math.max(8, r.top - Math.min(h, above) - 4) : r.bottom + 4
    setPos({ top, left, maxH: Math.max(160, up ? above : below), minW: matchWidth ? r.width : 0, up })
  }, [anchor, align, width, matchWidth, asSheet])

  useLayoutEffect(() => {
    if (open) place()
    else setPos(null)
  }, [open, place])

  useEffect(() => {
    if (!open) return
    const onDown = (e: Event) => {
      const t = e.target as Node
      if (panel.current?.contains(t) || anchor.current?.contains(t)) return
      onClose()
    }
    // Escape closes the topmost picker only: it never reaches a dialog underneath
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      onClose()
      anchor.current?.focus?.()
    }
    const onMove = (e: Event) => {
      if (panel.current?.contains(e.target as Node)) return
      place()
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('touchstart', onDown, { passive: true })
    document.addEventListener('keydown', onKey, true)
    window.addEventListener('resize', onMove)
    window.addEventListener('scroll', onMove, true)
    const raf = requestAnimationFrame(place)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('touchstart', onDown)
      document.removeEventListener('keydown', onKey, true)
      window.removeEventListener('resize', onMove)
      window.removeEventListener('scroll', onMove, true)
      cancelAnimationFrame(raf)
    }
  }, [open, onClose, place, anchor])

  if (!open || typeof document === 'undefined') return null
  if (asSheet)
    return createPortal(
      <div className="fixed inset-0 z-[100]">
        <div className="ui-fade absolute inset-0 bg-black/50" onClick={onClose} aria-hidden />
        <div
          ref={panel}
          id={id}
          role={role ?? 'dialog'}
          aria-label={label}
          aria-modal={role ? undefined : true}
          className={cn('ui-sheet scroll-thin absolute inset-x-0 bottom-0 flex max-h-[82vh] flex-col overflow-auto rounded-t-2xl border border-b-0 border-line bg-surface p-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] shadow-pop', className)}
        >
          <div className="mx-auto mb-2 h-1 w-9 shrink-0 rounded-full bg-line-strong" aria-hidden />
          {children}
        </div>
      </div>,
      document.body,
    )
  return createPortal(
    <div
      ref={panel}
      id={id}
      role={role}
      aria-label={label}
      style={{ top: pos?.top ?? 0, left: pos?.left ?? 0, width, minWidth: pos?.minW || undefined, maxHeight: pos?.maxH, visibility: pos ? 'visible' : 'hidden' }}
      className={cn('ui-pop scroll-thin fixed z-[100] overflow-auto rounded-xl border border-line bg-surface p-1 shadow-pop', pos?.up && 'ui-pop-up', className)}
    >
      {children}
    </div>,
    document.body,
  )
}
