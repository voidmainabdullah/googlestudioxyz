import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { AssistantMessage } from '#/components/studio/response/AssistantMessage'
import { ServerRunCard } from '#/components/studio/ServerRunCard'
import { parseBlocks } from '#/components/ui/ai-agent-response'
import { parsePresentation, type Presentation } from '#/genius/present/contract'

const html = (text: string, p?: unknown, extra: Record<string, unknown> = {}) => renderToStaticMarkup(<AssistantMessage text={text} presentation={p ? parsePresentation(p, text) : undefined} {...extra} />)
const act = (id: string, status: string, dependsOn: string[] = [], error?: string) => ({ id, type: 'module.create', dependsOn, status, ...(error ? { error } : {}) })

describe('conversational response', () => {
  it('short answer: plain prose, copy button, no card chrome', () => {
    const h = html('Haan, bolo. Sun raha hoon.')
    expect(h).toContain('data-testid="conversational-response"')
    expect(h).toContain('Haan, bolo. Sun raha hoon.')
    expect(h).toContain('data-testid="copy-response"')
    expect(h).not.toContain('report-response')
  })
  it('long explanation with headings, lists, code, a link and a table renders as structured markdown, safely', () => {
    const md = '## How automations work\n\nThey run when a **trigger** fires.\n\n- First\n- Second\n\n1. One\n2. Two\n\n```\nwhen fee = Paid\n```\n\nSee [docs](https://example.com/a) and [bad](javascript:alert(1)).\n\n| Fee | Status |\n| --- | --- |\n| 100 | Paid |\n| 50 | Overdue |\n\nInline `code` and <script>alert(1)</script>'
    const h = html(md)
    expect(h).toContain('How automations work')
    expect(h).toContain('<table')
    expect(h).toContain('scope="col"')
    expect(h).toContain('href="https://example.com/a"')
    expect(h).not.toContain('javascript:alert')
    expect(h).not.toContain('<script>')
    expect(parseBlocks(md).some((b) => b.kind === 'table')).toBe(true)
  })
  it('Urdu, Roman Urdu and Hinglish text render as-is', () => {
    for (const t of ['جی، بولیں۔ میں سن رہا ہوں۔', 'Haan, bolo. Sun raha hoon.', 'Zaroor, batao. Idea kya hai?']) expect(html(t)).toContain(t)
  })
  it('streaming reserves the final layout invisibly and reveals text over it (no layout jump)', () => {
    const long = 'word '.repeat(80).trim()
    const h = html(long, undefined, { live: true })
    expect(h).toContain('aria-busy="true"')
    expect(h).toContain('invisible')
    const visible = h.split('absolute inset-0')[1] ?? ''
    expect(visible.includes(long)).toBe(false) // the revealed layer starts empty
  })
  it('a failed generation can be retried', () => { expect(html('x', undefined, { onRetry: () => {} })).toContain('data-testid="retry-response"') })
  it('sources render as citations; unsafe urls are refused by the contract', () => {
    expect(html('x', { type: 'answer', markdown: 'From CRM.', sources: [{ label: 'Fees', detail: 'live CRM data', url: 'https://example.com' }] })).toContain('data-testid="sources"')
    expect(html('fallback text', { type: 'answer', markdown: 'x', sources: [{ label: 'a', url: 'javascript:1' }] })).toContain('fallback text')
  })
})

