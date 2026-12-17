import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { DataFlowInput } from '#/engine/dataflow'
import type { CrmRecordRow } from '#/lib/crm/types'
import { drainOutbox } from '#/server/crm/outbox'
import { CrmRepository } from '#/server/crm/repository'
import { dataflowOutboxHook } from '#/server/dataflow/outbox'
import { DataFlowService } from '#/server/dataflow/service'
import { createTestDb, pgError, rpcClient, type TestDb } from './harness'

/**
 * Migration 0750 and the data flow engine on a real Postgres (PGlite) through the real data access layer: modules and records
 * written by CrmRepository as signed-in members, events from the real outbox (crm_outbox_claim), flows run by the engine as the
 * member who activated them, claims / watermarks / run logs in the 0750 tables.
 */
const opt = (...xs: [string, string][]) => xs.map(([id, label]) => ({ id, label }))
const SUBSCRIBERS = { id: 'subscribers', name: 'Subscribers', kind: 'entity', order: 0, fields: [
  { id: 'name', label: 'Name', type: 'shortText', required: true },
  { id: 'sub_status', label: 'Subscription Status', type: 'dropdown', options: opt(['paid', 'Paid'], ['unpaid', 'Unpaid'], ['renewal_paused', 'Renewal Paused']) },
] }
const SUBSCRIPTIONS = { id: 'subscriptions', name: 'Subscriptions', kind: 'transaction', order: 1, fields: [
  { id: 'subscriber', label: 'Subscriber', type: 'relationship', relation: { moduleId: 'subscribers', cardinality: 'many-to-one' } },
  { id: 'pay_status', label: 'Payment Status', type: 'dropdown', options: opt(['succeeded', 'Succeeded'], ['failed', 'Failed'], ['paused', 'Paused']) },
  { id: 'amount', label: 'Amount', type: 'currency' },
] }
const FLOW: DataFlowInput = {
  id: 'pay_to_sub', name: 'Payment status to subscriber',
  source: { objectId: 'subscriptions', fieldId: 'pay_status' }, target: { objectId: 'subscribers', fieldId: 'sub_status' },
  path: [{ fieldId: 'subscriber', objectId: 'subscribers', direction: 'forward' }],
  value: { kind: 'map', map: [{ from: 'succeeded', to: 'paid' }, { from: 'failed', to: 'unpaid' }, { from: 'paused', to: 'renewal_paused' }] },
}

