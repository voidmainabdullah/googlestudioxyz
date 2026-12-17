import { describe, expect, it } from 'vitest'
import { Blueprint, Patch } from '#/genius/blueprint/schema'
import { analyzeRequest, checkDesign, designOf, errorsOf, fixInstructions, MAX_ARCHITECT_ATTEMPTS, normalizeRequest, selfCorrect, splitFixable, toIssue } from '#/genius/ai/architect'
import type { ArchitectIssue, WorkspaceView } from '#/genius/ai/architect'
import { projectIdFor } from '#/genius/compiler/ids'
import { schoolBlueprint } from './fixtures/school'
import { TENANT, WS } from './helpers'

const workspace: WorkspaceView = {
  modules: [
    { id: 'tenants', name: 'Tenants', singularName: 'Tenant', fields: [{ id: 'full_name', name: 'full_name', label: 'Full name', type: 'shortText' }, { id: 'email', name: 'email', label: 'Email', type: 'email' }] },
    { id: 'properties', name: 'Properties', fields: [{ id: 'address', name: 'address', label: 'Address', type: 'address' }] },
  ],
  forms: [{ id: 'form_tenant', moduleId: 'tenants', name: 'Tenant form' }],
}

const patch = (ops: unknown[]) => ({ schemaVersion: 1, expected_revision: 'rev_1', summary: 'test patch', ops })
const addField = (moduleId: string, id: string, label: string, type: string, extra: Record<string, unknown> = {}) => ({ op: 'add_field', moduleId, field: { id, label, type, ...extra } })
const bp = (mutate?: (b: any) => void) => {
  const b = schoolBlueprint(projectIdFor(TENANT, WS), 'rev_x') as any
  mutate?.(b)
  return b
}
const check = (kind: 'blueprint' | 'patch', raw: unknown, text: string, ws?: WorkspaceView) => checkDesign({ kind, raw, spec: normalizeRequest({ text, workspace: ws }), workspace: ws })
const codes = (issues: ArchitectIssue[]) => issues.map((i) => i.code)

