import { describe, expect, it } from 'vitest'
import { InMemoryLedger } from '#/genius/memory/memstrata'
import { recordAppliedPlan } from '#/server/genius/ledger'
import type { SchemaOp } from '#/server/genius/schemaOps'

const ops: SchemaOp[] = [
  { id: 'deals', op: 'module.create', module: { id: 'deals', name: 'Deals', fields: [{ id: 'stage', label: 'Stage', type: 'shortText' }] } },
  { id: 'flow', op: 'dataflow.create', flow: { id: 'f1', name: 'Stage sync', source: { objectId: 'deals', fieldId: 'stage' }, target: { objectId: 'deals', fieldId: 'stage' }, path: [], value: { kind: 'copy' } } } as unknown as SchemaOp,
  { id: 'on', op: 'dataflow.activate', flowId: 'f1' },
  { id: 'skipped', op: 'field.delete', moduleId: 'deals', fieldId: 'stage' },
]

describe('recordAppliedPlan', () => {
  it('writes only what was applied, with the run as provenance, and records activation as a newer truth', async () => {
    const l = new InMemoryLedger()
    const n = await recordAppliedPlan(l, 'w', ops, { runId: 'run_1', userId: 'u1', applied: new Set(['deals', 'flow', 'on']) })
    expect(n).toBe(3)
    const schema = (await l.query('w', { subject: 'module:deals', predicate: 'schema' }))[0]
    expect(schema).toMatchObject({ kind: 'schema', source: 'genius', sourceRef: 'run_1', actor: 'u1' })
    expect((await l.query('w', { subject: 'module:deals', predicate: 'field:stage' })).length).toBe(0) // the delete was not applied
    expect((await l.query('w', { predicate: 'dataflow:f1' }))[0].value).toMatchObject({ enabled: true })
    expect((await l.history('w', 'module:deals', 'dataflow:f1')).length).toBeGreaterThanOrEqual(2)
  })
  it('never throws when the ledger fails', async () => {
    const broken = { assert: async () => { throw new Error('down') }, retract: async () => { throw new Error('down') }, query: async () => [], history: async () => [] }
    await expect(recordAppliedPlan(broken, 'w', ops, { userId: 'u', applied: new Set(['deals']) })).resolves.toBe(0)
  })
})
