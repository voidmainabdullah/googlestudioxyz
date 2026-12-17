import { useCallback, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { cn } from '#/utils/id'
import { FloatingPanel } from './Floating'
import { Icon } from './Icon'

export interface MenuItem {
  label?: string
  icon?: string
  onClick?: () => void
  danger?: boolean
  disabled?: boolean
  divider?: boolean
  checked?: boolean
  hint?: string
}

export interface MenuTriggerProps {
  open: boolean
  toggle: () => void
  ref: RefObject<HTMLButtonElement | null>
}

/** The rows of a menu: roving focus with the arrow keys, Home / End, type-ahead, Tab and Escape close, role=menu / menuitem. */
export function MenuList({ items, close, label }: { items: MenuItem[]; close: () => void; label?: string }) {
  const root = useRef<HTMLDivElement | null>(null)
  const typed = useRef({ text: '', at: 0 })
  const enabled = useCallback(() => [...(root.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)') ?? [])], [])

  useEffect(() => {
    const raf = requestAnimationFrame(() => (enabled()[0] ?? root.current)?.focus({ preventScroll: true }))
    return () => cancelAnimationFrame(raf)
  }, [enabled])

  const onKey = (e: ReactKeyboardEvent) => {
    const rows = enabled()
    const i = rows.indexOf(document.activeElement as HTMLElement)
    const go = (n: number) => {
      e.preventDefault()
      rows[(n + rows.length) % rows.length]?.focus()
    }
    if (e.key === 'ArrowDown') go(i + 1)
    else if (e.key === 'ArrowUp') go(i < 0 ? rows.length - 1 : i - 1)
    else if (e.key === 'Home') go(0)
    else if (e.key === 'End') go(rows.length - 1)
    else if (e.key === 'Tab') close()
    else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const now = Date.now()
      const text = now - typed.current.at > 700 ? e.key : typed.current.text + e.key
      typed.current = { text, at: now }
      const hit = rows.find((r) => r.textContent?.trim().toLowerCase().startsWith(text.toLowerCase()))
      hit?.focus()
    }
  }

  return (
    <div ref={root} role="menu" aria-label={label} tabIndex={-1} onKeyDown={onKey} className="outline-none">
      {items.map((it, i) =>
        it.divider ? (
          <div key={i} role="separator" className="my-1 h-px bg-line" />
        ) : (
          <button
            key={i}
            role={it.checked !== undefined ? 'menuitemcheckbox' : 'menuitem'}
            aria-checked={it.checked !== undefined ? it.checked : undefined}
            type="button"
            tabIndex={-1}
            disabled={it.disabled}
            onClick={() => {
              close()
              it.onClick?.()
            }}
            className={cn(
              'ui-motion flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[13px] transition-colors outline-none hover:bg-subtle focus-visible:bg-subtle disabled:opacity-40',
              it.danger ? 'text-danger hover:bg-danger/10 focus-visible:bg-danger/10' : 'text-fg',
            )}
          >
            {it.icon && <Icon name={it.icon} size={14} className={it.danger ? '' : 'text-muted'} />}
            <span className="flex-1 truncate">{it.label}</span>
            {it.hint && <span className="text-[11px] text-muted">{it.hint}</span>}
            {it.checked && <Icon name="Check" size={14} className="text-link" />}
          </button>
        ),
      )}
    </div>
  )
}

/** A dropdown menu under a trigger button (the trigger is yours; it gets `open`, `toggle` and the anchor `ref`). */
export function Menu({ items, trigger, align = 'right', width = 200, label }: { items: MenuItem[]; trigger: (p: MenuTriggerProps) => ReactNode; align?: 'left' | 'right'; width?: number; label?: string }) {
  const ref = useRef<HTMLButtonElement | null>(null)
  const [open, setOpen] = useState(false)
  const close = useCallback(() => setOpen(false), [])
  return (
    <>
      {trigger({ open, toggle: () => setOpen((o) => !o), ref })}
      <FloatingPanel anchor={ref} open={open} onClose={close} align={align} width={width} sheet={false}>
        <MenuList items={items} close={() => { close(); ref.current?.focus() }} label={label} />
      </FloatingPanel>
    </>
  )
}

/** A ready-made button + menu. */
export const DropdownMenu = Menu

/**
 * Right-click (or long-press, or the context-menu key / Shift+F10) opens the menu where the pointer is. The wrapper is a plain div:
 * give it the className of the thing it wraps.
 */
export function ContextMenu({ items, children, className, disabled }: { items: MenuItem[]; children: ReactNode; className?: string; disabled?: boolean }) {
  const anchor = useRef<HTMLSpanElement | null>(null)
  const [at, setAt] = useState<{ x: number; y: number } | null>(null)
  const press = useRef<number | undefined>(undefined)
  const close = useCallback(() => setAt(null), [])
  const openAt = (x: number, y: number) => setAt({ x, y })
  return (
    <div
      className={className}
      onContextMenu={(e) => {
        if (disabled) return
        e.preventDefault()
        openAt(e.clientX, e.clientY)
      }}
      onKeyDown={(e) => {
        if (disabled) return
        if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
          e.preventDefault()
          const r = e.currentTarget.getBoundingClientRect()
          openAt(r.left + 16, r.top + Math.min(r.height, 32))
        }
      }}
      onTouchStart={(e) => {
        if (disabled) return
        const t = e.touches[0]
        if (!t) return
        window.clearTimeout(press.current)
        press.current = window.setTimeout(() => openAt(t.clientX, t.clientY), 520)
      }}
      onTouchEnd={() => window.clearTimeout(press.current)}
      onTouchMove={() => window.clearTimeout(press.current)}
    >
      {children}
      {at &&
        typeof document !== 'undefined' &&
        createPortal(<span ref={anchor} aria-hidden style={{ position: 'fixed', left: at.x, top: at.y, width: 1, height: 1, pointerEvents: 'none' }} />, document.body)}
      {at && <ContextPanel anchor={anchor} items={items} close={close} />}
    </div>
  )
}

function ContextPanel({ anchor, items, close }: { anchor: RefObject<HTMLSpanElement | null>; items: MenuItem[]; close: () => void }) {
  // the anchor span mounts in a portal during the same commit: wait a frame so FloatingPanel can measure it
  const [ready, setReady] = useState(false)
  useEffect(() => {
    const raf = requestAnimationFrame(() => setReady(true))
    return () => cancelAnimationFrame(raf)
  }, [])
  return (
    <FloatingPanel anchor={anchor} open={ready} onClose={close} width={200} sheet={false}>
      <MenuList items={items} close={close} />
    </FloatingPanel>
  )
}
