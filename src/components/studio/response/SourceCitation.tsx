import { Database, ExternalLink } from 'lucide-react'

export interface Src { label: string; detail?: string; url?: string }
const SAFE = /^https?:\/\//i

/** Where a figure or statement came from. Links open in a new tab without referrer. */
export function SourceCitation({ sources }: { sources: Src[] }) {
  if (!sources.length) return null
  return (
    <ul className="flex flex-wrap gap-1.5" aria-label="Sources" data-testid="sources">
      {sources.map((s, i) => {
        const inner = <><Database size={11} aria-hidden="true" />{s.label}{s.detail && <span className="text-muted/80">· {s.detail}</span>}{s.url && SAFE.test(s.url) && <ExternalLink size={11} aria-hidden="true" />}</>
        const cls = 'inline-flex items-center gap-1 rounded-full border border-line bg-app px-2.5 py-0.5 text-[11px] text-muted'
        return <li key={`${s.label}-${i}`}>{s.url && SAFE.test(s.url) ? <a href={s.url} target="_blank" rel="noopener noreferrer" className={`${cls} transition hover:border-line-strong hover:text-fg`}>{inner}</a> : <span className={cls}>{inner}</span>}</li>
      })}
    </ul>
  )
}
