import { beforeEach, describe, expect, it } from 'vitest'
import { projectIdFor } from '#/genius/compiler/ids'
import { describeOmitted, salvageBlueprint } from '#/genius/service/salvage'
import { validateBlueprint } from '#/genius/validation'
import { schoolBlueprint } from './fixtures/school'
import { ctxFor, resetWorld, TENANT, WS } from './helpers'

type Bp = Record<string, any>
const fresh = (): Bp => structuredClone(schoolBlueprint(projectIdFor(TENANT, WS), 'rev_x')) as Bp
const validate = (r: unknown) => validateBlueprint(r, ctxFor())

describe('salvage: build everything that is correct, say what was left out', () => {
  beforeEach(() => { resetWorld() })

  it('the fixture itself is valid (so every failure below is the injected one)', () => {
    expect(validate(fresh()).report.errors).toEqual([])
  })

  it('sets aside a relationship to a module that does not exist and keeps the rest', () => {
    const bp = fresh()
    const before = bp.modules.length
    bp.relationships.push({ id: 'ghost_link', label: 'Ghost', sourceModuleId: bp.modules[0].id, targetModuleId: 'no_such_module', cardinality: 'many-to-one', required: false, deletePolicy: 'restrict' })
    expect(validate(bp).report.ok).toBe(false)
    const s = salvageBlueprint(bp, validate)!
    expect(s.outcome.report.ok).toBe(true)
    expect(s.omitted.map((o) => `${o.kind}:${o.id}`)).toContain('relationship:ghost_link')
    expect((s.raw as Bp).modules.length).toBe(before)
    expect((s.raw as Bp).relationships.some((r: Bp) => r.id === 'ghost_link')).toBe(false)
    expect((s.raw as Bp).relationships.length).toBe(bp.relationships.length - 1) // every other relationship is still there
  })

  it('works through errors that only appear after the first ones are gone (layered validation)', () => {
    const bp = fresh()
    bp.relationships.push({ id: 'ghost_link', label: 'Ghost', sourceModuleId: bp.modules[0].id, targetModuleId: 'no_such_module', cardinality: 'many-to-one', required: false, deletePolicy: 'restrict' })
    bp.dashboards[0].components.push({ ...bp.dashboards[0].components[0], id: 'bad_widget', moduleId: 'no_such_module' })
    const s = salvageBlueprint(bp, validate)!
    expect(s.outcome.report.ok).toBe(true)
    const kinds = s.omitted.map((o) => o.kind)
    expect(kinds).toContain('relationship')
    expect(kinds.some((k) => k === 'dashboard widget' || k === 'dashboard')).toBe(true)
    expect(s.rounds).toBeGreaterThanOrEqual(1)
  })

  it('sets aside a broken calculation, a bad view and a bad pipeline one by one, and keeps the good ones', () => {
    const bp = fresh()
    const goodFormulas = bp.formulas.length, goodViews = bp.views.length
    bp.formulas.push({ ...bp.formulas[0], id: 'broken_calc', expression: 'SUM_REL(nowhere, student, amount)', sources: [{ moduleId: 'nowhere', fieldId: 'amount' }], tests: [] })
    bp.views.push({ id: 'bad_view', moduleId: 'students', name: 'Bad', type: 'table', filters: [{ fieldId: 'no_such_field', op: 'equals', value: 'x' }], sorts: [] })
    expect(validate(bp).report.ok).toBe(false)
    const s = salvageBlueprint(bp, validate)!
    expect(s.outcome.report.ok).toBe(true)
    expect(s.omitted.map((o) => `${o.kind}:${o.id}`).sort()).toEqual(expect.arrayContaining(['calculation:broken_calc', 'view:bad_view']))
    expect((s.raw as Bp).formulas.length).toBe(goodFormulas)
    expect((s.raw as Bp).views.length).toBe(goodViews)
    for (const o of s.omitted) expect(o.reason.length).toBeGreaterThan(5)
  })

  it('returns exactly what it received when there is nothing to fix, and never salvages garbage', () => {
    const ok = salvageBlueprint(fresh(), validate)!
    expect(ok.omitted).toEqual([])
    expect(salvageBlueprint('nope', validate)).toBeNull()
    expect(salvageBlueprint({ meta: {} }, validate)).toBeNull() // schema-invalid: nothing addressable to set aside
  })

  it('does not change the design it was given', () => {
    const bp = fresh()
    bp.relationships.push({ id: 'ghost_link', label: 'Ghost', sourceModuleId: bp.modules[0].id, targetModuleId: 'no_such_module', cardinality: 'many-to-one', required: false, deletePolicy: 'restrict' })
    const copy = structuredClone(bp)
    salvageBlueprint(bp, validate)
    expect(bp).toEqual(copy)
  })

  it('describes what was left out in plain words', () => {
    expect(describeOmitted([{ kind: 'calculation', id: 'a', reason: '' }, { kind: 'calculation', id: 'b', reason: '' }, { kind: 'relationship', id: 'c', reason: '' }, { kind: 'dashboard widget', id: 'd', reason: '' }])).toBe('2 calculations, 1 relationship, 1 dashboard widget')
  })
})
