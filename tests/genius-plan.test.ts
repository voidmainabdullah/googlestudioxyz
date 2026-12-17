import { describe, expect, it } from 'vitest'
import { executePlan, layers, report, validatePlan, PlanError, type PlannedAction } from '#/genius/plan/dag'
import { academyMetrics } from '#/genius/plan/metrics'
import { selectProvider, startExecution, type ExecutionRecord, type ExecutionProvider } from '#/server/execution/provider'

const A = (id: string, dependsOn: string[] = [], type = id): PlannedAction => ({ id, type, workspaceId: 'w1', input: {}, dependsOn, permissions: [], risk: 'low', sideEffects: 'internal', idempotencyKey: `k-${id}` })

const academy = [
  A('mod.students'), A('mod.fees'), A('mod.attendance'), A('mod.expenses'),
  A('rel.fees.student', ['mod.students', 'mod.fees']), A('rel.att.student', ['mod.students', 'mod.attendance']),
  A('dash', ['mod.students', 'mod.fees', 'mod.attendance', 'mod.expenses']),
  A('auto.welcome', ['mod.students']), A('auto.paid', ['mod.fees']), A('auto.overdue', ['mod.fees']),
]

describe('dag', () => {
  it('orders modules before relationships, dashboards and automations', () => {
    const l = layers(academy).map((x) => x.map((a) => a.id))
    expect(l[0]).toEqual(['mod.attendance', 'mod.expenses', 'mod.fees', 'mod.students'])
    expect(l[1]).toContain('dash')
  })
  it('detects cycles, unknown deps and duplicates', () => {
    expect(() => validatePlan([A('a', ['b']), A('b', ['a'])])).toThrow(PlanError)
    expect(() => validatePlan([A('a', ['zzz'])])).toThrow(/unknown/)
    expect(() => validatePlan([A('a'), A('a')])).toThrow(/duplicate/)
  })
  it('blocks only dependents of a failed prerequisite and continues the rest', async () => {
    const res = await executePlan(academy, { run: async (a) => { if (a.id === 'mod.fees') throw new Error('boom'); return a.id } })
    const st = Object.fromEntries(res.map((r) => [r.id, r.status]))
    expect(st['mod.fees']).toBe('failed')
    expect(st['rel.fees.student']).toBe('blocked')
    expect(st['auto.paid']).toBe('blocked')
    expect(st['auto.overdue']).toBe('blocked')
    expect(st['dash']).toBe('blocked')
    expect(st['mod.students']).toBe('done')
    expect(st['rel.att.student']).toBe('done')
    expect(st['auto.welcome']).toBe('done')
    const r = report(academy, res)
    expect(r.text).toContain('Failed: mod.fees')
    expect(r.text).toContain('Blocked: dash')
  })
  it('runs independent actions in parallel', async () => {
    let live = 0, peak = 0
    await executePlan([A('x'), A('y'), A('z')], { run: async () => { live++; peak = Math.max(peak, live); await new Promise((r) => setTimeout(r, 10)); live-- } })
    expect(peak).toBe(3)
  })
  it('fails an action whose persisted state does not verify, and blocks dependents', async () => {
    const res = await executePlan([A('a'), A('b', ['a'])], { run: async () => 1, verify: async (a) => a.id !== 'a' })
    expect(res.map((r) => r.status)).toEqual(['failed', 'blocked'])
  })
  it('skips actions already completed (idempotent retry) and fails closed on authorization', async () => {
    const calls: string[] = []
    const res = await executePlan([A('a'), A('b')], { run: async (a) => void calls.push(a.id), completed: new Map([['k-a', 'old']]), authorize: (a) => a.id !== 'b' })
    expect(calls).toEqual([])
    expect(res.map((r) => r.status)).toEqual(['done', 'failed'])
  })
})

describe('metrics', () => {
  it('computes documented formulas without double counting', () => {
    const fee = (id: string, amount: number, status: 'Paid' | 'Pending' | 'Overdue') => ({ id, studentId: 's1', amount, status })
    const m = academyMetrics({
      students: [{ id: 's1' }, { id: 's1' }, { id: 's2' }],
      fees: [fee('f1', 100, 'Paid'), fee('f1', 100, 'Paid'), fee('f2', 50, 'Pending'), fee('f3', 30, 'Overdue')],
      attendance: [{ id: 'a1', studentId: 's1', date: 'd', status: 'Present' }, { id: 'a2', studentId: 's1', date: 'd', status: 'Late' }, { id: 'a3', studentId: 's2', date: 'd', status: 'Absent' }, { id: 'a4', studentId: 's2', date: 'd', status: 'Absent' }],
      expenses: [{ id: 'e1', amount: 40 }], currency: null,
    })
    expect(m).toEqual({ totalStudents: 2, collectedFees: 100, outstandingFees: 80, overdueFees: 30, totalExpenses: 40, estimatedNetProfit: 60, attendanceRate: 50, currency: null })
  })
  it('attendance rate is null with no sessions', () => {
    expect(academyMetrics({ students: [], fees: [], attendance: [], expenses: [], currency: null }).attendanceRate).toBeNull()
  })
})

describe('provider routing', () => {
  const t = { longRunning: false, crossSystem: false, needsApprovalWait: false, workerNative: false }
  it('is deterministic and respects flags', () => {
    expect(selectProvider({ ...t, crossSystem: true }, { cloudflare: true, temporal: true })).toBe('temporal')
    expect(selectProvider({ ...t, crossSystem: true }, { cloudflare: true, temporal: false })).toBe('inline')
    expect(selectProvider({ ...t, workerNative: true, longRunning: true }, { cloudflare: true, temporal: true })).toBe('cloudflare_workflows')
    expect(selectProvider(t, { cloudflare: true, temporal: true })).toBe('inline')
  })
  it('never starts the same execution twice or switches provider', async () => {
    const rows: ExecutionRecord[] = []
    let starts = 0
    const mk = (name: 'temporal' | 'cloudflare_workflows'): ExecutionProvider => ({ name, start: async () => ({ providerExecutionId: `${name}-${++starts}` }), cancel: async () => {} })
    const store = { find: async (w: string, k: string) => rows.find((r) => r.workspaceId === w && r.idempotencyKey === k) ?? null, insert: async (r: ExecutionRecord) => void rows.push(r) }
    const req = { executionId: 'e1', workspaceId: 'w1', workflowType: 'x', workflowVersion: 1, idempotencyKey: 'k', payload: {}, traits: { ...t, crossSystem: true } }
    const a = await startExecution(req, { cloudflare: true, temporal: true }, { temporal: mk('temporal'), cloudflare_workflows: mk('cloudflare_workflows') }, store)
    const b = await startExecution({ ...req, traits: { ...t, workerNative: true } }, { cloudflare: true, temporal: true }, { temporal: mk('temporal'), cloudflare_workflows: mk('cloudflare_workflows') }, store)
    expect(starts).toBe(1)
    expect(b).toEqual(a)
    expect(b.provider).toBe('temporal')
  })
})
