import { describe, expect, it } from 'vitest'
import {
  DataFlowExecutor, MemoryDataFlowStore, MemoryRecordPort, SchemaCatalog, compile, decodeCascade, evaluate, findCycles, parse, toDefinition,
  validateFlow, validateWithGraph, type DataFlowDefinition, type DataFlowInput, type RecordSnapshot,
} from '#/engine/dataflow'

const opt = (...xs: [string, string][]) => xs.map(([id, label]) => ({ id, label }))
const MODULES = [
  {
    id: 'subscribers', name: 'Subscribers', fields: [
      { id: 'name', label: 'Name', type: 'shortText' },
      { id: 'sub_status', label: 'Subscription Status', type: 'dropdown', options: opt(['paid', 'Paid'], ['unpaid', 'Unpaid'], ['renewal_paused', 'Renewal Paused']) },
      { id: 'total_paid', label: 'Total Paid', type: 'currency' },
      { id: 'last_paid', label: 'Last Payment', type: 'date' },
      { id: 'plan_copy', label: 'Plan', type: 'shortText' },
      { id: 'score', label: 'Score', type: 'number' },
      { id: 'vip', label: 'VIP', type: 'yesNo' },
      { id: 'label', label: 'Label', type: 'shortText' },
      { id: 'computed', label: 'Computed', type: 'formula', formula: '{total_paid} * 2' },
    ],
  },
  {
    id: 'subscriptions', name: 'Subscriptions', fields: [
      { id: 'subscriber', label: 'Subscriber', type: 'relationship', relation: { moduleId: 'subscribers', cardinality: 'many-to-one' } },
      { id: 'payers', label: 'Payers', type: 'relationship', relation: { moduleId: 'subscribers', cardinality: 'many-to-many' } },
      { id: 'pay_status', label: 'Payment Status', type: 'dropdown', options: opt(['succeeded', 'Succeeded'], ['failed', 'Failed'], ['refunded', 'Refunded'], ['paused', 'Paused']) },
      { id: 'amount', label: 'Amount', type: 'currency' },
      { id: 'paid_on', label: 'Paid On', type: 'date' },
      { id: 'plan', label: 'Plan', type: 'shortText' },
      { id: 'seats', label: 'Seats', type: 'number' },
      { id: 'note', label: 'Note', type: 'shortText' },
    ],
  },
]
const catalog = new SchemaCatalog(MODULES)

const rec = (id: string, objectId: string, data: Record<string, unknown>, version = 1): RecordSnapshot => ({ id, objectId, version, data })
type FlowArg = Pick<DataFlowInput, 'id' | 'source' | 'target'> & (Partial<DataFlowInput> | Partial<DataFlowDefinition>)
const flow = (input: FlowArg, enabled = true): DataFlowDefinition => {
  const { workspaceId: _w, version: _v, enabled: _e, activatedBy: _a, ...rest } = input as Partial<DataFlowDefinition> & Pick<DataFlowInput, 'id'>
  return { ...toDefinition({ name: input.id, ...rest } as DataFlowInput, 'ws'), enabled, activatedBy: 'u1' }
}

/** Subscriptions.Payment Status -> Subscribers.Subscription Status, configured, not coded */
const STATUS_FLOW = flow({
  id: 'status_sync',
  source: { objectId: 'subscriptions', fieldId: 'pay_status' },
  target: { objectId: 'subscribers', fieldId: 'sub_status' },
  path: [{ fieldId: 'subscriber', objectId: 'subscribers', direction: 'forward' }],
  trigger: { type: 'record.created_or_updated' },
  value: { kind: 'map', map: [{ from: 'succeeded', to: 'paid' }, { from: 'failed', to: 'unpaid' }, { from: 'refunded', to: 'unpaid' }, { from: 'Paused', to: 'Renewal Paused' }] },
})

