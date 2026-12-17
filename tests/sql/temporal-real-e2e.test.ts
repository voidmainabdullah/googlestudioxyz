// @ts-nocheck -- imports the separately packaged Temporal worker; typechecked in its own project
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { fileURLToPath } from 'node:url'
import { CrmRepository } from '#/server/crm/repository'
import { approveRun, claimRun, finishRun, RunStore, runApprovedAction, signBootstrapToken } from '#/server/execution/grants'
import type { SchemaOp } from '#/server/genius/schemaOps'
import { createTestDb, rpcClient, type TestDb } from './harness'

const W = '../../services/temporal-worker'
const { TestWorkflowEnvironment } = await import(`${W}/node_modules/@temporalio/testing/lib/index.js`)
const { Worker } = await import(`${W}/node_modules/@temporalio/worker/lib/index.js`)
const activities = await import(`${W}/src/activities.ts`)
const { executeApprovedRun } = await import(`${W}/src/workflows.ts`)

const SECRET = 'test-signing-secret-0123456789abcdef-xyz'
const MACHINE = 'machine-token-machine-token-machine-0000'
const f = (id: string, label: string, type: string, extra: Record<string, unknown> = {}) => ({ id, label, type, ...extra })
const OPS: SchemaOp[] = [
  { id: 'students', op: 'module.create', module: { id: 'students', name: 'Students', fields: [f('name', 'Name', 'shortText')] } },
  { id: 'fees', op: 'module.create', module: { id: 'fees', name: 'Fees', fields: [f('student', 'Student', 'relationship', { relation: { moduleId: 'students', cardinality: 'many-to-one' } }), f('status', 'Fee Status', 'dropdown', { options: [{ id: 'paid', label: 'Paid' }] })] } },
  { id: 'wf', op: 'workflow.create', workflow: { id: 'wf', moduleId: 'fees', name: 'Paid', trigger: { type: 'status_changed', fieldId: 'status', value: 'paid' }, actions: [] } },
  { id: 'ghost', op: 'field.add', moduleId: 'missing', field: f('x', 'X', 'shortText') },
]

/** REAL Temporal (local dev server) -> REAL activities -> REAL grant logic -> REAL migrations on Postgres. HTTP is replaced by a direct call to the same functions the route calls. */
describe('Temporal end to end against the real grant path', () => {
  let db: TestDb, env: any, owner: string, repo: CrmRepository, grants: any
  const ws = 'ws_t'
  beforeAll(async () => {
    db = await createTestDb()
    owner = await db.addUser('o@example.com')
    repo = new CrmRepository(rpcClient(db, { user: owner }))
    await repo.ensurePersonalWorkspace(ws, 'T')
    grants = { store: new RunStore(rpcClient(db, 'service_role')), repoFor: (u: string) => new CrmRepository(rpcClient(db, { user: u })) }
    env = await TestWorkflowEnvironment.createLocal()
  }, 180_000)
  afterAll(async () => { await env?.teardown(); await db?.close() })

  const server = async (_u: string, init: any) => {
    if (init.headers.authorization !== `Bearer ${MACHINE}`) return new Response('{}', { status: 401 })
    const b = JSON.parse(init.body)
    try {
      const out = b.op === 'claim' ? await claimRun(grants, SECRET, b.token) : b.op === 'action' ? await runApprovedAction(grants, b) : await (async () => { const r = await finishRun(grants, b); return { state: r.state, lifecycle: r.lifecycle } })()
      return new Response(JSON.stringify({ ok: true, ...out }), { status: 200 })
    } catch (e: any) { return new Response(JSON.stringify({ code: e.code }), { status: e.status ?? 500 }) }
  }

  it('executes the approved plan through Temporal; the failed branch is isolated; statuses are persisted', async () => {
    activities.configure({ baseUrl: 'http://x', token: MACHINE, fetch: server })
    const { run, actions } = await approveRun(grants, { userId: owner, repo, workspaceId: ws, ops: OPS, provider: 'temporal' })
    const token = await signBootstrapToken(SECRET, { id: run.execution_id, ws, user: owner, hash: run.plan_hash })
    const input = { runId: run.execution_id, workspaceId: ws, planHash: run.plan_hash, bootstrapToken: token, actions: actions.map((a) => ({ id: a.id, type: a.type, dependsOn: a.dependsOn, idempotencyKey: a.idempotencyKey })) }
    const worker = await Worker.create({ connection: env.nativeConnection, taskQueue: 'zedue-genius', workflowsPath: fileURLToPath(new URL(`${W}/src/workflows.ts`, import.meta.url)), activities })
    const out = await worker.runUntil(async () => (await env.client.workflow.start(executeApprovedRun, { taskQueue: 'zedue-genius', workflowId: `w-${run.execution_id}`, args: [input] })).result())
    expect(Object.fromEntries(out.outcomes.map((o: any) => [o.id, o.status]))).toEqual({ students: 'done', fees: 'done', wf: 'done', ghost: 'failed' })
    expect(out.lifecycle).toBe('failed')
    const row = (await db.q('select state, lifecycle, action_status, claimed_at from public.execution_runs where execution_id = $1', [run.execution_id]))[0]
    expect(row.state).toBe('failed')
    expect(row.claimed_at).toBeTruthy()
    expect(row.action_status.ghost.status).toBe('failed')
    expect(((await repo.getObject(ws, 'workflow', 'wf')).doc).enabled).toBe(false)
    expect((await repo.snapshot(ws)).modules.map((m: any) => m.id).sort()).toEqual(['fees', 'students'])
  }, 120_000)
})
