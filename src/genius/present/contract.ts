import { z } from 'zod'

/**
 * The typed response presentation contract. The backend decides what an answer IS; the browser picks the component from the
 * validated type. Everything is plain data: text fields are rendered as text or as the app's own safe markdown, never as HTML,
 * and a payload that fails validation degrades to a markdown answer instead of being rendered.
 */
const Text = (n: number) => z.string().max(n)
const Md = Text(20_000)
const Source = z.object({ label: Text(160), detail: Text(300).optional(), url: Text(500).regex(/^https?:\/\//).optional() }).strict()
const Change = z.object({ text: Text(40), direction: z.enum(['up', 'down', 'flat']), good: z.boolean().optional() }).strict()
/** `change` only with a real earlier figure to compare against; `unavailable` marks a figure that could not be computed (shown as a dash). */
const Metric = z.object({ label: Text(80), value: Text(60), note: Text(200).optional(), tone: z.enum(['neutral', 'good', 'bad']).optional(), change: Change.optional(), unavailable: z.boolean().optional() }).strict()
const Breakdown = z.object({ title: Text(120), rows: z.array(z.object({ label: Text(80), value: Text(40), share: z.number().min(0).max(100).optional() }).strict()).min(1).max(12) }).strict()
const Definition = z.object({ term: Text(80), meaning: Text(300) }).strict()
const Chart = z.object({
  id: Text(40), kind: z.enum(['bar', 'line']), title: Text(120), xLabel: Text(60).optional(), yLabel: Text(60).optional(),
  data: z.array(z.object({ label: Text(60), value: z.number().finite() }).strict()).min(2).max(60),
}).strict()
const Table = z.object({ id: Text(40), title: Text(120), columns: z.array(Text(60)).min(1).max(12), rows: z.array(z.array(Text(200)).max(12)).max(200) }).strict()
const Section = z.object({ id: Text(40), heading: Text(120), markdown: Md, collapsed: z.boolean().optional() }).strict()
const Action = z.object({ id: Text(160), type: Text(60), /** the name a person knows it by ("Students"); the id stays for the system */ label: Text(160).optional(), dependsOn: z.array(Text(160)).max(50), status: z.enum(['planned', 'running', 'done', 'failed', 'blocked', 'cancelled']), error: Text(300).optional() }).strict()
export const Lifecycle = z.enum(['planned', 'awaiting_approval', 'draft_prepared', 'applying', 'applied', 'published', 'failed', 'blocked', 'cancelled'])

const Plain = (type: 'conversation' | 'answer' | 'explanation') => z.object({ type: z.literal(type), markdown: Md, sources: z.array(Source).max(20).optional() }).strict()
export const Presentation = z.discriminatedUnion('type', [
  Plain('conversation'), Plain('answer'), Plain('explanation'),
  z.object({ type: z.literal('summary'), title: Text(160), period: Text(80).optional(), overview: Md, metrics: z.array(Metric).max(8).default([]), findings: z.array(Text(500)).max(10).default([]), observations: z.array(Text(500)).max(8).default([]), breakdown: Breakdown.optional(), takeaways: z.array(Text(500)).max(8).default([]), sources: z.array(Source).max(20).default([]) }).strict(),
  z.object({
    type: z.literal('report'), title: Text(160), description: Text(500).optional(), period: Text(80).optional(), workspace: Text(120).optional(), generatedAt: z.string().max(40),
    summary: Md, kpis: z.array(Metric).max(12).default([]), charts: z.array(Chart).max(6).default([]), tables: z.array(Table).max(6).default([]), sections: z.array(Section).max(12).default([]),
    findings: z.array(Text(600)).max(12).default([]), recommendations: z.array(Text(600)).max(10).default([]), limitations: z.array(Text(400)).max(10).default([]), definitions: z.array(Definition).max(12).default([]), sources: z.array(Source).max(20).default([]),
  }).strict(),
  z.object({ type: z.literal('analysis'), title: Text(160), markdown: Md, metrics: z.array(Metric).max(8).default([]), sources: z.array(Source).max(20).default([]) }).strict(),
  z.object({ type: z.literal('execution_plan'), lifecycle: Lifecycle, summary: Text(1000), planHash: Text(80).optional(), actions: z.array(Action).max(100) }).strict(),
  z.object({ type: z.literal('execution_result'), lifecycle: Lifecycle, summary: Text(2000), runId: Text(80).optional(), verified: z.boolean(), published: z.boolean(), actions: z.array(Action).max(100) }).strict(),
])
export type Presentation = z.infer<typeof Presentation>
export type PresentationType = Presentation['type']
export type ChartData = z.infer<typeof Chart>

/**
 * Validates a payload from the server. Charts without enough real points are dropped, a "published" or "applied" claim must come
 * with `verified`, and anything invalid falls back to markdown so the user always sees the answer.
 */
export function parsePresentation(raw: unknown, fallbackMarkdown = ''): Presentation {
  const r = Presentation.safeParse(raw)
  if (!r.success) return { type: 'answer', markdown: fallbackMarkdown }
  const p = r.data
  if (p.type === 'report') return { ...p, charts: p.charts.filter((c) => c.data.length >= 2 && c.data.every((d) => Number.isFinite(d.value))) }
  if (p.type === 'execution_result' && !p.verified && (p.lifecycle === 'applied' || p.lifecycle === 'published')) return { ...p, lifecycle: 'applying' }
  if (p.type === 'execution_result' && p.published && p.lifecycle !== 'published') return { ...p, published: false }
  return p
}

/** What a reader should call each lifecycle state: a proposal, an applied change and a published change are never the same word. */
export const LIFECYCLE_LABEL: Record<z.infer<typeof Lifecycle>, string> = {
  planned: 'Proposed', awaiting_approval: 'Waiting for your approval', draft_prepared: 'Draft, not applied', applying: 'Applying', applied: 'Applied, not published',
  published: 'Published', failed: 'Failed', blocked: 'Blocked', cancelled: 'Cancelled',
}

// ---------------------------------------------------------------- builders from real data (never from model prose)
export interface ToolResultLike { tool: string; args?: Record<string, unknown>; result?: unknown; status?: string; summary?: string }
const num = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n)
const fmt = (n: number) => (Math.abs(n) >= 1000 ? n.toLocaleString('en-US', { maximumFractionDigits: 2 }) : String(Math.round(n * 100) / 100))

/**
 * Turns the data tools' real outputs into a summary or report. Metrics come only from tool results; a chart needs a grouped
 * aggregate with at least two groups; no data means no metrics, no charts and an explicit limitation. Returns null when the
 * tools produced nothing numeric (the caller keeps a plain answer).
 */
export function presentationFromData(opts: { request: string; answer: string; steps: ToolResultLike[]; wantReport: boolean; now?: Date }): Presentation | null {
  const ok = opts.steps.filter((s) => s.status === 'succeeded' || s.status === 'ok' || s.status === undefined)
  const metrics: z.infer<typeof Metric>[] = []
  const charts: ChartData[] = []
  const sources: z.infer<typeof Source>[] = []
  const limitations: string[] = []
  for (const s of ok) {
    const mod = String((s.args as { module?: string } | undefined)?.module ?? (s.result as { module?: string } | undefined)?.module ?? '')
    if (s.tool === 'aggregate_records' && Array.isArray(s.result)) {
      const rows = s.result as { group: string | null; value: number; count: number }[]
      const a = (s.args ?? {}) as { metric?: string; field?: string; groupBy?: string }
      const label = `${a.metric ?? 'count'}${a.field ? ` of ${a.field}` : ''}${mod ? ` in ${mod}` : ''}`
      if (a.groupBy && rows.length >= 2 && rows.every((r) => num(a.metric === 'count' ? r.count : r.value))) {
        charts.push({ id: `c${charts.length + 1}`, kind: 'bar', title: `${label} by ${a.groupBy}`, xLabel: a.groupBy, yLabel: a.metric === 'count' ? 'Records' : a.field, data: rows.slice(0, 40).map((r) => ({ label: r.group ?? '(none)', value: a.metric === 'count' ? r.count : r.value })) })
      } else if (!a.groupBy && rows[0] && num(a.metric === 'count' ? rows[0].count : rows[0].value)) metrics.push({ label, value: fmt(a.metric === 'count' ? rows[0].count : rows[0].value) })
      if (mod) sources.push({ label: mod, detail: 'live CRM data' })
    }
    if (s.tool === 'summarize_module' && s.result && typeof s.result === 'object') {
      const r = s.result as { module?: string; records?: number; totals?: Record<string, unknown> }
      if (num(r.records)) metrics.push({ label: `${r.module ?? mod} records`, value: fmt(r.records) })
      for (const [k, v] of Object.entries(r.totals ?? {})) if (num(v)) metrics.push({ label: `Total ${k}`, value: fmt(v) })
      if (r.module) sources.push({ label: r.module, detail: 'live CRM data' })
    }
  }
  const uniqueSources = [...new Map(sources.map((x) => [x.label, x])).values()]
  if (!metrics.length && !charts.length) return null
  const failed = opts.steps.filter((s) => s.status === 'failed' || s.status === 'error')
  for (const f of failed) limitations.push(`${f.tool} could not be read${f.summary ? `: ${f.summary}` : ''}`)
  if (!opts.wantReport && metrics.length <= 8 && !charts.length) return { type: 'summary', title: 'Summary', overview: opts.answer, metrics: metrics.slice(0, 8), findings: [], observations: [], takeaways: [], sources: uniqueSources }
  return {
    type: 'report', title: 'Report', description: opts.request.slice(0, 300), generatedAt: (opts.now ?? new Date()).toISOString(), summary: opts.answer,
    kpis: metrics.slice(0, 12), charts, tables: [], sections: [], findings: [], recommendations: [], limitations: [...limitations, ...(charts.length ? [] : ['No grouped data was available, so no chart is shown.'])], definitions: [], sources: uniqueSources,
  }
}
