import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Module } from '#/types'
import { createLocalAdapter, createRemoteAdapter, DEFAULT_CONFIG } from '#/builders/DataFlow/model/adapter'
import { LOCAL_MAPPINGS_KEY, migrateLocalMappings, progressKey } from '#/builders/DataFlow/model/migrateLocal'
import type { FieldMapping, MappingConfig } from '#/builders/DataFlow/model/types'
import { CrmRepository } from '#/server/crm/repository'
import { DataFlowBody, handleDataFlow } from '#/server/dataflow/http'
import { ApiError } from '#/server/http'
import { createTestDb, rpcClient, type TestDb } from './harness'

/**
 * Browser-saved field mappings -> the workspace database, on a real Postgres (PGlite) through the real POST /api/dataflow
 * handler: ids and version history are kept, a second run adds nothing, an interrupted run resumes, a stored flow that is not
 * ours is never overwritten, and the browser copy is never touched.
 */
const opt = (...xs: [string, string][]) => xs.map(([id, label]) => ({ id, label }))
const SUBSCRIBERS = { id: 'subscribers', name: 'Subscribers', kind: 'entity', order: 0, fields: [
  { id: 'name', label: 'Name', type: 'shortText', required: true },
  { id: 'sub_status', label: 'Subscription Status', type: 'dropdown', options: opt(['paid', 'Paid'], ['unpaid', 'Unpaid']) },
  { id: 'plan_copy', label: 'Plan copy', type: 'shortText' },
] }
const SUBSCRIPTIONS = { id: 'subscriptions', name: 'Subscriptions', kind: 'transaction', order: 1, fields: [
  { id: 'subscriber', label: 'Subscriber', type: 'relationship', relation: { moduleId: 'subscribers', cardinality: 'many-to-one' } },
  { id: 'pay_status', label: 'Payment Status', type: 'dropdown', options: opt(['succeeded', 'Succeeded'], ['failed', 'Failed']) },
  { id: 'plan', label: 'Plan', type: 'shortText' },
] }
const NOTES = { id: 'notes', name: 'Notes', kind: 'entity', order: 2, fields: [{ id: 'body', label: 'Body', type: 'shortText' }] }
const MODULES = [SUBSCRIBERS, SUBSCRIPTIONS, NOTES] as unknown as Module[]
const T = '2026-01-01T00:00:00.000Z'

const cfg = (over: Partial<MappingConfig> = {}): MappingConfig => ({ ...DEFAULT_CONFIG, enabled: false, ...over })
const MAP1 = cfg({ valueMap: [{ id: 'v1', from: 'Succeeded', to: 'Paid' }] })
const MAP2 = cfg({ valueMap: [{ id: 'v1', from: 'Succeeded', to: 'Paid' }, { id: 'v2', from: 'Failed', to: 'Unpaid' }] })
const STATUS = { source: { moduleId: 'subscriptions', fieldId: 'pay_status' }, target: { moduleId: 'subscribers', fieldId: 'sub_status' } }
const PLAN = { source: { moduleId: 'subscriptions', fieldId: 'plan' }, target: { moduleId: 'subscribers', fieldId: 'plan_copy' } }

const mapping = (ws: string, id: string, ends: { source: FieldMapping['source']; target: FieldMapping['target'] }, config: MappingConfig, history: MappingConfig[] = [], extra: Partial<FieldMapping> = {}): FieldMapping => ({
  ...config, ...ends, id, workspaceId: ws, status: config.enabled ? 'active' : 'draft', version: history.length + 1,
  history: [config, ...history].map((c, i, all) => ({ version: all.length - i, savedAt: T, config: c })), createdAt: T, updatedAt: T, ...extra,
})

class FakeStorage {
  data = new Map<string, string>()
  getItem(k: string) { return this.data.get(k) ?? null }
  setItem(k: string, v: string) { this.data.set(k, v) }
}

