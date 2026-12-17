import { describe, expect, it } from 'vitest'
import { describeEmail, detectLoops, Dispatcher, draftWorkflow, evaluate, eventFor, MAX_AUTOMATION_DEPTH, MemoryOutbox, triggerFires, validateCondition, validateWorkflow, type DomainEvent, type Workflow } from '#/genius/intelligence/automation'

const change = (before: Record<string, unknown> | null, after: Record<string, unknown> | null, o: Partial<Parameters<typeof eventFor>[0]> = {}) =>
  eventFor({ tenantId: 't1', moduleId: 'leads', recordId: 'r1', actorUserId: 'u1', before, after, at: '2026-12-09T10:00:00Z', ...o })
const types = { status: 'select', amount: 'number', owner: 'text' } as const

describe('events: created is never re-fired by an edit', () => {
  it('a create emits record.created, an edit emits record.updated, a no-op emits nothing', () => {
    expect(change(null, { status: 'new' })?.type).toBe('record.created')
    const upd = change({ status: 'new' }, { status: 'contacted' })
    expect(upd?.type).toBe('record.updated')
    expect(upd?.changedFields).toEqual(['status'])
    expect(change({ status: 'new' }, { status: 'new' })).toBeNull()
  })
  it('a "lead created" workflow does not run again when the lead is edited', () => {
    const t = { kind: 'record_created', moduleId: 'leads' } as const
    expect(triggerFires(t, change(null, { status: 'new' })!)).toBe(true)
    expect(triggerFires(t, change({ status: 'new' }, { status: 'contacted' })!)).toBe(false)
  })
  it('event ids are deterministic, so the outbox stores an event once', async () => {
    const e = change(null, { status: 'new' }, { mutationId: 'mut_1' })!
    const again = change(null, { status: 'new' }, { mutationId: 'mut_1' })!
    expect(again.eventId).toBe(e.eventId)
    const box = new MemoryOutbox()
    expect(await box.append(e)).toBe(true)
    expect(await box.append(again)).toBe(false)
    expect(await box.pending(10)).toHaveLength(1)
  })
})

describe('status transition triggers fire on entering the state only', () => {
  const t = { kind: 'field_transition', moduleId: 'leads', field: 'status', to: 'qualified' } as const
  it('fires on New -> Qualified', () => {
    expect(triggerFires(t, change({ status: 'new' }, { status: 'qualified' })!)).toBe(true)
  })
  it('does not fire when an already qualified lead is edited', () => {
    expect(triggerFires(t, change({ status: 'qualified', amount: 1 }, { status: 'qualified', amount: 2 })!)).toBe(false)
  })
  it('does not fire on leaving the state', () => {
    expect(triggerFires(t, change({ status: 'qualified' }, { status: 'lost' })!)).toBe(false)
  })
  it('initial_match covers records created already in the state', () => {
    expect(triggerFires({ kind: 'initial_match', moduleId: 'leads' }, change(null, { status: 'qualified' })!, { field: 'status', op: 'eq', value: 'qualified' })).toBe(true)
  })
})

describe('conditions', () => {
  it('AND / OR / NOT evaluate on the event snapshot', () => {
    const c = { all: [{ field: 'status', op: 'eq' as const, value: 'qualified' }, { any: [{ field: 'amount', op: 'gt' as const, value: 1000 }, { field: 'owner', op: 'empty' as const }] }] }
    expect(evaluate(c, { status: 'qualified', amount: 5000, owner: 'u1' })).toBe(true)
    expect(evaluate(c, { status: 'qualified', amount: 10 })).toBe(true)
    expect(evaluate(c, { status: 'qualified', amount: 10, owner: 'u1' })).toBe(false)
    expect(evaluate({ not: { field: 'status', op: 'eq', value: 'lost' } }, { status: 'lost' })).toBe(false)
  })
  it('typed validation rejects unknown fields and operators that do not fit', () => {
    expect(validateCondition({ field: 'nope', op: 'eq', value: 1 }, types)).toEqual(['unknown field "nope"'])
    expect(validateCondition({ field: 'status', op: 'gt', value: 1 }, types)[0]).toMatch(/number or date/)
  })
})

const wf = (id: string, o: Partial<Workflow> = {}): Workflow => ({ ...draftWorkflow({ id, tenantId: 't1', name: id, trigger: { kind: 'record_created', moduleId: 'leads' }, actions: [{ kind: 'notify', message: 'New lead {{record.name}}' }] }), enabled: true, ...o })

