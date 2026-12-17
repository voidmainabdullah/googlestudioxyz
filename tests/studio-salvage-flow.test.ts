import { beforeEach, describe, expect, it } from 'vitest'
import { projectIdFor } from '#/genius/compiler/ids'
import { runGenius, type StepEvent } from '#/genius/service/run'
import { studioTrace } from '#/genius/studioTrace'
import { schoolBlueprint } from './fixtures/school'
import { resetWorld, TENANT, WS } from './helpers'

type Bp = Record<string, any>
const reply = (bp: Bp) => ({ ok: true, envelope: { status: 'ok', summary: 'School CRM designed', assumptions: [], questions: [], blueprint: bp }, calls: 1, attempts: 1, latencyMs: 1, usage: { inputTokens: 1, outputTokens: 1, cachedTokens: 0 }, models: ['mock'], escalated: false, provider: 'mock' }) as never
const REQUEST = 'Create a CRM for my school academy: students, classes, attendance and fees in GBP'

describe('a design with problems the repair cannot fix', () => {
  beforeEach(() => { resetWorld() })

  it('builds what is correct, says what was left out, and shows every step as its own line with its agent and its problems', async () => {
    const bad = structuredClone(schoolBlueprint(projectIdFor(TENANT, WS), 'rev_x')) as Bp
    bad.relationships.push({ id: 'ghost_link', label: 'Ghost', sourceModuleId: bad.modules[0].id, targetModuleId: 'no_such_module', cardinality: 'many-to-one', required: false, deletePolicy: 'restrict' })
    bad.formulas.push({ ...bad.formulas[0], id: 'broken_calc', expression: 'SUM_REL(nowhere, student, amount)', sources: [{ moduleId: 'nowhere', fieldId: 'amount' }], tests: [] })
    const modeCalls: string[] = []
    // the model "repairs" by sending back the same broken design: the repair cannot succeed
    const t = async (req: { mode: string }) => { modeCalls.push(req.mode); return reply(structuredClone(bad)) }
    const seen: StepEvent[] = []
    const out = await runGenius({ workspaceId: WS, request: REQUEST, destination: { mode: 'new' as const }, onStep: (e) => seen.push(e) }, { transport: t as never })

    expect(out.kind).toBe('proposal')
    if (out.kind !== 'proposal') return
    expect(out.valid).toBe(true)
    expect(out.stoppedBecause).toBeUndefined()
    expect(out.omitted?.map((o) => `${o.kind}:${o.id}`).sort()).toEqual(expect.arrayContaining(['calculation:broken_calc', 'relationship:ghost_link']))
    // everything that was correct is in the design
    const built = out.proposal.blueprint as unknown as Bp
    expect(built.modules.length).toBe(bad.modules.length)
    expect(built.formulas.some((f: Bp) => f.id === 'broken_calc')).toBe(false)
    expect(built.formulas.length).toBe(bad.formulas.length - 1)
    // and the omission is stated where the person will read it
    expect(out.proposal.assumptions.some((a) => /Left out because it could not be built correctly/.test(a))).toBe(true)

    // the activity rail: a repeated step is a new line, not an overwrite
    const keys = out.steps.map((s) => s.key)
    expect(new Set(keys).size).toBe(keys.length)
    const validations = out.steps.filter((s) => s.id === 'validate')
    expect(validations.length).toBeGreaterThanOrEqual(1)
    expect(out.steps.filter((s) => s.id === 'repair').length).toBeGreaterThanOrEqual(2) // the repair attempt(s) and the salvage are separate lines
    expect(out.steps.every((s) => !!s.agent)).toBe(true)
    expect(validations[0].lines?.length).toBeGreaterThan(0)
    const nodes = studioTrace({ steps: out.steps, running: false, outcome: 'done' })
    const validateNode = nodes.find((n) => n.id === validations[0].key)!
    expect(validateNode.secondary).toMatch(/^Validator · /)
    expect(validateNode.details?.some((d) => d.tone === 'error')).toBe(true)
    expect(nodes.some((n) => /Keeping everything that checks out/.test(n.primary ?? ''))).toBe(true)
  })

  it('a running step shows how long it has been going', () => {
    const steps: StepEvent[] = [{ id: 'design', key: 'design#1', agent: 'Architect (AI model)', label: 'Designing with AI', status: 'running', startedAt: 1_000 }]
    const n = studioTrace({ steps, running: true, now: 13_000 })[0]
    expect(n.status).toBe('running')
    expect(n.secondary).toBe('Architect (AI model) · 12.0s')
    expect(n.details?.map((d) => d.text)).toContain('running for 12.0s')
  })
})
