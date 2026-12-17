import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { DataFlowInput } from '#/engine/dataflow'
import type { CrmRecordRow } from '#/lib/crm/types'
import { drainOutbox } from '#/server/crm/outbox'
import { CrmRepository } from '#/server/crm/repository'
import { dataflowOutboxHook } from '#/server/dataflow/outbox'
import { DataFlowService } from '#/server/dataflow/service'
import { createTestDb, rpcClient, type TestDb } from './harness'

/** Re-linking on a real Postgres (PGlite): a record moved from one target to another recomputes BOTH targets, through the real outbox. */
const ORDERS = { id: 'orders', name: 'Orders', kind: 'entity', order: 0, fields: [
  { id: 'name', label: 'Name', type: 'shortText', required: true },
  { id: 'total', label: 'Total', type: 'number' },
  { id: 'last_status', label: 'Last status', type: 'shortText' },
] }
const ITEMS = { id: 'items', name: 'Items', kind: 'transaction', order: 1, fields: [
  { id: 'order', label: 'Order', type: 'relationship', relation: { moduleId: 'orders', cardinality: 'many-to-one' } },
  { id: 'amount', label: 'Amount', type: 'number' },
  { id: 'status', label: 'Status', type: 'shortText' },
] }
const TOTAL: DataFlowInput = {
  id: 'items_total', name: 'Order total',
  source: { objectId: 'items', fieldId: 'amount' }, target: { objectId: 'orders', fieldId: 'total' },
  path: [{ fieldId: 'order', objectId: 'orders', direction: 'forward' }],
  value: { kind: 'expression', expr: 'ROLLUP("items", "order", "amount", "sum")' },
  nullHandling: { mode: 'default', default: 0 },
}
const STATUS: DataFlowInput = {
  id: 'item_status', name: 'Item status to order',
  source: { objectId: 'items', fieldId: 'status' }, target: { objectId: 'orders', fieldId: 'last_status' },
  path: [{ fieldId: 'order', objectId: 'orders', direction: 'forward' }],
}