describe('workflows: disabled by default, loop prevention, idempotency, retry and dead letter', () => {
  it('a drafted workflow starts disabled and does not run', async () => {
    const d = draftWorkflow({ id: 'w', tenantId: 't1', name: 'w', trigger: { kind: 'record_created', moduleId: 'leads' }, actions: [{ kind: 'notify', message: 'x' }] })
    expect(d.enabled).toBe(false)
    const disp = new Dispatcher(() => [d], async () => ({ ok: true, detail: 'ok' }))
    expect(await disp.dispatch(change(null, { status: 'new' })!)).toEqual([])
  })
  it('two workflows that update each other\'s trigger fields are a loop, and validation refuses them', () => {
    const a = wf('a', { trigger: { kind: 'record_updated', moduleId: 'leads', fields: ['status'] }, actions: [{ kind: 'update_field', field: 'owner', value: 'u1' }] })
    const b = wf('b', { trigger: { kind: 'record_updated', moduleId: 'leads', fields: ['owner'] }, actions: [{ kind: 'update_field', field: 'status', value: 'contacted' }] })
    expect(detectLoops([a, b]).length).toBeGreaterThan(0)
    expect(validateWorkflow(b, types, [a]).join(' ')).toMatch(/loop/)
    expect(detectLoops([a])).toEqual([])
  })
  it('a workflow does not re-trigger itself and the depth limit stops chains', () => {
    const w = wf('w', { trigger: { kind: 'record_updated', moduleId: 'leads' } })
    const disp = new Dispatcher(() => [w], async () => ({ ok: true, detail: 'ok' }))
    const self = change({ status: 'new' }, { status: 'x' }, { causation: { workflowId: 'w', executionId: 'e', depth: 1 } })!
    expect(disp.match(self)[0]).toMatchObject({ fires: false, reason: 'self_triggered' })
    const deep = change({ status: 'new' }, { status: 'y' }, { causation: { workflowId: 'other', executionId: 'e', depth: MAX_AUTOMATION_DEPTH } })!
    expect(disp.match(deep)[0]).toMatchObject({ fires: false, reason: 'automation_depth_limit' })
  })
  it('the same event dispatched twice runs the workflow once', async () => {
    let runs = 0
    const disp = new Dispatcher(() => [wf('w')], async () => { runs += 1; return { ok: true, detail: 'ok' } })
    const e = change(null, { name: 'Sara' })!
    await disp.dispatch(e)
    await disp.dispatch(e)
    expect(runs).toBe(1)
  })
  it('retryable failures retry, then dead-letter; replay does not repeat succeeded steps', async () => {
    const calls: string[] = []
    let failSecond = true
    const w = wf('w', { maxRetries: 2, actions: [{ kind: 'notify', message: 'one' }, { kind: 'create_task', title: 'two' }] })
    const disp = new Dispatcher(() => [w], async (a) => { calls.push(a.kind); return a.kind === 'create_task' && failSecond ? { ok: false, detail: 'timeout', retryable: true } : { ok: true, detail: 'ok' } })
    const e: DomainEvent = change(null, { name: 'Sara' })!
    const [first] = await disp.dispatch(e)
    expect(first.status).toBe('retrying')
    const [second] = await disp.dispatch(e)
    expect(second.status).toBe('dead_letter')
    expect(disp.deadLetter).toHaveLength(1)
    failSecond = false
    const replayed = await disp.replay(second.executionId, e)
    expect(replayed?.status).toBe('succeeded')
    expect(calls.filter((c) => c === 'notify')).toHaveLength(1)
  })
  it('dry run previews without executing', () => {
    let ran = false
    const disp = new Dispatcher(() => [], async () => { ran = true; return { ok: true, detail: '' } })
    const r = disp.dryRun(draftWorkflow({ id: 'w', tenantId: 't1', name: 'w', trigger: { kind: 'record_created', moduleId: 'leads' }, actions: [{ kind: 'notify', message: 'New lead {{record.name}} {{record.phone}}' }] }), change(null, { name: 'Sara' })!)
    expect(r.fires).toBe(true)
    expect(r.actions[0].preview).toBe('New lead Sara ')
    expect(r.actions[0].missing).toEqual(['record.phone'])
    expect(ran).toBe(false)
  })
  it('an email is only "sent" with a provider message id', () => {
    expect(describeEmail({ status: 'sent', providerMessageId: 'pm_1' }, 'a@b.co')).toMatch(/sent/)
    expect(describeEmail({ status: 'queued' }, 'a@b.co')).not.toMatch(/^Email sent/)
    expect(describeEmail({ status: 'not_configured' }, 'a@b.co')).not.toMatch(/^Email sent/)
  })
})
