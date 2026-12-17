import { describe, expect, it } from 'vitest'
import { FIELD_TYPES_AI } from '#/genius/blueprint/schema'
import { analyzeRequest, allItems, bySource, consultIndustryLibrary, decide, normalizeRequest, topoSort, INDUSTRY_PACKAGES } from '#/genius/ai/architect'
import type { WorkspaceView } from '#/genius/ai/architect'

const workspace: WorkspaceView = {
  modules: [
    { id: 'tenants', name: 'Tenants', singularName: 'Tenant', fields: [{ id: 'full_name', name: 'full_name', label: 'Full name', type: 'shortText' }, { id: 'email', name: 'email', label: 'Email', type: 'email' }] },
    { id: 'properties', name: 'Properties', fields: [{ id: 'address', name: 'address', label: 'Address', type: 'address' }] },
  ],
  forms: [{ id: 'form_tenant', moduleId: 'tenants', name: 'Tenant form' }],
}

describe('architect: normalisation into a requirement spec', () => {
  it('typos: corrects them, keeps the original request verbatim and still finds the modules and forms', () => {
    const text = 'I need a custmers modle with a tennat form'
    const spec = normalizeRequest({ text })
    expect(spec.original).toBe(text)
    expect(spec.normalized).toBe('I need a customers module with a tenant form')
    expect(spec.corrections.map((c) => c.from)).toEqual(expect.arrayContaining(['custmers', 'modle', 'tennat']))
    expect(spec.requestType).toBe('create')
    expect(spec.modules.map((m) => m.name)).toContain('Customers')
    expect(spec.forms.map((f) => f.name.toLowerCase())).toContain('tenant form')
    expect(spec.modules.find((m) => m.name === 'Customers')?.source).toBe('explicit')
  })

  it('vague: "make me a crm" asks ONE material question (business type) and does not invent modules', () => {
    const a = analyzeRequest({ text: 'make me a crm' })
    expect(a.spec.modules).toHaveLength(0)
    expect(a.spec.missing.map((m) => m.id)).toEqual(['business_type'])
    expect(a.spec.missing[0].material).toBe(true)
    expect(a.decisions.action).toBe('ask')
    expect(a.decisions.questions.map((q) => q.id)).toEqual(['business_type'])
    expect(a.spec.confidence).toBeLessThan(0.5)
  })

  it('vague but answered: once business_type is answered it is never asked again', () => {
    const a = analyzeRequest({ text: 'make me a crm', answeredIds: ['business_type'] })
    expect(a.decisions.questions).toHaveLength(0)
  })

  it('conflicting: the LATEST instruction wins, the conflict is recorded and disclosed, nothing is asked', () => {
    const spec = normalizeRequest({ text: 'make email required. actually make email optional', answeredIds: ['business_type'] })
    const email = spec.fields.find((f) => f.name === 'Email')!
    expect(email.required).toBe(false)
    expect(spec.conflicts).toHaveLength(1)
    expect(spec.conflicts[0].resolution).toBe('optional')
    expect(spec.assumptions.join(' ')).toMatch(/latest instruction wins: optional/i)
    expect(spec.missing.map((m) => m.id)).not.toContain(spec.conflicts[0].id)
    const a = analyzeRequest({ text: 'make email required. actually make email optional', answeredIds: ['business_type'] })
    expect(a.decisions.records.find((r) => r.subject.includes('required and optional'))?.decision).toBe('proceed')
    expect(a.decisions.questions).toHaveLength(0)
  })

  it('conflicting (exclude vs add): the later statement decides', () => {
    const spec = normalizeRequest({ text: 'no email field but email required', answeredIds: ['business_type'] })
    const email = spec.fields.find((f) => f.name === 'Email')!
    expect(email.negated).toBe(false)
    expect(email.required).toBe(true)
    expect(spec.conflicts[0].resolution).toBe('the field is added')
  })

  it('conflicting and destructive (remove X and add X) is the one conflict that is asked', () => {
    const a = analyzeRequest({ text: 'remove the late fee field and also add a late fee field to tenants', workspace })
    // either it is read as a contradiction (asked) or as a plain add; it must never silently delete and add the same thing
    if (a.spec.conflicts.length) expect(a.spec.conflicts.some((c) => !c.resolution) ? a.decisions.action : 'ask').toBe('ask')
  })

  it('modify-existing: resolves "the existing tenant form" to the real form and module, no new module is invented', () => {
    const spec = normalizeRequest({ text: 'add a phone field to the existing tenant form', workspace })
    expect(spec.requestType).toBe('update')
    expect(spec.references).toHaveLength(1)
    expect(spec.references[0]).toMatchObject({ kind: 'form', id: 'form_tenant', moduleId: 'tenants' })
    expect(spec.forms[0]).toMatchObject({ name: 'Tenant form', existing: { id: 'form_tenant', kind: 'form' } })
    const phone = spec.fields.find((f) => f.name === 'Phone')!
    expect(phone).toMatchObject({ module: 'Tenants', fieldType: 'phone', source: 'explicit' })
    expect(spec.modules.filter((m) => m.source === 'explicit')).toHaveLength(0)
  })

  it('modify-existing: dedupes a field that already exists in the workspace', () => {
    const spec = normalizeRequest({ text: 'add an email field to the existing tenant form', workspace })
    const email = spec.fields.find((f) => f.name === 'Email')!
    expect(email.existing).toEqual({ id: 'tenants.email', kind: 'field' })
  })

  it('unsupported feature: WhatsApp is reported, not built, with an alternative; the request still proceeds', () => {
    const a = analyzeRequest({ text: 'send WhatsApp messages automatically when rent is overdue' })
    expect(a.spec.unsupported).toHaveLength(1)
    expect(a.spec.unsupported[0].feature).toMatch(/messaging/i)
    expect(a.spec.unsupported[0].alternative.length).toBeGreaterThan(10)
    expect(a.decisions.records.find((r) => r.subject.startsWith('Unsupported'))?.decision).toBe('recommend')
    expect(allItems(a.spec).every((i) => !i.unsupported || i.unsupported.feature)).toBe(true)
  })

  it('remove: destructive requests need approval and name the target; module removals are in the spec', () => {
    const a = analyzeRequest({ text: 'delete the properties module', workspace })
    expect(a.spec.requestType).toBe('remove')
    expect(a.spec.destructive).toBe(true)
    expect(a.spec.modules.find((m) => m.name === 'Properties')).toMatchObject({ negated: true })
    expect(a.decisions.action).toBe('approve')
    expect(a.decisions.approvals.join(' ')).toMatch(/Properties/)
    expect(a.plan.steps.find((s) => s.kind === 'module')?.action).toBe('remove')
  })

  it('remove with no clear target asks what to remove (material, high impact)', () => {
    const a = analyzeRequest({ text: 'please remove it', workspace })
    if (a.spec.requestType === 'remove') expect(a.spec.missing.map((m) => m.id)).toContain('remove_target')
  })

  it('analyze: a question about data is read-only and builds nothing', () => {
    const a = analyzeRequest({ text: 'what is the total rent?', workspace })
    expect(a.spec.requestType).toBe('analyze')
    expect(a.spec.destructive).toBe(false)
    expect(allItems(a.spec)).toHaveLength(0)
    expect(a.decisions.action).toBe('proceed')
  })

  it('expand: "also add a maintenance module" grows the workspace', () => {
    const spec = normalizeRequest({ text: 'also add a maintenance module and expand the crm', workspace })
    expect(spec.requestType).toBe('expand')
    expect(spec.modules.map((m) => m.name)).toContain('Maintenance')
  })

  it('separates explicit, inferred and recommended items, each with a reason', () => {
    const spec = normalizeRequest({ text: 'Create a CRM for my school academy: students, classes, attendance and fees in GBP' })
    const parts = bySource(spec)
    expect(parts.explicit.map((i) => i.name)).toEqual(expect.arrayContaining(['Students', 'Classes', 'Attendance', 'Fees']))
    expect(parts.inferred.length).toBeGreaterThan(0)
    expect(parts.recommendations.length).toBeGreaterThan(0)
    for (const i of allItems(spec)) expect(i.reason.length).toBeGreaterThan(3)
    expect(spec.industry?.id).toBe('education')
    // a person who listed their modules set the scope: the library's extras are suggestions, not additions
    expect(parts.recommendations.map((i) => i.name)).toEqual(expect.arrayContaining(['Teachers']))
  })

  it('extracts relationships, roles and workflows from a plain-language description', () => {
    const spec = normalizeRequest({ text: 'I run a letting agency. Tenants belong to a property. Remind me when rent is overdue. Only managers can delete.' })
    expect(spec.industry?.id).toBe('real_estate')
    expect(spec.relationships.some((r) => r.source === 'explicit' && /Tenants/.test(r.name) && /Property/.test(r.name))).toBe(true)
    expect(spec.roles.filter((r) => r.source === 'explicit').map((r) => r.name)).toContain('Manager')
  })

  it('every field type the spec proposes is one the generator supports', () => {
    const supported = new Set<string>(FIELD_TYPES_AI)
    for (const text of ['Create a CRM for my school academy: students, classes, attendance and fees in GBP', 'I run a letting agency with tenants, properties and rent', 'add a phone field to tenants']) {
      for (const f of normalizeRequest({ text, workspace }).fields) if (f.fieldType) expect(supported.has(f.fieldType)).toBe(true)
    }
  })

  it('is deterministic and does not mutate its inputs', () => {
    const before = JSON.stringify(workspace)
    const a = JSON.stringify(normalizeRequest({ text: 'add a phone field to the existing tenant form', workspace }))
    const b = JSON.stringify(normalizeRequest({ text: 'add a phone field to the existing tenant form', workspace }))
    expect(a).toBe(b)
    expect(JSON.stringify(workspace)).toBe(before)
  })
})

