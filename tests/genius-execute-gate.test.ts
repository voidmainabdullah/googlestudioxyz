import { describe, expect, it, vi } from 'vitest'
import { handleGeniusExecute, type ExecuteDeps } from '#/server/genius/execute'

/** The server graph with stub services: proves routing only. Execution is covered by tests/sql/*. */
const mk = (over: Partial<ExecuteDeps> = {}) => {
  const answer = vi.fn(async () => ({ text: 'Fees overview', steps: [
    { tool: 'aggregate_records', args: { module: 'Fees', metric: 'sum', field: 'Amount' }, result: [{ group: null, value: 1250, count: 5 }], status: 'succeeded' },
    { tool: 'aggregate_records', args: { module: 'Fees', metric: 'count', groupBy: 'Status' }, result: [{ group: 'Paid', value: 0, count: 3 }, { group: 'Overdue', value: 0, count: 2 }], status: 'succeeded' }] }))
  const propose = vi.fn(async () => [])
  const repo = { listWorkspaces: vi.fn() }
  const d = { repo, userId: 'u', grants: {} as never, secret: 'x'.repeat(40), hasModules: true, knownNames: ['Students', 'Fees'], answer, propose, runtime: { wanted: 'inline' as const }, ...over } as unknown as ExecuteDeps
  return { d, answer, propose, repo }
}
const call = (d: ExecuteDeps, request: string, extra = {}) => handleGeniusExecute(d, { workspaceId: 'ws', request, ...extra })

describe('server graph: conversation exits early', () => {
  for (const m of ['baat sun', 'hey', 'I have an idea', 'ek idea hai']) it(`"${m}": no data read, no proposal, no repository call, conversation presentation`, async () => {
    const { d, answer, propose, repo } = mk()
    const r = await call(d, m)
    expect(r.route).toBe('conversation'); expect(r.quick).toBe(true); expect(r.presentation?.type).toBe('conversation')
    expect(answer).not.toHaveBeenCalled(); expect(propose).not.toHaveBeenCalled(); expect(repo.listWorkspaces).not.toHaveBeenCalled()
  })
  it('an ambiguous phrase gets a clarifying question and nothing else', async () => {
    const { d, answer, propose } = mk(); const r = await call(d, 'fees automation')
    expect(r.response).toMatch(/\?$/); expect(answer).not.toHaveBeenCalled(); expect(propose).not.toHaveBeenCalled()
  })
})

describe('server graph: read-only analytics', () => {
  it('"Analyze my Students and Fees data" reads and produces a report from real tool output only', async () => {
    const { d, answer, propose } = mk()
    const r = await call(d, 'Analyze my Students and Fees data. Tell me total fees. Do not modify anything.')
    expect(r.route).toBe('read'); expect(answer).toHaveBeenCalledTimes(1); expect(propose).not.toHaveBeenCalled()
    const p = r.presentation as any
    expect(p.type).toBe('report'); expect(p.kpis[0].value).toBe('1,250'); expect(p.charts[0].data).toEqual([{ label: 'Paid', value: 3 }, { label: 'Overdue', value: 2 }])
  })
  it('"Show me overdue fees" is a read with a summary; no data tools means a plain answer, not an invented report', async () => {
    const { d } = mk(); const r = await call(d, 'Show me overdue fees.')
    expect(r.route).toBe('read'); expect(['summary', 'report']).toContain(r.presentation?.type)
    const { d: d2 } = mk({ answer: async () => ({ text: 'You have no fee records yet.', steps: [] }) })
    expect((await call(d2, 'Show me overdue fees.')).presentation).toEqual({ type: 'answer', markdown: 'You have no fee records yet.' })
  })
  it("\"Summarize this month's sales\" never mutates", async () => { const { d, propose } = mk(); const r = await call(d, "Summarize this month's sales."); expect(r.route).toBe('read'); expect(propose).not.toHaveBeenCalled() })
  it('writeOnly: conversation goes back to the browser unanswered, data questions are answered', async () => {
    const { d, answer } = mk()
    expect((await call(d, 'Explain how automations work', { writeOnly: true })).response).toBe('')
    expect(answer).not.toHaveBeenCalled()
    expect((await call(d, 'Analyze my Fees data', { writeOnly: true })).presentation?.type).toBe('report')
  })
})

describe('server graph: Discuss Only and explicit actions', () => {
  it('Discuss Only ON + explicit create: explained through the read path, never proposed', async () => {
    const { d, propose } = mk({ answer: async () => ({ text: 'That would add a Parent Phone field to Students.', steps: [] }) })
    const r = await call(d, 'Students mein Parent Phone add kar do.', { discussOnly: true })
    expect(r.route).toBe('conversation'); expect(r.suppressed).toBe(true); expect(propose).not.toHaveBeenCalled(); expect(r.response).toContain('Parent Phone')
  })
  it('Discuss Only ON + approved ops: still refused (no execution)', async () => {
    const { d, repo } = mk()
    const r = await call(d, 'Create a Fees module.', { discussOnly: true, approved: true, ops: [{ id: 'm', op: 'module.create', module: { id: 'fees', name: 'Fees', fields: [] } }] })
    expect(r.route).toBe('conversation'); expect(repo.listWorkspaces).not.toHaveBeenCalled()
  })
  it('OFF + explicit create goes to proposal and waits for approval', async () => {
    const ops = [{ id: 'm', op: 'module.create', module: { id: 'fees', name: 'Fees', fields: [] } }]
    const propose = vi.fn(async () => ops)
    const { d } = mk({ propose: propose as never })
    const r = await call(d, 'Create a Fees module.')
    expect(r.route).toBe('write'); expect(r.lifecycle).toBe('awaiting_approval'); expect(propose).toHaveBeenCalledTimes(1)
    expect(r.presentation?.type).toBe('execution_plan')
  })
  it('a question about a change is explained, not proposed', async () => {
    const { d, propose } = mk(); const r = await call(d, 'Students ke liye Parent Phone acha rahega?')
    expect(r.route).toBe('conversation'); expect(propose).not.toHaveBeenCalled()
  })
})