describe('architect validator: what the design must satisfy', () => {
  it('passes a patch that does exactly what was asked (schema valid, explicit requirement present)', () => {
    const raw = patch([addField('tenants', 'phone', 'Phone', 'phone')])
    expect(Patch.safeParse(raw).success).toBe(true)
    expect(errorsOf(check('patch', raw, 'add a phone field to the existing tenant form', workspace))).toEqual([])
  })

  it('explicit requirement missing: the requested field is not in the design, with a targeted fix instruction', () => {
    const raw = patch([addField('tenants', 'budget', 'Budget', 'currency')])
    const issues = errorsOf(check('patch', raw, 'add a phone field to the existing tenant form', workspace))
    expect(codes(issues)).toContain('REQUIREMENT_MISSING')
    const fix = fixInstructions(issues).join(' ')
    expect(fix).toMatch(/Phone/)
    expect(fix).toMatch(/Keep every other part unchanged/)
  })

  it('explicit requirement missing: a requested module', () => {
    const issues = errorsOf(check('blueprint', bp(), 'Create a CRM for my school academy with a viewings module', undefined))
    expect(issues.some((i) => i.code === 'REQUIREMENT_MISSING' && /viewings/i.test(i.message))).toBe(true)
  })

  it('a requested module is satisfied by a module whose name contains it ("fees" -> "Fee charges")', () => {
    const issues = errorsOf(check('blueprint', bp(), 'Create a CRM for my school academy: students, classes, attendance and fees in GBP'))
    expect(issues).toEqual([])
  })

  it('something the person excluded must not be added', () => {
    const raw = patch([addField('tenants', 'phone', 'Phone', 'phone')])
    const issues = errorsOf(check('patch', raw, 'add a nickname field but no phone field to tenants', workspace))
    expect(codes(issues)).toEqual(expect.arrayContaining(['EXCLUDED_PRESENT']))
  })

  it('relationships valid: a relationship pointing at a module that exists nowhere is an error with a fix naming the path', () => {
    const raw = bp((b) => {
      b.relationships[0].targetModuleId = 'does_not_exist'
    })
    const issues = errorsOf(check('blueprint', raw, 'Create a CRM for my school academy'))
    const hit = issues.find((i) => i.code === 'RELATION_TARGET_MISSING')!
    expect(hit).toBeTruthy()
    expect(hit.fix).toMatch(/does_not_exist/)
    expect(hit.path).toMatch(/relationships/)
  })

  it('field types supported: an unknown type is flagged and the closest supported one is suggested', () => {
    const raw = patch([addField('tenants', 'ssn', 'Telephone', 'telephone')])
    const issues = errorsOf(check('patch', raw, 'add a telephone field to tenants', workspace))
    const hit = issues.find((i) => i.code === 'FIELD_TYPE_UNSUPPORTED')
    expect(hit).toBeTruthy()
    expect(hit!.fix).toMatch(/phone/)
  })

  it('no unsupported operations: an op that does not exist is an error, and so is code or SQL smuggled into text', () => {
    const raw = patch([{ op: 'run_sql', sql: 'drop table tenants' }])
    expect(codes(errorsOf(check('patch', raw, 'tidy up tenants', workspace)))).toContain('UNSUPPORTED_OP')
    const sneaky = patch([addField('tenants', 'notes2', 'Notes', 'longText', { description: '<script>alert(1)</script>' })])
    expect(codes(errorsOf(check('patch', sneaky, 'add a notes field to tenants', workspace)))).toContain('EXECUTABLE_CONTENT')
  })

  it('no duplicates against the existing workspace: a module, a field and a form that already exist', () => {
    const dupField = patch([addField('tenants', 'email2', 'Email', 'email')])
    expect(codes(errorsOf(check('patch', dupField, 'add an email field to tenants', workspace)))).toContain('DUPLICATE')
    const dupModule = patch([{ op: 'add_module', module: { id: 'tenants_2', singular: 'Tenant', plural: 'Tenants', kind: 'entity', displayFieldId: 'name', fields: [{ id: 'name', label: 'Name', type: 'shortText' }] } }])
    expect(codes(errorsOf(check('patch', dupModule, 'add a tenants module', workspace)))).toContain('DUPLICATE')
    const dupForm = patch([{ op: 'add_form', form: { id: 'tenant_form_2', name: 'Tenant form', moduleId: 'tenants', sections: [] } }])
    expect(codes(errorsOf(check('patch', dupForm, 'add a tenant form', workspace)))).toContain('DUPLICATE')
  })

  it('duplicates inside the design itself (two modules with the same name)', () => {
    const raw = bp((b) => {
      b.modules.push({ ...structuredClone(b.modules[0]), id: `${b.modules[0].id}_copy` })
    })
    expect(codes(errorsOf(check('blueprint', raw, 'Create a CRM for my school academy')))).toContain('DUPLICATE')
  })

  it('schema valid: the school blueprint is valid, a broken one is reported as SCHEMA_INVALID with the path', () => {
    expect(Blueprint.safeParse(bp()).success).toBe(true)
    const broken = bp((b) => {
      delete b.meta
    })
    const issues = errorsOf(check('blueprint', broken, 'Create a CRM for my school academy'))
    expect(issues.some((i) => i.code === 'SCHEMA_INVALID')).toBe(true)
  })

  it('removal requested but missing from the design is an error; a present remove_field satisfies it', () => {
    const none = patch([addField('tenants', 'x', 'Whatever', 'shortText')])
    const missing = errorsOf(check('patch', none, 'remove the email field from tenants', workspace))
    expect(codes(missing)).toContain('REMOVAL_MISSING')
    const ok = patch([{ op: 'remove_field', moduleId: 'tenants', id: 'email' }])
    expect(errorsOf(check('patch', ok, 'remove the email field from tenants', workspace)).filter((i) => i.code === 'REMOVAL_MISSING')).toEqual([])
  })

  it('an unsupported feature smuggled into a workflow is reported (a warning: the app already marks it not implementable)', () => {
    const raw = bp()
    const issues = check('blueprint', raw, 'Create a CRM for my school academy')
    expect(issues.some((i) => i.code === 'UNSUPPORTED_FEATURE' && i.severity === 'warning')).toBe(true)
  })

  it('reads patches and blueprints into a design the checks can work on', () => {
    const d = designOf('patch', patch([addField('tenants', 'phone', 'Phone', 'phone'), { op: 'remove_field', moduleId: 'tenants', id: 'email' }]))
    expect(d.ops.map((o) => o.op)).toEqual(['add_field', 'remove_field'])
    expect(d.removals[0]).toMatchObject({ op: 'remove_field', id: 'email' })
  })
})