describe('re-linking a record to a different target (data flows on Postgres)', () => {
  let db: TestDb
  let ws: string
  let repo: CrmRepository
  let svc: DataFlowService
  const admin = () => rpcClient(db, 'service_role')
  const hook = () => dataflowOutboxHook({ admin: admin(), repoFor: async (u) => new CrmRepository(rpcClient(db, { user: u })) })
  const drain = async () => { for (let i = 0; i < 4; i++) await drainOutbox(admin(), { worker: 'test', webhooksFor: async () => [], beforeDeliver: hook() }) }
  const data = async (id: string) => ((await repo.getRecord(ws, id)) as CrmRecordRow).data
  const update = async (id: string, patch: Record<string, unknown>) => {
    const r = await repo.getRecord(ws, id)
    await repo.writeRecord(ws, { op: 'update', id, data: patch, expectedVersion: r.version })
    await drain()
  }
  const runsFor = (flow: string) => db.q<{ status: string; reason: string | null }>(`select status, reason from public.crm_dataflow_runs where flow_id = '${flow}' and not dry_run order by finished_at`)

  beforeAll(async () => {
    db = await createTestDb()
    const alice = await db.addUser('alice@example.com')
    repo = new CrmRepository(rpcClient(db, { user: alice }))
    ws = await repo.ensurePersonalWorkspace('ws_relink', 'Relink')
    await repo.upsertModule(ws, ORDERS, null)
    await repo.upsertModule(ws, ITEMS, null)
    await repo.writeRecord(ws, { op: 'create', id: 'oA', moduleId: 'orders', data: { name: 'A' } })
    await repo.writeRecord(ws, { op: 'create', id: 'oB', moduleId: 'orders', data: { name: 'B' } })
    svc = new DataFlowService(repo, ws)
    await svc.save(TOTAL, null)
    await svc.save(STATUS, null)
    await svc.setEnabled('items_total', true, 1)
    await svc.setEnabled('item_status', true, 1)
    await drain()
    await repo.writeRecord(ws, { op: 'create', id: 'i1', moduleId: 'items', data: { order: 'oA', amount: 10, status: 'new' } })
    await repo.writeRecord(ws, { op: 'create', id: 'i2', moduleId: 'items', data: { order: 'oA', amount: 5, status: 'new' } })
    await drain()
  }, 120_000)
  afterAll(async () => db?.close())

  it('starts with both items counted on order A', async () => {
    expect((await data('oA')).total).toBe(15)
    expect((await data('oA')).last_status).toBe('new')
  })

  it('moving an item to order B recomputes the OLD order (stale total removed) and the NEW one', async () => {
    await update('i1', { order: 'oB' })
    expect((await data('oA')).total).toBe(5)
    expect((await data('oB')).total).toBe(10)
  })

  it('a copied value is cleared on the old target only when no other item still feeds it', async () => {
    // oA still has i2 feeding last_status, so moving nothing there; i1 was alone on oB's side now
    expect((await data('oA')).last_status).toBe('new')
    expect((await data('oB')).last_status).toBe('new')
    await update('i2', { order: 'oB' })
    expect((await data('oA')).total).toBe(0)
    expect((await data('oA')).last_status ?? null).toBeNull() // nothing feeds order A any more
    expect((await data('oB')).total).toBe(15)
    expect((await data('oB')).last_status).toBe('new')
  })

  it('unlinking (clearing the link) recomputes the order it left', async () => {
    await update('i1', { order: null })
    expect((await data('oB')).total).toBe(5)
  })

  it('does not write a value that someone else changed on the old target', async () => {
    await update('i1', { order: 'oA', status: 'x' })
    expect((await data('oA')).last_status).toBe('x')
    await update('oA', { last_status: 'edited by hand' })
    await update('i1', { order: 'oB' })
    expect((await data('oA')).last_status).toBe('edited by hand')
    expect((await data('oA')).total).toBe(0)
  })

  it('a re-link produces no duplicate runs or events: replaying the same event is refused by the claim', async () => {
    const ev = await db.q<{ event_id: string; record_version: number }>(`select event_id, record_version from public.genius_domain_events where record_id = 'i1' and type = 'record.updated' order by occurred_at desc limit 1`)
    const again = await hook()({ eventId: ev[0].event_id, workspaceId: ws, type: 'record.updated', moduleId: 'items', entityId: 'i1', version: Number(ev[0].record_version), actorId: null, changedFields: ['order'], before: { order: 'oA' }, after: null, occurredAt: new Date().toISOString(), attempts: 1 })
    expect(again.runs?.every((r) => r.status === 'skipped' && ['duplicate', 'out_of_order'].includes(r.reason ?? ''))).toBe(true)
    const dupes = await db.q<{ n: number }>(`select count(*)::int as n from (select idempotency_key from public.crm_dataflow_runs where not dry_run and status = 'applied' group by idempotency_key, flow_id having count(*) > 1) x`)
    expect(dupes[0].n).toBe(0)
    expect((await runsFor('items_total')).some((r) => r.status === 'applied')).toBe(true)
  })

  it('the outbox claim carries only the previous values of the fields that changed', async () => {
    const r = await repo.getRecord(ws, 'i2')
    await repo.writeRecord(ws, { op: 'update', id: 'i2', data: { order: 'oA', amount: 7 }, expectedVersion: r.version })
    const claimed = await db.as('service_role', (q) => q<{ c: { entityId: string; type: string; before: Record<string, unknown> | null }[] }>(`select public.crm_outbox_claim('probe', 50, 60) as c`))
    const ev = claimed[0].c.filter((e) => e.entityId === 'i2' && e.type === 'record.updated').pop()
    expect(Object.keys(ev?.before ?? {}).sort()).toEqual(['amount', 'order'])
    expect(ev?.before?.order).toBe('oB')
  })
})
