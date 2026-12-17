import { ListChecks, Sparkles } from 'lucide-react'
import type { Presentation } from '#/genius/present/contract'
import { Markdown } from '#/components/ui/ai-agent-response'
import { CopyButton } from './CopyButton'
import { MetricGrid } from './MetricCard'
import { SourceCitation } from './SourceCitation'

type Summary = Extract<Presentation, { type: 'summary' }>

const Bullets = ({ items, title }: { items: string[]; title: string }) => items.length === 0 ? null : (
  <section aria-label={title}>
    <h4 className="mb-1.5 text-[12px] font-semibold uppercase tracking-wide text-muted">{title}</h4>
    <ul className="space-y-1.5 text-[14px] leading-[22px]" role="list">{items.map((t, i) => <li key={i} className="flex gap-2.5"><span aria-hidden="true" className="mt-[0.6em] size-1.5 shrink-0 rounded-full bg-link" /><span className="min-w-0 text-pretty">{t}</span></li>)}</ul>
  </section>
)

/**
 * The summary layout: a quiet, tinted panel (not a message bubble) with a label, the headline, a one-paragraph overview, a KPI
 * strip when there are real figures, short findings, and a set-apart "what to do next". Short on purpose.
 */
export function SummaryResponse({ p }: { p: Summary }) {
  const copy = [p.title, p.overview, ...p.findings, ...p.observations, ...p.takeaways].join('\n')
  return (
    <article className="group/msg relative w-full max-w-[min(100%,680px)] space-y-4 rounded-2xl border border-line/70 bg-subtle/40 p-4 sm:p-5" aria-label={`Summary: ${p.title}`} data-testid="summary-response">
      <header>
        <p className="mb-1 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.08em] text-link"><Sparkles size={12} aria-hidden="true" />Summary{p.period && <span className="font-normal normal-case tracking-normal text-muted">· {p.period}</span>}</p>
        <h3 className="text-[18px] font-semibold leading-[26px] tracking-[-0.01em]">{p.title}</h3>
      </header>
      <Markdown text={p.overview} className="text-[14.5px] leading-[24px] text-fg/90" />
      <MetricGrid metrics={p.metrics} />
      {p.breakdown && (
        <section aria-label={p.breakdown.title}>
          <h4 className="mb-1.5 text-[12px] font-semibold uppercase tracking-wide text-muted">{p.breakdown.title}</h4>
          <ul className="divide-y divide-line rounded-lg border border-line bg-app text-[13px]" role="list">{p.breakdown.rows.map((r) => <li key={r.label} className="flex items-center justify-between gap-3 px-3 py-2"><span className="truncate">{r.label}</span><span className="tabular-nums text-fg">{r.value}{r.share !== undefined && <span className="ml-2 text-[11px] text-muted">{Math.round(r.share)}%</span>}</span></li>)}</ul>
        </section>
      )}
      <Bullets items={p.findings} title="Key findings" />
      <Bullets items={p.observations} title="Worth noticing" />
      {p.takeaways.length > 0 && (
        <section aria-label="Takeaways" className="rounded-xl border border-link/25 bg-app px-3.5 py-3">
          <h4 className="mb-1.5 flex items-center gap-1.5 text-[12px] font-semibold uppercase tracking-wide text-link"><ListChecks size={13} aria-hidden="true" />What to do next</h4>
          <ol className="space-y-1 text-[14px] leading-[22px]">{p.takeaways.map((t, i) => <li key={i} className="flex gap-2"><span className="w-4 shrink-0 text-muted tabular-nums">{i + 1}.</span><span className="min-w-0">{t}</span></li>)}</ol>
        </section>
      )}
      <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-line/70 pt-3">
        {p.sources.length ? <SourceCitation sources={p.sources} /> : <span className="text-[12px] text-muted">No data source was used.</span>}
        <CopyButton text={copy} label="Copy summary" visible />
      </footer>
    </article>
  )
}
