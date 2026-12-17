import { beforeEach, describe, expect, it } from 'vitest'
import { projectIdFor } from '#/genius/compiler/ids'
import { saveBlueprintDataFlows } from '#/genius/service/dataflowApply'
import { salvageBlueprint } from '#/genius/service/salvage'
import { Blueprint } from '#/genius/blueprint/schema'
import { validateBlueprint } from '#/genius/validation'
import { schoolBlueprint } from './fixtures/school'
import { ctxFor, resetWorld, TENANT, WS } from './helpers'

type Bp = Record<string, any>
const fresh = (): Bp => structuredClone(schoolBlueprint(projectIdFor(TENANT, WS), 'rev_x')) as Bp
const validate = (r: unknown) => validateBlueprint(r, ctxFor())
const flow = (id: string, s: [string, string], t: [string, string], extra: Bp = {}) => ({ id, source: { moduleId: s[0], fieldId: s[1] }, target: { moduleId: t[0], fieldId: t[1] }, ...extra })

describe('data flows in a design', () => {
  beforeEach(() => { resetWorld() })

  it('a design without data flows still parses (the key is optional) and compiles to none', () => {
    const bp = fresh()
    expect(Blueprint.safeParse(bp).success).toBe(true)
    const o = validate(bp)
    expect(o.report.ok).toBe(true)
    expect(o.apply?.dataFlows).toEqual([])
  })

  it('a valid flow between linked modules is accepted, listed as a change, and created switched off', () => {
    const bp = fresh()
    bp.dataFlows = [flow('first_name_to_guardian', ['students', 'first_name'], ['guardians', 'full_name'], { name: 'Student name to guardian', conflictPolicy: 'keep_existing' })]
    const o = validate(bp)
    expect(o.report.errors).toEqual([])
    const f = o.apply!.dataFlows
    expect(f).toHaveLength(1)
    expect(f[0]).toMatchObject({ id: 'first_name_to_guardian', name: 'Student name to guardian', config: { enabled: false, conflictPolicy: 'keep_existing', transform: 'none' } })
    expect(f[0].source.moduleId).not.toBe('students') // real store id, not the model's id
    const change = o.apply!.changes.find((c) => c.kind === 'dataflow')!
    expect(change).toMatchObject({ op: 'add', id: 'first_name_to_guardian' })
    expect(change.details?.join()).toMatch(/switched off/)
  })

  it('refuses a flow between modules with no relationship, a type mismatch, and a loop', () => {
    const bp = fresh()
    bp.dataFlows = [flow('no_link', ['attendance', 'status'], ['fines', 'reason'])]
    expect(validate(bp).report.errors.map((e) => e.code)).toContain('DATAFLOW_NO_LINK')
    bp.dataFlows = [flow('bad_type', ['fee_charges', 'settled'], ['students', 'date_of_birth'])]
    expect(validate(bp).report.errors.some((e) => e.code === 'DATAFLOW_INVALID' && /Type mismatch/.test(e.message))).toBe(true)
    bp.dataFlows = [flow('a_to_b', ['students', 'first_name'], ['guardians', 'full_name']), flow('b_to_a', ['guardians', 'full_name'], ['students', 'first_name'])]
    expect(validate(bp).report.errors.some((e) => /Circular flow/.test(e.message))).toBe(true)
    bp.dataFlows = [flow('into_calc', ['students', 'first_name'], ['students', 'last_name']).valueOf(), flow('into_calc', ['students', 'first_name'], ['students', 'admission_no'])]
    expect(validate(bp).report.errors.some((e) => e.code === 'DATAFLOW_DUPLICATE')).toBe(true)
  })

  it('refuses a flow that writes into a calculated field', () => {
    const bp = fresh()
    bp.dataFlows = [flow('into_calc', ['fee_charges', 'description'], ['students', 'total_fees'])]
    expect(validate(bp).report.errors.some((e) => e.code === 'DATAFLOW_INVALID' && /calculated or generated/.test(e.message))).toBe(true)
  })

  it('salvage sets aside only the broken flow and keeps the good one', () => {
    const bp = fresh()
    bp.dataFlows = [flow('good', ['students', 'first_name'], ['guardians', 'full_name']), flow('no_link', ['attendance', 'status'], ['fines', 'reason'])]
    const s = salvageBlueprint(bp, validate)!
    expect(s.outcome.report.ok).toBe(true)
    expect(s.omitted.map((o) => `${o.kind}:${o.id}`)).toEqual(['data flow:no_link'])
    expect(s.outcome.apply!.dataFlows.map((f) => f.id)).toEqual(['good'])
  })

  it('saves each flow switched off through the Data Flow adapter, and reports what happened to each', async () => {
    const bp = fresh()
    bp.dataFlows = [flow('f1', ['students', 'first_name'], ['guardians', 'full_name'])]
    const flows = validate(bp).apply!.dataFlows
    // no server in a test: the adapter falls back to browser storage, the same way the canvas does
    const unavailable = Object.assign(new Error('offline'), { status: 503, data: { code: 'setup_required' } })
    const saved = await saveBlueprintDataFlows(WS, flows, { call: async () => { throw unavailable } })
    expect(saved).toHaveLength(1)
    expect(saved[0]).toMatchObject({ name: flows[0].name })
    expect(saved[0].stored).toBe('browser')
    const { defaultAdapter } = await import('#/builders/DataFlow/model/adapter')
    {
      const m = defaultAdapter().getMappings().find((x) => x.id === saved[0].id)!
      expect(m).toBeTruthy()
      expect(m.enabled).toBe(false)
      expect(m.status).not.toBe('active')
    }
  })
})
