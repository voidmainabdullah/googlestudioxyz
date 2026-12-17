import { useEffect, useRef, useState } from 'react'

/**
 * A message from the person: right side, a muted bubble with a hairline shadow, no border. A long one is folded to about five lines with
 * "See more" / "Show less". That is display only: the full text is what was sent and is what is kept here.
 */
export function UserMessage({ text, refs }: { text: string; refs?: string[] }) {
  const ref = useRef<HTMLDivElement | null>(null)
  const [expanded, setExpanded] = useState(false)
  const [overflowing, setOverflowing] = useState(false)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const measure = () => {
      // while folded the box is clamped, so its content being taller than the box means there is more to show
      if (!expanded) setOverflowing(el.scrollHeight > el.clientHeight + 1)
    }
    measure()
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    ro?.observe(el)
    return () => ro?.disconnect()
  }, [text, expanded])
  return (
    <div className="rise-in flex justify-end" data-testid="user-message">
      <div className="max-w-[80%] rounded-2xl bg-subtle px-4 py-2.5 text-[14px] leading-relaxed text-fg shadow-[0_1px_2px_var(--shadow-c)]">
        {refs && refs.length > 0 && (
          <div className="mb-1.5 flex flex-wrap gap-1" aria-label="Pointed at in the preview">
            {refs.map((r, i) => <span key={`${r}-${i}`} className="max-w-full truncate rounded-md border border-[#3b82f6]/40 bg-[#3b82f6]/10 px-1.5 py-0.5 text-[11px] text-[#2563eb] dark:text-[#93c5fd]">{r}</span>)}
          </div>
        )}
        <div ref={ref} className={expanded ? 'break-words whitespace-pre-wrap text-balance [overflow-wrap:anywhere]' : 'line-clamp-5 break-words whitespace-pre-wrap text-balance [overflow-wrap:anywhere]'}>{text}</div>
        {(overflowing || expanded) && (
          <button type="button" aria-expanded={expanded} onClick={() => setExpanded((v) => !v)} className="mt-1 text-xs font-medium text-link hover:underline">{expanded ? 'Show less' : 'See more'}</button>
        )}
      </div>
    </div>
  )
}
