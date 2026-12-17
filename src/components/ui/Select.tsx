import { Children, Fragment, isValidElement, useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactElement, type ReactNode } from 'react'
import { Check, ChevronDown, Search, X } from 'lucide-react'
import { cn } from '#/utils/id'
import { buttonClass } from './Button'
import { FloatingPanel, useNarrow } from './Floating'

/**
 * The select family: SingleSelect, MultiSelect and the searchable Combobox variant (both single and multi). One listbox
 * implementation behind all of them: a trigger button (role=combobox), a floating listbox (a bottom sheet on phones), arrow / Home /
 * End / PageUp / PageDown / type-ahead / Enter / Space / Escape / Tab keys, aria-activedescendant, group headings, disabled items.
 */
export interface PickerItem {
  value: string
  label: string
  group?: string
  disabled?: boolean
  hint?: string
  /** a small swatch drawn before the label (option colours) */
  color?: string
  icon?: ReactNode
}

interface Common {
  items: PickerItem[]
  placeholder?: string
  disabled?: boolean
  className?: string
  id?: string
  name?: string
  'aria-label'?: string
  'aria-labelledby'?: string
  'aria-invalid'?: boolean
  /** a search box in the list; on by default for long lists */
  searchable?: boolean
  emptyText?: string
  onBlur?: () => void
}

export interface SingleSelectProps extends Common {
  value: string
  onValueChange: (v: string) => void
}
export interface MultiSelectProps extends Common {
  value: string[]
  onValueChange: (v: string[]) => void
}

const SEARCH_AFTER = 10

/** Filter by label, hint and group, ignoring case and accents. Pure, so it is tested on its own. */
export function filterItems(items: PickerItem[], query: string): PickerItem[] {
  const q = norm(query)
  if (!q) return items
  return items.filter((i) => norm(`${i.label} ${i.hint ?? ''} ${i.group ?? ''}`).includes(q))
}
const norm = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim()

/** Index of the next enabled item from `from` in direction `dir`, wrapping around; -1 when nothing can be chosen. */
export function stepActive(items: PickerItem[], from: number, dir: 1 | -1): number {
  if (!items.some((i) => !i.disabled)) return -1
  let i = from
  for (let n = 0; n < items.length; n++) {
    i = (i + dir + items.length) % items.length
    if (!items[i]!.disabled) return i
  }
  return -1
}

/** First enabled item whose label starts with `prefix` (type-ahead), searching after `from` first. */
export function typeAhead(items: PickerItem[], prefix: string, from: number): number {
  const p = norm(prefix)
  if (!p) return -1
  const order = [...items.keys()].map((_, k) => (from + 1 + k) % items.length)
  if (prefix.length > 1) order.unshift(Math.max(from, 0))
  return order.find((i) => !items[i]!.disabled && norm(items[i]!.label).startsWith(p)) ?? -1
}

interface CoreProps extends Common {
  multiple: boolean
  selected: string[]
  onToggle: (v: string) => void
  /** single mode closes after a pick */
  closeOnPick: boolean
}