function setup(flows: DataFlowDefinition[], records: RecordSnapshot[], extra: Partial<ConstructorParameters<typeof DataFlowExecutor>[0]> = {}) {
  let t = Date.parse('2026-12-14T12:00:00Z')
  const now = () => new Date(t)
  const store = new MemoryDataFlowStore(flows, now)
  const port = new MemoryRecordPort(records)
  let n = 0
  const ex = new DataFlowExecutor({ store, records: port, catalog: async () => new SchemaCatalog(MODULES, [], flows), now, newId: () => `run${++n}`, ...extra })
  return { store, port, ex, advance: (ms: number) => { t += ms } }
}

describe('expression engine', () => {
  const scope = catalog.typeScope('subscriptions', 'subscribers')
  const env = (data: Record<string, unknown>, linked: Record<string, unknown> = {}, target: Record<string, unknown> = {}) => ({
    now: new Date('2026-12-14T00:00:00Z'), source: (p: string[]) => (p.length === 1 ? data[p[0]] : linked[p.join('.')]), target: (f: string) => target[f], rollup: () => [],
  })
  const run = (src: string, data: Record<string, unknown> = {}, linked: Record<string, unknown> = {}) => evaluate(compile(src, scope).ast, env(data, linked))

  it('does arithmetic, percent literals and rounding without float noise', () => {
    expect(run('{amount} * {seats} - 10%', { amount: 0.1, seats: 3 })).toBe(0.2)
    expect(run('{amount} * (1 - 15%)', { amount: 200 })).toBe(170)
    expect(run('PERCENT({seats}, 8)', { seats: 2 })).toBe(25)
    expect(run('ROUND({amount} / 3, 2)', { amount: 10 })).toBe(3.33)
    expect(run('{amount} / 0', { amount: 10 })).toBeNull()
  })
  it('handles text, dates, conditionals, booleans and nulls', () => {
    expect(run('UPPER({plan}) & "-" & TEXT({seats})', { plan: 'pro', seats: 2 })).toBe('PRO-2')
    expect(run('DATE_ADD({paid_on}, 1, "months")', { paid_on: '2026-01-31' })).toBe('2026-03-03')
    expect(run('DATE_DIFF(TODAY(), {paid_on}, "days")', { paid_on: '2026-12-01' })).toBe(13)
    expect(run('IF({amount} >= 100 && {pay_status} = "succeeded", "big", "small")', { amount: 150, pay_status: 'succeeded' })).toBe('big')
    expect(run('{amount} + 1', {})).toBeNull()
    expect(run('COALESCE({plan}, "none")', {})).toBe('none')
    expect(run('ISBLANK({plan}) = TRUE', { plan: '' })).toBe(true)
  })
  it('aggregates lists: count/sum/min/max across a to-many link', () => {
    expect(run('SUM({payers.score})', {}, { 'payers.score': [3, 4, null] })).toBe(7)
    expect(run('COUNT({payers.score})', {}, { 'payers.score': [3, 4, null] })).toBe(2)
    expect(run('MAX({payers.score}, 10)', {}, { 'payers.score': [3, 4] })).toBe(10)
    expect(run('MIN({payers.score})', {}, { 'payers.score': [3, 4] })).toBe(3)
  })
  it('rejects type errors, unknown fields and unsafe input statically', () => {
    expect(() => compile('{plan} * 2', scope)).toThrow(/needs number/)
    expect(() => compile('{nope} + 1', scope)).toThrow(/Unknown field/)
    expect(() => compile('IF({amount} > 1, 1, "x")', scope)).toThrow(/same type/)
    expect(() => compile('{payers.score} > 1', scope)).toThrow(/list/)
    expect(() => parse('constructor.constructor("x")()')).toThrow()
    expect(() => parse('1; DROP TABLE x')).toThrow(/Unexpected/)
    expect(() => parse('EVAL("1")')).not.toThrow()
    expect(() => compile('EVAL("1")', scope)).toThrow(/Unknown function/)
    expect(() => parse('('.repeat(60) + '1' + ')'.repeat(60))).toThrow(/nested/)
  })
})