describe('summary and report', () => {
  const summary = { type: 'summary', title: 'Fees summary', overview: 'Most fees are paid.', metrics: [{ label: 'sum of Amount in Fees', value: '1,250' }], findings: ['2 fees are overdue'], takeaways: ['Follow up on overdue fees'], sources: [{ label: 'Fees', detail: 'live CRM data' }] }
  it('summary: heading, overview, metric card, findings, takeaways, sources', () => {
    const h = html('x', summary)
    for (const s of ['summary-response', 'Fees summary', 'Most fees are paid.', 'metric-card', '1,250', '2 fees are overdue', 'What to do next', 'sources']) expect(h).toContain(s)
  })
  it('summary without figures shows no metric cards', () => { expect(html('x', { ...summary, metrics: [] })).not.toContain('metric-card') })
  const report = { type: 'report', title: 'Fees report', description: 'Analyze my Fees data', period: 'This month', generatedAt: '2026-12-12T10:00:00Z', summary: 'Collected fees are up.', kpis: [{ label: 'Collected', value: '900' }, { label: 'Overdue', value: '150', tone: 'bad' }],
    charts: [{ id: 'c1', kind: 'bar', title: 'Fees by status', xLabel: 'Status', yLabel: 'Records', data: [{ label: 'Paid', value: 3 }, { label: 'Overdue', value: 2 }] }],
    tables: [{ id: 't1', title: 'Overdue fees', columns: ['Student', 'Amount'], rows: [['Ali', '100'], ['Sara', '50']] }], sections: [{ id: 's1', heading: 'Details', markdown: 'More **detail**', collapsed: true }],
    findings: ['Overdue fees are 14% of the total'], recommendations: ['Send reminders'], limitations: ['Attendance data was not available'], sources: [{ label: 'Fees' }] }
  it('report: header context, tools, section index, KPIs with change and missing data, chart with table switch, table, collapsed section, limitations, definitions, sources', () => {
    const h = html('x', { ...report, workspace: 'Bright Academy', kpis: [...report.kpis, { label: 'Attendance rate', value: '', unavailable: true, note: 'Attendance not recorded' }], definitions: [{ term: 'Collected', meaning: 'Sum of fees marked Paid.' }] })
    for (const s of ['report-response', 'Fees report', 'This month', 'Generated', 'Bright Academy', 'Executive summary', 'Key figures', 'Collected', 'Attendance not recorded', 'data-testid="chart"', 'aria-pressed', 'Table', 'Overdue fees', 'scope="col"', 'Details', 'aria-expanded', 'Recommendations', 'Limitations and definitions', 'Attendance data was not available', 'Sum of fees marked Paid', 'sources', 'Copy report', 'Print or save as PDF', 'Download table', 'Expand all']) expect(h, s).toContain(s)
    expect(h).toContain('overflow-x-auto')
    expect(h).toContain('aria-label="Report sections"')
  })
  it('a collapsed section stays collapsed until opened (hidden, not removed)', () => { expect(html('x', report)).toMatch(/id="x-s1-body"[^>]*hidden/) })
  it('summary is a different layout from a report and from conversation', () => {
    const s = html('x', summary), r = html('x', report), c = html('plain text')
    expect(s).toContain('summary-response'); expect(s).not.toContain('report-response'); expect(s).not.toContain('aria-expanded')
    expect(r).toContain('report-response'); expect(c).not.toContain('summary-response'); expect(c).not.toContain('report-response')
    expect(s).toContain('What to do next'); expect(s).toContain('Summary')
  })
  it('report without chart data renders no chart and no invented figures', () => {
    const h = html('x', { ...report, charts: [], kpis: [], tables: [] })
    expect(h).not.toContain('data-testid="chart"')
    expect(h).not.toContain('metric-card')
  })
  it('empty-data response is an honest plain answer', () => { expect(html('You have no fee records yet, so there is nothing to total.', { type: 'answer', markdown: 'You have no fee records yet, so there is nothing to total.' })).toContain('no fee records yet') })
})

describe('execution views: proposal, applied and published are different', () => {
  const run = (lifecycle: string, extra: Record<string, unknown> = {}, actions = [act('a', 'planned')]) => html('x', { type: lifecycle === 'awaiting_approval' ? 'execution_plan' : 'execution_result', lifecycle, summary: 's', verified: true, published: false, actions, ...extra })
  it('pending approval shows the approve button and says nothing changed', () => {
    const h = renderToStaticMarkup(<AssistantMessage text="x" presentation={{ type: 'execution_plan', lifecycle: 'awaiting_approval', summary: 'Nothing has been changed.', actions: [act('a', 'planned')] } as Presentation} onApprove={() => {}} />)
    expect(h).toContain('Waiting for your approval'); expect(h).toContain('server-run-approve')
  })
  it('applied is labelled "Applied, not published" and says it was read back', () => { const h = run('applied', {}, [act('a', 'done')]); expect(h).toContain('Applied, not published'); expect(h).toContain('Not published') })
  it('published is only shown when published', () => { expect(run('published', { published: true }, [act('a', 'done')])).toContain('data-testid="execution-state">Published<'); expect(run('applied', { published: true }, [act('a', 'done')])).not.toContain('data-testid="execution-state">Published<') })
  it('an unverified "applied" is downgraded to applying, never shown as success', () => { const h = run('applied', { verified: false }, [act('a', 'done')]); expect(h).toContain('Applying'); expect(h).not.toContain('Applied, not published') })
  it('partial failure: failed action with its error, dependents shown as blocked by it, unrelated action done', () => {
    const h = run('failed', {}, [act('bad', 'failed', [], 'That module does not exist.'), act('dep', 'blocked', ['bad']), act('ok', 'done')])
    expect(h).toContain('That module does not exist.'); expect(h).toContain('blocked: Bad failed'); expect(h).toContain('data-status="done"'); expect(h).toContain('data-lifecycle="failed"')
  })
  it('the chat card for a server run uses the same component', () => {
    const h = renderToStaticMarkup(<ServerRunCard item={{ id: 'i', kind: 'serverRun', request: 'x', ops: [], planHash: 'a'.repeat(64), lifecycle: 'applied', response: 'Applied 1 change', actions: [act('a', 'done')] }} onApprove={() => {}} onCancel={() => {}} />)
    expect(h).toContain('execution-card'); expect(h).toContain('Applied, not published')
  })
})