function Core({ items, placeholder = 'Select…', disabled, className, id, name, searchable, emptyText = 'No matches', onBlur, multiple, selected, onToggle, closeOnPick, ...aria }: CoreProps) {
  const uid = useId()
  const listId = `${uid}-list`
  const trigger = useRef<HTMLButtonElement | null>(null)
  const search = useRef<HTMLInputElement | null>(null)
  const list = useRef<HTMLUListElement | null>(null)
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(-1)
  const typed = useRef<{ text: string; at: number }>({ text: '', at: 0 })
  const narrow = useNarrow()
  const withSearch = searchable ?? items.length > SEARCH_AFTER
  const shown = useMemo(() => filterItems(items, query), [items, query])
  const byValue = useMemo(() => new Map(items.map((i) => [i.value, i])), [items])
  const chosen = selected.map((v) => byValue.get(v)).filter((i): i is PickerItem => !!i)

  const close = useCallback(() => {
    setOpen(false)
    setQuery('')
  }, [])

  const show = useCallback(() => {
    if (disabled) return
    const first = shown.findIndex((i) => selected.includes(i.value) && !i.disabled)
    setActive(first >= 0 ? first : stepActive(shown, -1, 1))
    setOpen(true)
  }, [disabled, shown, selected])

  // a changed filter starts on its first match
  useEffect(() => {
    if (open) setActive(stepActive(shown, -1, 1))
  }, [query]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!open) return
    const raf = requestAnimationFrame(() => (withSearch ? search.current : list.current)?.focus({ preventScroll: true }))
    return () => cancelAnimationFrame(raf)
  }, [open, withSearch])

  useEffect(() => {
    if (!open || active < 0) return
    list.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [open, active])

  const pick = (i: number) => {
    const item = shown[i]
    if (!item || item.disabled) return
    onToggle(item.value)
    if (closeOnPick) {
      close()
      trigger.current?.focus()
    }
  }

  const onListKey = (e: ReactKeyboardEvent) => {
    const k = e.key
    if (k === 'ArrowDown' || k === 'ArrowUp') {
      e.preventDefault()
      setActive((a) => stepActive(shown, a, k === 'ArrowDown' ? 1 : -1))
    } else if (k === 'Home' || k === 'End') {
      if (withSearch && e.target === search.current) return
      e.preventDefault()
      setActive(k === 'Home' ? stepActive(shown, -1, 1) : stepActive(shown, shown.length, -1))
    } else if (k === 'PageDown' || k === 'PageUp') {
      e.preventDefault()
      setActive((a) => Math.max(0, Math.min(shown.length - 1, (a < 0 ? 0 : a) + (k === 'PageDown' ? 8 : -8))))
    } else if (k === 'Enter' || (k === ' ' && !withSearch)) {
      e.preventDefault()
      if (active >= 0) pick(active)
    } else if (k === 'Tab') {
      close()
    } else if (!withSearch && k.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      // type-ahead: letters typed in quick succession jump to the matching label
      const now = Date.now()
      const text = now - typed.current.at > 700 ? k : typed.current.text + k
      typed.current = { text, at: now }
      const hit = typeAhead(shown, text, active)
      if (hit >= 0) setActive(hit)
    }
  }

  const onTriggerKey = (e: ReactKeyboardEvent) => {
    if (disabled) return
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      if (open) close()
      else show()
    }
  }

  const label = multiple ? (chosen.length ? chosen.map((c) => c.label).join(', ') : '') : (chosen[0]?.label ?? '')
  // a single select whose chosen item is the "nothing" entry (value "") reads as the placeholder
  const empty = multiple ? chosen.length === 0 : !chosen[0] || chosen[0].value === ''
  const activeId = open && active >= 0 ? `${uid}-opt-${active}` : undefined
  let lastGroup: string | undefined

  return (
    <>
      <button
        ref={trigger}
        id={id}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-label={aria['aria-label']}
        aria-labelledby={aria['aria-labelledby']}
        aria-invalid={aria['aria-invalid'] || undefined}
        disabled={disabled}
        onClick={() => (open ? close() : show())}
        onKeyDown={onTriggerKey}
        onBlur={onBlur}
        className={cn(
          'ui-motion flex h-9 w-full items-center gap-2 rounded-lg border border-line bg-app px-3 text-left text-[13.5px] text-fg transition hover:border-line-strong focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary disabled:cursor-not-allowed disabled:bg-subtle disabled:opacity-70 aria-[invalid=true]:border-danger',
          open && 'border-primary hover:border-primary',
          className,
        )}
      >
        {!multiple && chosen[0]?.color && <span className="size-2.5 shrink-0 rounded-full" style={{ background: chosen[0].color }} />}
        <span className={cn('min-w-0 flex-1 truncate', empty && 'text-muted-2')}>
          {multiple && chosen.length > 2 ? `${chosen.length} selected` : empty ? (!multiple && chosen[0]?.label ? chosen[0].label : placeholder) : label}
        </span>
        <ChevronDown size={14} className={cn('ui-motion shrink-0 text-muted transition-transform', open && 'rotate-180')} aria-hidden />
      </button>
      {name && <input type="hidden" name={name} value={selected.join(',')} />}
      <FloatingPanel anchor={trigger} open={open} onClose={close} matchWidth label={aria['aria-label'] ?? placeholder}>
        {withSearch && (
          <div className="relative p-1 pb-1.5">
            <Search size={14} className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-muted" aria-hidden />
            <input
              ref={search}
              role="searchbox"
              aria-label="Search options"
              aria-controls={listId}
              aria-activedescendant={activeId}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={onListKey}
              placeholder="Search…"
              autoComplete="off"
              className="h-9 w-full rounded-lg border border-line bg-app pr-8 pl-8 text-[13.5px] text-fg placeholder:text-muted-2 focus-visible:border-primary focus-visible:outline-none"
            />
            {query && (
              <button type="button" aria-label="Clear search" onClick={() => { setQuery(''); search.current?.focus() }} className="absolute top-1/2 right-3 -translate-y-1/2 rounded p-0.5 text-muted hover:text-fg">
                <X size={13} />
              </button>
            )}
          </div>
        )}
        <ul
          ref={list}
          id={listId}
          role="listbox"
          aria-multiselectable={multiple || undefined}
          aria-label={aria['aria-label'] ?? placeholder}
          aria-activedescendant={activeId}
          tabIndex={withSearch ? -1 : 0}
          onKeyDown={withSearch ? undefined : onListKey}
          className="scroll-thin max-h-[min(320px,60vh)] overflow-auto outline-none"
        >
          {shown.length === 0 && <li role="presentation" className="px-3 py-3 text-center text-[13px] text-muted">{emptyText}</li>}
          {shown.map((it, i) => {
            const on = selected.includes(it.value)
            const header = it.group && it.group !== lastGroup ? it.group : undefined
            lastGroup = it.group
            return (
              <Fragment key={`${i}:${it.value}`}>
                {header && <li role="presentation" className="px-2.5 pt-2 pb-1 text-[11px] font-semibold tracking-wider text-muted-2 uppercase">{header}</li>}
                <li
                  id={`${uid}-opt-${i}`}
                  data-index={i}
                  role="option"
                  aria-selected={on}
                  aria-disabled={it.disabled || undefined}
                  onMouseMove={() => active !== i && !it.disabled && setActive(i)}
                  onClick={() => pick(i)}
                  className={cn(
                    'flex cursor-pointer items-center gap-2 rounded-lg px-2.5 text-[13.5px] transition-colors',
                    narrow ? 'py-3' : 'py-1.5',
                    i === active && 'bg-subtle',
                    it.disabled && 'cursor-not-allowed opacity-40',
                    on && 'font-medium',
                  )}
                >
                  {multiple && (
                    <span aria-hidden className={cn('flex size-4 shrink-0 items-center justify-center rounded border transition-colors', on ? 'border-primary bg-primary text-white' : 'border-line-strong')}>
                      {on && <Check size={11} strokeWidth={3} />}
                    </span>
                  )}
                  {it.color && <span className="size-2.5 shrink-0 rounded-full" style={{ background: it.color }} />}
                  {it.icon}
                  <span className={cn('min-w-0 flex-1 truncate', it.value === '' && 'text-muted')}>{it.label}</span>
                  {it.hint && <span className="shrink-0 text-[11px] text-muted">{it.hint}</span>}
                  {!multiple && on && <Check size={14} className="shrink-0 text-link" aria-hidden />}
                </li>
              </Fragment>
            )
          })}
        </ul>
        {multiple && narrow && (
          <button type="button" onClick={close} className={buttonClass('primary', 'md', 'mt-2 w-full')}>Done</button>
        )}
      </FloatingPanel>
    </>
  )
}

