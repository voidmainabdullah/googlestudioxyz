import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { cn } from '#/utils/id'

export type Activate = 'click' | 'dblclick'

/** keys that open an in-place editor from a focused value */
export const isEditKey = (e: { key: string }) => e.key === 'Enter' || e.key === 'F2'

/**
 * A value that turns into a text box in place. Opens on click (or only on double-click with `activate="dblclick"`, so a single
 * click can still open the row), and on Enter or F2 when focused. Enter saves (Shift+Enter is a new line when `multiline`),
 * Escape puts the old text back, leaving the box saves. Key and pointer events never reach the row, card or drag handle around it.
 */
export function InlineText({ value, onSave, label, children, multiline, activate = 'click', placeholder, inputType = 'text', className, inputClassName, title }: {
  value: string
  /** called with the typed text when it changed */
  onSave: (next: string) => void
  /** accessible name of the editor ("Rename Status", "Email") */
  label: string
  /** what is shown while not editing (defaults to the text) */
  children?: ReactNode
  multiline?: boolean
  activate?: Activate
  placeholder?: string
  inputType?: 'text' | 'email' | 'tel' | 'url' | 'password'
  className?: string
  inputClassName?: string
  title?: string
}) {
  const [draft, setDraft] = useState<string | null>(null)
  const box = useRef<HTMLInputElement & HTMLTextAreaElement>(null)
  const done = useRef(false)
  const editing = draft !== null
  useEffect(() => {
    if (!editing) return
    box.current?.focus()
    box.current?.select()
  }, [editing])

  const open = () => { done.current = false; setDraft(value) }
  const finish = (save: boolean) => {
    if (done.current) return
    done.current = true
    const next = draft ?? value
    setDraft(null)
    if (save && next !== value) onSave(next)
  }
  const onKey = (e: KeyboardEvent) => {
    e.stopPropagation()
    if (e.key === 'Escape') { e.preventDefault(); finish(false) }
    else if (e.key === 'Enter' && !(multiline && e.shiftKey)) { e.preventDefault(); finish(true) }
  }
  const stop = (e: { stopPropagation: () => void }) => e.stopPropagation()

  if (draft !== null) {
    const common = {
      ref: box,
      'aria-label': label,
      value: draft,
      placeholder,
      onChange: (e: { target: { value: string } }) => setDraft(e.target.value),
      onBlur: () => finish(true),
      onKeyDown: onKey,
      onClick: stop,
      onPointerDown: stop,
      onMouseDown: stop,
      onDoubleClick: stop,
      className: cn('w-full min-w-0 rounded-md border border-primary bg-app px-1.5 text-[13px] text-fg focus:outline-none', multiline ? 'min-h-16 py-1 leading-snug' : 'h-7', inputClassName),
    }
    return multiline ? <textarea rows={3} {...common} /> : <input type={inputType} {...common} />
  }
  return (
    <span
      role="button"
      tabIndex={0}
      aria-label={`${label}: ${value || 'empty'}. Press Enter to edit.`}
      title={title ?? (activate === 'dblclick' ? 'Double-click to edit' : 'Click to edit')}
      data-inline-edit=""
      onClick={(e) => { if (activate === 'click') { e.stopPropagation(); open() } }}
      onDoubleClick={(e) => { if (activate === 'click') e.stopPropagation(); open() }}
      onPointerDown={activate === 'click' ? stop : undefined}
      onKeyDown={(e) => { if (isEditKey(e)) { e.preventDefault(); e.stopPropagation(); open() } }}
      className={cn('-mx-1 inline-block max-w-full min-w-6 cursor-text truncate rounded px-1 align-middle transition-colors hover:bg-black/[0.04] focus-visible:outline-2 focus-visible:outline-primary dark:hover:bg-white/[0.06]', className)}
    >
      {children ?? (value || <span className="text-muted/60">—</span>)}
    </span>
  )
}
