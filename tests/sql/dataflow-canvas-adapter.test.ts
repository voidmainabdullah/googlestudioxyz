import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Module } from '#/types'
import type { CrmRecordRow } from '#/lib/crm/types'
import { createLocalAdapter, createRemoteAdapter, DEFAULT_CONFIG, type RemoteAdapter } from '#/builders/DataFlow/model/adapter'
import { CANVAS_TAG } from '#/builders/DataFlow/model/engineMapping'
import type { MappingConfig } from '#/builders/DataFlow/model/types'
import { drainOutbox } from '#/server/crm/outbox'
import { CrmRepository } from '#/server/crm/repository'
import { DataFlowBody, handleDataFlow } from '#/server/dataflow/http'
import { dataflowOutboxHook } from '#/server/dataflow/outbox'
import { ApiError } from '#/server/http'
import { createTestDb, rpcClient, type TestDb } from './harness'

/**
 * The Data Flow canvas adapter against the real POST /api/dataflow handler, migration 0750 and the engine on Postgres (PGlite):
 * what the canvas saves is the definition the outbox runs, drafts stay disabled until an explicit activation, and versions,
 * restore, dry run and run logs come from the database.
 */
const opt = (...xs: [string, string][]) => xs.map(([id, label]) => ({ id, label }))
const SUBSCRIBERS = { id: 'subscribers', name: 'Subscribers', kind: 'entity', order: 0, fields: [
  { id: 'name', label: 'Name', type: 'shortText', required: true },
  { id: 'sub_status', label: 'Subscription Status', type: 'dropdown', options: opt(['paid', 'Paid'], ['unpaid', 'Unpaid'], ['renewal_paused', 'Renewal Paused']) },
] }
const SUBSCRIPTIONS = { id: 'subscriptions', name: 'Subscriptions', kind: 'transaction', order: 1, fields: [
  { id: 'subscriber', label: 'Subscriber', type: 'relationship', relation: { moduleId: 'subscribers', cardinality: 'many-to-one' } },
  { id: 'pay_status', label: 'Payment Status', type: 'dropdown', options: opt(['succeeded', 'Succeeded'], ['failed', 'Failed'], ['paused', 'Paused']) },
  { id: 'note', label: 'Note', type: 'shortText' },
] }
const NOTES = { id: 'notes', name: 'Notes', kind: 'entity', order: 2, fields: [{ id: 'body', label: 'Body', type: 'shortText' }] }
const MODULES = [SUBSCRIBERS, SUBSCRIPTIONS, NOTES] as unknown as Module[]

const VALUE_MAP: MappingConfig = {
  ...DEFAULT_CONFIG,
  enabled: false,
  valueMap: [{ id: 'v1', from: 'Succeeded', to: 'Paid' }, { id: 'v2', from: 'Failed', to: 'Unpaid' }, { id: 'v3', from: 'Paused', to: 'Renewal Paused' }],
}

