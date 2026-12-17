import { afterEach, describe, expect, it } from 'vitest'
import { decompose, agentsForClause, clausesOf } from '#/genius/core/decompose'
import { planCore, withOps, type CoreDeps } from '#/genius/core/core'
import { scopeShape } from '#/genius/core/scope'
import { ROSTER } from '#/genius/core/roster'
import { buildGenius } from '#/genius/plan/graph'
import { executePlan, type PlannedAction } from '#/genius/plan/dag'
import { configureLimits, limits, limitsFromEnv, resetLimits } from '#/genius/limits'
import { LIMITS, Blueprint } from '#/genius/blueprint/schema'
import { chunk, collect, mapLimit, paginate } from '#/lib/batch'
import { checkOps, type WorkspaceShape } from '#/server/genius/propose'
import { SchemaOpsBody, type SchemaOp } from '#/server/genius/schemaOps'

afterEach(() => resetLimits())

const COMPOUND = 'Create Accounts and Deals modules linked together. Keep the account status in sync with its deal stage with a data flow. Add an automation that reminds owners of stale deals. Add the following records to accounts: Acme and Globex. Then verify the flows and give me a report.'

describe('Genius Core: the request becomes agent tasks with dependencies', () => {
  it('names the agents a clause calls for', () => {
    expect(agentsForClause('Create Accounts and Deals modules linked together')).toEqual(['schema'])
    expect(agentsForClause('Keep the account status in sync with its deal stage with a data flow')).toEqual(['dataflow'])
    expect(agentsForClause('Add an automation that reminds owners of stale deals')).toEqual(['automation'])
    expect(agentsForClause('Add the following records to accounts: Acme and Globex')).toContain('data')
    expect(agentsForClause('verify the flows')).toEqual(['verification'])
    expect(agentsForClause('give me a report')).toEqual(['reporting'])
    expect(agentsForClause('dry run the payment flow')).toEqual(['testing'])
    expect(agentsForClause('show analytics for conversion by month')).toEqual(['analytics'])
    expect(agentsForClause('send the invoice through Stripe')).toContain('integration')
    expect(agentsForClause('add a Phone field to Students')).toEqual(['struct'])
    // a dashboard that is being BUILT is schema work, not an analysis or a report
    expect(agentsForClause('create a sales report dashboard')).toEqual(['schema'])
  })

  it('splits the compound request into one task per agent, ordered by what builds on what', () => {
    const tasks = decompose(COMPOUND)
    expect(tasks.map((t) => t.agent)).toEqual(['schema', 'dataflow', 'automation', 'data', 'verification', 'reporting'])
    const dep = (a: string) => tasks.find((t) => t.agent === a)!.dependsOn
    expect(dep('schema')).toEqual([])
    expect(dep('dataflow')).toEqual(['task_schema'])
    expect(dep('data')).toEqual(['task_schema'])
    expect([...dep('verification')].sort()).toEqual(['task_automation', 'task_data', 'task_dataflow'])
    expect(dep('reporting')).toEqual(['task_verification'])
    // deterministic: the same words always give the same tasks
    expect(decompose(COMPOUND)).toEqual(tasks)
  })

  it('a list inside one job stays one job; a single-job request is one task', () => {
    expect(decompose('Create Accounts, Deals and Contacts modules').map((t) => t.agent)).toEqual(['schema'])
    expect(clausesOf('Create X. Then add Y; and verify Z').length).toBe(3)
    expect(decompose('what is a pipeline?')).toEqual([])
  })

  it('every agent in the roster has one job: plan agents name their operations, read agents a capability', () => {
    for (const a of ROSTER) {
      if (a.mode === 'plan') expect(a.ops.length).toBeGreaterThan(0)
      if (a.mode === 'read') expect(a.capability).toBeTruthy()
    }
    const owners = ROSTER.flatMap((a) => a.ops)
    expect(new Set(owners).size).toBe(owners.length) // no operation has two owners
  })
})

