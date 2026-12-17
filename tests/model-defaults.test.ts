import { beforeEach, describe, expect, it } from 'vitest'
import { sanitizeModelOutput } from '#/genius/ai/generate'
import { projectIdFor } from '#/genius/compiler/ids'
import { validateBlueprint } from '#/genius/validation'
import { schoolBlueprint } from './fixtures/school'
import { ctxFor, resetWorld, TENANT, WS } from './helpers'

type Bp = Record<string, any>
const validate = (r: unknown) => validateBlueprint(r, ctxFor())

/** the exact slips from a real "Make sales pipeline for my whitelabel software company" run */
function sloppy(): Bp {
  const bp = structuredClone(schoolBlueprint(projectIdFor(TENANT, WS), 'rev_x')) as Bp
  // option ids written as labels
  const status = bp.modules.find((m: Bp) => m.id === 'attendance').fields.find((f: Bp) => f.id === 'status')
  status.options = [{ id: 'Present', label: 'Present' }, { id: 'Absent Excused', label: 'Absent Excused' }, { id: 'Late!', label: 'Late' }, { id: 'excused (note)', label: 'Excused' }]
  status.defaultValue = { kind: 'value', value: 'Present' }
  // relationships without a delete policy
  for (const r of bp.relationships) delete r.deletePolicy
  // meta left out
  delete bp.meta.name; delete bp.meta.domain; delete bp.meta.locale; delete bp.meta.timezone
  // dashboard components missing definition / refresh, and with bad sizes
  const comps = bp.dashboards[0].components
  for (const c of comps) { delete c.definition; delete c.refresh }
  comps[0].definition = 'abc'
  comps[1].w = 'wide'; comps[1].h = 9
  return bp
}

describe('what a model leaves out or writes loosely is completed before validation', () => {
  beforeEach(() => { resetWorld() })

  it('the sloppy design really is invalid as it stands (so the fix below is the fix)', () => {
    const codes = validate(sloppy()).report.errors.map((e) => e.path.split('.').slice(0, 1)[0] + ':' + e.code)
    expect(codes.length).toBeGreaterThanOrEqual(10)
  })

  it('respells option ids, defaults deletePolicy, fills meta and dashboard keys, and the design passes every check', () => {
    const notes: string[] = []
    const fixed = sanitizeModelOutput('blueprint', sloppy(), notes, { name: 'Make sales pipeline for my whitelable software company .', currency: 'USD', timezone: 'Asia/Karachi', domain: 'software' }) as Bp
    const out = validate(fixed)
    expect(out.report.errors).toEqual([])
    const status = fixed.modules.find((m: Bp) => m.id === 'attendance').fields.find((f: Bp) => f.id === 'status')
    expect(status.options.map((o: Bp) => o.id)).toEqual(['present', 'absent_excused', 'late', 'excused_note'])
    expect(status.options.map((o: Bp) => o.label)).toEqual(['Present', 'Absent Excused', 'Late', 'Excused']) // labels untouched
    expect(status.defaultValue.value).toBe('present') // the default follows its option
    expect(fixed.relationships.every((r: Bp) => r.deletePolicy === 'restrict')).toBe(true)
    expect(fixed.meta).toMatchObject({ name: 'Make sales pipeline for my whitelable software company', domain: 'software', locale: 'en-GB', timezone: 'Asia/Karachi' })
    expect(fixed.dashboards[0].components.every((c: Bp) => c.definition.length >= 5 && c.refresh === 'live' && [1, 2, 3, 4].includes(c.w) && [1, 2, 3].includes(c.h))).toBe(true)
    expect(notes.length).toBeGreaterThan(8) // every completion is written down, none is silent
    expect(notes.some((n) => /respelled/.test(n))).toBe(true)
  })

  it('never touches ids that are already valid, and never overwrites what the model did give', () => {
    const bp = structuredClone(schoolBlueprint(projectIdFor(TENANT, WS), 'rev_x')) as Bp
    bp.meta.name = 'My own name'
    bp.relationships[0].deletePolicy = 'cascade'
    const before = JSON.stringify(bp.modules)
    const notes: string[] = []
    const fixed = sanitizeModelOutput('blueprint', bp, notes, { name: 'something else' }) as Bp
    expect(JSON.stringify(fixed.modules)).toBe(before)
    expect(fixed.meta.name).toBe('My own name')
    expect(fixed.relationships[0].deletePolicy).toBe('cascade')
    expect(notes.filter((n) => /respelled|missing/.test(n))).toEqual([])
  })

  it('two options that would get the same id stay distinct', () => {
    const bp = structuredClone(schoolBlueprint(projectIdFor(TENANT, WS), 'rev_x')) as Bp
    const status = bp.modules.find((m: Bp) => m.id === 'attendance').fields.find((f: Bp) => f.id === 'status')
    status.options = [{ id: 'Not Started', label: 'Not Started' }, { id: 'not started', label: 'Not started' }, { id: 'present', label: 'Present' }]
    status.defaultValue = { kind: 'value', value: 'present' }
    const fixed = sanitizeModelOutput('blueprint', bp, []) as Bp
    const ids = fixed.modules.find((m: Bp) => m.id === 'attendance').fields.find((f: Bp) => f.id === 'status').options.map((o: Bp) => o.id)
    expect(new Set(ids).size).toBe(3)
    expect(ids).toContain('present')
  })
})
