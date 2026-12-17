import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { MoreHorizontal, Search, Settings2 } from 'lucide-react'
import { FloatingPanel } from '#/components/ui/Floating'
import { Icon } from '#/components/ui/Icon'
import type { MenuItem } from '#/components/ui/Menu'
import { useGo } from '#/components/layout/AppLink'
import { ACTION_GROUPS, dispatchAction, searchActions, type ActionContext } from '#/lib/actions'
import { cn } from '#/utils/id'
import { ActionsCustomizer, kindLabel } from './ActionsCustomizer'
import { useActionPrefs } from './useActionPrefs'

const itemCls = 'ui-motion flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[13px] outline-none transition-colors hover:bg-subtle focus-visible:bg-subtle disabled:opacity-40'

/**
 * The context-aware three-dot menu. Built from the action registry and the person's setup for this kind of record:
 * pinned actions as quick buttons, then the groups, a search box, and the record's own items (`extraItems`) at the end.
 * Every action goes through the action bus, so modules that own an action handle it and the rest fall back sensibly.
 */
export function ActionsMenu({ context, extraItems = [], label = 'Actions', align = 'right', triggerClassName, size = 16 }: { context: ActionContext; extraItems?: MenuItem[]; label?: string; align?: 'left' | 'right'; triggerClassName?: string; size?: number }) {
  const ref = useRef<HTMLButtonElement | null>(null)
  const [open, setOpen] = useState(false)
  const [customize, setCustomize] = useState(false)
  const close = useCallback(() => setOpen(false), [])
  return (
    <>
      <button
        ref={ref}
        type="button"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        title={label}
        onClick={(e) => { e.stopPropagation(); setOpen((o) => !o) }}
        className={cn('rounded-lg p-1.5 text-muted transition-colors hover:bg-subtle hover:text-fg focus-visible:outline-2 focus-visible:outline-primary', triggerClassName)}
      >
        <MoreHorizontal size={size} aria-hidden />
      </button>
      <FloatingPanel anchor={ref} open={open} onClose={close} align={align} width={290} sheet label={label}>
        <ActionsPanel context={context} extraItems={extraItems} close={() => { close(); ref.current?.focus() }} onCustomize={() => { close(); setCustomize(true) }} />
      </FloatingPanel>
      {customize && <ActionsCustomizer open onClose={() => setCustomize(false)} kind={context.kind} />}
    </>
  )
}

/** The panel body, reusable inline (a record page's action column). */
export function ActionsPanel({ context, extraItems = [], close, onCustomize }: { context: ActionContext; extraItems?: MenuItem[]; close: () => void; onCustomize?: () => void }) {
  const go = useGo()
  const [q, setQ] = useState('')
  const root = useRef<HTMLDivElement | null>(null)
  const search = useRef<HTMLInputElement | null>(null)
  const { list } = useActionPrefs(context.kind)
  const enabled = useMemo(() => list.filter((a) => a.enabled), [list])
  const found = searchActions(enabled, q)
  const pinned = q ? [] : found.filter((a) => a.pinned)
  const rest = q ? found : found.filter((a) => !a.pinned)
  const extras = extraItems.filter((i) => i.divider || !q || (i.label ?? '').toLowerCase().includes(q.trim().toLowerCase()))
  useEffect(() => {
    const raf = requestAnimationFrame(() => search.current?.focus({ preventScroll: true }))
    return () => cancelAnimationFrame(raf)
  }, [])

  const run = (id: string) => {
    close()
    void dispatchAction(id, context, { navigate: go })
  }
  const onKey = (e: ReactKeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    const rows = [...(root.current?.querySelectorAll<HTMLElement>('[data-action-row]:not(:disabled)') ?? [])]
    if (!rows.length) return
    e.preventDefault()
    const i = rows.indexOf(document.activeElement as HTMLElement)
    const next = e.key === 'ArrowDown' ? (i + 1) % rows.length : i <= 0 ? rows.length - 1 : i - 1
    rows[next]?.focus()
  }

  return (
    <div ref={root} onKeyDown={onKey} className="space-y-1" onClick={(e) => e.stopPropagation()}>
      <label className="flex h-8 items-center gap-2 rounded-lg border border-line bg-app px-2 text-[13px] focus-within:border-line-strong">
        <Search size={13} aria-hidden className="text-muted" />
        <input
          ref={search}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && found[0]) { e.preventDefault(); run(found[0].id) } }}
          placeholder="Search actions…"
          aria-label="Search actions"
          className="min-w-0 flex-1 bg-transparent outline-none placeholder:text-muted-2"
        />
      </label>
      {pinned.length > 0 && (
        <div role="group" aria-label="Pinned actions" className="grid grid-cols-4 gap-1 py-1">
          {pinned.map((a) => (
            <button key={a.id} type="button" data-action-row="" onClick={() => run(a.id)} title={a.label} className="ui-motion flex flex-col items-center gap-1 rounded-lg px-1 py-1.5 text-[11px] text-muted outline-none hover:bg-subtle hover:text-fg focus-visible:bg-subtle">
              <span className="grid size-7 place-items-center rounded-lg bg-subtle text-fg"><Icon name={a.icon} size={14} /></span>
              <span className="w-full truncate text-center">{a.label}</span>
            </button>
          ))}
        </div>
      )}
      <div role="menu" aria-label={`${kindLabel(context.kind)} actions`} className="scroll-thin max-h-[min(60vh,420px)] overflow-y-auto">
        {ACTION_GROUPS.map((g) => {
          const items = rest.filter((a) => a.group === g.id)
          if (!items.length) return null
          return (
            <section key={g.id} aria-label={g.label} className="py-0.5">
              <h4 className="px-2.5 pt-1.5 pb-0.5 text-[11px] font-semibold tracking-wide text-muted-2 uppercase">{g.label}</h4>
              {items.map((a) => (
                <button key={a.id} type="button" role="menuitem" data-action-row="" onClick={() => run(a.id)} className={itemCls}>
                  <Icon name={a.icon} size={14} className="text-muted" />
                  <span className="flex-1 truncate">{g.id === 'log' ? `Log ${a.label.charAt(0).toLowerCase()}${a.label.slice(1)}` : a.label}</span>
                  {a.hint && <span className="text-[11px] text-muted">{a.hint}</span>}
                </button>
              ))}
            </section>
          )
        })}
        {extras.length > 0 && (
          <section aria-label="This record" className="border-t border-line pt-1">
            {extras.map((it, i) =>
              it.divider ? <div key={i} role="separator" className="my-1 h-px bg-line" /> : (
                <button key={i} type="button" role="menuitem" data-action-row="" disabled={it.disabled} onClick={() => { close(); it.onClick?.() }} className={cn(itemCls, it.danger ? 'text-danger hover:bg-danger/10' : 'text-fg')}>
                  {it.icon && <Icon name={it.icon} size={14} className={it.danger ? '' : 'text-muted'} />}
                  <span className="flex-1 truncate">{it.label}</span>
                  {it.hint && <span className="text-[11px] text-muted">{it.hint}</span>}
                </button>
              ),
            )}
          </section>
        )}
        {found.length === 0 && extras.filter((e) => !e.divider).length === 0 && <p className="px-2.5 py-3 text-center text-[13px] text-muted">No action matches “{q}”.</p>}
      </div>
      {onCustomize && (
        <button type="button" data-action-row="" onClick={onCustomize} className={cn(itemCls, 'border-t border-line text-muted')}>
          <Settings2 size={14} aria-hidden /> <span className="flex-1">Customize menu…</span>
        </button>
      )}
    </div>
  )
}
