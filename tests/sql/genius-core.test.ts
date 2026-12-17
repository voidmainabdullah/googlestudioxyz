import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { configureLimits, resetLimits } from '#/genius/limits'
import { collect, paginate } from '#/lib/batch'
import { CrmRepository } from '#/server/crm/repository'
import { RunStore, type GrantDeps } from '#/server/execution/grants'
import { capabilityAgents } from '#/server/genius/capabilityAgents'
import { handleGeniusExecute, type ExecuteDeps, type GeniusExecuteBody } from '#/server/genius/execute'
import { proposeOps, type ProposeModel } from '#/server/genius/propose'
import type { SchemaOp } from '#/server/genius/schemaOps'
import { createTestDb, rpcClient, type TestDb } from './harness'

/**
 * Genius Core on a real Postgres (PGlite), through the real handler, approval grants, execution layer and database read-back.
 * FIXTURE-BASED: the model is a scripted stand-in that answers as each agent would; these tests prove delegation, dependencies,
 * permissions, approval, batching, self-repair and read-back, NOT that a live model writes these plans.
 */
const f = (id: string, label: string, type: string, extra: Record<string, unknown> = {}) => ({ id, label, type, ...extra })
const COMPOUND = 'Create Accounts and Deals modules linked together. Keep the account status in sync with its deal stage with a data flow. Add an automation that reminds owners of stale deals. Add the following records to accounts: Acme and Globex. Then verify the flows and give me a report.'

const SCHEMA: SchemaOp[] = [
  { id: 'accounts', op: 'module.create', module: { id: 'accounts', name: 'Accounts', fields: [f('name', 'Name', 'shortText'), f('status', 'Status', 'dropdown', { options: [{ id: 'won', label: 'Won' }, { id: 'open', label: 'Open' }] })] } },
  { id: 'deals', op: 'module.create', module: { id: 'deals', name: 'Deals', fields: [f('title', 'Title', 'shortText'), f('stage', 'Stage', 'dropdown', { options: [{ id: 'won', label: 'Won' }, { id: 'open', label: 'Open' }] }), f('account', 'Account', 'relationship', { relation: { moduleId: 'accounts', cardinality: 'many-to-one' } })] } },
]
const FLOW = { id: 'deal_to_account', op: 'dataflow.create', flow: { id: 'deal_to_account', name: 'Deal stage to account status', source: { objectId: 'deals', fieldId: 'stage' }, target: { objectId: 'accounts', fieldId: 'status' }, path: [{ fieldId: 'account', objectId: 'accounts', direction: 'forward' }], value: { kind: 'copy' } } } as unknown as SchemaOp
const WF: SchemaOp = { id: 'wf_stale', op: 'workflow.create', workflow: { id: 'wf_stale', moduleId: 'deals', name: 'Stale deal reminder', trigger: { type: 'record_updated' }, actions: [{ id: 'a1', type: 'notify', message: 'Deal is stale' }] } }
const RECORDS: SchemaOp = { id: 'seed', op: 'records.create', moduleId: 'accounts', records: [{ id: 'acme', values: { name: 'Acme' } }, { id: 'globex', values: { name: 'Globex' } }] }

