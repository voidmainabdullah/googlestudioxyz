import type { CrmRecord, Field, Module } from '#/types'
import type { Presentation } from './contract'

/**
 * Builds a Summary or Report from the workspace's REAL records (what the browser holds). Every figure is counted or summed from
 * those records; nothing is estimated. No data means no cards and an honest statement, never a placeholder number.
 * The model's own answer text is used as the overview; the numbers around it are computed here.
 */
export type Wanted = 'summary' | 'report'

const REPORT = /\b(report|detailed|in detail|analy[sz]e|analysis|performance|review|breakdown|insights?|trends?|rpt|tajziya|tajzia|tafseel|tafseeli|tafsili)\b|رپورٹ|تجزیہ|تفصیل/iu
const SUMMARY = /\b(summar(y|i[sz]e|ies)|overview|snapshot|recap|khulasa|khulasah|ijmali|status of)\b|خلاصہ|جائزہ/iu

/** Which presentation the request asks for, or null for an ordinary answer. A report wins when both words appear. */
export function wantedPresentation(request: string): Wanted | null {
  if (REPORT.test(request)) return 'report'
  if (SUMMARY.test(request)) return 'summary'
  return null
}

const nf = (n: number) => (Math.abs(n) >= 1000 ? n.toLocaleString('en-US', { maximumFractionDigits: 2 }) : String(Math.round(n * 100) / 100))
const live = (r: CrmRecord) => !r.deletedAt && !r.archived
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const toNum = (v: unknown) => (isNum(v) ? v : typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v.replace(/,/g, ''))) ? Number(v.replace(/,/g, '')) : null)

const groupField = (m: Module): Field | undefined => {
  const opts = m.fields.filter((f) => (f.type === 'dropdown' || f.type === 'radio') && (f.options?.length ?? 0) >= 2)
  return opts.find((f) => /status|stage/i.test(f.label)) ?? opts[0]
}

export interface LocalInput { request: string; wanted: Wanted; answerText: string; workspaceName?: string; modules: Module[]; records: CrmRecord[]; now?: Date }

export function buildLocalPresentation(i: LocalInput): Presentation | null {
  const now = i.now ?? new Date()
  const q = i.request.toLowerCase()
  const usable = i.modules.filter((m) => !m.archived && !m.system)
  const named = usable.filter((m) => { const n = m.name.toLowerCase(); return q.includes(n) || (n.endsWith('s') && q.includes(n.slice(0, -1))) })
  const picked = (named.length ? named : usable).slice(0, 6)
  if (!picked.length) return null
  const thisMonth = /this month|is mahine|اس مہینے/iu.test(i.request)
  const inPeriod = (r: CrmRecord) => { if (!thisMonth) return true; const d = new Date(r.createdAt); return d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() }
  const kpis: Extract<Presentation, { type: 'report' }>['kpis'] = []
  const charts: Extract<Presentation, { type: 'report' }>['charts'] = []
  const tables: Extract<Presentation, { type: 'report' }>['tables'] = []
  const findings: string[] = []
  const observations: string[] = []
  const limitations: string[] = []
  let breakdown: Extract<Presentation, { type: 'summary' }>['breakdown']
  let total = 0
  for (const m of picked) {
    const rs = i.records.filter((r) => r.moduleId === m.id && live(r) && inPeriod(r))
    total += rs.length
    kpis.push({ label: m.name, value: nf(rs.length), note: rs.length === 0 ? 'No records' : undefined })
    if (rs.length === 0) { observations.push(`${m.name} has no records${thisMonth ? ' this month' : ''}.`); continue }
    if (picked.length <= 3) {
      for (const f of m.fields.filter((x) => x.type === 'currency' || x.type === 'number').slice(0, 2)) {
        const vals = rs.map((r) => toNum(r.data[f.id])).filter((v): v is number => v !== null)
        if (vals.length) kpis.push({ label: `${m.name}: total ${f.label}`, value: nf(vals.reduce((a, b) => a + b, 0)), note: vals.length < rs.length ? `from ${vals.length} of ${rs.length} records` : undefined })
        else limitations.push(`${m.name}: no values recorded in ${f.label}.`)
      }
    }
    const gf = groupField(m)
    if (gf) {
      const counts = new Map<string, number>()
      for (const r of rs) { const id = r.data[gf.id]; const label = gf.options?.find((o) => o.id === id || o.label === id)?.label ?? (id ? String(id) : '(none)'); counts.set(label, (counts.get(label) ?? 0) + 1) }
      const rows = [...counts].sort((a, b) => b[1] - a[1])
      if (rows.length >= 2) {
        const top = rows[0]!
        findings.push(`In ${m.name}, ${top[0]} is the largest ${gf.label.toLowerCase()} group: ${top[1]} of ${rs.length} records (${Math.round((top[1] / rs.length) * 100)}%).`)
        charts.push({ id: `c${charts.length + 1}`, kind: 'bar', title: `${m.name} by ${gf.label}`, xLabel: gf.label, yLabel: 'Records', data: rows.slice(0, 12).map(([label, value]) => ({ label, value })) })
        tables.push({ id: `t${tables.length + 1}`, title: `${m.name} by ${gf.label}`, columns: [gf.label, 'Records', 'Share'], rows: rows.map(([label, n]) => [label, String(n), `${Math.round((n / rs.length) * 100)}%`]) })
        if (!breakdown) breakdown = { title: `${m.name} by ${gf.label}`, rows: rows.slice(0, 8).map(([label, n]) => ({ label, value: String(n), share: (n / rs.length) * 100 })) }
      }
    }
  }
  const period = thisMonth ? 'This month' : 'All records'
  const sources = picked.map((m) => ({ label: m.name, detail: 'live CRM data' }))
  const text = i.answerText.trim() || `${picked.length} module${picked.length === 1 ? '' : 's'} with ${nf(total)} record${total === 1 ? '' : 's'}.`
  if (i.wanted === 'summary') {
    return { type: 'summary', title: picked.length === 1 ? `${picked[0]!.name} summary` : 'Workspace summary', period, overview: text, metrics: kpis.slice(0, 8), findings: findings.slice(0, 4), observations: observations.slice(0, 3), ...(breakdown ? { breakdown } : {}), takeaways: [], sources }
  }
  limitations.push('Comparisons with earlier periods are not shown because no earlier snapshot is stored.')
  if (!charts.length) limitations.push('No dropdown field with two or more values was found, so no chart is shown.')
  return {
    type: 'report', title: picked.length === 1 ? `${picked[0]!.name} report` : 'Workspace report', description: i.request.slice(0, 280), period, ...(i.workspaceName ? { workspace: i.workspaceName } : {}), generatedAt: now.toISOString(),
    summary: text, kpis: kpis.slice(0, 12), charts: charts.slice(0, 4), tables: tables.slice(0, 4), sections: [], findings: findings.slice(0, 8), recommendations: [], limitations,
    definitions: [{ term: 'Records', meaning: 'Records that are not archived or deleted' + (thisMonth ? ', created this month.' : '.') }, { term: 'Totals', meaning: 'Sums of the numeric or currency fields shown, over the records counted.' }], sources,
  }
}
