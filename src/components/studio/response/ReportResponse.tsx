import { useMemo, useRef, useState } from 'react'
import { AlertTriangle, BookOpen, CalendarDays, ChevronDown, ChevronsDownUp, ChevronsUpDown, Copy, Check, FileBarChart2, Printer, Download } from 'lucide-react'
import type { Presentation } from '#/genius/present/contract'
import { Markdown } from '#/components/ui/ai-agent-response'
import { cn } from '#/utils/id'
import { ChartSection } from './ChartSection'
import { DataTableSection } from './DataTableSection'
import { MetricGrid } from './MetricCard'
import { SourceCitation } from './SourceCitation'

type Report = Extract<Presentation, { type: 'report' }>
const when = (iso: string) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? iso : d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) }
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'report'

/** Plain-text/markdown form of the report: what Copy puts on the clipboard. Built from the same validated fields. */
export function reportToMarkdown(p: Report): string {
  const list = (h: string, xs: string[]) => (xs.length ? `\n## ${h}\n${xs.map((x) => `- ${x}`).join('\n')}\n` : '')
  return [
    `# ${p.title}`, p.description ?? '', `_${[p.period, `Generated ${when(p.generatedAt)}`, p.workspace].filter(Boolean).join(' · ')}_`, `\n## Executive summary\n${p.summary}`,
    p.kpis.length ? `\n## Key figures\n${p.kpis.map((k) => `- ${k.label}: ${k.unavailable ? 'not available' : k.value}${k.change ? ` (${k.change.text})` : ''}`).join('\n')}` : '',
    ...p.charts.map((c) => `\n### ${c.title}\n${c.data.map((d) => `- ${d.label}: ${d.value}`).join('\n')}`),
    ...p.tables.map((t) => `\n### ${t.title}\n| ${t.columns.join(' | ')} |\n| ${t.columns.map(() => '---').join(' | ')} |\n${t.rows.map((r) => `| ${r.join(' | ')} |`).join('\n')}`),
    list('Key findings', p.findings), ...p.sections.map((s) => `\n## ${s.heading}\n${s.markdown}`), list('Recommendations', p.recommendations), list('Data limitations', p.limitations),
    p.definitions.length ? `\n## Definitions\n${p.definitions.map((d) => `- **${d.term}**: ${d.meaning}`).join('\n')}` : '', p.sources.length ? `\n## Sources\n${p.sources.map((s) => `- ${s.label}${s.detail ? ` (${s.detail})` : ''}`).join('\n')}` : '',
  ].filter(Boolean).join('\n')
}

const csvOf = (cols: string[], rows: string[][]) => [cols, ...rows].map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\n')

/** Opens the report alone in a print window (with this page's styles) so Print / Save as PDF produces a clean document. */
function printReport(el: HTMLElement | null, title: string) {
  if (!el || typeof window === 'undefined') return
  const w = window.open('', '_blank', 'noopener,width=900,height=1000')
  if (!w) return
  const head = [...document.querySelectorAll('link[rel="stylesheet"], style')].map((n) => n.outerHTML).join('')
  w.document.write(`<!doctype html><html><head><title>${title.replace(/[<&]/g, '')}</title>${head}<style>@media print{[data-noprint]{display:none!important}body{background:#fff}}body{padding:24px}</style></head><body class="bg-app text-fg">${el.outerHTML}</body></html>`)
  w.document.close()
  setTimeout(() => { w.focus(); w.print() }, 400)
}

function Block({ id, n, title, open, onToggle, children, tone }: { id: string; n: number; title: string; open: boolean; onToggle: () => void; children: React.ReactNode; tone?: 'warn' }) {
  return (
    <section id={id} className="scroll-mt-14 border-t border-line first:border-t-0" data-testid={`report-section-${id}`}>
      <h3>
        <button type="button" aria-expanded={open} aria-controls={`${id}-body`} onClick={onToggle} className="flex w-full items-center gap-3 px-4 py-3 text-left transition hover:bg-subtle/50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-link sm:px-5">
          <span className="w-5 text-[12px] tabular-nums text-muted">{String(n).padStart(2, '0')}</span>
          <span className={cn('min-w-0 flex-1 text-[14.5px] font-semibold', tone === 'warn' && 'text-fg')}>{title}</span>
          <ChevronDown size={15} aria-hidden="true" className={cn('shrink-0 text-muted transition', open && 'rotate-180')} />
        </button>
      </h3>
      <div id={`${id}-body`} hidden={!open} className="space-y-4 px-4 pb-5 sm:px-5 [&>*:first-child]:mt-0">{children}</div>
    </section>
  )
}

