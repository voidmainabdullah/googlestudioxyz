import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { availableCapabilities, CAPABILITIES, type AppState } from '#/genius/agent/registry'
import { retrieveTools } from '#/genius/agent/retriever'
import { routeSemantically } from '#/genius/agent/router'
import type { ToolSpec } from '#/genius/agent/react'
import { WHITELABEL_CRM_PROMPT as BRIEF } from './fixtures/whitelabel-crm-prompt'

const state = (o: Partial<AppState> = {}): AppState => ({ hasModules: true, moduleCount: 3, workflowCount: 0, hasVersions: false, canChange: true, discussOnly: false, ...o })
const ok = (route: unknown) => ({ ok: true, envelope: { status: 'ok', route }, calls: 1, attempts: 1, latencyMs: 1, usage: { inputTokens: 1, outputTokens: 1, cachedTokens: 0 }, models: ['mock'], escalated: false, provider: 'mock' }) as never
const base = { workspaceId: 'ws', correlationId: 'cor_test_1' }

describe('semantic tool registry: what is possible depends on the state of the app', () => {
  const names = (s: AppState) => availableCapabilities(s).map((c) => c.name)
  it('an ability that cannot work is not offered', () => {
    expect(names(state({ workflowCount: 0 }))).not.toContain('simulate_workflow') // so "there are none yet" can never come back
    expect(names(state({ workflowCount: 2 }))).toContain('simulate_workflow')
    expect(names(state({ hasVersions: false }))).not.toContain('restore_version')
    expect(names(state({ hasModules: false }))).not.toContain('modify_crm')
    expect(names(state({ hasModules: false }))).toContain('build_crm')
  })
  it('Discuss Only and a role that may not change things remove every ability that changes anything', () => {
    for (const s of [state({ discussOnly: true, workflowCount: 1, hasVersions: true }), state({ canChange: false, workflowCount: 1, hasVersions: true })]) {
      expect(availableCapabilities(s).filter((c) => c.mutating).map((c) => c.name)).toEqual([])
      expect(names(s)).toEqual(expect.arrayContaining(['chat_reply', 'answer_question']))
    }
  })
  it('every ability is described by purpose and use-cases, not trigger words', () => {
    for (const c of CAPABILITIES) { expect(c.purpose.length).toBeGreaterThan(30); expect(c.whenToUse.length).toBeGreaterThan(0); expect(c.examples.length).toBeGreaterThan(0) }
  })
})

describe('dynamic tool discovery', () => {
  const pool = availableCapabilities(state({ workflowCount: 2, hasVersions: true }))
  it('puts the abilities closest in meaning first, in any of the supported languages', async () => {
    const top = async (m: string) => (await retrieveTools(m, pool, { k: 3 })).map((r) => r.capability.name)
    expect(await top('dry run the follow-up automation and tell me what it would do')).toContain('simulate_workflow')
    expect(await top('mujhe ek poora sales CRM chahiye apni company ke liye')).toContain('build_crm')
    expect(await top('how is weighted revenue calculated')).toContain('explain_calculation')
    expect(await top('undo the last change, go back to the previous version')).toContain('restore_version')
  })
  it('always includes the always-on abilities, and blends an embedding score when one is supplied', async () => {
    const r = await retrieveTools('xyzzy', pool, { k: 2, always: ['chat_reply'] })
    expect(r.map((x) => x.capability.name)).toContain('chat_reply')
    const emb = await retrieveTools('qqqq', pool, { k: 1, embed: async (_m, docs) => docs.map((d) => (d.startsWith('modify crm') ? 1 : 0)) })
    expect(emb[0].capability.name).toBe('modify_crm')
  })
})

