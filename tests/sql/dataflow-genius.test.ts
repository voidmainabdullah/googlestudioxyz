import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { CrmRecordRow } from '#/lib/crm/types'
import { CrmRepository } from '#/server/crm/repository'
import { DataFlowService } from '#/server/dataflow/service'
import { capabilityAgents, readOnlyRepo } from '#/server/genius/capabilityAgents'
import { previewSchemaOps, runSchemaAction, SchemaOpsBody, verifySchemaAction, compileSchemaOps } from '#/server/genius/schemaOps'
import { createTestDb, rpcClient, type TestDb } from './harness'

/**
 * Genius capabilities on a real Postgres: the data flow / structural schema ops the orchestrator executes after approval, and
 * the read-only agents (reports, verify, test mode), which must never change anything.
 */
const opt = (...xs: [string, string][]) => xs.map(([id, label]) => ({ id, label }))
const SUBSCRIBERS = { id: 'subscribers', name: 'Subscribers', kind: 'entity', order: 0, fields: [
  { id: 'name', label: 'Name', type: 'shortText', required: true },
  { id: 'sub_status', label: 'Subscription Status', type: 'dropdown', options: opt(['paid', 'Paid'], ['unpaid', 'Unpaid'], ['renewal_paused', 'Renewal Paused']) },
] }
const SUBSCRIPTIONS = { id: 'subscriptions', name: 'Subscriptions', kind: 'transaction', order: 1, fields: [
  { id: 'subscriber', label: 'Subscriber', type: 'relationship', relation: { moduleId: 'subscribers', cardinality: 'many-to-one' } },
  { id: 'pay_status', label: 'Payment Status', type: 'dropdown', options: opt(['succeeded', 'Succeeded'], ['failed', 'Failed'], ['paused', 'Paused']) },
  { id: 'notes', label: 'Notes', type: 'longText' },
] }
const OPS = SchemaOpsBody.parse([
  { id: 'create_flow', op: 'dataflow.create', flow: {
    id: 'pay_to_sub', name: 'Payment status to subscriber',
    source: { objectId: 'subscriptions', fieldId: 'pay_status' }, target: { objectId: 'subscribers', fieldId: 'sub_status' },
    path: [{ fieldId: 'subscriber', objectId: 'subscribers', direction: 'forward' }],
    value: { kind: 'map', map: [{ from: 'succeeded', to: 'paid' }, { from: 'failed', to: 'unpaid' }, { from: 'paused', to: 'renewal_paused' }] },
  } },
])