const shape = (...ids: string[]): WorkspaceShape => ({ modules: ids.map((id) => ({ id, name: id, fields: [{ id: 'name', label: 'Name', type: 'shortText' }] })) })
const mod = (id: string, name = id): SchemaOp => ({ id, op: 'module.create', module: { id, name, fields: [{ id: 'name', label: 'Name', type: 'shortText' }] } })

describe('Genius Core: delegation, scope, combination, self-repair (no database)', () => {
  const deps = (over: Partial<CoreDeps> & { script: (agent: string, fix: boolean) => SchemaOp[] }): CoreDeps & { asked: string[] } => {
    const asked: string[] = []
    return {
      permissions: ['schema.manage', 'workflows.manage', 'records.create'], shape: shape(), asked,
      propose: async (a: Parameters<CoreDeps['propose']>[0]) => { const agent = a.scope?.agent ?? 'whole'; asked.push(`${agent}${a.scope?.fix ? '+fix' : ''}`); return over.script(agent, !!a.scope?.fix).filter((o) => !a.scope || a.scope.allow.includes(o.op)) },
      ...over,
    } as never
  }

  it('without a compound request the single proposal step is used as it always was', async () => {
    const d = deps({ script: () => [mod('a')] })
    const p = await planCore('Create an Accounts module', d, checkOps)
    expect(p.delegated).toBe(false)
    expect(d.asked).toEqual(['whole'])
    expect(p.ops.map((o) => o.id)).toEqual(['a'])
  })

  it('later agents see what earlier agents create; operations are combined into one plan with unique ids', async () => {
    const seen: string[][] = []
    const d = deps({ script: (agent) => (agent === 'Schema agent' ? [mod('accounts'), mod('deals')] : agent === 'Automation agent' ? [{ id: 'accounts', op: 'workflow.create', workflow: { id: 'w', moduleId: 'deals', name: 'W', trigger: { type: 'record_created' }, actions: [] } } as SchemaOp] : []) })
    const base = d.propose
    d.propose = async (a: Parameters<CoreDeps['propose']>[0]) => { seen.push(a.shape.modules.map((m) => m.id)); return base(a) }
    const p = await planCore('Create Accounts and Deals modules. Add an automation that reminds owners.', d, checkOps)
    expect(p.delegated).toBe(true)
    expect(seen[1]).toEqual(['accounts', 'deals'])
    // the automation agent reused the id "accounts": it was renamed, not allowed to overwrite the module
    expect(new Set(p.ops.map((o) => o.id)).size).toBe(p.ops.length)
    expect(p.issues).toEqual([])
  })

  it('permission is checked before an agent is asked: a missing permission means no call, a report, and no operations from that agent', async () => {
    const d = deps({ permissions: ['schema.manage'], script: (agent) => (agent === 'Schema agent' ? [mod('accounts')] : [{ id: 'w', op: 'workflow.create', workflow: { id: 'w', moduleId: 'accounts', name: 'W', trigger: { type: 'record_created' }, actions: [] } } as SchemaOp]) })
    const p = await planCore('Create an Accounts module. Add an automation that reminds owners.', d, checkOps)
    expect(d.asked).toEqual(['Schema agent'])
    expect(p.reports.find((r) => r.agent === 'automation')).toMatchObject({ status: 'denied' })
    expect(p.ops.map((o) => o.op)).toEqual(['module.create'])
  })

  it('a task that builds on a denied one is blocked, not guessed', async () => {
    const d = deps({ permissions: ['workflows.manage', 'records.create'], script: () => [] })
    const p = await planCore('Create an Accounts module. Keep status in sync with a data flow.', d, checkOps)
    expect(p.reports.find((r) => r.agent === 'schema')?.status).toBe('denied')
    expect(p.reports.find((r) => r.agent === 'dataflow')?.status).toBe('blocked')
  })

  it('a plan that fails the whole-plan check is repaired once by the agent that owns the faulty operation; if it is still faulty it is reported as a problem', async () => {
    const good = { id: 'f', op: 'field.add', moduleId: 'accounts', field: { id: 'phone', label: 'Phone', type: 'phone' } } as SchemaOp
    const bad = { id: 'f', op: 'field.add', moduleId: 'ghost', field: { id: 'phone', label: 'Phone', type: 'phone' } } as SchemaOp
    const fixed = deps({ shape: shape('accounts'), script: (agent, fix) => (agent === 'Struct agent' ? [fix ? good : bad] : []) })
    const ok = await planCore('Add a Phone field to Accounts. Then give me a report.', fixed, checkOps)
    expect(fixed.asked).toEqual(['Struct agent', 'Struct agent+fix'])
    expect(ok.issues).toEqual([])
    expect(ok.ops).toEqual([good])
    const stuck = deps({ shape: shape('accounts'), script: (agent) => (agent === 'Struct agent' ? [bad] : []) })
    const no = await planCore('Add a Phone field to Accounts. Then give me a report.', stuck, checkOps)
    expect(no.issues[0]).toMatchObject({ opId: 'f' })
    expect(no.reports.find((r) => r.agent === 'struct')?.status).toBe('failed')
  })

  it('an integration that is not connected is reported and nothing is planned for it', async () => {
    const d = deps({ script: () => [], capabilities: { read: async () => '', integration: { detect: () => ({ provider: 'stripe', scopes: ['charges'] }), check: async () => ({ connected: false, status: 'not_connected', missingScopes: ['charges'] }) } } })
    const p = await planCore('Create an Accounts module and send the invoices through Stripe.', d, checkOps)
    expect(p.reports.find((r) => r.agent === 'integration')).toMatchObject({ status: 'blocked' })
  })

  it('withOps shows later agents the modules and fields that earlier operations add', () => {
    const s = withOps(shape('a'), [mod('b'), { id: 'x', op: 'field.add', moduleId: 'a', field: { id: 'age', label: 'Age', type: 'number' } } as SchemaOp])
    expect(s.modules.map((m) => m.id)).toEqual(['a', 'b'])
    expect(s.modules[0]!.fields.map((f) => f.id)).toEqual(['name', 'age'])
  })
})

