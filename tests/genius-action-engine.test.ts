import { describe, expect, it } from 'vitest'
import { ActionEngine, canonicalPlanHash, canTransition, MemoryActionStore, type Executor, type PendingAction } from '#/genius/intelligence/actionEngine'

const OWNER = { tenantId: 't1', userId: 'u1' }
const T0 = new Date('2026-12-09T10:00:00Z')

function setup() {
  let now = T0
  const store = new MemoryActionStore()
  const engine = new ActionEngine(store, OWNER, () => now)
  return { store, engine, advance: (ms: number) => (now = new Date(now.getTime() + ms)) }
}
const proposal = (o: Record<string, unknown> = {}) => ({
  conversationId: 'c1',
  operationId: 'record.update',
  targetIds: ['r1'],
  params: { module: 'Leads', recordId: 'r1', values: { status: 'Won' } },
  sourceMessageIds: ['m1'],
  summary: 'Set Ali to Won',
  ...o,
})
const data = new Map<string, Record<string, unknown>>()
const executor = (o: Partial<Executor> = {}): Executor => ({
  apply: async (a: PendingAction) =>
    a.targetIds.map((id) => {
      const before = { ...(data.get(id) ?? {}) }
      data.set(id, { ...before, ...((a.validatedParams as { values: Record<string, unknown> }).values) })
      return { targetId: id, ok: true, before }
    }),
  readBack: async (a, applied) => applied.map((u) => ({ targetId: u.targetId, verified: data.get(u.targetId)?.status === (a.validatedParams as { values: { status: string } }).values.status, actual: data.get(u.targetId) })),
  ...o,
})