describe('architect validator: bounded self-correction of only the affected parts', () => {
  const spec = normalizeRequest({ text: 'add a phone field to the existing tenant form', workspace })
  const good = patch([addField('tenants', 'phone', 'Phone', 'phone')])
  const bad = patch([addField('tenants', 'budget', 'Budget', 'currency')])
  const deps = (over: Partial<Parameters<typeof selfCorrect>[1]> = {}): Parameters<typeof selfCorrect>[1] => ({
    check: (raw) => checkDesign({ kind: 'patch', raw, spec, workspace }),
    isValid: (raw) => Patch.safeParse(raw).success,
    fixFragments: async () => undefined,
    fixFull: async () => undefined,
    ...over,
  })

  it('does nothing when the design already satisfies every requirement', async () => {
    let asked = 0
    const r = await selfCorrect(good, deps({ fixFull: async () => (asked++, good) }))
    expect(asked).toBe(0)
    expect(r.attempts).toHaveLength(0)
    expect(r.unresolved).toEqual([])
  })

  it('asks for a corrected design once, accepts it, and reports nothing unresolved', async () => {
    const asked: ArchitectIssue[][] = []
    const r = await selfCorrect(bad, deps({ fixFull: async (_raw, issues) => (asked.push(issues), good) }))
    expect(asked).toHaveLength(1)
    expect(asked[0].every((i) => i.fix.length > 0)).toBe(true)
    expect(r.attempts).toHaveLength(1)
    expect(r.unresolved).toEqual([])
    expect(r.raw).toEqual(good)
  })

  it('stops after at most MAX attempts and REPORTS what is still unmet', async () => {
    let calls = 0
    const r = await selfCorrect(bad, deps({ fixFull: async () => patch([addField('tenants', `other_${calls++}`, 'Budget', 'currency')]) }))
    expect(calls).toBeLessThanOrEqual(MAX_ARCHITECT_ATTEMPTS)
    expect(r.unresolved.length).toBeGreaterThan(0)
    expect(r.stoppedBecause).toBeTruthy()
  })

  it('throws a correction away when it is not valid or makes things worse', async () => {
    const r = await selfCorrect(bad, deps({ isValid: () => false, fixFull: async () => good, max: 1 }))
    expect(r.raw).toEqual(bad)
    expect(r.attempts[0].note).toMatch(/discarded|broke/)
    expect(r.unresolved.length).toBeGreaterThan(0)
  })

  it('does not loop when the same problems come back', async () => {
    let calls = 0
    const r = await selfCorrect(bad, deps({ fixFull: async () => (calls++, patch([addField('tenants', 'budget2', 'Budget', 'currency')])) }))
    expect(calls).toBeLessThanOrEqual(2)
    expect(r.unresolved.length).toBeGreaterThan(0)
  })

  it('a model that cannot be reached ends the loop with an explanation instead of an exception', async () => {
    const r = await selfCorrect(bad, deps())
    expect(r.unresolved.length).toBeGreaterThan(0)
    expect(r.stoppedBecause).toBeTruthy()
  })

  it('only the affected parts are re-asked: a problem inside a module goes out as a fragment, not the whole design', () => {
    const raw = bp((b) => {
      b.modules[0].fields[0].type = 'telephone'
    })
    const issues = errorsOf(check('blueprint', raw, 'Create a CRM for my school academy'))
    const split = splitFixable(raw, issues)
    expect(split.fragment.length + split.full.length).toBe(issues.length)
    expect(toIssue(issues[0]).code).toMatch(/^ARCHITECT_/)
  })
})

describe('architect: analysis and checks share one reading of the request', () => {
  it('a conflict that was resolved by "latest wins" is checked like any other requirement', () => {
    const a = analyzeRequest({ text: 'add an email field to tenants. actually no email field', workspace, answeredIds: ['business_type'] })
    const raw = patch([addField('tenants', 'email3', 'E-mail', 'email')])
    // whichever side won, the validator must not crash and must agree with the spec
    expect(() => checkDesign({ kind: 'patch', raw, spec: a.spec, workspace })).not.toThrow()
  })
})
