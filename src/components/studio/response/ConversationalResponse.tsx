import { useEffect, useRef, useState } from 'react'
import { Markdown } from '#/components/ui/ai-agent-response'
import { cn } from '#/utils/id'
import { CopyButton } from './CopyButton'
import { SourceCitation, type Src } from './SourceCitation'

const BODY = 'text-[14.5px] leading-[24px] text-fg/90'

/**
 * Streams without moving the page: the finished message is laid out invisibly first, so the space it needs is reserved from the
 * first character, and the text is revealed over it a few characters at a time. Reduced-motion users get the text at once.
 */
export function StreamingResponse({ text, onDone }: { text: string; onDone?: () => void }) {
  const [n, setN] = useState(0)
  const done = useRef(onDone)
  done.current = onDone
  useEffect(() => {
    if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) { setN(text.length); done.current?.(); return }
    const step = Math.max(2, Math.ceil(text.length / 140))
    let i = 0
    const t = setInterval(() => { i = Math.min(text.length, i + step); setN(i); if (i >= text.length) { clearInterval(t); done.current?.() } }, 16)
    return () => clearInterval(t)
  }, [text])
  // cut at a word boundary so half a word (or half a markdown marker) is never drawn
  const cut = n >= text.length ? text : text.slice(0, n).replace(/[^\s]*$/, '')
  return (
    <div className="relative" aria-live="polite" aria-busy={n < text.length}>
      <div aria-hidden="true" className="invisible select-none"><Markdown text={text} className={BODY} /></div>
      <div className="absolute inset-0"><Markdown text={cut} className={BODY} /></div>
    </div>
  )
}

/** The default reply: prose on the page, no bubble and no border. Copy appears on hover or focus, in the corner, without taking space. */
export function ConversationalResponse({ text, live, onStreamed, sources, className }: { text: string; live?: boolean; onStreamed?: () => void; sources?: Src[]; className?: string }) {
  return (
    <div className={cn('group/msg relative max-w-[min(100%,680px)] pr-8', className)} data-testid="conversational-response">
      {live ? <StreamingResponse text={text} onDone={onStreamed} /> : <Markdown text={text} className={cn(BODY, 'rise-in')} />}
      {sources && sources.length > 0 && <div className="mt-3"><SourceCitation sources={sources} /></div>}
      <CopyButton text={text} className="absolute right-0 top-0" />
    </div>
  )
}