/**
 * The report layout: a document, not a message. Header with context and tools, a section index, numbered collapsible sections,
 * charts with a table view, and sources/limits at the end. Only sections that have real content are shown.
 */
export function ReportResponse({ p }: { p: Report }) {
  const ref = useRef<HTMLElement | null>(null)
  const [copied, setCopied] = useState(false)
  const sections = useMemo(() => {
    const s: { id: string; title: string }[] = [{ id: 'summary', title: 'Executive summary' }]
    if (p.kpis.length) s.push({ id: 'figures', title: 'Key figures' })
    if (p.charts.length) s.push({ id: 'charts', title: 'Charts' })
    if (p.tables.length) s.push({ id: 'tables', title: 'Tables' })
    if (p.findings.length) s.push({ id: 'findings', title: 'Findings' })
    for (const x of p.sections) s.push({ id: `x-${x.id}`, title: x.heading })
    if (p.recommendations.length) s.push({ id: 'recommendations', title: 'Recommendations' })
    if (p.limitations.length || p.definitions.length) s.push({ id: 'limits', title: 'Limitations and definitions' })
    s.push({ id: 'sources', title: 'Sources' })
    return s
  }, [p])
  const collapsedByDefault = useMemo(() => new Set(p.sections.filter((x) => x.collapsed).map((x) => `x-${x.id}`)), [p.sections])
  const [open, setOpen] = useState<Record<string, boolean>>(() => Object.fromEntries(sections.map((x) => [x.id, !collapsedByDefault.has(x.id)])))
  const allOpen = sections.every((x) => open[x.id])
  const toggle = (id: string) => setOpen((o) => ({ ...o, [id]: !o[id] }))
  const go = (id: string) => { setOpen((o) => ({ ...o, [id]: true })); requestAnimationFrame(() => (ref.current ? [...ref.current.querySelectorAll('section[id]')].find((e) => e.id === id) : null)?.scrollIntoView({ behavior: 'smooth', block: 'start' })) }
  const idx = (id: string) => sections.findIndex((x) => x.id === id) + 1
  const md = reportToMarkdown(p)
  const btn = 'inline-flex h-8 items-center gap-1.5 rounded-lg border border-line bg-app px-2.5 text-[12px] text-fg/80 transition hover:bg-subtle hover:text-fg focus-visible:outline focus-visible:outline-2 focus-visible:outline-link'
  return (
    <article ref={ref} className="group/msg w-full max-w-[min(100%,820px)] overflow-hidden rounded-2xl border border-line bg-app" aria-label={`Report: ${p.title}`} data-testid="report-response">
      <header className="border-b border-line bg-subtle/50 px-4 py-4 sm:px-5">
        <p className="mb-1 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.08em] text-link"><FileBarChart2 size={13} aria-hidden="true" />Report</p>
        <h2 className="text-[20px] font-semibold leading-[28px] tracking-[-0.01em]">{p.title}</h2>
        {p.description && <p className="mt-1 text-[13.5px] leading-[20px] text-muted">{p.description}</p>}
        <dl className="mt-2.5 flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-muted">
          {p.period && <div className="flex items-center gap-1.5"><CalendarDays size={12} aria-hidden="true" /><dt className="sr-only">Period</dt><dd>{p.period}</dd></div>}
          <div className="flex items-center gap-1.5"><dt>Generated</dt><dd className="text-fg/80">{when(p.generatedAt)}</dd></div>
          {p.workspace && <div className="flex items-center gap-1.5"><dt>Workspace</dt><dd className="text-fg/80">{p.workspace}</dd></div>}
        </dl>
        <div className="mt-3 flex flex-wrap gap-1.5" data-noprint role="toolbar" aria-label="Report tools">
          <button type="button" className={btn} onClick={() => { void navigator.clipboard?.writeText(md).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500) }) }} data-testid="copy-report">{copied ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}{copied ? 'Copied' : 'Copy report'}</button>
          <button type="button" className={btn} onClick={() => printReport(ref.current, p.title)} data-testid="print-report"><Printer size={13} aria-hidden="true" />Print or save as PDF</button>
          {p.tables.length > 0 && <button type="button" className={btn} data-testid="download-csv" onClick={() => { const t = p.tables[0]!; const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([csvOf(t.columns, t.rows)], { type: 'text/csv' })); a.download = `${slug(t.title)}.csv`; a.click(); URL.revokeObjectURL(a.href) }}><Download size={13} aria-hidden="true" />Download {p.tables.length > 1 ? 'first table' : 'table'} (CSV)</button>}
          <button type="button" className={btn} onClick={() => setOpen(Object.fromEntries(sections.map((x) => [x.id, !allOpen])))} data-testid="toggle-all">{allOpen ? <ChevronsDownUp size={13} aria-hidden="true" /> : <ChevronsUpDown size={13} aria-hidden="true" />}{allOpen ? 'Collapse all' : 'Expand all'}</button>
        </div>
      </header>
      {sections.length > 4 && (
        <nav aria-label="Report sections" data-noprint className="sticky top-0 z-[1] flex gap-1 overflow-x-auto border-b border-line bg-app/95 px-3 py-2 backdrop-blur [scrollbar-width:none]">
          {sections.map((x, i) => <button key={x.id} type="button" onClick={() => go(x.id)} className="shrink-0 rounded-full px-2.5 py-1 text-[12px] text-muted transition hover:bg-subtle hover:text-fg focus-visible:outline focus-visible:outline-2 focus-visible:outline-link"><span className="mr-1 tabular-nums text-muted/70">{i + 1}</span>{x.title}</button>)}
        </nav>
      )}
      <Block id="summary" n={idx('summary')} title="Executive summary" open={!!open.summary} onToggle={() => toggle('summary')}>
        <Markdown text={p.summary} className="text-[14.5px] leading-[24px]" />
      </Block>
      {p.kpis.length > 0 && <Block id="figures" n={idx('figures')} title="Key figures" open={!!open.figures} onToggle={() => toggle('figures')}><MetricGrid metrics={p.kpis} /></Block>}
      {p.charts.length > 0 && <Block id="charts" n={idx('charts')} title="Charts" open={!!open.charts} onToggle={() => toggle('charts')}><div className={cn("grid gap-3", p.charts.length > 1 && "md:grid-cols-2")}>{p.charts.map((c) => <ChartSection key={c.id} chart={c} />)}</div></Block>}
      {p.tables.length > 0 && <Block id="tables" n={idx('tables')} title="Tables" open={!!open.tables} onToggle={() => toggle('tables')}>{p.tables.map((t) => <DataTableSection key={t.id} title={t.title} columns={t.columns} rows={t.rows} />)}</Block>}
      {p.findings.length > 0 && <Block id="findings" n={idx('findings')} title="Findings" open={!!open.findings} onToggle={() => toggle('findings')}><ul className="space-y-2 text-[14px] leading-[22px]" role="list">{p.findings.map((t, i) => <li key={i} className="flex gap-2.5"><span aria-hidden="true" className="mt-[0.6em] size-1.5 shrink-0 rounded-full bg-link" /><span className="min-w-0 text-pretty">{t}</span></li>)}</ul></Block>}
      {p.sections.map((x) => <Block key={x.id} id={`x-${x.id}`} n={idx(`x-${x.id}`)} title={x.heading} open={!!open[`x-${x.id}`]} onToggle={() => toggle(`x-${x.id}`)}><Markdown text={x.markdown} /></Block>)}
      {p.recommendations.length > 0 && <Block id="recommendations" n={idx('recommendations')} title="Recommendations" open={!!open.recommendations} onToggle={() => toggle('recommendations')}><ol className="space-y-2 text-[14px] leading-[22px]">{p.recommendations.map((t, i) => <li key={i} className="flex gap-2.5"><span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-link/10 text-[11px] font-semibold text-link tabular-nums">{i + 1}</span><span className="min-w-0 pt-px text-pretty">{t}</span></li>)}</ol></Block>}
      {(p.limitations.length > 0 || p.definitions.length > 0) && (
        <Block id="limits" n={idx('limits')} title="Limitations and definitions" open={!!open.limits} onToggle={() => toggle('limits')} tone="warn">
          {p.limitations.length > 0 && <ul className="space-y-1.5 rounded-lg border border-line bg-subtle/50 p-3 text-[13.5px] leading-[21px]" role="list" aria-label="Data limitations">{p.limitations.map((t, i) => <li key={i} className="flex gap-2"><AlertTriangle size={14} aria-hidden="true" className="mt-[3px] shrink-0 text-warning" /><span className="min-w-0">{t}</span></li>)}</ul>}
          {p.definitions.length > 0 && <dl className="space-y-1.5 text-[13.5px] leading-[21px]">{p.definitions.map((d) => <div key={d.term} className="flex gap-2"><BookOpen size={14} aria-hidden="true" className="mt-[3px] shrink-0 text-muted" /><div className="min-w-0"><dt className="inline font-medium">{d.term}. </dt><dd className="inline text-muted">{d.meaning}</dd></div></div>)}</dl>}
        </Block>
      )}
      <Block id="sources" n={idx('sources')} title="Sources" open={!!open.sources} onToggle={() => toggle('sources')}>
        {p.sources.length ? <SourceCitation sources={p.sources} /> : <p className="text-[13px] text-muted">No data source was used.</p>}
      </Block>
    </article>
  )
}