describe('migrating browser-saved mappings into the database (Postgres)', () => {
  let db: TestDb
  let ws: string
  let repo: CrmRepository
  const calls: string[] = []
  const call = async <T,>(body: Record<string, unknown>): Promise<T> => {
    calls.push(String(body.op))
    try {
      return JSON.parse(JSON.stringify(await handleDataFlow(repo, DataFlowBody.parse(JSON.parse(JSON.stringify(body)))))) as T
    } catch (e) {
      if (!(e instanceof ApiError)) throw e
      throw Object.assign(new Error(e.message), { status: e.status, code: e.code, data: { details: (e.extra as { details?: unknown }).details ?? {} } })
    }
  }
  const list = async () => (await call<{ flows: { id: string; version: number; enabled: boolean }[] }>({ op: 'list', workspaceId: ws })).flows
  const versions = async (id: string) => (await call<{ versions: { version: number }[] }>({ op: 'versions', workspaceId: ws, id })).versions
  const saves = () => calls.filter((c) => c === 'save').length
  const deps = (storage: FakeStorage, c = call) => ({ workspaceId: ws, call: c, modules: () => MODULES, storage })

  beforeAll(async () => {
    db = await createTestDb()
    const alice = await db.addUser('alice@example.com')
    repo = new CrmRepository(rpcClient(db, { user: alice }))
    ws = await repo.ensurePersonalWorkspace('ws_migrate', 'Migrate')
    for (const m of [SUBSCRIBERS, SUBSCRIPTIONS, NOTES]) await repo.upsertModule(ws, m, null)
  }, 120_000)
  afterAll(async () => db?.close())

  const local = new FakeStorage()
  let before = ''

  it('moves mappings with their ids, version history and on/off state; reports the ones it cannot move', async () => {
    const mappings = [
      mapping(ws, 'fmap_active', STATUS, cfg({ ...MAP2, enabled: true }), [MAP1]),
      mapping(ws, 'fmap_draft', PLAN, cfg()),
      mapping(ws, 'fmap_unlinked', { source: { moduleId: 'notes', fieldId: 'body' }, target: { moduleId: 'subscribers', fieldId: 'plan_copy' } }, cfg()),
      mapping('other_ws', 'fmap_other', STATUS, MAP1),
    ]
    local.setItem(LOCAL_MAPPINGS_KEY, JSON.stringify({ mappings, runs: [{ id: 'r1' }] }))
    before = local.getItem(LOCAL_MAPPINGS_KEY)!

    const report = await migrateLocalMappings(deps(local))
    expect(report).toMatchObject({ status: 'completed_with_issues', total: 3, migrated: 2, failed: 1, conflicts: 0, changed: true, browserDataKept: true, localRunsKept: 1 })
    const by = Object.fromEntries(report.entries.map((e) => [e.id, e]))
    expect(by.fmap_unlinked.message).toMatch(/not linked by a relationship/)
    expect(by.fmap_active).toMatchObject({ state: 'migrated', activated: true, stored: 2 })
    expect(by.fmap_active.versionMap).toEqual({ 1: 1, 2: 2 })

    const flows = await list()
    expect(flows.map((f) => f.id).sort()).toEqual(['fmap_active', 'fmap_draft'])
    expect(flows.find((f) => f.id === 'fmap_active')).toMatchObject({ version: 2, enabled: true })
    expect(flows.find((f) => f.id === 'fmap_draft')).toMatchObject({ version: 1, enabled: false })
    expect((await versions('fmap_active')).map((v) => v.version)).toEqual([2, 1])
    // the other workspace's mapping was not touched, and the browser data is byte for byte what it was
    expect(local.getItem(LOCAL_MAPPINGS_KEY)).toBe(before)
    expect(JSON.parse(local.getItem(progressKey(ws))!).entries).toHaveLength(3)
  })

  it('is idempotent: running again stores and activates nothing new', async () => {
    const n = saves()
    const report = await migrateLocalMappings(deps(local))
    expect(saves()).toBe(n)
    expect(report).toMatchObject({ migrated: 0, alreadyPresent: 2, changed: false })
    expect((await versions('fmap_active')).length).toBe(2)
    expect((await list()).length).toBe(2)
  })

  it('two runs at the same time share one migration (no duplicates)', async () => {
    const a = migrateLocalMappings(deps(local))
    const b = migrateLocalMappings(deps(local))
    expect(await a).toBe(await b)
  })

  it('a stored flow with the same id and a different definition is a conflict and is never overwritten', async () => {
    const edited = mapping(ws, 'fmap_active', STATUS, cfg({ valueMap: [{ id: 'z', from: 'Failed', to: 'Paid' }], enabled: true }))
    const s = new FakeStorage()
    s.setItem(LOCAL_MAPPINGS_KEY, JSON.stringify({ mappings: [edited], runs: [] }))
    const stored = JSON.stringify((await call<{ flow: unknown }>({ op: 'get', workspaceId: ws, id: 'fmap_active' })).flow)
    const report = await migrateLocalMappings(deps(s))
    expect(report).toMatchObject({ status: 'completed_with_issues', conflicts: 1, migrated: 0 })
    expect(JSON.stringify((await call<{ flow: unknown }>({ op: 'get', workspaceId: ws, id: 'fmap_active' })).flow)).toBe(stored)
  })

  it('an interrupted run resumes from what the database already holds, without repeating a version', async () => {
    const s = new FakeStorage()
    const MAP3 = cfg({ valueMap: [{ id: 'v1', from: 'Succeeded', to: 'Paid' }, { id: 'v2', from: 'Failed', to: 'Unpaid' }], nullHandling: 'clear' })
    s.setItem(LOCAL_MAPPINGS_KEY, JSON.stringify({ mappings: [mapping(ws, 'fmap_resume', STATUS, cfg({ ...MAP3, enabled: true }), [MAP2, MAP1])], runs: [] }))
    let saved = 0
    const flaky = async <T,>(body: Record<string, unknown>): Promise<T> => {
      if (body.op === 'save' && ++saved === 2) throw Object.assign(new Error('network down'), { status: 503 })
      return call<T>(body)
    }
    const first = await migrateLocalMappings(deps(s, flaky))
    expect(first).toMatchObject({ status: 'completed_with_issues', failed: 1 })
    expect((await list()).find((f) => f.id === 'fmap_resume')).toMatchObject({ version: 1, enabled: false })
    expect(JSON.parse(s.getItem(progressKey(ws))!).status).toBe('completed_with_issues')

    const n = saves()
    const second = await migrateLocalMappings(deps(s))
    expect(second).toMatchObject({ status: 'completed', migrated: 1 })
    expect(saves() - n).toBe(2) // only the two versions that were missing
    expect(await versions('fmap_resume')).toHaveLength(3)
    expect((await list()).find((f) => f.id === 'fmap_resume')).toMatchObject({ version: 3, enabled: true })
    const third = await migrateLocalMappings(deps(s))
    expect(third).toMatchObject({ migrated: 0, alreadyPresent: 1 })
  })

  it('when the database cannot be read nothing is attempted and the browser data stays', async () => {
    const s = new FakeStorage()
    const snapshot = JSON.stringify({ mappings: [mapping(ws, 'fmap_offline', PLAN, cfg())], runs: [] })
    s.setItem(LOCAL_MAPPINGS_KEY, snapshot)
    const down = async () => { throw Object.assign(new Error('offline'), { status: 503 }) }
    const report = await migrateLocalMappings(deps(s, down as never))
    expect(report.status).toBe('failed')
    expect(s.getItem(LOCAL_MAPPINGS_KEY)).toBe(snapshot)
    expect((await list()).some((f) => f.id === 'fmap_offline')).toBe(false)
  })

  it('the remote adapter migrates on first load and then shows the mappings from the database', async () => {
    const s = new FakeStorage()
    s.setItem(LOCAL_MAPPINGS_KEY, JSON.stringify({ mappings: [mapping(ws, 'fmap_adapter', PLAN, cfg({ nullHandling: 'clear' }))], runs: [] }))
    const warnings: string[] = []
    const a = createRemoteAdapter({ workspaceId: ws, call, modules: () => MODULES, fallback: () => createLocalAdapter(), migrateLocal: { storage: s }, onWarning: (t) => warnings.push(t) })
    await a.load()
    expect(a.getStatus()).toEqual({ mode: 'remote' })
    expect(a.getMigration()).toMatchObject({ status: 'completed', migrated: 1 })
    expect(a.getMappings().map((m) => m.id)).toContain('fmap_adapter')
    expect(a.getMappings().find((m) => m.id === 'fmap_adapter')).toMatchObject({ nullHandling: 'clear', status: 'draft' })
    expect(warnings).toEqual([])
  })

  it('server down: browser-only mode keeps working, then the server is retried and what was saved meanwhile is moved', async () => {
    const s = new FakeStorage()
    const warnings: string[] = []
    let down = true
    const flaky = async <T,>(body: Record<string, unknown>): Promise<T> => {
      if (down) throw Object.assign(new Error('offline'), { status: 503 })
      return call<T>(body)
    }
    const a = createRemoteAdapter({ workspaceId: ws, call: flaky, modules: () => MODULES, fallback: () => createLocalAdapter(), migrateLocal: { storage: s }, retryMs: 0, unavailable: (e) => (e as Error).message, onWarning: (t) => warnings.push(t) })
    await a.load()
    expect(a.getStatus()).toMatchObject({ mode: 'local', message: 'offline' })
    // saved in the browser while the server was unreachable
    s.setItem(LOCAL_MAPPINGS_KEY, JSON.stringify({ mappings: [mapping(ws, 'fmap_offline_made', PLAN, cfg({ nullHandling: 'clear' }))], runs: [] }))
    expect((await list()).some((f) => f.id === 'fmap_offline_made')).toBe(false)

    down = false
    await a.reconnect()
    expect(a.getStatus()).toEqual({ mode: 'remote' })
    expect(a.getMigration()).toMatchObject({ migrated: 1 })
    expect((await list()).some((f) => f.id === 'fmap_offline_made')).toBe(true)
    expect(a.getMappings().map((m) => m.id)).toContain('fmap_offline_made')
    expect(warnings).toEqual([])
    expect(JSON.parse(s.getItem(LOCAL_MAPPINGS_KEY)!).mappings).toHaveLength(1) // the browser copy is still there
  })
})
