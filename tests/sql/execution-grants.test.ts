import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { CrmRepository } from '#/server/crm/repository'
import { approveRun, claimRun, finishRun, planHashOf, runApprovedAction, runInline, RunStore, signBootstrapToken, verifyBootstrapToken, type GrantDeps } from '#/server/execution/grants'
import type { SchemaOp } from '#/server/genius/schemaOps'
import { createTestDb, rpcClient, type TestDb } from './harness'

const SECRET = 'test-signing-secret-0123456789abcdef-xyz'
const f = (id: string, label: string, type: string, extra: Record<string, unknown> = {}) => ({ id, label, type, ...extra })
const OPS: SchemaOp[] = [
  { id: 'students', op: 'module.create', module: { id: 'students', name: 'Students', fields: [f('name', 'Name', 'shortText')] } },
  { id: 'fees', op: 'module.create', module: { id: 'fees', name: 'Fees', fields: [f('student', 'Student', 'relationship', { relation: { moduleId: 'students', cardinality: 'many-to-one' } }), f('amount', 'Amount', 'number')] } },
  { id: 'wf', op: 'workflow.create', workflow: { id: 'wf', moduleId: 'fees', name: 'Paid', trigger: { type: 'record_created' }, actions: [] } },
]

describe('delegated execution grants (real database, isolated)', () => {
  let db: TestDb
  let owner: string, mgr: string, outsider: string
  let ownerRepo: CrmRepository, outsiderRepo: CrmRepository
  let store: RunStore
  let d: GrantDeps
  let clock = Date.now()
  const ws = 'ws_grants'

  beforeAll(async () => {
    db = await createTestDb()
    owner = await db.addUser('o@example.com'); mgr = await db.addUser('m@example.com'); outsider = await db.addUser('x@example.com')
    ownerRepo = new CrmRepository(rpcClient(db, { user: owner }))
    outsiderRepo = new CrmRepository(rpcClient(db, { user: outsider }))
    await ownerRepo.ensurePersonalWorkspace(ws, 'G')
    await ownerRepo.inviteMember(ws, 'm@example.com', 'manager')
    store = new RunStore(rpcClient(db, 'service_role'))
    d = { store, repoFor: (u) => new CrmRepository(rpcClient(db, { user: u })), now: () => clock }
  }, 120_000)
  afterAll(async () => db?.close())

  const approve = (ops: SchemaOp[] = OPS, provider: 'inline' | 'temporal' = 'temporal') => approveRun(d, { userId: owner, repo: ownerRepo, workspaceId: ws, ops, provider })
  const status = async (id: string) => (await db.q<{ state: string; lifecycle: string; action_status: Record<string, { status: string }> }>('select state, lifecycle, action_status from public.execution_runs where execution_id = $1', [id]))[0]!

  it('plan hash is stable under reordering and changes with any edit', async () => {
    expect(await planHashOf(OPS)).toBe(await planHashOf([...OPS].reverse()))
    expect(await planHashOf(OPS)).not.toBe(await planHashOf([{ ...OPS[0]!, module: { id: 'students', name: 'Pupils', fields: [] } } as SchemaOp, ...OPS.slice(1)]))
  })

  it('approval needs membership and permissions; duplicates return the same run; other workspaces are invisible', async () => {
    await expect(approveRun(d, { userId: outsider, repo: outsiderRepo, workspaceId: ws, ops: OPS, provider: 'temporal' })).rejects.toMatchObject({ status: 404 })
    const a = await approve(), b = await approve()
    expect(b.run.execution_id).toBe(a.run.execution_id)
    expect(a.run.plan_hash).toHaveLength(64)
    await expect(approveRun(d, { userId: owner, repo: ownerRepo, workspaceId: ws, ops: [{ ...OPS[2]!, dependsOn: ['nope'] } as SchemaOp], provider: 'temporal' })).rejects.toThrow()
  })

  it('bootstrap token: expiry, tampering, wrong secret, single use', async () => {
    const { run } = await approve([{ ...OPS[0]!, id: 'students2', module: { id: 'students2', name: 'S2', fields: [] } } as SchemaOp])
    const base = { id: run.execution_id, ws, user: owner, hash: run.plan_hash }
    const tok = await signBootstrapToken(SECRET, base, clock)
    expect((await verifyBootstrapToken(SECRET, tok, clock)).scope).toBe('run.claim')
    await expect(verifyBootstrapToken(SECRET, tok, clock + 11 * 60_000)).rejects.toMatchObject({ code: 'invalid_token' })
    await expect(verifyBootstrapToken('another-secret-another-secret-another!', tok, clock)).rejects.toMatchObject({ code: 'invalid_token' })
    const [h, p, s] = tok.split('.')
    const forged = `${h}.${btoa(JSON.stringify({ ...JSON.parse(atob(p!.replace(/-/g, '+').replace(/_/g, '/'))), ws: 'other' })).replace(/=+$/, '')}.${s}`
    await expect(verifyBootstrapToken(SECRET, forged, clock)).rejects.toMatchObject({ code: 'invalid_token' })
    const claimed = await claimRun(d, SECRET, tok)
    expect(claimed.planHash).toBe(run.plan_hash)
    await expect(claimRun(d, SECRET, tok)).rejects.toMatchObject({ code: 'token_replayed' })
    await expect(signBootstrapToken('short', base)).rejects.toMatchObject({ code: 'signing_not_configured' })
  })

  it('actions need a claimed run, the exact hash, and belong to the stored plan; content comes from the database', async () => {
    const { run } = await approve()
    await expect(runApprovedAction(d, { runId: run.execution_id, actionId: 'students', planHash: run.plan_hash })).rejects.toMatchObject({ code: 'not_claimed' })
    await claimRun(d, SECRET, await signBootstrapToken(SECRET, { id: run.execution_id, ws, user: owner, hash: run.plan_hash }, clock))
    await expect(runApprovedAction(d, { runId: run.execution_id, actionId: 'students', planHash: 'f'.repeat(64) })).rejects.toMatchObject({ code: 'plan_changed' })
    await expect(runApprovedAction(d, { runId: run.execution_id, actionId: 'drop_everything', planHash: run.plan_hash })).rejects.toMatchObject({ code: 'action_not_approved' })
    await expect(runApprovedAction(d, { runId: 'run_unknown', actionId: 'students', planHash: run.plan_hash })).rejects.toMatchObject({ code: 'run_not_found' })
    // dependents before prerequisites are blocked, not executed
    expect((await runApprovedAction(d, { runId: run.execution_id, actionId: 'fees', planHash: run.plan_hash })).status).toBe('blocked')
  })

  it('a tampered stored plan is detected', async () => {
    const { run } = await approve([{ id: 'tamper', op: 'module.create', module: { id: 'tamper', name: 'T', fields: [] } }])
    await claimRun(d, SECRET, await signBootstrapToken(SECRET, { id: run.execution_id, ws, user: owner, hash: run.plan_hash }, clock))
    await db.q(`update public.execution_runs set plan = jsonb_set(plan, '{0,module,name}', '"Evil"') where execution_id = $1`, [run.execution_id])
    await expect(runApprovedAction(d, { runId: run.execution_id, actionId: 'tamper', planHash: run.plan_hash })).rejects.toMatchObject({ code: 'plan_tampered' })
  })

  it('inline runtime: executes via the same grant path, persists statuses, verifies, creates the automation disabled', async () => {
    const inlineOps = OPS.map((o) => (o.op === 'workflow.create' ? { ...o, workflow: { ...o.workflow, id: 'wf_inline' }, id: 'wf_inline' } : o)) as SchemaOp[]
    const { run } = await approve(inlineOps, 'inline')
    const done = await runInline(d, SECRET, run)
    expect(done.state).toBe('completed')
    expect(done.lifecycle).toBe('applied')
    const row = await status(run.execution_id)
    expect(row.action_status).toEqual({ students: { status: 'done' }, fees: { status: 'done' }, wf_inline: { status: 'done' } })
    const wf = await ownerRepo.getObject(ws, 'workflow', 'wf_inline')
    expect((wf.doc as { enabled: boolean }).enabled).toBe(false)
    const audit = await db.q<{ event: string }>('select event from public.execution_audit where run_id = $1 order by id', [run.execution_id])
    expect(audit.map((x) => x.event)).toEqual(expect.arrayContaining(['run.approved', 'run.claimed', 'run.completed']))
    await expect(runApprovedAction(d, { runId: run.execution_id, actionId: 'students', planHash: run.plan_hash })).rejects.toMatchObject({ code: 'run_finished' })
  })

  it('revoked permissions: removing the approving user stops execution and records the failure', async () => {
    const { run } = await approveRun(d, { userId: mgr, repo: new CrmRepository(rpcClient(db, { user: mgr })), workspaceId: ws, provider: 'temporal', ops: [{ id: 'late', op: 'module.create', module: { id: 'late', name: 'Late', fields: [] } }] })
    await claimRun(d, SECRET, await signBootstrapToken(SECRET, { id: run.execution_id, ws, user: mgr, hash: run.plan_hash }, clock))
    await db.q(`delete from public.workspace_members where workspace_id = $1 and user_id = $2`, [ws, mgr])
    const r = await runApprovedAction(d, { runId: run.execution_id, actionId: 'late', planHash: run.plan_hash })
    expect(r.status).toBe('failed')
    expect((await finishRun(d, { runId: run.execution_id, planHash: run.plan_hash })).lifecycle).toBe('failed')
    await expect(ownerRepo.getModule(ws, 'late')).rejects.toThrow()
  })

  it('cancelled or expired grants reject execution', async () => {
    const { run } = await approve([{ id: 'c1', op: 'module.create', module: { id: 'c1', name: 'C1', fields: [] } }])
    await claimRun(d, SECRET, await signBootstrapToken(SECRET, { id: run.execution_id, ws, user: owner, hash: run.plan_hash }, clock))
    await store.cancel(run.execution_id)
    await expect(runApprovedAction(d, { runId: run.execution_id, actionId: 'c1', planHash: run.plan_hash })).rejects.toMatchObject({ code: 'approval_revoked' })
    const e = await approve([{ id: 'e1', op: 'module.create', module: { id: 'e1', name: 'E1', fields: [] } }])
    await claimRun(d, SECRET, await signBootstrapToken(SECRET, { id: e.run.execution_id, ws, user: owner, hash: e.run.plan_hash }, clock))
    clock += 25 * 3600_000
    await expect(runApprovedAction(d, { runId: e.run.execution_id, actionId: 'e1', planHash: e.run.plan_hash })).rejects.toMatchObject({ code: 'grant_expired' })
  })

  it('browser roles cannot touch runs, tokens or checkpoints', async () => {
    for (const who of [{ user: owner }, 'anon'] as const) {
      const c = rpcClient(db, who)
      expect((await c.rpc('zedue_run_get', { p_run_id: 'x' })).error).toBeTruthy()
      expect((await c.rpc('zedue_run_claim', { p_jti: 'j', p_run_id: 'x' })).error).toBeTruthy()
      expect((await c.rpc('zedue_ckpt_get', { p_thread: 't', p_ns: '' })).error).toBeTruthy()
    }
    await expect(db.as({ user: owner }, (q) => q('select * from public.execution_runs'))).rejects.toThrow()
  })
})
