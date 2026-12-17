import { beforeEach, describe, expect, it } from 'vitest'
import { projectIdFor } from '#/genius/compiler/ids'
import { runGenius } from '#/genius/service/run'
import { schoolBlueprint } from './fixtures/school'
import { resetWorld, TENANT, WS } from './helpers'

type Bp = Record<string, any>
const ok = (extra: Record<string, unknown>) => ({ ok: true, envelope: { status: 'ok', summary: 'done', assumptions: [], questions: [], ...extra }, calls: 1, attempts: 1, latencyMs: 1, usage: { inputTokens: 1, outputTokens: 1, cachedTokens: 0 }, models: ['mock'], escalated: false, provider: 'mock' }) as never
const REQUEST = 'Create a CRM for my school academy: students, classes, attendance and fees in GBP'
const flow = (id: string, s: [string, string], t: [string, string]) => ({ id, source: { moduleId: s[0], fieldId: s[1] }, target: { moduleId: t[0], fieldId: t[1] } })

describe('a new build is two steps: the data model, then calculations, data flows and automations', () => {
  beforeEach(() => { resetWorld() })

  function setup() {
    const full = structuredClone(schoolBlueprint(projectIdFor(TENANT, WS), 'rev_x')) as Bp
    const formulas = full.formulas as Bp[]
    const workflows = full.workflows as Bp[]
    // what the first answer looks like: the data model only (no calculations, automations or data flows)
    const model = structuredClone(full)
    model.formulas = []
    model.workflows = []
    model.dataFlows = []
    model.dashboards = []
    model.views = []
    model.permissions = []
    model.layouts = []
    const asked: { kind: string; request: string }[] = []
    const transport = async (req: { kind: string; variable: { request: string } }) => {
      asked.push({ kind: req.kind, request: req.variable.request })
      if (req.kind === 'blueprint') return ok({ blueprint: structuredClone(model) })
      const layer = /LAYER: (\w+)/.exec(req.variable.request)?.[1]
      const ext = { formulas: [] as unknown[], dataFlows: [] as unknown[], workflows: [] as unknown[] }
      if (layer === 'calculations') ext.formulas = formulas
      if (layer === 'data') ext.dataFlows = [flow('first_name_to_guardian', ['students', 'first_name'], ['guardians', 'full_name']), flow('no_link', ['attendance', 'status'], ['fines', 'reason'])]
      if (layer === 'automations') ext.workflows = workflows
      return ok({ extension: ext })
    }
    return { transport, asked, formulas, workflows }
  }

  it('asks one specialist agent per layer, from the validated data model, and merges what they add', async () => {
    const { transport, asked, formulas, workflows } = setup()
    const out = await runGenius({ workspaceId: WS, request: REQUEST, destination: { mode: 'new' as const } }, { transport: transport as never })
    expect(out.kind).toBe('proposal')
    if (out.kind !== 'proposal') return
    expect(out.valid).toBe(true)

    // 1 design + 3 agents, and the agents saw the design, not the whole chat
    expect(asked.map((a) => a.kind)).toEqual(['blueprint', 'extend', 'extend', 'extend'])
    for (const a of asked.slice(1)) expect(a.request).toContain('"modules"')
    const bp = out.proposal.blueprint as unknown as Bp
    expect(bp.formulas.length).toBe(formulas.length)
    expect(bp.workflows.length).toBe(workflows.length)

    // the good data flow is in, the unlinked one was set aside and said so
    expect(bp.dataFlows.map((f: Bp) => f.id)).toEqual(['first_name_to_guardian'])
    expect(out.omitted?.map((o) => `${o.kind}:${o.id}`)).toEqual(['data flow:no_link'])
    expect(out.proposal.changes.filter((c) => c.kind === 'dataflow').map((c) => c.id)).toEqual(['first_name_to_guardian'])
    expect(out.enriched?.map((e) => `${e.layer}:${e.added}`)).toEqual([`calculation:${formulas.length}`, 'data flow:2', `automation:${workflows.length}`])
    expect(out.proposal.assumptions.some((a) => /Added by specialist agents/.test(a) && /switched off/.test(a))).toBe(true)

    // each agent is its own line in the activity rail
    const lines = out.steps.filter((s) => s.id === 'enrich')
    expect(lines.map((s) => s.agent).sort()).toEqual(['Automation agent', 'Calculations agent', 'Data Flow agent'])
    expect(new Set(out.steps.map((s) => s.key)).size).toBe(out.steps.length)
  })

  it('an agent that cannot be reached leaves the data model standing and says so', async () => {
    const { transport } = setup()
    const flaky = async (req: { kind: string; variable: { request: string } }) => (req.kind === 'extend' && /LAYER: calculations/.test(req.variable.request) ? ({ ok: false, code: 'unavailable', message: 'busy', retryable: true } as never) : transport(req))
    const out = await runGenius({ workspaceId: WS, request: REQUEST, destination: { mode: 'new' as const } }, { transport: flaky as never })
    expect(out.kind === 'proposal' && out.valid).toBe(true)
    if (out.kind !== 'proposal') return
    expect(out.enriched?.find((e) => e.layer === 'calculation')).toMatchObject({ added: 0, note: 'busy' })
    expect(out.proposal.assumptions.some((a) => /calculation agent could not finish/.test(a))).toBe(true)
    expect((out.proposal.blueprint as unknown as Bp).modules.length).toBeGreaterThan(3)
  })

  it('enrich: false keeps the single-step build', async () => {
    const { transport, asked } = setup()
    await runGenius({ workspaceId: WS, request: REQUEST, destination: { mode: 'new' as const }, enrich: false }, { transport: transport as never })
    expect(asked.map((a) => a.kind)).toEqual(['blueprint'])
  })
})

describe('billing of the second step', () => {
  it('the specialist agents of a new build are billed as the build, not as extra edits', async () => {
    const { studioActionFor } = await import('#/server/studioGate')
    expect(studioActionFor({ operation: 'new_build', kind: 'blueprint', mode: 'generate' })).toBe('generation')
    expect(studioActionFor({ operation: 'new_build', kind: 'extend', mode: 'generate' })).toBe('generation')
    expect(studioActionFor({ operation: 'modify', kind: 'patch', mode: 'generate' })).toBe('editing')
  })
})
