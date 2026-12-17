import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { CrmRepository } from '#/server/crm/repository'
import { checkOps } from '#/server/genius/propose'
import { compileSchemaOps, runSchemaPlan, SchemaOpsBody, type SchemaOp } from '#/server/genius/schemaOps'
import { createTestDb, rpcClient, type TestDb } from './harness'

/** Genius Core can now build what the Studio Builder builds: forms, views, pipelines and formulas, through the same approval/verify layer. */
const f = (id: string, label: string, type: string, extra: Record<string, unknown> = {}) => ({ id, label, type, ...extra })
const OPS: SchemaOp[] = [
  { id: 'deals', op: 'module.create', module: { id: 'deals', name: 'Deals', fields: [f('title', 'Title', 'shortText'), f('amount', 'Amount', 'number'), f('stage', 'Stage', 'dropdown', { options: [{ id: 'open', label: 'Open' }, { id: 'won', label: 'Won' }] })] } },
  { id: 'form1', op: 'form.create', form: { id: 'deal_form', moduleId: 'deals', name: 'New deal', fieldIds: ['title', 'amount'] } },
  { id: 'view1', op: 'view.create', view: { id: 'big_deals', moduleId: 'deals', name: 'Big deals', type: 'table', fieldIds: ['title', 'amount'], filters: [{ fieldId: 'amount', op: 'gt', value: 1000 }] } },
  { id: 'pipe1', op: 'pipeline.create', pipeline: { id: 'deal_pipeline', moduleId: 'deals', name: 'Deal pipeline', stageFieldId: 'stage' } },
  { id: 'calc1', op: 'formula.create', moduleId: 'deals', field: { id: 'with_tax', label: 'With tax', expression: '{amount} * 1.2', resultType: 'number' } },
]

describe('Genius Core operations: forms, views, pipelines, formulas (Postgres)', () => {
  let db: TestDb
  let ws: string
  let repo: CrmRepository
  beforeAll(async () => {
    db = await createTestDb()
    const owner = await db.addUser('owner@example.com')
    repo = new CrmRepository(rpcClient(db, { user: owner }))
    ws = await repo.ensurePersonalWorkspace('ws_par', 'Parity')
  }, 120_000)
  afterAll(() => db?.close())

  it('parses, orders by dependency and applies all of them with database read-back', async () => {
    expect(SchemaOpsBody.safeParse(OPS).success).toBe(true)
    expect(checkOps(OPS, { modules: [] })).toEqual([])
    const actions = compileSchemaOps(OPS, ws)
    expect(actions.find((a) => a.id === 'form1')!.dependsOn).toEqual(['deals'])
    expect(actions.find((a) => a.id === 'view1')!.permissions).toEqual(['views.manage'])
    const r = await runSchemaPlan(repo, ws, actions)
    expect(r.results.map((x) => `${x.id}:${x.status}:${x.verified}`)).toEqual(['deals:done:true', 'form1:done:true', 'view1:done:true', 'pipe1:done:true', 'calc1:done:true'])
    expect(r.lifecycle).toBe('applied')
    const form = await repo.getObject(ws, 'form', 'deal_form')
    expect((form.doc as { published: boolean }).published).toBe(false)
    const pipe = await repo.getObject(ws, 'view', 'deal_pipeline')
    expect(pipe.doc).toMatchObject({ type: 'kanban', pipeline: true, groupByFieldId: 'stage' })
    const m = (await repo.getModule(ws, 'deals')) as unknown as { fields: { id: string; type: string }[] }
    expect(m.fields.find((x) => x.id === 'with_tax')?.type).toBe('formula')
  })

  it('running the same plan again changes nothing (idempotent)', async () => {
    const r = await runSchemaPlan(repo, ws, compileSchemaOps(OPS, ws))
    expect(r.lifecycle).toBe('applied')
    const m = (await repo.getModule(ws, 'deals')) as unknown as { fields: { id: string }[] }
    expect(m.fields.filter((x) => x.id === 'with_tax').length).toBe(1)
  })

  it('refuses a form, view or pipeline that uses a field that does not exist', () => {
    const shape = { modules: [{ id: 'deals', name: 'Deals', fields: [{ id: 'title', label: 'Title', type: 'shortText' }] }] }
    const bad: SchemaOp[] = [
      { id: 'a', op: 'form.create', form: { id: 'x', moduleId: 'deals', name: 'X', fieldIds: ['title', 'ghost'] } },
      { id: 'b', op: 'pipeline.create', pipeline: { id: 'y', moduleId: 'deals', name: 'Y', stageFieldId: 'nope' } },
    ]
    const issues = checkOps(bad, shape)
    expect(issues.map((i) => i.code)).toEqual(['proposal_unknown_field', 'proposal_unknown_field'])
    expect(issues[0].message).toContain('deals.ghost')
  })
})