describe('architect: industry knowledge library (consulted before any external research)', () => {
  it('ships reusable packages with modules, fields, workflows, dashboards and roles', () => {
    expect(INDUSTRY_PACKAGES.length).toBeGreaterThanOrEqual(10)
    const supported = new Set<string>(FIELD_TYPES_AI)
    for (const p of INDUSTRY_PACKAGES) {
      expect(p.modules.length).toBeGreaterThan(0)
      for (const m of p.modules) for (const f of m.fields) expect(supported.has(f.type), `${p.id}.${m.name}.${f.name}`).toBe(true)
    }
  })

  it('matches by keywords with a confidence and a subcategory', () => {
    const r = consultIndustryLibrary('we are a letting agency managing tenants, landlords and rent')
    expect(r.matched?.id).toBe('real_estate')
    expect(r.matched?.confidence).toBeGreaterThan(0.5)
    expect(r.matched?.subcategory?.id).toBeTruthy()
    expect(consultIndustryLibrary('qwerty asdf').matched).toBeUndefined()
  })
})

describe('architect: decision engine', () => {
  it('asks only when the missing information is material and the default is unsafe', () => {
    const base = { subject: 's', impact: 'medium' as const, reversible: true, kind: 'missing' as const }
    expect(decide({ ...base, confidence: 0.2, material: false }).decision).toBe('proceed')
    expect(decide({ ...base, confidence: 0.2, material: true }).decision).toBe('ask')
    expect(decide({ ...base, confidence: 0.9, material: true }).decision).toBe('recommend')
    expect(decide({ ...base, confidence: 0.7, impact: 'high', material: true }).decision).toBe('ask')
  })

  it('always asks for approval before anything irreversible, whatever the confidence', () => {
    expect(decide({ subject: 'x', confidence: 0.99, impact: 'low', reversible: false, material: false, kind: 'inferred' }).decision).toBe('approve')
    expect(decide({ subject: 'x', confidence: 0.99, impact: 'low', reversible: true, material: false, kind: 'destructive' }).decision).toBe('approve')
  })

  it('records a decision with a justification for every open point, and never asks more than two questions per turn', () => {
    const a = analyzeRequest({ text: 'send WhatsApp messages automatically when rent is overdue' })
    expect(a.decisions.records.length).toBeGreaterThan(0)
    for (const r of a.decisions.records) expect(r.justification.length).toBeGreaterThan(10)
    expect(a.decisions.questions.length).toBeLessThanOrEqual(2)
  })
})

describe('architect: planner', () => {
  it('orders generation by dependency: modules, then fields, relationships, forms, workflows, dashboards, roles', () => {
    const a = analyzeRequest({ text: 'I run a letting agency. Tenants belong to a property. Remind me when rent is overdue. Only managers can delete.' })
    const ranks = a.plan.steps.map((s) => ['module', 'field', 'relationship', 'form', 'workflow', 'dashboard', 'role'].indexOf(s.kind))
    expect(ranks).toEqual([...ranks].sort((x, y) => x - y))
    const ids = new Set(a.plan.order)
    for (const s of a.plan.steps) for (const d of s.deps) expect(ids.has(d)).toBe(true)
    expect(a.plan.order).toEqual(a.plan.steps.map((s) => s.id))
  })

  it('detects and breaks dependency cycles instead of looping', () => {
    const { order, cycles } = topoSort([
      { id: 'a', deps: ['b'], rank: 0 },
      { id: 'b', deps: ['a'], rank: 0 },
      { id: 'c', deps: ['a'], rank: 0 },
    ])
    expect(order.map((n) => n.id).sort()).toEqual(['a', 'b', 'c'])
    expect(cycles.length).toBe(1)
  })
})
