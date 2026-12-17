import { useState } from 'react'
import { Check, Copy } from 'lucide-react'
import { cn } from '#/utils/id'

/** Copies plain text. Hidden until the message is hovered or focused unless `visible`; always reachable by keyboard. */
export function CopyButton({ text, label = 'Copy response', visible, className }: { text: string; label?: string; visible?: boolean; className?: string }) {
  const [done, setDone] = useState(false)
  return (
    <button
      type="button"
      aria-label={done ? 'Copied' : label}
      title={done ? 'Copied' : label}
      onClick={() => { void navigator.clipboard?.writeText(text).then(() => { setDone(true); setTimeout(() => setDone(false), 1500) }) }}
      className={cn('inline-flex size-7 items-center justify-center rounded-md text-muted transition hover:bg-subtle hover:text-fg focus-visible:opacity-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-link', !visible && 'opacity-0 group-hover/msg:opacity-100', className)}
      data-testid="copy-response"
    >
      {done ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
    </button>
  )
}