/** One choice from a list. Long lists get a search box on their own. */
export function SingleSelect({ value, onValueChange, ...rest }: SingleSelectProps) {
  return <Core {...rest} multiple={false} selected={value === '' && !rest.items.some((i) => i.value === '') ? [] : [value]} onToggle={onValueChange} closeOnPick />
}

/** Several choices from a list; the panel stays open while ticking. Values keep the order of the list. */
export function MultiSelect({ value, onValueChange, ...rest }: MultiSelectProps) {
  const order = new Map(rest.items.map((i, n) => [i.value, n]))
  return (
    <Core
      {...rest}
      multiple
      selected={value}
      closeOnPick={false}
      onToggle={(v) => onValueChange(value.includes(v) ? value.filter((x) => x !== v) : [...value, v].sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0)))}
    />
  )
}

/** The searchable variant: always shows its search box. */
export function Combobox(p: SingleSelectProps) {
  return <SingleSelect {...p} searchable />
}
export function MultiCombobox(p: MultiSelectProps) {
  return <MultiSelect {...p} searchable />
}

// ---- <option> children -> items (so existing <Select><option/></Select> markup keeps working) ---------------------------

const textOf = (node: ReactNode): string => {
  if (node == null || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (isValidElement(node)) return textOf((node.props as { children?: ReactNode }).children)
  return ''
}

/** Read `<option>` and `<optgroup>` elements (also inside fragments and arrays) into picker items. */
export function itemsFromChildren(children: ReactNode, group?: string): PickerItem[] {
  const out: PickerItem[] = []
  Children.forEach(children, (child) => {
    if (!isValidElement(child)) return
    const el = child as ReactElement<{ children?: ReactNode; value?: string | number; label?: string; disabled?: boolean; hidden?: boolean }>
    if (el.type === Fragment) out.push(...itemsFromChildren(el.props.children, group))
    else if (el.type === 'optgroup') out.push(...itemsFromChildren(el.props.children, el.props.label))
    else if (el.type === 'option') {
      const text = textOf(el.props.children)
      if (el.props.hidden) return
      out.push({ value: el.props.value !== undefined ? String(el.props.value) : text, label: el.props.label ?? text, disabled: el.props.disabled, group })
    }
  })
  return out
}