describe('the router: the model decides from the menu, the app only enforces what is possible', () => {
  it('a long build specification goes to build_crm, with the whole message and only the abilities that are possible', async () => {
    const sent: string[] = []
    const transport = async (w: { kind: string; operation: string; variable: { request: string } }) => { sent.push(w.variable.request); expect(w.kind).toBe('route'); expect(w.operation).toBe('question'); return ok({ action: 'decide', tool: 'build_crm', confidence: 0.95, reason: 'asks for a whole system' }) }
    const d = await routeSemantically({ ...base, request: BRIEF, state: state({ workflowCount: 0 }), transport: transport as never })
    expect(d).toMatchObject({ tool: 'build_crm', intent: 'new_build', mutating: true })
    expect(sent[0]).toContain('White-Label Sales & Campaign Management CRM')
    expect(sent[0]).toContain('Test D') // nothing is cut out of the message
    expect(sent[0]).not.toContain('simulate_workflow') // no automations exist: the ability is not on the menu
    expect(sent[0]).toContain('STATE: a CRM exists: yes (3 modules); automations: 0')
  })

  it('looks at the app first when it needs to (ReAct), then decides', async () => {
    const seen: string[] = []
    let turn = 0
    const transport = async (w: { variable: { request: string } }) => { seen.push(w.variable.request); return turn++ === 0 ? ok({ action: 'observe', observe: [{ tool: 'list_workflows', args: '{}' }] }) : ok({ action: 'decide', tool: 'answer_question', confidence: 0.8, reason: 'there are none' }) }
    const observers: ToolSpec[] = [{ name: 'list_workflows', readOnly: true, description: 'automations that exist', schema: z.object({}).strict(), run: () => [] }]
    const d = await routeSemantically({ ...base, request: 'what does my workflow do', state: state({ workflowCount: 1 }), transport: transport as never, observers })
    expect(d?.tool).toBe('answer_question')
    expect(d?.looked[0].calls[0]).toMatchObject({ name: 'list_workflows', ok: true })
    expect(seen[1]).toContain('OBSERVATIONS: list_workflows -> []')
  })

  it('answers chat directly and carries the reply', async () => {
    const d = await routeSemantically({ ...base, request: 'I have a problem', state: state(), transport: (async () => ok({ action: 'decide', tool: 'chat_reply', confidence: 0.9, reply: 'Tell me what is going on.' })) as never })
    expect(d).toMatchObject({ tool: 'chat_reply', intent: 'conversation', mutating: false, reply: 'Tell me what is going on.' })
  })

  it('never uses an ability that is not possible right now, however the model got there', async () => {
    const d = await routeSemantically({ ...base, request: 'dry run it', state: state({ workflowCount: 0 }), transport: (async () => ok({ action: 'decide', tool: 'simulate_workflow', confidence: 0.99 })) as never })
    expect(d).toBeUndefined()
    const dd = await routeSemantically({ ...base, request: 'build it', state: state({ discussOnly: true }), transport: (async () => ok({ action: 'decide', tool: 'build_crm', confidence: 0.99 })) as never })
    expect(dd).toBeUndefined() // Discuss Only: the ability is not even on the menu
    expect(await routeSemantically({ ...base, request: 'x', state: state(), transport: (async () => ok({ action: 'decide', tool: 'does_not_exist', confidence: 0.9 })) as never })).toBeUndefined()
  })

  it('falls back (returns nothing) when the model is unsure, unreachable, or answers in the wrong shape', async () => {
    expect(await routeSemantically({ ...base, request: 'x', state: state(), transport: (async () => ok({ action: 'decide', tool: 'modify_crm', confidence: 0.2 })) as never })).toBeUndefined()
    expect(await routeSemantically({ ...base, request: 'x', state: state(), transport: (async () => ({ ok: false, code: 'unavailable', message: 'down', retryable: true })) as never })).toBeUndefined()
    expect(await routeSemantically({ ...base, request: 'x', state: state(), transport: (async () => ok({ nonsense: true })) as never })).toBeUndefined()
  })

  it('stops looking after a few steps instead of looping', async () => {
    let calls = 0
    const transport = async () => { calls++; return ok({ action: 'observe', observe: [{ tool: 'list_modules', args: `{"n":${calls}}` }] }) }
    const observers: ToolSpec[] = [{ name: 'list_modules', readOnly: true, description: 'x', schema: z.object({ n: z.number() }).strict(), run: () => [] }]
    expect(await routeSemantically({ ...base, request: 'x', state: state(), transport: transport as never, observers, maxSteps: 3 })).toBeUndefined()
    expect(calls).toBe(3)
  })
})
