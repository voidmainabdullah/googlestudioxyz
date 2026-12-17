import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { CrmRepository } from '#/server/crm/repository'
import { RunStore, type GrantDeps } from '#/server/execution/grants'
import type { ExecutionProvider } from '#/server/execution/provider'
import { handleGeniusExecute, type ExecuteDeps, type GeniusExecuteBody } from '#/server/genius/execute'
import { geminiProposeModel, proposeOps, type ProposeModel } from '#/server/genius/propose'
import type { SchemaOp } from '#/server/genius/schemaOps'
import { createTestDb, rpcClient, type TestDb } from './harness'

/**
 * FIXTURE-BASED: the model is a deterministic fixture that returns the JSON a good model would return for each message. These
 * tests prove the plumbing (routing, validation, DAG, approval, grants, persistence, read-back, reporting), NOT that a live
 * model produces these plans. The live-model suite at the bottom runs only when GEMINI_API_KEY is set.
 */
const f = (id: string, label: string, type: string, extra: Record<string, unknown> = {}) => ({ id, label, type, ...extra })
const status = (id: string, label: string, opts: string[]) => f(id, label, 'dropdown', { options: opts.map((o) => ({ id: o.toLowerCase(), label: o })) })
const rel = (id: string, label: string, moduleId: string) => f(id, label, 'relationship', { relation: { moduleId, cardinality: 'many-to-one' } })

const ACADEMY_REQUEST = 'Create an Academy CRM with Students, Fees, Attendance and Expenses modules, a dashboard, and three disabled automations. Keep all automations disabled.'
const OPS: SchemaOp[] = [
  { id: 'wf_late', op: 'workflow.create', workflow: { id: 'wf_late', moduleId: 'fees', name: 'Late fee notification', trigger: { type: 'status_changed', fieldId: 'fee_status', value: 'overdue' }, actions: [{ id: 'a1', type: 'notify', message: 'Fee overdue' }] } },
  { id: 'dash', op: 'dashboard.create', dashboard: { id: 'academy', name: 'Academy', widgets: [
    { id: 'w1', type: 'count', title: 'Total Students', moduleId: 'students' },
    { id: 'w2', type: 'metric', title: 'Collected Fees', moduleId: 'fees', fieldId: 'amount', agg: 'sum', filters: [{ id: 'x', fieldId: 'fee_status', op: 'equals', value: 'paid' }] },
    { id: 'w3', type: 'metric', title: 'Outstanding Fees', moduleId: 'fees', fieldId: 'amount', agg: 'sum', filters: [{ id: 'x', fieldId: 'fee_status', op: 'not_equals', value: 'paid' }] },
    { id: 'w4', type: 'metric', title: 'Overdue Fees', moduleId: 'fees', fieldId: 'amount', agg: 'sum', filters: [{ id: 'x', fieldId: 'fee_status', op: 'equals', value: 'overdue' }] },
    { id: 'w5', type: 'metric', title: 'Total Expenses', moduleId: 'expenses', fieldId: 'amount', agg: 'sum' },
    { id: 'w6', type: 'calculation', title: 'Estimated Net Profit', moduleId: 'fees', fieldId: 'amount', expenseFieldId: 'amount', definition: 'Collected fees minus total expenses' },
    { id: 'w7', type: 'percentage', title: 'Attendance Rate', moduleId: 'attendance', fieldId: 'att_status', definition: '(Present + Late) / recorded sessions' },
  ] } },
  { id: 'wf_paid', op: 'workflow.create', workflow: { id: 'wf_paid', moduleId: 'fees', name: 'Fee payment confirmation', trigger: { type: 'status_changed', fieldId: 'fee_status', value: 'paid' }, actions: [{ id: 'a1', type: 'notify', message: 'Payment received' }] } },
  { id: 'wf_welcome', op: 'workflow.create', workflow: { id: 'wf_welcome', moduleId: 'students', name: 'New student welcome', trigger: { type: 'record_created' }, actions: [{ id: 'a1', type: 'notify', message: 'Welcome' }] } },
  { id: 'attendance', op: 'module.create', module: { id: 'attendance', name: 'Attendance', fields: [rel('student', 'Student', 'students'), f('date', 'Date', 'date'), f('class', 'Class', 'shortText'), status('att_status', 'Attendance Status', ['Present', 'Absent', 'Late'])] } },
  { id: 'expenses', op: 'module.create', module: { id: 'expenses', name: 'Expenses', fields: [f('category', 'Category', 'shortText'), f('amount', 'Amount', 'number'), f('date', 'Date', 'date'), f('description', 'Description', 'longText')] } },
  { id: 'fees', op: 'module.create', module: { id: 'fees', name: 'Fees', fields: [rel('student', 'Student', 'students'), f('amount', 'Amount', 'number'), f('due', 'Due Date', 'date'), f('paid_on', 'Payment Date', 'date'), status('fee_status', 'Fee Status', ['Paid', 'Pending', 'Overdue'])] } },
  { id: 'students', op: 'module.create', module: { id: 'students', name: 'Students', fields: [f('name', 'Name', 'shortText'), f('email', 'Email', 'email'), f('phone', 'Phone', 'phone'), f('course', 'Course', 'shortText'), f('admitted', 'Admission Date', 'date'), status('status', 'Status', ['Active', 'Inactive'])] } },
]


