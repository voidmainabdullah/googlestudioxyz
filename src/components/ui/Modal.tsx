import { useEffect, useRef, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'
import { cn } from '#/utils/id'

/** Open dialogs, oldest first: Escape closes only the newest one, so a dialog opened from inside another leaves the first one open. */
const escStack: symbol[] = []

/** Calls `onClose` on Escape, but only while this is the newest open dialog. */
export function useEsc(open: boolean, onClose: () => void) {
  const close = useRef(onClose)
  close.current = onClose
  useEffect(() => {
    if (!open) return
    const me = Symbol('dialog')
    escStack.push(me)
    const h = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && escStack[escStack.length - 1] === me) close.current()
    }
    document.addEventListener('keydown', h)
    return () => {
      document.removeEventListener('keydown', h)
      const at = escStack.indexOf(me)
      if (at >= 0) escStack.splice(at, 1)
    }
  }, [open])
}

const FOCUSABLE = 'a[href],button:not(:disabled),input:not(:disabled):not([type="hidden"]):not([tabindex="-1"]),textarea:not(:disabled),select:not(:disabled),[tabindex]:not([tabindex="-1"])'

/** Move focus into the dialog when it opens (unless something inside already took it), keep Tab inside, and give focus back when it closes. */
export function useDialogFocus(open: boolean, box: RefObject<HTMLElement | null>) {
  useEffect(() => {
    if (!open) return
    const before = document.activeElement as HTMLElement | null
    const el = box.current
    if (el && !el.contains(document.activeElement)) {
      const first = el.querySelector<HTMLElement>('[data-autofocus],' + FOCUSABLE.replace('button:not(:disabled),', 'button:not(:disabled):not([aria-label="Close"]),'))
      ;(first ?? el).focus({ preventScroll: true })
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Tab' || !el) return
      // a picker open on top of the dialog has its own focus handling
      if (!el.contains(document.activeElement)) return
      const items = [...el.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((n) => n.offsetParent !== null || n === document.activeElement)
      if (!items.length) {
        e.preventDefault()
        return
      }
      const first = items[0]!
      const last = items[items.length - 1]!
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault()
        last.focus()
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault()
        first.focus()
      }
    }
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('keydown', onKey)
      if (before && document.contains(before)) before.focus({ preventScroll: true })
    }
  }, [open, box])
}

export function Modal({ open, onClose, title, description, children, footer, size = 'md' }: { open: boolean; onClose: () => void; title: string; description?: string; children: ReactNode; footer?: ReactNode; size?: 'sm' | 'md' | 'lg' | 'xl' }) {
  useEsc(open, onClose)
  const box = useRef<HTMLDivElement | null>(null)
  useDialogFocus(open && typeof document !== 'undefined', box)
  if (!open || typeof document === 'undefined') return null
  const w = { sm: 'max-w-sm', md: 'max-w-lg', lg: 'max-w-3xl', xl: 'max-w-5xl' }[size]
  return createPortal(
    <div className="fixed inset-0 z-[70] flex items-end justify-center p-0 sm:items-center sm:p-6" role="dialog" aria-modal="true" aria-label={title}>
      <div className="ui-fade absolute inset-0 bg-black/60" onClick={onClose} />
      <div ref={box} tabIndex={-1} className={cn('ui-dialog relative flex max-h-[92vh] w-full flex-col rounded-t-xl border border-line bg-surface shadow-pop outline-none sm:rounded-xl', w)}>
        <div className="flex items-start justify-between gap-4 border-b border-line px-5 py-4">
          <div className="min-w-0">
            <h2 className="truncate text-base font-semibold">{title}</h2>
            {description && <p className="mt-0.5 text-[13px] text-muted">{description}</p>}
          </div>
          <button type="button" aria-label="Close" onClick={onClose} className="rounded-lg p-1.5 text-muted transition-colors hover:bg-subtle hover:text-fg">
            <X size={16} />
          </button>
        </div>
        <div className="scroll-thin min-h-0 flex-1 overflow-y-auto px-5 py-4">{children}</div>
        {footer && <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line px-5 py-3">{footer}</div>}
      </div>
    </div>,
    document.body,
  )
}

export function Drawer({ open, onClose, title, subtitle, actions, children, width = 'max-w-2xl' }: { open: boolean; onClose: () => void; title: ReactNode; subtitle?: ReactNode; actions?: ReactNode; children: ReactNode; width?: string }) {
  useEsc(open, onClose)
  const box = useRef<HTMLDivElement | null>(null)
  useDialogFocus(open && typeof document !== 'undefined', box)
  if (!open || typeof document === 'undefined') return null
  return createPortal(
    <div className="fixed inset-0 z-[60]" role="dialog" aria-modal="true">
      <div className="ui-fade absolute inset-0 bg-black/30" onClick={onClose} />
      <div ref={box} tabIndex={-1} className={cn('slide-in-right absolute inset-y-0 right-0 flex w-full flex-col border-l border-line bg-surface shadow-pop outline-none', width)}>
        <div className="flex items-start justify-between gap-3 border-b border-line px-5 py-3.5">
          <div className="min-w-0 flex-1">
            <div className="truncate text-base font-semibold">{title}</div>
            {subtitle && <div className="mt-0.5 text-xs text-muted">{subtitle}</div>}
          </div>
          <div className="flex items-center gap-1">
            {actions}
            <button type="button" aria-label="Close" onClick={onClose} className="rounded-lg p-1.5 text-muted transition-colors hover:bg-subtle hover:text-fg">
              <X size={16} />
            </button>
          </div>
        </div>
        <div className="scroll-thin min-h-0 flex-1 overflow-y-auto">{children}</div>
      </div>
    </div>,
    document.body,
  )
}