describe('Data Flow canvas adapter on the real /api/dataflow handler (Postgres)', () => {
  let db: TestDb
  let ws: string
  let repo: CrmRepository
  let alice: string
  const errors: string[] = []
  const admin = () => rpcClient(db, 'service_role')
  const drain = () => drainOutbox(admin(), { worker: 'test', webhooksFor: async () => [], beforeDeliver: dataflowOutboxHook({ admin: admin(), repoFor: async (u) => new CrmRepository(rpcClient(db, { user: u })) }) })
  const status = async () => ((await repo.getRecord(ws, 'sub1')) as CrmRecordRow).data.sub_status
  const setPayment = async (v: string) => {
    const s1 = await repo.getRecord(ws, 's1')
    await repo.writeRecord(ws, { op: 'update', id: 's1', data: { pay_status: v }, expectedVersion: s1.version })
    expect((await drain()).failed).toBe(0)
  }
  /** the browser's view of the route: JSON in, JSON out, failures carry status / code / details like ApiFailure */
  const call = async <T,>(body: Record<string, unknown>): Promise<T> => {
    try {
      const res = await handleDataFlow(repo, DataFlowBody.parse(JSON.parse(JSON.stringify(body))))
      return JSON.parse(JSON.stringify(res)) as T
    } catch (e) {
      if (!(e instanceof ApiError)) throw e
      throw Object.assign(new Error(e.message), { status: e.status, code: e.code, data: { details: (e.extra as { details?: unknown }).details ?? {} } })
    }
  }
  const remote = () => {
    const a = createRemoteAdapter({ workspaceId: ws, call, modules: () => MODULES, fallback: () => createLocalAdapter(), onError: (t, m) => errors.push(`${t}: ${m}`) })
    return a
  }
  let a: RemoteAdapter
  let id = ''
  const stored = async () => (await call<{ flow: Record<string, any> }>({ op: 'get', workspaceId: ws, id })).flow

  beforeAll(async () => {
    db = await createTestDb()
    alice = await db.addUser('alice@example.com')
    repo = new CrmRepository(rpcClient(db, { user: alice }))
    ws = await repo.ensurePersonalWorkspace('ws_canvas', 'Canvas')
    for (const m of [SUBSCRIBERS, SUBSCRIPTIONS, NOTES]) await repo.upsertModule(ws, m, null)
    await repo.writeRecord(ws, { op: 'create', id: 'sub1', moduleId: 'subscribers', data: { name: 'Ann', sub_status: 'unpaid' } })
    await repo.writeRecord(ws, { op: 'create', id: 's1', moduleId: 'subscriptions', data: { subscriber: 'sub1', pay_status: 'failed' } })
    await drain()
  }, 120_000)
  afterAll(async () => db?.close())

  it('loads the workspace’s definitions from the database', async () => {
    a = remote()
    await a.load()
    expect(a.getStatus()).toEqual({ mode: 'remote' })
    expect(a.getMappings()).toEqual([])
  })

  it('keeps a connection the engine refuses as an unsaved error, and stores it on the first valid save with the relationship path', async () => {
    errors.length = 0
    const m = a.create({ workspaceId: ws, source: { moduleId: 'subscriptions', fieldId: 'pay_status' }, target: { moduleId: 'subscribers', fieldId: 'sub_status' } })!
    id = m.id
    await a.idle()
    expect(errors.join()).toMatch(/Could not store the connection: Type incompatibility.*use a value mapping/)
    expect(a.getMappings().find((x) => x.id === id)).toMatchObject({ version: 0, status: 'error' })
    expect((await call<{ flows: unknown[] }>({ op: 'list', workspaceId: ws })).flows).toHaveLength(0)

    errors.length = 0
    a.save(id, VALUE_MAP)
    await a.idle()
    expect(errors).toEqual([])
    const f = await stored()
    expect(f).toMatchObject({ version: 1, enabled: false, value: { kind: 'map' }, path: [{ fieldId: 'subscriber', objectId: 'subscribers', direction: 'forward' }] })
    expect(String(f.description)).toMatch(new RegExp(`^${CANVAS_TAG}`))
    expect(a.getMappings()[0]).toMatchObject({ id, version: 1, status: 'draft', enabled: false, valueMap: VALUE_MAP.valueMap })
    expect(a.getMappings()[0].history.map((h) => h.version)).toEqual([1])
  })

  it('a saved draft does not run on record updates', async () => {
    await setPayment('succeeded')
    expect(await status()).toBe('unpaid')
  })

  it('activates only on the explicit activation, after which record updates flow into the target', async () => {
    a.save(id, VALUE_MAP, { activate: true })
    await a.idle()
    expect(errors).toEqual([])
    expect(await stored()).toMatchObject({ version: 1, enabled: true, activatedBy: alice })
    expect(a.getMappings()[0]).toMatchObject({ status: 'active', enabled: true })
    await setPayment('paused')
    expect(await status()).toBe('renewal_paused')
    await setPayment('succeeded')
    expect(await status()).toBe('paid')
  })

  it('a fresh canvas sees the stored mapping, its versions and the engine run log', async () => {
    const b = remote()
    await b.load()
    const m = b.getMappings()[0]
    expect(m).toMatchObject({ id, version: 1, status: 'active', valueMap: VALUE_MAP.valueMap, source: { moduleId: 'subscriptions' }, target: { moduleId: 'subscribers' } })
    expect(m.history.map((h) => h.version)).toEqual([1])
    const runs = b.getRuns().filter((r) => r.kind === 'run')
    expect(runs.length).toBeGreaterThanOrEqual(2)
    expect(runs[0]).toMatchObject({ mappingId: id, status: 'success' })
    expect(runs[0].message).toMatch(/v1 wrote 1 value/)
  })

  it('editing an active mapping stores a new version and switches it off until it is activated again', async () => {
    a.save(id, { ...VALUE_MAP, valueMap: VALUE_MAP.valueMap.slice(0, 2), conflictPolicy: 'only_if_empty' })
    await a.idle()
    expect(await stored()).toMatchObject({ version: 2, enabled: false, conflictPolicy: 'keep_existing' })
    expect(a.getMappings()[0]).toMatchObject({ version: 2, status: 'draft', conflictPolicy: 'only_if_empty' })
    await setPayment('failed')
    expect(await status()).toBe('paid')
  })

  it('dry-runs unsaved settings in the engine without writing anything', async () => {
    const rows = await a.dryRun!(id, VALUE_MAP, ['s1', 'missing_record'])
    expect(rows[0]).toMatchObject({ recordId: 's1', outcome: 'write' })
    expect(rows[0].detail).toContain('"unpaid"')
    expect(rows[1]).toMatchObject({ recordId: 'missing_record', outcome: 'error' })
    expect(await status()).toBe('paid')
  })

  it('restores an older version as a new disabled version', async () => {
    a.restore(id, 1)
    await a.idle()
    expect(await stored()).toMatchObject({ version: 3, enabled: false })
    const m = a.getMappings()[0]
    expect(m).toMatchObject({ version: 3, status: 'draft', valueMap: VALUE_MAP.valueMap, conflictPolicy: 'overwrite' })
    expect(m.history[0]).toMatchObject({ version: 3, note: 'Restored version 1' })
  })

  it('switches on and off through the explicit activate / deactivate calls', async () => {
    a.setEnabled(id, true)
    await a.idle()
    expect(await stored()).toMatchObject({ version: 3, enabled: true })
    a.setEnabled(id, false)
    await a.idle()
    expect(await stored()).toMatchObject({ version: 3, enabled: false })
  })

  it('reports a stale version instead of overwriting someone else’s change', async () => {
    const { workspaceId: _w, version: _v, enabled: _e, activatedBy: _a, activatedAt: _t, createdAt: _c, updatedAt: _u, deletedAt: _d, ...def } = await stored()
    await call({ op: 'save', workspaceId: ws, flow: { ...def, name: 'Renamed elsewhere' }, expectedVersion: 3 })
    errors.length = 0
    a.save(id, { ...VALUE_MAP, nullHandling: 'clear' })
    await a.idle()
    expect(errors.join()).toMatch(/Someone else changed this mapping/)
    expect(a.getMappings()[0].version).toBe((await stored()).version)
  })

  it('refuses a connection between modules that no relationship links, without storing anything', async () => {
    errors.length = 0
    const m = a.create({ workspaceId: ws, source: { moduleId: 'subscriptions', fieldId: 'note' }, target: { moduleId: 'notes', fieldId: 'body' } })
    expect(m).toBeUndefined()
    expect(errors.join()).toMatch(/not linked by a relationship field/)
    expect((await call<{ flows: unknown[] }>({ op: 'list', workspaceId: ws })).flows).toHaveLength(1)
  })

  it('deleting removes the definition from the workspace', async () => {
    a.remove(id)
    await a.idle()
    expect(a.getMappings()).toEqual([])
    expect((await call<{ flows: unknown[] }>({ op: 'list', workspaceId: ws })).flows).toHaveLength(0)
  })
})

describe('Data Flow canvas adapter fallback', () => {
  it('keeps mappings in browser storage and says why when the server is not set up', async () => {
    const fb = createLocalAdapter()
    const call = vi.fn(async () => { throw Object.assign(new Error('Supabase is not configured'), { status: 503, code: 'setup_required' }) })
    const a = createRemoteAdapter({ workspaceId: 'w1', call, modules: () => MODULES, fallback: () => fb, unavailable: (e) => (e as Error).message })
    await a.load()
    expect(a.getStatus()).toEqual({ mode: 'local', message: 'Supabase is not configured' })
    const m = a.create({ workspaceId: 'w1', source: { moduleId: 'subscriptions', fieldId: 'note' }, target: { moduleId: 'notes', fieldId: 'body' } })
    expect(m).toBeDefined()
    expect(a.getMappings()).toBe(fb.getMappings())
    expect(call).toHaveBeenCalledTimes(1)
  })
})