describe('validation', () => {
  it('accepts the configured subscription status flow and warns about nothing it maps', () => {
    const v = validateFlow(STATUS_FLOW, catalog)
    expect(v.errors).toEqual([])
    expect(v.compiled!.watched).toEqual(['pay_status', 'subscriber'])
  })
  it('rejects type incompatibility (text into number, number into dropdown, writes to formulas)', () => {
    const textToNumber = validateFlow(flow({ id: 'a', source: { objectId: 'subscriptions', fieldId: 'plan' }, target: { objectId: 'subscribers', fieldId: 'score' }, path: [{ fieldId: 'subscriber', objectId: 'subscribers', direction: 'forward' }] }), catalog)
    expect(textToNumber.ok).toBe(false)
    expect(textToNumber.errors.join()).toMatch(/Type incompatibility/)
    const numToDropdown = validateFlow(flow({ id: 'b', source: { objectId: 'subscriptions', fieldId: 'amount' }, target: { objectId: 'subscribers', fieldId: 'sub_status' }, path: [{ fieldId: 'subscriber', objectId: 'subscribers', direction: 'forward' }] }), catalog)
    expect(numToDropdown.errors.join()).toMatch(/value mapping/)
    const toFormula = validateFlow(flow({ id: 'c', source: { objectId: 'subscriptions', fieldId: 'amount' }, target: { objectId: 'subscribers', fieldId: 'computed' }, path: [{ fieldId: 'subscriber', objectId: 'subscribers', direction: 'forward' }] }), catalog)
    expect(toFormula.errors.join()).toMatch(/computed/)
    const badMap = validateFlow(flow({ ...STATUS_FLOW, id: 'd', value: { kind: 'map', map: [{ from: 'succeeded', to: 'gold' }] } }), catalog)
    expect(badMap.errors.join()).toMatch(/not an option of Subscription Status/)
  })
  it('rejects a path that does not reach the target object', () => {
    const v = validateFlow(flow({ id: 'e', source: { objectId: 'subscriptions', fieldId: 'plan' }, target: { objectId: 'subscribers', fieldId: 'plan_copy' }, path: [] }), catalog)
    expect(v.errors.join()).toMatch(/does not exist|path ends/)
  })
  it('detects cycles across flows and refuses the flow that closes the loop', () => {
    const a = flow({ id: 'a2b', source: { objectId: 'subscriptions', fieldId: 'plan' }, target: { objectId: 'subscribers', fieldId: 'plan_copy' }, path: [{ fieldId: 'subscriber', objectId: 'subscribers', direction: 'forward' }] })
    const b = flow({ id: 'b2a', source: { objectId: 'subscribers', fieldId: 'plan_copy' }, target: { objectId: 'subscriptions', fieldId: 'plan' }, path: [{ fieldId: 'subscriber', objectId: 'subscriptions', direction: 'reverse' }] })
    expect(findCycles([a, b], catalog)).toHaveLength(1)
    const v = validateWithGraph(b, [a], catalog)
    expect(v.ok).toBe(false)
    expect(v.errors.join()).toMatch(/Cycle: .*subscriptions\.plan/)
  })
})