describe('Action Engine lifecycle', () => {
  it('the state machine allows only forward transitions', () => {
    expect(canTransition('awaiting_approval', 'approved')).toBe(true)
    expect(canTransition('approved', 'executing')).toBe(true)
    expect(canTransition('verified', 'executing')).toBe(false)
    expect(canTransition('rejected', 'approved')).toBe(false)
    expect(canTransition('expired', 'approved')).toBe(false)
  })
  it('propose -> approve -> execute -> read back -> verified, with journal and execution records', async () => {
    const { store, engine } = setup()
    data.set('r1', { status: 'New' })
    const p = await engine.propose(proposal())
    if (!p.ok) throw new Error(p.message)
    expect(p.value.status).toBe('awaiting_approval')
    expect(p.value.approvalTokenHash).toMatch(/^[0-9a-f]{64}$/)
    const a = await engine.approve(p.value.id, { planHash: p.value.canonicalPlanHash, token: engine.tokenFor(p.value.id) })
    expect(a.ok).toBe(true)
    const r = await engine.execute(p.value.id, executor())
    if (!r.ok) throw new Error(r.message)
    expect(r.value.status).toBe('verified')
    expect(store.journalRows).toHaveLength(1)
    expect(store.journalRows[0].before).toEqual({ status: 'New' })
    expect(store.executions).toHaveLength(1)
  })
  it('unknown operations, read-only operations and bad params are never persisted', async () => {
    const { store, engine } = setup()
    expect(await engine.propose(proposal({ operationId: 'record.nuke' }))).toMatchObject({ ok: false, code: 'unknown_operation' })
    expect(await engine.propose(proposal({ operationId: 'crm.list_modules', params: {} }))).toMatchObject({ ok: false, code: 'read_only' })
    expect(await engine.propose(proposal({ params: { module: 'Leads' } }))).toMatchObject({ ok: false, code: 'invalid_params' })
    expect(store.rows.size).toBe(0)
  })
  it('the same plan proposed twice is the same pending action (idempotency key)', async () => {
    const { store, engine } = setup()
    const a = await engine.propose(proposal())
    const b = await engine.propose(proposal())
    expect(a.ok && b.ok && a.value.id === b.value.id).toBe(true)
    expect(store.rows.size).toBe(1)
  })
  it('a double confirmation approves once and executes once', async () => {
    const { store, engine } = setup()
    data.set('r1', { status: 'New' })
    const p = await engine.propose(proposal())
    if (!p.ok) throw new Error(p.message)
    const [x, y] = await Promise.all([engine.approve(p.value.id, { planHash: p.value.canonicalPlanHash }), engine.approve(p.value.id, { planHash: p.value.canonicalPlanHash })])
    expect([x.ok, y.ok].filter(Boolean)).toHaveLength(1)
    let applies = 0
    const ex = executor({ apply: async (a) => { applies += 1; return executor().apply(a) } })
    const [e1, e2] = await Promise.all([engine.execute(p.value.id, ex), engine.execute(p.value.id, ex)])
    expect(applies).toBe(1)
    expect(e1.ok || e2.ok).toBe(true)
    expect(store.approvals.filter((r) => r.decision === 'approved')).toHaveLength(1)
    // a third approval after execution is refused
    expect(await engine.approve(p.value.id, { planHash: p.value.canonicalPlanHash })).toMatchObject({ ok: false, code: 'already_decided' })
  })
  it('an expired action cannot be approved and is marked expired', async () => {
    const { engine, advance, store } = setup()
    const p = await engine.propose(proposal({ ttlMs: 60_000 }))
    if (!p.ok) throw new Error(p.message)
    advance(61_000)
    expect(await engine.approve(p.value.id, { planHash: p.value.canonicalPlanHash })).toMatchObject({ ok: false, code: 'expired' })
    expect(store.rows.get(p.value.id)!.status).toBe('expired')
    expect(await engine.listOpen('c1')).toHaveLength(0)
  })
  it('the approval binds to the plan hash: a changed plan invalidates it', async () => {
    const { engine } = setup()
    const p = await engine.propose(proposal())
    if (!p.ok) throw new Error(p.message)
    const other = canonicalPlanHash({ ...OWNER, conversationId: 'c1', operationId: 'record.update', targetIds: ['r1'], params: { module: 'Leads', recordId: 'r1', values: { status: 'Lost' } } })
    expect(other).not.toBe(p.value.canonicalPlanHash)
    expect(await engine.approve(p.value.id, { planHash: other })).toMatchObject({ ok: false, code: 'hash_mismatch' })
    expect(await engine.approve(p.value.id, { planHash: p.value.canonicalPlanHash, token: 'forged' })).toMatchObject({ ok: false, code: 'token_mismatch' })
  })
  it('an amendment supersedes the old action, which can no longer be approved', async () => {
    const { engine } = setup()
    const p = await engine.propose(proposal())
    if (!p.ok) throw new Error(p.message)
    const m = await engine.amend(p.value.id, proposal({ params: { module: 'Leads', recordId: 'r1', values: { status: 'Lost' } }, summary: 'Set Ali to Lost' }))
    if (!m.ok) throw new Error(m.message)
    expect(m.value.old.status).toBe('superseded')
    expect(m.value.next.supersedes).toBe(p.value.id)
    expect(m.value.next.canonicalPlanHash).not.toBe(p.value.canonicalPlanHash)
    expect(await engine.approve(p.value.id, { planHash: p.value.canonicalPlanHash })).toMatchObject({ ok: false, code: 'already_decided' })
  })
  it('rejection is final', async () => {
    const { engine } = setup()
    const p = await engine.propose(proposal())
    if (!p.ok) throw new Error(p.message)
    expect((await engine.reject(p.value.id, 'chat')).ok).toBe(true)
    expect(await engine.approve(p.value.id, { planHash: p.value.canonicalPlanHash })).toMatchObject({ ok: false, code: 'already_decided' })
  })
  it('changed preconditions stop execution before any write', async () => {
    const { engine } = setup()
    const p = await engine.propose(proposal({ preconditions: { r1: 'v1' } }))
    if (!p.ok) throw new Error(p.message)
    await engine.approve(p.value.id, { planHash: p.value.canonicalPlanHash })
    let applied = false
    const r = await engine.execute(p.value.id, executor({ checkPreconditions: async () => ({ ok: false, changed: ['r1'] }), apply: async () => { applied = true; return [] } }))
    expect(r).toMatchObject({ ok: false, code: 'data_changed' })
    expect(applied).toBe(false)
  })
  it('partial success is reported honestly', async () => {
    const { engine } = setup()
    data.set('r1', { status: 'New' })
    data.set('r2', { status: 'New' })
    const p = await engine.propose(proposal({ operationId: 'record.bulk_update', targetIds: ['r1', 'r2'], params: { module: 'Leads', recordIds: ['r1', 'r2'], values: { status: 'Won' } } }))
    if (!p.ok) throw new Error(p.message)
    await engine.approve(p.value.id, { planHash: p.value.canonicalPlanHash })
    const r = await engine.execute(p.value.id, executor({ apply: async () => [{ targetId: 'r1', ok: true }, { targetId: 'r2', ok: false, error: 'locked' }] , readBack: async () => [{ targetId: 'r1', verified: true }] }))
    if (!r.ok) throw new Error(r.message)
    expect(r.value.status).toBe('partially_applied')
    expect(r.value.message).toMatch(/1 of 2/)
  })
  it('a different tenant cannot see or approve the action', async () => {
    const { store, engine } = setup()
    const p = await engine.propose(proposal())
    if (!p.ok) throw new Error(p.message)
    const intruder = new ActionEngine(store, { tenantId: 't2', userId: 'u2' }, () => T0)
    expect(await intruder.approve(p.value.id, { planHash: p.value.canonicalPlanHash })).toMatchObject({ ok: false, code: 'not_found' })
  })
})