describe('Genius routes a request that mixes changes and reading to Core, never to the read agent alone', () => {
  it('"create ... then verify the flows and report" plans the changes (awaiting approval); a pure verify request still only reads', async () => {
    const reads: string[] = []
    const g = buildGenius({
      hasModules: true, knownNames: ['Accounts'],
      capabilities: { read: async (c) => { reads.push(c); return 'ok' } },
      plan: async () => [{ id: 'm', type: 'module.create', workspaceId: 'w', input: {}, dependsOn: [], permissions: [], risk: 'low', sideEffects: 'internal', idempotencyKey: 'm' }],
      read: async () => 'read', authorize: () => true, run: async () => undefined,
    })
    const compound = await g.invoke({ request: COMPOUND, approved: false }, { configurable: { thread_id: 'core-1' } })
    expect(compound.route).toBe('write')
    expect(compound.lifecycle).toBe('awaiting_approval')
    expect(reads).toEqual([])
    const pure = await g.invoke({ request: 'verify the flows', approved: false }, { configurable: { thread_id: 'core-2' } })
    expect(pure.route).toBe('read')
    expect(reads).toEqual(['verify'])
  })
})

describe('no artificial ceilings: size is handled by batching, pages and bounded concurrency', () => {
  it('the ceilings are far above any real CRM, and can be changed by a deployment', () => {
    expect(limits().modules).toBeGreaterThanOrEqual(1000)
    expect(limits().fieldsPerModule).toBeGreaterThanOrEqual(1000)
    expect(limits().opsPerPlan).toBeGreaterThanOrEqual(5000)
    expect(LIMITS.modules).toBe(limits().modules)
    expect(limitsFromEnv({ GENIUS_LIMIT_WAVESIZE: '25', GENIUS_LIMIT_CONCURRENCY: 'x' })).toEqual({ waveSize: 25 })
    expect(() => configureLimits({ concurrency: 0 })).toThrow()
    expect(configureLimits({ concurrency: 3 }).concurrency).toBe(3)
  })

  it('a plan of 2000 operations and a module of 900 fields are accepted (they were refused above 100 and 200)', () => {
    const ops = Array.from({ length: 2000 }, (_, i) => mod(`m${i}`))
    expect(SchemaOpsBody.safeParse(ops).success).toBe(true)
    const wide = { id: 'wide', op: 'module.create', module: { id: 'wide', name: 'Wide', fields: Array.from({ length: 900 }, (_, i) => ({ id: `f${i}`, label: `F${i}`, type: 'shortText' })) } }
    expect(SchemaOpsBody.safeParse([wide]).success).toBe(true)
  })

  it('a blueprint is no longer refused for having more than 40 modules', () => {
    const r = Blueprint.safeParse({ modules: Array.from({ length: 41 }, (_, i) => ({ id: `m${i}` })) })
    const modulesIssue = !r.success && r.error.issues.find((i) => i.path[0] === 'modules' && i.code === 'too_big')
    expect(modulesIssue).toBeFalsy()
  })

  it('execution runs at most `concurrency` actions at once and still honours dependencies', async () => {
    const actions: PlannedAction[] = Array.from({ length: 40 }, (_, i) => ({ id: `a${i}`, type: 'x', workspaceId: 'w', input: {}, dependsOn: i >= 20 ? [`a${i - 20}`] : [], permissions: [], risk: 'low', sideEffects: 'internal', idempotencyKey: `k${i}` }))
    let live = 0, peak = 0
    const order: string[] = []
    const results = await executePlan(actions, { concurrency: 5, run: async (a) => { live++; peak = Math.max(peak, live); await new Promise((r) => setTimeout(r, 2)); live--; order.push(a.id) } })
    expect(results.every((r) => r.status === 'done')).toBe(true)
    expect(peak).toBeLessThanOrEqual(5)
    expect(order.indexOf('a25')).toBeGreaterThan(order.indexOf('a5'))
  })

  it('batch helpers: chunk, mapLimit keeps order and reports each failure, paginate walks every page', async () => {
    expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]])
    const r = await mapLimit([1, 2, 3, 4], 2, async (n) => { if (n === 3) throw new Error('x'); return n * 2 })
    expect(r.map((x) => x.status)).toEqual(['fulfilled', 'fulfilled', 'rejected', 'fulfilled'])
    const pages = [['a', 'b'], ['c'], ['d', 'e']]
    expect(await collect(paginate(async (c) => { const i = c ? Number(c) : 0; return { items: pages[i]!, next: i + 1 < pages.length ? String(i + 1) : null } }))).toEqual(['a', 'b', 'c', 'd', 'e'])
  })

  it('what the model sees of a large workspace is bounded; the modules the request names and links of them stay in full; validation still uses the whole workspace', () => {
    const big: WorkspaceShape = { modules: Array.from({ length: 800 }, (_, i) => ({ id: `mod_${i}`, name: `Module ${i}`, fields: Array.from({ length: 12 }, (_, j) => ({ id: `f${j}`, label: `Field ${j}`, type: 'shortText' })) })) }
    big.modules[3]!.fields.push({ id: 'owner', label: 'Owner', type: 'relationship', relation: { moduleId: 'mod_7', cardinality: 'many-to-one' } } as never)
    const s = scopeShape(big, 'add a phone field to Module 3', 20_000)
    expect(JSON.stringify(s.shape).length).toBeLessThan(40_000)
    expect(s.omitted).toBeGreaterThan(0)
    expect(s.shape.modules.find((m) => m.id === 'mod_3')!.fields.length).toBeGreaterThan(12)
    expect(s.shape.modules.find((m) => m.id === 'mod_7')!.fields.length).toBe(12) // linked, so shown in full
    expect(s.shape.modules.find((m) => m.id === 'mod_500')?.fields ?? []).toEqual([])
    expect(checkOps([{ id: 'x', op: 'field.add', moduleId: 'mod_500', field: { id: 'phone', label: 'Phone', type: 'phone' } } as SchemaOp], big)).toEqual([])
    expect(scopeShape(shape('a', 'b'), 'anything').omitted).toBe(0)
  })
})