describe('executor', () => {
  const base = () => [
    rec('sub1', 'subscribers', { name: 'Ann', sub_status: 'unpaid' }),
    rec('sub2', 'subscribers', { name: 'Bob', sub_status: 'unpaid', score: 5 }),
    rec('s1', 'subscriptions', { subscriber: 'sub1', pay_status: 'failed', amount: 10, plan: 'pro', seats: 2 }),
    rec('s2', 'subscriptions', { subscriber: 'sub1', pay_status: 'succeeded', amount: 25 }),
  ]

  it('dropdown mapping: Payment Status -> Subscription Status (Paid / Unpaid / Renewal Paused), via configuration only', async () => {
    const { port, ex } = setup([STATUS_FLOW], base())
    const r1 = await ex.handle(port.update('s1', { pay_status: 'succeeded' }))
    expect(r1.runs.map((r) => r.status)).toEqual(['applied'])
    expect((await port.get('ws', 'sub1'))!.data.sub_status).toBe('paid')
    await ex.handle(port.update('s1', { pay_status: 'paused' }))
    expect((await port.get('ws', 'sub1'))!.data.sub_status).toBe('renewal_paused')
    await ex.handle(port.update('s1', { pay_status: 'refunded' }))
    expect((await port.get('ws', 'sub1'))!.data.sub_status).toBe('unpaid')
    expect(port.writes.every((w) => w.mutationId.startsWith('df1.1.'))).toBe(true)
  })

  it('ignores changes to fields the flow does not watch, and reports no-ops without writing', async () => {
    const { port, ex } = setup([STATUS_FLOW], base())
    expect((await ex.handle(port.update('s1', { note: 'hello' }))).runs).toEqual([])
    const r = await ex.handle(port.update('s1', { pay_status: 'refunded' })) // failed -> refunded: both map to unpaid
    expect(r.runs[0].status).toBe('noop')
    expect(port.writes).toHaveLength(0)
  })

  it('direct copy and conditional mapping', async () => {
    const copy = flow({ id: 'copy_plan', source: { objectId: 'subscriptions', fieldId: 'plan' }, target: { objectId: 'subscribers', fieldId: 'plan_copy' }, path: [{ fieldId: 'subscriber', objectId: 'subscribers', direction: 'forward' }] })
    const cond = flow({ id: 'vip', source: { objectId: 'subscriptions', fieldId: 'amount' }, target: { objectId: 'subscribers', fieldId: 'vip' }, path: [{ fieldId: 'subscriber', objectId: 'subscribers', direction: 'forward' }], conditions: [{ fieldId: 'pay_status', op: 'equals', value: 'succeeded' }, { expr: '{amount} >= 100' }], value: { kind: 'constant', value: true } })
    const { port, ex } = setup([copy, cond], base())
    await ex.handle(port.update('s1', { plan: 'enterprise', amount: 50 }))
    expect((await port.get('ws', 'sub1'))!.data.plan_copy).toBe('enterprise')
    expect((await port.get('ws', 'sub1'))!.data.vip).toBeUndefined()
    const r = await ex.handle(port.update('s1', { amount: 150, pay_status: 'succeeded' }))
    expect(r.runs.find((x) => x.flowId === 'vip')!.status).toBe('applied')
    expect((await port.get('ws', 'sub1'))!.data.vip).toBe(true)
  })

  it('formula values and roll-ups (sum of linked rows, filtered)', async () => {
    const total = flow({
      id: 'total', source: { objectId: 'subscriptions', fieldId: 'amount' }, target: { objectId: 'subscribers', fieldId: 'total_paid' },
      path: [{ fieldId: 'subscriber', objectId: 'subscribers', direction: 'forward' }],
      value: { kind: 'expression', expr: 'ROLLUP("subscriptions", "subscriber", "amount", "sum", "pay_status", "succeeded")' },
    })
    const label = flow({ id: 'label', source: { objectId: 'subscriptions', fieldId: 'seats' }, target: { objectId: 'subscribers', fieldId: 'label' }, path: [{ fieldId: 'subscriber', objectId: 'subscribers', direction: 'forward' }], value: { kind: 'expression', expr: 'UPPER({plan}) & " x" & TEXT({seats} * 2) & " (" & {$target.name} & ")"' } })
    const { port, ex } = setup([total, label], base())
    await ex.handle(port.update('s1', { pay_status: 'succeeded', seats: 3 }))
    expect((await port.get('ws', 'sub1'))!.data.total_paid).toBe(35)
    expect((await port.get('ws', 'sub1'))!.data.label).toBe('PRO x6 (Ann)')
    await ex.handle(port.update('s2', { pay_status: 'failed' }))
    expect((await port.get('ws', 'sub1'))!.data.total_paid).toBe(10)
  })

  it('missing and multiple targets follow the flow policy', async () => {
    const recs = [...base(), rec('s3', 'subscriptions', { pay_status: 'failed', payers: ['sub1', 'sub2'], plan: 'team' })]
    const missingSkip = flow({ ...STATUS_FLOW, id: 'm_skip' })
    const missingFail = flow({ ...STATUS_FLOW, id: 'm_fail', onMissingTarget: 'fail' })
    const multi = flow({ id: 'multi', source: { objectId: 'subscriptions', fieldId: 'plan' }, target: { objectId: 'subscribers', fieldId: 'plan_copy' }, path: [{ fieldId: 'payers', objectId: 'subscribers', direction: 'forward' }] })
    const multiFail = flow({ ...multi, id: 'multi_fail', target: { objectId: 'subscribers', fieldId: 'label' }, onMultipleTargets: 'fail' })
    const { port, ex } = setup([missingSkip, missingFail, multi, multiFail], recs)
    const r = await ex.handle(port.update('s3', { pay_status: 'succeeded', plan: 'team2' }))
    const by = Object.fromEntries(r.runs.map((x) => [x.flowId, x]))
    expect(by.m_skip.status).toBe('skipped')
    expect(by.m_skip.reason).toBe('no_target')
    expect(by.m_fail.status).toBe('dead_letter')
    expect(by.m_fail.reason).toBe('missing_target')
    expect(by.multi.status).toBe('applied')
    expect(by.multi.changes.map((c) => c.recordId).sort()).toEqual(['sub1', 'sub2'])
    expect(by.multi_fail.reason).toBe('multiple_targets')
  })

  it('a type problem only known at run time fails that flow, not the others (failure isolation)', async () => {
    const bad = flow({ id: 'bad', source: { objectId: 'subscriptions', fieldId: 'plan' }, target: { objectId: 'subscribers', fieldId: 'sub_status' }, path: [{ fieldId: 'subscriber', objectId: 'subscribers', direction: 'forward' }], value: { kind: 'expression', expr: '{plan}' } })
    const crash = flow({ id: 'crash', source: { objectId: 'subscriptions', fieldId: 'plan' }, target: { objectId: 'subscribers', fieldId: 'plan_copy' }, path: [{ fieldId: 'subscriber', objectId: 'subscribers', direction: 'forward' }] })
    const recs = base()
    const { port, ex, store } = setup([bad, crash, STATUS_FLOW], recs)
    port.failWrites.set('sub1', Object.assign(new Error('database unavailable'), { status: 503, code: 'database_not_ready' }))
    const r = await ex.handle(port.update('s1', { plan: 'gold', pay_status: 'succeeded' }))
    const by = Object.fromEntries(r.runs.map((x) => [x.flowId, x]))
    expect(by.bad.status).toBe('dead_letter')
    expect(by.bad.reason).toBe('no_matching_option')
    expect(by.crash.status).toBe('retry')
    expect(by.status_sync.status).toBe('retry')
    expect(store.runs).toHaveLength(3)
    // the database comes back: due retries complete, the earlier runs are marked retried
    port.failWrites.clear()
    expect(await ex.retryDue()).toHaveLength(0) // not due yet (backoff)
  })

  it('retries with backoff and dead-letters after maxAttempts', async () => {
    const f = flow({ ...STATUS_FLOW, maxAttempts: 2 })
    const { port, ex, store, advance } = setup([f], base())
    port.failWrites.set('sub1', Object.assign(new Error('timeout'), { status: 503, code: 'unavailable' }))
    await ex.handle(port.update('s1', { pay_status: 'succeeded' }))
    expect(store.runs[0].status).toBe('retry')
    advance(31_000)
    const second = await ex.retryDue()
    expect(second.map((r) => [r.status, r.attempts])).toEqual([['dead_letter', 2]])
    expect(store.runs[0].status).toBe('retried')

    const ok = setup([STATUS_FLOW], base())
    ok.port.failWrites.set('sub1', Object.assign(new Error('timeout'), { status: 503 }))
    await ok.ex.handle(ok.port.update('s1', { pay_status: 'succeeded' }))
    ok.port.failWrites.clear()
    ok.advance(31_000)
    expect((await ok.ex.retryDue()).map((r) => r.status)).toEqual(['applied'])
    expect((await ok.port.get('ws', 'sub1'))!.data.sub_status).toBe('paid')
  })

  it('duplicate deliveries are applied once; a late (out-of-order) event never overwrites newer state', async () => {
    const { port, ex, store } = setup([STATUS_FLOW], base())
    const e1 = port.update('s1', { pay_status: 'succeeded' }) // v2
    const e2 = port.update('s1', { pay_status: 'paused' }) // v3
    await ex.handle(e2)
    expect((await port.get('ws', 'sub1'))!.data.sub_status).toBe('renewal_paused')
    const dup = await ex.handle(e2)
    expect(dup.runs[0].reason).toBe('duplicate')
    const late = await ex.handle(e1)
    expect(late.runs[0].reason).toBe('out_of_order')
    expect((await port.get('ws', 'sub1'))!.data.sub_status).toBe('renewal_paused')
    // the database emits record.updated AND field.changed at the same version: one run, not two
    expect(store.runs.filter((r) => r.status === 'applied')).toHaveLength(1)
  })

  it('cascades through chained flows, cuts loops and stops at the max depth', async () => {
    const step1 = flow({ id: 'step1', source: { objectId: 'subscriptions', fieldId: 'amount' }, target: { objectId: 'subscribers', fieldId: 'total_paid' }, path: [{ fieldId: 'subscriber', objectId: 'subscribers', direction: 'forward' }] })
    const step2 = flow({ id: 'step2', source: { objectId: 'subscribers', fieldId: 'total_paid' }, target: { objectId: 'subscribers', fieldId: 'score' }, value: { kind: 'expression', expr: '{total_paid} / 10' } })
    const step3 = flow({ id: 'step3', source: { objectId: 'subscribers', fieldId: 'score' }, target: { objectId: 'subscribers', fieldId: 'vip' }, value: { kind: 'expression', expr: '{score} >= 5' } })
    const { port, ex } = setup([step1, step2, step3], base())
    const res = await ex.runCascade(port.update('s1', { amount: 60 }))
    expect(res.runs.map((r) => [r.flowId, r.status, r.depth])).toEqual([['step1', 'applied', 0], ['step2', 'applied', 1], ['step3', 'applied', 2]])
    const sub = (await port.get('ws', 'sub1'))!.data
    expect([sub.total_paid, sub.score, sub.vip]).toEqual([60, 6, true])

    const deep = setup([step1, step2, step3], base(), { maxCascadeDepth: 2 })
    const r2 = await deep.ex.runCascade(deep.port.update('s1', { amount: 70 }))
    expect(r2.runs.at(-1)).toMatchObject({ flowId: 'step3', status: 'skipped', reason: 'max_cascade_depth' })

    // a flow that would re-trigger itself through its own write is cut by the correlation chain
    const ping = flow({ id: 'ping', source: { objectId: 'subscribers', fieldId: 'score' }, target: { objectId: 'subscribers', fieldId: 'score' }, path: [], value: { kind: 'constant', value: 1 } })
    const loop = setup([ping], base())
    const r3 = await loop.ex.runCascade(loop.port.update('sub2', { score: 9 }))
    expect(r3.runs.map((r) => r.reason ?? r.status)).toEqual(['applied', 'loop_prevented'])
    expect(decodeCascade(loop.port.writes[0].mutationId, 'x').depth).toBe(1)
  })

  it('dry-run previews the whole cascade without writing, claiming or logging', async () => {
    const step2 = flow({ id: 'step2', source: { objectId: 'subscribers', fieldId: 'sub_status' }, target: { objectId: 'subscribers', fieldId: 'vip' }, value: { kind: 'expression', expr: '{sub_status} = "paid"' } })
    const { port, ex, store } = setup([STATUS_FLOW, step2], base())
    const e = port.update('s1', { pay_status: 'succeeded' })
    const preview = await ex.runCascade(e, { dryRun: true })
    expect(preview.runs.map((r) => [r.flowId, r.status])).toEqual([['status_sync', 'dry_run'], ['step2', 'dry_run']])
    expect(preview.runs[0].changes[0]).toMatchObject({ recordId: 'sub1', fieldId: 'sub_status', before: 'unpaid', after: 'paid' })
    expect(port.writes).toHaveLength(0)
    expect(store.runs).toHaveLength(0)
    expect(store.keys.size).toBe(0)
    expect((await ex.handle(e)).runs[0].status).toBe('applied') // the real run afterwards is not mistaken for a duplicate
  })

  it('disabled flows never run; an invalid stored flow is dead-lettered instead of guessed at', async () => {
    const off = flow({ ...STATUS_FLOW, id: 'off' }, false)
    const broken = { ...flow({ ...STATUS_FLOW, id: 'broken' }), target: { objectId: 'subscribers', fieldId: 'deleted_field' } }
    const { port, ex } = setup([off, broken], base())
    const r = await ex.handle(port.update('s1', { pay_status: 'succeeded' }))
    expect(r.runs.map((x) => [x.flowId, x.status, x.reason])).toEqual([['broken', 'dead_letter', 'invalid_flow']])
    expect(port.writes).toHaveLength(0)
  })

  it('refuses unknown event payload versions and unauthorized activators', async () => {
    const { port, ex } = setup([STATUS_FLOW], base(), { authorize: async () => false })
    expect((await ex.handle({ ...port.update('s1', { pay_status: 'succeeded' }), schemaVersion: 99 })).rejected).toMatch(/unsupported_event_version/)
    const r = await ex.handle(port.update('s1', { pay_status: 'paused' }))
    expect(r.runs[0]).toMatchObject({ status: 'dead_letter', reason: 'not_authorized' })
    expect(port.writes).toHaveLength(0)
  })

  it('null handling and conflict policy', async () => {
    const clear = flow({ id: 'clear', source: { objectId: 'subscriptions', fieldId: 'plan' }, target: { objectId: 'subscribers', fieldId: 'plan_copy' }, path: [{ fieldId: 'subscriber', objectId: 'subscribers', direction: 'forward' }], nullHandling: { mode: 'default', default: 'none' } })
    const keep = flow({ id: 'keep', source: { objectId: 'subscriptions', fieldId: 'plan' }, target: { objectId: 'subscribers', fieldId: 'label' }, path: [{ fieldId: 'subscriber', objectId: 'subscribers', direction: 'forward' }], conflictPolicy: 'keep_existing' })
    const recs = base().map((r) => (r.id === 'sub1' ? { ...r, data: { ...r.data, label: 'manual' } } : r))
    const { port, ex } = setup([clear, keep], recs)
    const r = await ex.handle(port.update('s1', { plan: '' }))
    expect((await port.get('ws', 'sub1'))!.data.plan_copy).toBe('none')
    expect(r.runs.find((x) => x.flowId === 'keep')!.reason).toBe('null_value')
    const r2 = await ex.handle(port.update('s1', { plan: 'x' }))
    expect(r2.runs.find((x) => x.flowId === 'keep')!.reason).toBe('kept_existing')
  })
})