describe('data flows on Postgres (0750 + engine + outbox)', () => {
  let db: TestDb
  let alice: string, bob: string
  let ws: string
  let repo: CrmRepository
  let svc: DataFlowService
  const admin = () => rpcClient(db, 'service_role')
  const hook = () => dataflowOutboxHook({ admin: admin(), repoFor: async (u) => new CrmRepository(rpcClient(db, { user: u })) })
  const drain = () => drainOutbox(admin(), { worker: 'test', webhooksFor: async () => [], beforeDeliver: hook() })
  const status = async (id: string) => ((await repo.getRecord(ws, id)) as CrmRecordRow).data.sub_status

  beforeAll(async () => {
    db = await createTestDb()
    alice = await db.addUser('alice@example.com')
    bob = await db.addUser('bob@example.com')
    repo = new CrmRepository(rpcClient(db, { user: alice }))
    ws = await repo.ensurePersonalWorkspace('ws_flows', 'Flows')
    await repo.upsertModule(ws, SUBSCRIBERS, null)
    await repo.upsertModule(ws, SUBSCRIPTIONS, null)
    await repo.upsertMember(ws, bob, 'viewer')
    await repo.writeRecord(ws, { op: 'create', id: 'sub1', moduleId: 'subscribers', data: { name: 'Ann', sub_status: 'unpaid' } })
    await repo.writeRecord(ws, { op: 'create', id: 's1', moduleId: 'subscriptions', data: { subscriber: 'sub1', pay_status: 'failed', amount: 10 } })
    svc = new DataFlowService(repo, ws)
    await drain() // the creates: no flows yet
  }, 120_000)
  afterAll(async () => db?.close())

  it('saves a validated flow DISABLED at version 1; a viewer cannot save one', async () => {
    const { flow } = await svc.save(FLOW, null)
    expect(flow).toMatchObject({ id: 'pay_to_sub', version: 1, enabled: false, workspaceId: ws })
    const err = await new DataFlowService(new CrmRepository(rpcClient(db, { user: bob })), ws).save({ ...FLOW, id: 'x' }, null).catch((e) => e)
    expect(err.status).toBe(403)
    const bad = await svc.save({ ...FLOW, id: 'bad', value: { kind: 'copy' }, source: { objectId: 'subscriptions', fieldId: 'amount' } }, null).catch((e) => e)
    expect(bad.status).toBe(422)
    expect(bad.extra.details.errors.join()).toMatch(/Type incompatibility/)
    expect(await svc.list()).toHaveLength(1)
  })

  it('a disabled flow does nothing on record updates', async () => {
    const s1 = await repo.getRecord(ws, 's1')
    await repo.writeRecord(ws, { op: 'update', id: 's1', data: { pay_status: 'succeeded' }, expectedVersion: s1.version })
    await drain()
    expect(await status('sub1')).toBe('unpaid')
  })

  it('after explicit activation, a record update flows through the outbox into the target record (Paid / Renewal Paused / Unpaid)', async () => {
    const f = await svc.setEnabled('pay_to_sub', true, 1)
    expect(f).toMatchObject({ enabled: true, activatedBy: alice })
    const write = async (v: string) => {
      const s1 = await repo.getRecord(ws, 's1')
      await repo.writeRecord(ws, { op: 'update', id: 's1', data: { pay_status: v }, expectedVersion: s1.version })
      const r = await drain()
      expect(r.failed).toBe(0)
    }
    await write('paused')
    expect(await status('sub1')).toBe('renewal_paused')
    await write('succeeded')
    expect(await status('sub1')).toBe('paid')
    await write('failed')
    expect(await status('sub1')).toBe('unpaid')
    const runs = await svc.runs('pay_to_sub')
    expect(runs.filter((r) => r.status === 'applied')).toHaveLength(3)
    expect(runs[0].changes[0]).toMatchObject({ recordId: 'sub1', fieldId: 'sub_status', after: 'unpaid' })
  })

  it("the flow's own write carries its cascade chain through the outbox (correlation id)", async () => {
    const hist = await repo.history(ws, 'sub1', 5)
    expect(hist.length).toBeGreaterThan(1)
    const ev = await db.q<{ correlation_id: string }>(`select correlation_id from public.genius_domain_events where record_id = 'sub1' and type = 'record.updated' order by occurred_at desc limit 1`)
    expect(ev[0].correlation_id).toMatch(/^df1\.1\./)
  })

  it('duplicate and out-of-order deliveries are refused by the database claim', async () => {
    const s1 = await repo.getRecord(ws, 's1')
    const event = { eventId: 'evt_dup', workspaceId: ws, type: 'record.updated', moduleId: 'subscriptions', entityId: 's1', version: s1.version, actorId: alice, changedFields: ['pay_status'], after: null, occurredAt: new Date().toISOString(), attempts: 1 }
    const again = await hook()(event)
    expect(again.runs?.[0]).toMatchObject({ status: 'skipped', reason: 'duplicate' })
    // version 2 was written while the flow was disabled, so it was never claimed; newer versions were
    const late = await hook()({ ...event, eventId: 'evt_late', version: 2 })
    expect(late.runs?.[0]).toMatchObject({ status: 'skipped', reason: 'out_of_order' })
  })

  it('editing deactivates; versions are kept; restore makes a new disabled version', async () => {
    const edited = await svc.save({ ...FLOW, name: 'Renamed' }, 1)
    expect(edited.flow).toMatchObject({ version: 2, enabled: false, name: 'Renamed' })
    const restored = await svc.restore('pay_to_sub', 1, 2)
    expect(restored).toMatchObject({ version: 3, enabled: false, name: 'Payment status to subscriber' })
    expect((await svc.versions('pay_to_sub')).map((v) => [v.version, v.op])).toEqual([[3, 'restore'], [2, 'update'], [1, 'create']])
    await svc.setEnabled('pay_to_sub', true, 3)
  })

  it('field deletion: impact preview, deactivates dependent flows, undo brings the field and its values back', async () => {
    const preview = await svc.deleteField({ objectId: 'subscriptions', fieldId: 'pay_status' }, false)
    expect(preview.applied).toBe(false)
    expect(preview.impact.flows).toEqual([expect.objectContaining({ id: 'pay_to_sub', enabled: true, via: ['source'] })])
    expect((await repo.getModule(ws, 'subscriptions')).fields.some((f) => f.id === 'pay_status')).toBe(true)

    const done = await svc.deleteField({ objectId: 'subscriptions', fieldId: 'pay_status' }, true)
    expect(done).toMatchObject({ applied: true, disabledFlows: ['pay_to_sub'] })
    expect((await repo.getModule(ws, 'subscriptions')).fields.some((f) => f.id === 'pay_status')).toBe(false)
    const flow = await svc.get('pay_to_sub')
    expect(flow.enabled).toBe(false)
    const refused = await svc.setEnabled('pay_to_sub', true, flow.version).catch((e) => e)
    expect(refused.code).toBe('flow_invalid')

    const undone = await svc.undo(done.changeId!)
    expect(undone.flowsToReactivate).toEqual(['pay_to_sub'])
    expect((await repo.getModule(ws, 'subscriptions')).fields.some((f) => f.id === 'pay_status')).toBe(true)
    expect(((await repo.getRecord(ws, 's1')) as CrmRecordRow).data.pay_status).toBe('failed')
    expect((await svc.undo(done.changeId!).catch((e) => e)).code).toBe('already_undone')
    expect((await svc.setEnabled('pay_to_sub', true, flow.version)).enabled).toBe(true)
  })

  it('dry run computes the change without writing anything', async () => {
    const s1 = await repo.getRecord(ws, 's1')
    await repo.writeRecord(ws, { op: 'update', id: 's1', data: { pay_status: 'paused' }, expectedVersion: s1.version })
    const before = await repo.getRecord(ws, 'sub1')
    const r = await svc.dryRun({ flowId: 'pay_to_sub', recordId: 's1' })
    expect(r.runs[0]).toMatchObject({ status: 'dry_run', dryRun: true })
    expect(r.runs[0].changes[0]).toMatchObject({ before: 'unpaid', after: 'renewal_paused' })
    expect((await repo.getRecord(ws, 'sub1')).version).toBe(before.version)
    const logged = await db.q<{ n: number }>(`select count(*)::int as n from public.crm_dataflow_runs where dry_run`)
    expect(logged[0].n).toBe(0)
  })

  it('keeps flow tables behind RLS and engine functions service-only', async () => {
    const direct = await pgError(db.as({ user: alice }, (q) => q('select * from public.crm_dataflows')))
    expect(direct.code).toBe('42501')
    const claim = await pgError(db.as({ user: alice }, (q) => q(`select public.crm_dataflow_claim('${ws}', 'k', 'f', 1, 'r', 1, 'e')`)))
    expect(claim.code).toBe('42501')
    const viewerList = await new DataFlowService(new CrmRepository(rpcClient(db, { user: bob })), ws).list()
    expect(viewerList.map((f) => f.id)).toContain('pay_to_sub')
    const viewerRuns = await new DataFlowService(new CrmRepository(rpcClient(db, { user: bob })), ws).runs().catch((e) => e)
    expect(viewerRuns.status).toBe(403) // run logs need audit.read
  })
})