const SECRET = 'test-signing-secret-0123456789abcdef-xyz'
const PHONE: SchemaOp[] = [{ id: 'pp', op: 'field.add', moduleId: 'students', field: f('parent_phone', 'Parent Phone', 'phone') }]
const AUTOMATION: SchemaOp[] = [{ id: 'wf_paid_email', op: 'workflow.create', workflow: { id: 'wf_paid_email', moduleId: 'fees', name: 'Fee paid confirmation', trigger: { type: 'status_changed', fieldId: 'fee_status', value: 'paid' }, actions: [{ id: 'a1', type: 'notify', message: 'Prepared confirmation email' }] } }]

describe('Genius execute: free text -> proposal -> approval -> grant -> database (model fixture)', () => {
  let db: TestDb
  let owner: string, other: string
  let repo: CrmRepository, otherRepo: CrmRepository
  let store: RunStore
  let grants: GrantDeps
  let proposals = 0
  const fixtures = new Map<string, unknown>()
  const model: ProposeModel = async (messages) => {
    proposals++
    const last = messages[messages.length - 1]!.content
    const hit = [...fixtures].find(([k]) => last.includes(k))
    return { content: hit ? (typeof hit[1] === 'string' ? hit[1] : JSON.stringify(hit[1])) : '[]' }
  }
  const ws = 'ws_academy'
  const started: unknown[] = []
  const fakeTemporal = (opts: { fail?: boolean } = {}): ExecutionProvider => ({ name: 'temporal', cancel: async () => {}, start: async (r) => { if (opts.fail) throw new Error('temporal down'); started.push(r.payload); return { providerExecutionId: `exec-${started.length}` } } })
  const shape = async () => ({ modules: ((await repo.snapshot(ws)).modules ?? []).map((m) => ({ id: m.id, name: m.name, fields: (m.fields as unknown as { id: string; label: string; type: string }[]) })) })
  const deps = async (over: Partial<ExecuteDeps> = {}, r = repo, userId = owner): Promise<ExecuteDeps> => {
    const s = await shape()
    return { repo: r, userId, grants, secret: SECRET, hasModules: s.modules.length > 0, knownNames: s.modules.map((m) => m.name), answer: async () => 'read answer', propose: (req, history) => proposeOps({ request: req, history, shape: s, model }), runtime: { wanted: 'inline' }, ...over }
  }
  const run = async (body: Partial<GeniusExecuteBody> & { request: string }, over: Partial<ExecuteDeps> = {}) => handleGeniusExecute(await deps(over), { workspaceId: ws, ...body })
  const mods = async () => ((await repo.snapshot(ws)).modules ?? []).map((m) => m.id).sort()
  const runRow = async (id: string) => (await db.q<{ state: string; lifecycle: string; plan_hash: string; action_status: Record<string, { status: string }>; provider: string; provider_execution_id: string }>('select state, lifecycle, plan_hash, action_status, provider, provider_execution_id from public.execution_runs where execution_id = $1', [id]))[0]!

  beforeAll(async () => {
    db = await createTestDb()
    owner = await db.addUser('owner@example.com'); other = await db.addUser('other@example.com')
    repo = new CrmRepository(rpcClient(db, { user: owner }))
    otherRepo = new CrmRepository(rpcClient(db, { user: other }))
    await repo.ensurePersonalWorkspace(ws, 'Academy')
    store = new RunStore(rpcClient(db, 'service_role'))
    grants = { store, repoFor: (u) => new CrmRepository(rpcClient(db, { user: u })) }
    fixtures.set('Create an Academy CRM', OPS)
  }, 120_000)
  afterAll(async () => db?.close())

  it('Academy: proposal changes nothing; approving the exact plan builds everything; run is persisted and verified', async () => {
    const proposed = await run({ request: ACADEMY_REQUEST })
    expect(proposed.lifecycle).toBe('awaiting_approval')
    expect(proposed.ops).toHaveLength(OPS.length)
    expect(proposed.planHash).toHaveLength(64)
    expect(proposed.actions.find((a) => a.id === 'fees')?.dependsOn).toEqual(['students'])
    expect(proposed.actions.find((a) => a.id === 'dash')?.dependsOn.sort()).toEqual(['attendance', 'expenses', 'fees', 'students'])
    expect(await mods()).toEqual([])

    const r = await run({ request: ACADEMY_REQUEST, ops: proposed.ops, planHash: proposed.planHash, approved: true })
    expect(r.lifecycle).toBe('applied')
    expect(r.response).toContain('Nothing is published')
    expect(r.actions.every((a) => a.status === 'done')).toBe(true)
    expect(await mods()).toEqual(['attendance', 'expenses', 'fees', 'students'])
    const m = Object.fromEntries(((await repo.snapshot(ws)).modules ?? []).map((x) => [x.id, x])) as unknown as Record<string, { fields: { id: string; relation?: { moduleId: string } }[] }>
    expect(m.students!.fields.map((x) => x.id)).toEqual(['name', 'email', 'phone', 'course', 'admitted', 'status'])
    expect(m.fees!.fields.find((x) => x.id === 'student')?.relation?.moduleId).toBe('students')
    expect(m.attendance!.fields.find((x) => x.id === 'student')?.relation?.moduleId).toBe('students')
    expect(((await repo.getObject(ws, 'dashboard', 'academy')).doc as { widgets: unknown[] }).widgets).toHaveLength(7)
    for (const id of ['wf_welcome', 'wf_paid', 'wf_late']) expect(((await repo.getObject(ws, 'workflow', id)).doc as { enabled: boolean }).enabled).toBe(false)
    const row = await runRow(r.runId!)
    expect(row).toMatchObject({ state: 'completed', lifecycle: 'applied', provider: 'inline', plan_hash: proposed.planHash })
    expect(Object.values(row.action_status).every((s) => s.status === 'done')).toBe(true)
  })

  it('approval is bound to the reviewed plan: changed ops are refused and nothing runs', async () => {
    const before = (await db.q('select 1 from public.execution_runs')).length
    const tampered = [...PHONE, { id: 'extra', op: 'module.create', module: { id: 'extra', name: 'Extra', fields: [] } } as SchemaOp]
    const { planHash } = await run({ request: 'add parent phone to students', ops: PHONE })
    await expect(run({ request: 'add parent phone to students', ops: tampered, planHash, approved: true })).rejects.toMatchObject({ code: 'plan_changed' })
    expect((await db.q('select 1 from public.execution_runs')).length).toBe(before)
    expect(await mods()).not.toContain('extra')
  })

  const PHRASES = [
    'In my existing Students module, create a new field named Parent Phone with field type Phone.',
    "bro parent's or guardian phone field add kr students me",
    'students mein parent ka phone number ka field add karo',
    'طلباء میں والدین کا فون نمبر فیلڈ شامل کریں',
  ]
  for (const phrase of PHRASES) {
    it(`field request "${phrase.slice(0, 40)}" -> one field.add on the existing module (no new module)`, async () => {
      fixtures.set(phrase, PHONE)
      const p = await run({ request: phrase })
      expect(p.route).toBe('write')
      expect(p.ops).toEqual(PHONE)
      const r = await run({ request: phrase, ops: p.ops, planHash: p.planHash, approved: true })
      expect(r.lifecycle).toBe('applied')
      const m = (await repo.snapshot(ws)).modules!.find((x) => x.id === 'students') as unknown as { fields: { id: string }[] }
      expect(m.fields.filter((x) => x.id === 'parent_phone')).toHaveLength(1)
      expect(await mods()).toEqual(['attendance', 'expenses', 'fees', 'students'])
    })
  }

  it('context-dependent follow-up "add nh hwa" uses the recent conversation', async () => {
    fixtures.set('Recent conversation', PHONE)
    const history = ['user: bro parent phone field add kr students me', 'assistant: Parent Phone could not be added (the field name was already taken).']
    const before = proposals
    const p = await run({ request: 'add nh hwa', history })
    expect(proposals).toBe(before + 1)
    expect(p.route).toBe('write')
    expect(p.ops?.[0]).toMatchObject({ op: 'field.add', moduleId: 'students' })
    expect(await mods()).toHaveLength(4) // no unnecessary new module
  })

  it('read-only analytics never call the model proposer and never run anything', async () => {
    const before = proposals
    const r = await run({ request: 'Analyze my Students and Fees data. Tell me total students, total fees collected, outstanding fees and overdue fees. Do not modify anything.', approved: true })
    expect(r.route).toBe('read')
    expect(r.response).toBe('read answer')
    expect(proposals).toBe(before)
  })

  it('disabled fee automation: proposed, approved, stored disabled, no email path', async () => {
    const req = "Whenever a student's fee becomes fully paid, prepare a confirmation email for that student. Keep the automation disabled until I approve it."
    fixtures.set('fee becomes fully paid', AUTOMATION)
    const p = await run({ request: req })
    const r = await run({ request: req, ops: p.ops, planHash: p.planHash, approved: true })
    expect(r.lifecycle).toBe('applied')
    const wf = (await repo.getObject(ws, 'workflow', 'wf_paid_email')).doc as { enabled: boolean; trigger: { fieldId: string } }
    expect(wf.enabled).toBe(false)
    expect(wf.trigger.fieldId).toBe('fee_status')
  })

  it('multi-intent request: one plan, modules before the automations that need them', async () => {
    const req = 'add a Scholarships module and also prepare a disabled automation when a scholarship is created'
    fixtures.set('Scholarships module', [
      { id: 'wf_s', op: 'workflow.create', workflow: { id: 'wf_s', moduleId: 'scholarships', name: 'Scholarship created', trigger: { type: 'record_created' }, actions: [] } },
      { id: 'scholarships', op: 'module.create', module: { id: 'scholarships', name: 'Scholarships', fields: [f('title', 'Title', 'shortText')] } },
    ])
    const p = await run({ request: req })
    expect(p.actions.find((a) => a.id === 'wf_s')?.dependsOn).toEqual(['scholarships'])
    const r = await run({ request: req, ops: p.ops, planHash: p.planHash, approved: true })
    expect(r.lifecycle).toBe('applied')
  })

  it('malformed, incomplete and mis-referenced model proposals are rejected before anything is approved', async () => {
    const ask = 'Create a Courses module with a title field'
    fixtures.set('Courses module', 'sorry I cannot do that {')
    await expect(run({ request: ask })).rejects.toMatchObject({ code: 'proposal_invalid' })
    fixtures.set('Courses module', [{ id: 'x', op: 'module.create' }])
    await expect(run({ request: ask })).rejects.toMatchObject({ code: 'proposal_invalid' })
    fixtures.set('Courses module', [{ id: 'x', op: 'field.add', moduleId: 'courses', field: f('a', 'A', 'shortText') }])
    await expect(run({ request: ask })).rejects.toMatchObject({ code: 'proposal_unknown_module' })
    expect(await mods()).not.toContain('courses')
  })

  it('a failed prerequisite blocks only its dependents; unrelated work applies; the report is truthful', async () => {
    const ops: SchemaOp[] = [
      { id: 'bad', op: 'field.add', moduleId: 'ghost', field: f('x', 'X', 'shortText') },
      { id: 'dep', op: 'workflow.create', dependsOn: ['bad'], workflow: { id: 'wf_dep', moduleId: 'fees', name: 'Dependent', trigger: { type: 'record_created' }, actions: [] } },
      { id: 'ok', op: 'field.add', moduleId: 'expenses', field: f('receipt', 'Receipt', 'shortText') },
    ]
    const r = await run({ request: 'add a receipt field to expenses and some more', ops, approved: true })
    expect(Object.fromEntries(r.actions.map((a) => [a.id, a.status]))).toEqual({ bad: 'failed', dep: 'blocked', ok: 'done' })
    expect(r.response).toContain('Partly applied')
    expect(r.lifecycle).toBe('failed')
    const row = await runRow(r.runId!)
    expect(row.state).toBe('failed')
    expect(row.action_status.ok!.status).toBe('done')
  })

  it('duplicate submission of the same approved plan creates no duplicates', async () => {
    const ops: SchemaOp[] = [{ id: 'dupmod', op: 'module.create', module: { id: 'dupmod', name: 'Dup', fields: [f('a', 'A', 'shortText')] } }]
    const a = await run({ request: 'add dup module', ops, approved: true })
    const b = await run({ request: 'add dup module', ops, approved: true })
    expect([a.lifecycle, b.lifecycle]).toEqual(['applied', 'applied'])
    const m = (await repo.snapshot(ws)).modules!.filter((x) => x.id === 'dupmod')
    expect(m).toHaveLength(1)
  })

  it('a user outside the workspace cannot approve or execute anything in it', async () => {
    await expect(handleGeniusExecute(await deps({}, otherRepo, other), { workspaceId: ws, request: 'x', ops: PHONE, approved: true })).rejects.toMatchObject({ status: 404 })
  })

  it('Temporal runtime: starts exactly once, passes only a claim token and the plan hash, never user credentials; duplicates do not restart', async () => {
    started.length = 0
    const ops: SchemaOp[] = [{ id: 'tmod', op: 'module.create', module: { id: 'tmod', name: 'T', fields: [] } }]
    const over = { runtime: { wanted: 'temporal' as const }, providers: { temporal: fakeTemporal() } }
    const a = await run({ request: 'add t module', ops, approved: true }, over)
    expect(a.lifecycle).toBe('applying')
    expect(a.runtime).toBe('temporal')
    expect(started).toHaveLength(1)
    const payload = started[0] as { bootstrapToken: string; planHash: string; runId: string }
    expect(JSON.stringify(payload)).not.toMatch(/service_role|apikey|cookie|access_token|eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9\.eyJzdWIiOiJ/)
    expect(Object.keys(payload).sort()).toEqual(['actions', 'bootstrapToken', 'planHash', 'runId', 'workspaceId'])
    expect(payload.planHash).toBe(a.planHash)
    expect((await runRow(a.runId!)).provider_execution_id).toBe('exec-1')
    expect(await mods()).not.toContain('tmod') // nothing executed by the starter itself
    const b = await run({ request: 'add t module', ops, approved: true }, over)
    expect(b.runId).toBe(a.runId)
    expect(started).toHaveLength(1)
  })

  it('a failed runtime start cancels the run and does not fall back to another provider', async () => {
    started.length = 0
    const ops: SchemaOp[] = [{ id: 'fmod', op: 'module.create', module: { id: 'fmod', name: 'F', fields: [] } }]
    await expect(run({ request: 'add f module', ops, approved: true }, { runtime: { wanted: 'temporal' }, providers: { temporal: fakeTemporal({ fail: true }) } })).rejects.toMatchObject({ code: 'runtime_start_failed' })
    expect(await mods()).not.toContain('fmod')
    const rows = await db.q<{ state: string }>(`select state from public.execution_runs where plan->0->>'id' = 'fmod'`)
    expect(rows.map((r) => r.state)).toEqual(['cancelled'])
  })
})

describe.skipIf(!process.env.GEMINI_API_KEY)('LIVE MODEL (only runs with GEMINI_API_KEY): the real provider proposes valid ops', () => {
  it('turns the Academy request into a valid, acyclic plan', async () => {
    const ai = { apiKey: process.env.GEMINI_API_KEY!, model: process.env.GEMINI_MODEL ?? 'gemini-2.5-flash' }
    const ops = await proposeOps({ request: ACADEMY_REQUEST, shape: { modules: [] }, model: geminiProposeModel(ai as never) })
    expect(ops.some((o) => o.op === 'module.create')).toBe(true)
    expect(ops.filter((o) => o.op === 'workflow.create').length).toBeGreaterThanOrEqual(3)
  }, 120_000)
})