describe('Genius data flow capabilities on Postgres', () => {
  let db: TestDb
  let alice: string, bob: string
  let ws: string
  let repo: CrmRepository
  const calls: string[] = []

  beforeAll(async () => {
    db = await createTestDb()
    alice = await db.addUser('alice@example.com')
    bob = await db.addUser('bob@example.com')
    const base = rpcClient(db, { user: alice })
    repo = new CrmRepository({ rpc: (fn, args) => { calls.push(fn); return base.rpc(fn, args) } })
    ws = await repo.ensurePersonalWorkspace('ws_gen', 'Gen')
    await repo.upsertModule(ws, SUBSCRIBERS, null)
    await repo.upsertModule(ws, SUBSCRIPTIONS, null)
    await repo.upsertMember(ws, bob, 'viewer')
    await repo.writeRecord(ws, { op: 'create', id: 'sub1', moduleId: 'subscribers', data: { name: 'Ann', sub_status: 'unpaid' } })
    await repo.writeRecord(ws, { op: 'create', id: 's1', moduleId: 'subscriptions', data: { subscriber: 'sub1', pay_status: 'succeeded', notes: 'n' } })
  }, 120_000)
  afterAll(async () => db?.close())

  it('dataflow.create runs through the engine validation, stores the flow disabled and verifies it', async () => {
    const [a] = compileSchemaOps(OPS, ws)
    const notes = await previewSchemaOps(repo, ws, OPS)
    expect(notes.join()).toMatch(/pay_to_sub: valid.*created disabled/)
    const out = (await runSchemaAction(repo, ws, a)) as { enabled: boolean; version: number }
    expect(out).toMatchObject({ enabled: false, version: 1 })
    expect(await verifySchemaAction(repo, ws, a)).toBe(true)
    // running the same approved op again does not overwrite (or bump) the flow
    expect(await runSchemaAction(repo, ws, a)).toMatchObject({ version: 1 })
  })

  it('an invalid data flow op is refused with the validation errors; nothing is stored', async () => {
    const bad = SchemaOpsBody.parse([{ id: 'b', op: 'dataflow.create', flow: { id: 'bad', name: 'Bad', source: { objectId: 'subscriptions', fieldId: 'notes' }, target: { objectId: 'subscribers', fieldId: 'sub_status' }, path: [{ fieldId: 'subscriber', objectId: 'subscribers', direction: 'forward' }], value: { kind: 'copy' } } }])
    const err = (await runSchemaAction(repo, ws, compileSchemaOps(bad, ws)[0]).catch((e: unknown) => e)) as { status: number }
    expect(err.status).toBe(422)
    expect((await new DataFlowService(repo, ws).list()).map((f) => f.id)).toEqual(['pay_to_sub'])
  })

  it('dataflow.activate is a separate op; a viewer cannot activate', async () => {
    const ops = SchemaOpsBody.parse([{ id: 'act', op: 'dataflow.activate', flowId: 'pay_to_sub' }])
    const [a] = compileSchemaOps(ops, ws)
    expect((await previewSchemaOps(repo, ws, ops)).join()).toMatch(/ACTIVATED/)
    const viewer = new CrmRepository(rpcClient(db, { user: bob }))
    expect(((await runSchemaAction(viewer, ws, a).catch((e: { status: number }) => e)) as { status: number }).status).toBe(403)
    const out = await runSchemaAction(repo, ws, a)
    expect(out).toMatchObject({ enabled: true, activatedBy: alice })
    expect(await verifySchemaAction(repo, ws, a)).toBe(true)
  })

  it('read-only agents: verify and test mode report on flows and change nothing', async () => {
    const before = { sub: (await repo.getRecord(ws, 'sub1')) as CrmRecordRow, flows: await new DataFlowService(repo, ws).list() }
    calls.length = 0
    const agents = capabilityAgents({ repo, workspaceId: ws, answer: async () => 'unused' })
    const v = String(await agents.read('verify', 'verify my data flows'))
    expect(v).toMatch(/Payment status to subscriber \(pay_to_sub, v1, active\): valid/)
    const t = String(await agents.read('test', 'dry run the Payment status to subscriber flow'))
    expect(t).toMatch(/Test mode \(dry run\): nothing was written/)
    expect(t).toMatch(/sub1\.sub_status: "unpaid" -> "paid"/)
    // only reads reached the database, and the target record and flows are exactly as before
    expect(calls.filter((c) => !/_(list|get|snapshot|query|records_query|get_record|get_module|get_object|runs_list|versions_list)$/.test(c) && c !== 'crm_snapshot')).toEqual([])
    expect(((await repo.getRecord(ws, 'sub1')) as CrmRecordRow).version).toBe(before.sub.version)
    expect(await new DataFlowService(repo, ws).list()).toEqual(before.flows)
    expect(await new DataFlowService(repo, ws).runs()).toEqual([])
  })

  it('reporting agents get a repository that refuses every write before it reaches the database', async () => {
    const ro = readOnlyRepo(repo)
    calls.length = 0
    expect((await ro.queryRecords(ws, 'subscribers')).total).toBe(1)
    const e1 = await ro.writeRecord(ws, { op: 'update', id: 'sub1', data: { name: 'X' } }).catch((e) => e)
    const e2 = await ro.upsertModule(ws, { ...SUBSCRIBERS, fields: [] }, null).catch((e) => e)
    const e3 = await new DataFlowService(ro, ws).setEnabled('pay_to_sub', false, 1).catch((e) => e)
    for (const e of [e1, e2, e3]) expect(e).toMatchObject({ status: 403, code: 'read_only' })
    expect(calls).not.toContain('crm_record_write')
    expect(calls).not.toContain('crm_module_upsert')
    expect(calls).not.toContain('crm_dataflow_set_enabled')
    // the report agent passes its prompt to the data assistant marked read-only
    let prompt = ''
    const agents = capabilityAgents({ repo, workspaceId: ws, answer: async (p) => { prompt = p; return { text: 'report', steps: [] } } })
    expect(await agents.read('full_report', 'full report on subscribers')).toEqual({ text: 'report', steps: [] })
    expect(prompt).toMatch(/full report[\s\S]*read-only[\s\S]*full report on subscribers/i)
  })

  it('field.delete: impact preview on approval, deletion with snapshot, dependent flow deactivated, undo restores', async () => {
    const ops = SchemaOpsBody.parse([{ id: 'del', op: 'field.delete', moduleId: 'subscriptions', fieldId: 'pay_status' }])
    const notes = await previewSchemaOps(repo, ws, ops)
    expect(notes.join()).toMatch(/data flows: Payment status to subscriber \(active, will be deactivated\)/)
    const [a] = compileSchemaOps(ops, ws)
    expect(a.risk).toBe('high')
    const out = (await runSchemaAction(repo, ws, a)) as { applied: boolean; changeId: string; disabledFlows: string[] }
    expect(out).toMatchObject({ applied: true, disabledFlows: ['pay_to_sub'] })
    expect(await verifySchemaAction(repo, ws, a)).toBe(true)
    expect((await new DataFlowService(repo, ws).get('pay_to_sub')).enabled).toBe(false)
    // idempotent re-run after the field is gone
    expect(await runSchemaAction(repo, ws, a)).toMatchObject({ applied: false, alreadyGone: true })
    const svc = new DataFlowService(repo, ws)
    const undo = await svc.undo(out.changeId)
    expect(undo.flowsToReactivate).toEqual(['pay_to_sub'])
    const m = await repo.getModule(ws, 'subscriptions')
    expect(m.fields.map((f) => f.id)).toContain('pay_status')
    expect(((await repo.getRecord(ws, 's1')) as CrmRecordRow).data.pay_status).toBe('succeeded')
  })
})