describe('Genius Core: delegation, dependencies, approval, execution and read-back (Postgres, model fixture)', () => {
  let db: TestDb
  let owner: string, viewer: string
  let repo: CrmRepository, viewerRepo: CrmRepository
  let grants: GrantDeps
  const calls: { agent: string; fix: boolean; shapeModules: string[] }[] = []
  let script: (agent: string, fix: boolean, request: string) => unknown = () => []
  const model: ProposeModel = async (messages) => {
    const system = messages[0]!.content
    const user = messages[messages.length - 1]!.content
    const agent = /You are the ([A-Za-z ]+ agent)/.exec(system)?.[1] ?? 'whole'
    const fix = user.includes('A previous attempt of your part had these problems')
    calls.push({ agent, fix, shapeModules: [...user.matchAll(/"id":"([a-z_0-9]+)","name"/g)].map((m) => m[1]!) })
    const out = script(agent, fix, user)
    return { content: typeof out === 'string' ? out : JSON.stringify(out) }
  }
  const ws = 'ws_core'
  const SECRET = 'test-signing-secret-0123456789abcdef-xyz'
  const shape = async (r = repo) => ({ modules: ((await r.snapshot(ws)).modules ?? []).map((m) => ({ id: m.id, name: m.name, fields: m.fields as unknown as { id: string; label: string; type: string }[] })) })
  const deps = async (r = repo, userId = owner, over: Partial<ExecuteDeps> = {}): Promise<ExecuteDeps> => {
    const s = await shape(r)
    const caps = capabilityAgents({ repo: r, workspaceId: ws, answer: async (p) => ({ text: p.includes('report') ? 'REPORT: two accounts, two modules.' : 'ANALYTICS: 2 accounts.', steps: [] }) })
    return {
      repo: r, userId, grants, secret: SECRET, hasModules: s.modules.length > 0, knownNames: s.modules.map((m) => m.name), answer: async () => 'read',
      propose: (req, history) => proposeOps({ request: req, history, shape: s, model }),
      proposeScoped: (a) => proposeOps({ ...a, model }),
      capabilities: caps, runtime: { wanted: 'inline' }, ...over,
    }
  }
  const run = async (body: Partial<GeniusExecuteBody> & { request: string }, r = repo, userId = owner) => handleGeniusExecute(await deps(r, userId), { workspaceId: ws, ...body })
  const moduleIds = async () => ((await repo.snapshot(ws)).modules ?? []).map((m) => m.id).sort()

  beforeAll(async () => {
    db = await createTestDb()
    owner = await db.addUser('owner@example.com')
    viewer = await db.addUser('viewer@example.com')
    repo = new CrmRepository(rpcClient(db, { user: owner }))
    viewerRepo = new CrmRepository(rpcClient(db, { user: viewer }))
    await repo.ensurePersonalWorkspace(ws, 'Core')
    await repo.upsertMember(ws, viewer, 'viewer')
    grants = { store: new RunStore(rpcClient(db, 'service_role')), repoFor: (u) => new CrmRepository(rpcClient(db, { user: u })) }
  }, 120_000)
  afterAll(async () => db?.close())
  beforeEach(() => { calls.length = 0; resetLimits() })

  it('a compound request is delegated to the right agents in dependency order; each agent only returns its own kind of operation; nothing changes before approval', async () => {
    script = (agent) => {
      if (agent === 'Schema agent') return [...SCHEMA, WF] // the workflow is not the schema agent's job: it must be dropped
      if (agent === 'Data Flow agent') return [FLOW]
      if (agent === 'Automation agent') return [WF]
      if (agent === 'Data agent') return [RECORDS]
      return []
    }
    const plan = await run({ request: COMPOUND })
    expect(plan.lifecycle).toBe('awaiting_approval')
    expect(calls.map((c) => c.agent)).toEqual(['Schema agent', 'Data Flow agent', 'Automation agent', 'Data agent'])
    // later agents were shown the modules that earlier agents create in this same plan
    expect(calls[1]!.shapeModules).toEqual(expect.arrayContaining(['accounts', 'deals']))
    expect(plan.ops!.map((o) => o.op).sort()).toEqual(['dataflow.create', 'module.create', 'module.create', 'records.create', 'workflow.create'])
    expect(plan.ops!.filter((o) => o.op === 'workflow.create')).toHaveLength(1)
    // the dependencies come from what the operations refer to
    const dep = (id: string) => plan.actions.find((a) => a.id === id)!.dependsOn.sort()
    expect(dep('deals')).toEqual(['accounts'])
    expect(dep('deal_to_account')).toEqual(['accounts', 'deals'])
    expect(dep('seed')).toEqual(['accounts'])
    expect(plan.response).toMatch(/Genius delegated this to/)
    for (const a of ['Schema agent', 'Data Flow agent', 'Automation agent', 'Data agent']) expect(plan.response).toContain(a)
    expect(await moduleIds()).toEqual([])
  })

  it('approving the exact plan applies it through the one execution layer, reads every change back from the database, then runs the read agents on the saved state', async () => {
    script = (agent) => (agent === 'Schema agent' ? SCHEMA : agent === 'Data Flow agent' ? [FLOW] : agent === 'Automation agent' ? [WF] : agent === 'Data agent' ? [RECORDS] : [])
    const plan = await run({ request: COMPOUND })
    const r = await run({ request: COMPOUND, ops: plan.ops, planHash: plan.planHash, approved: true })
    expect(r.lifecycle).toBe('applied')
    expect(r.actions.every((a) => a.status === 'done')).toBe(true)
    expect(await moduleIds()).toEqual(['accounts', 'deals'])
    // what is in the database, read independently of the run's own report
    expect(((await repo.getObject(ws, 'workflow', 'wf_stale')).doc as { enabled: boolean }).enabled).toBe(false)
    const rows = await db.q<{ enabled: boolean }>("select enabled from public.crm_dataflows where id = 'deal_to_account'")
    expect(rows).toEqual([{ enabled: false }])
    const acme = await repo.getRecord(ws, 'acme')
    expect(acme).toMatchObject({ moduleId: 'accounts', data: { name: 'Acme' } })
    expect((await repo.getRecord(ws, 'globex')).data).toMatchObject({ name: 'Globex' })
    // the read agents ran after the changes, on the saved state, and are labelled as such
    expect(r.response).toMatch(/Verification agent: Read back from the database: all 5 changes were found as approved/)
    expect(r.response).toMatch(/Reporting agent: REPORT: two accounts/)
    // the verification agent's second part is the real data flow check (the flow exists and is valid, switched off)
    expect(r.response).toMatch(/deal_to_account/)
  })

  it('running the same approved plan again adds nothing twice (every action is idempotent)', async () => {
    script = (agent) => (agent === 'Schema agent' ? SCHEMA : agent === 'Data agent' ? [RECORDS] : [])
    const plan = await run({ request: 'Create Accounts and Deals modules linked together. Add the following records to accounts: Acme and Globex.' })
    const again = await run({ request: 'Create Accounts and Deals modules linked together. Add the following records to accounts: Acme and Globex.', ops: plan.ops, planHash: plan.planHash, approved: true })
    expect(again.lifecycle).toBe('applied')
    expect(await db.q("select count(*)::int as n from public.crm_records where workspace_id = 'ws_core' and module_id = 'accounts' and deleted_at is null")).toEqual([{ n: 2 }])
    expect((await moduleIds())).toEqual(['accounts', 'deals'])
  })

  it('permissions: a viewer cannot make Genius plan changes for them; nothing is proposed or changed', async () => {
    script = () => SCHEMA
    const before = calls.length
    await expect(run({ request: COMPOUND }, viewerRepo, viewer)).rejects.toMatchObject({ status: expect.any(Number) })
    // no agent was even asked
    expect(calls.length).toBe(before)
  })

  it('self-repair before approval: an agent whose plan names a field that does not exist is shown the reason and fixes it once', async () => {
    let flowAsks = 0
    script = (agent, fix) => {
      if (agent === 'Schema agent') return []
      if (agent === 'Data Flow agent') { flowAsks++; return [fix ? FLOW : { ...FLOW, id: 'bad_flow', flow: { ...(FLOW as unknown as { flow: object }).flow, id: 'bad_flow', source: { objectId: 'deals', fieldId: 'stage_typo' } } }] }
      return []
    }
    const plan = await run({ request: 'Keep the account status in sync with its deal stage with a data flow. Then give me a report of the flows.' })
    expect(flowAsks).toBe(2)
    expect(plan.ops!.map((o) => o.id)).toEqual(['deal_to_account'])
    expect(calls.filter((c) => c.agent === 'Data Flow agent').map((c) => c.fix)).toEqual([false, true])
  })

  it('self-repair after a failed run: a corrected plan is PROPOSED with its own approval hash, and nothing runs until it is approved', async () => {
    // an email field makes the first record invalid; the data agent is asked again with the error and returns a valid one
    await run({ request: 'seed', ops: [{ id: 'contacts', op: 'module.create', module: { id: 'contacts', name: 'Contacts', fields: [f('name', 'Name', 'shortText'), f('email', 'Email', 'email')] } }], planHash: (await run({ request: 'seed', ops: [{ id: 'contacts', op: 'module.create', module: { id: 'contacts', name: 'Contacts', fields: [f('name', 'Name', 'shortText'), f('email', 'Email', 'email')] } }] })).planHash, approved: true })
    const bad: SchemaOp = { id: 'seed_contacts', op: 'records.create', moduleId: 'contacts', records: [{ id: 'c1', values: { name: 'Ada', email: 'not-an-email' } }] }
    const good: SchemaOp = { id: 'seed_contacts', op: 'records.create', moduleId: 'contacts', records: [{ id: 'c1', values: { name: 'Ada', email: 'ada@example.com' } }] }
    script = (agent, fix) => (agent === 'Data agent' || agent === 'whole' ? [fix ? good : bad] : [])
    const proposed = await run({ request: 'Add the following records to contacts: Ada', ops: [bad], planHash: (await run({ request: 'Add the following records to contacts: Ada', ops: [bad] })).planHash })
    const failedRun = await run({ request: 'Add the following records to contacts: Ada', ops: [bad], planHash: proposed.planHash, approved: true })
    expect(failedRun.lifecycle).toBe('failed')
    expect(failedRun.repair).toBeTruthy()
    expect(failedRun.repair!.ops).toEqual([good])
    expect(failedRun.repair!.planHash).toHaveLength(64)
    // nothing from the correction has run
    expect(await db.q("select count(*)::int as n from public.crm_records where id = 'c1' and deleted_at is null")).toEqual([{ n: 0 }])
    const fixed = await run({ request: 'Add the following records to contacts: Ada', ops: failedRun.repair!.ops, planHash: failedRun.repair!.planHash, approved: true })
    expect(fixed.lifecycle).toBe('applied')
    expect((await repo.getRecord(ws, 'c1')).data).toMatchObject({ email: 'ada@example.com' })
  })

  it('no artificial ceilings: 150 modules and 450 records (far past the old 40 / 100 limits) are planned, applied in dependency layers a few at a time, and every one is found in the database', async () => {
    configureLimits({ concurrency: 4 })
    const mods: SchemaOp[] = Array.from({ length: 150 }, (_, i) => ({ id: `m${i}`, op: 'module.create', module: { id: `m${i}`, name: `Module ${i}`, fields: [f('name', 'Name', 'shortText'), ...(i > 0 ? [f('parent', 'Parent', 'relationship', { relation: { moduleId: `m${i - 1}`, cardinality: 'many-to-one' } })] : [])] } }))
    const recs: SchemaOp = { id: 'many', op: 'records.create', moduleId: 'm0', records: Array.from({ length: 450 }, (_, i) => ({ id: `r${i}`, values: { name: `Row ${i}` } })) }
    const req = 'Create 150 modules in a chain and add the following records to m0: many rows.'
    script = (agent) => (agent === 'Schema agent' ? mods : agent === 'Data agent' ? [recs] : [])
    const plan = await run({ request: req })
    expect(plan.ops).toHaveLength(151)
    const r = await run({ request: req, ops: plan.ops, planHash: plan.planHash, approved: true })
    expect(r.lifecycle).toBe('applied')
    // read everything back page by page
    const all = await collect(paginate(async (cursor) => {
      const s = await repo.snapshot(ws, cursor, 100)
      const ms = (s.modules ?? []).filter((m) => m.id.startsWith('m') && /^m\d+$/.test(m.id))
      return { items: ms.map((m) => m.id), next: ((s as unknown as { nextCursor?: string | null }).nextCursor ?? null) }
    }, { maxPages: 50 }))
    expect(new Set(all).size).toBe(150)
    expect(await db.q("select count(*)::int as n from public.crm_records where workspace_id = 'ws_core' and module_id = 'm0' and deleted_at is null")).toEqual([{ n: 450 }])
  }, 240_000)
})
