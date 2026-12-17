import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'

const net = vi.hoisted(() => ({ seen: [] as { kind: string; variable: { request: string } }[], respond: null as null | ((req: { kind: string; variable: { request: string } }) => unknown) }))
vi.mock('#/genius/service/transport', async (orig) => ({ ...(await orig<typeof import('#/genius/service/transport')>()), httpTransport: async (req: { kind: string; variable: { request: string } }) => { net.seen.push(structuredClone(req)); return net.respond!(req) } }))

import { DESTINATION_QUESTION } from '#/genius/service/projectDestination'
import { forceSemanticRouting, sendToStudio, setDiscussOnly, useStudioStore } from '#/stores/studioStore'
import { resetWorld, WS } from './helpers'

const ok = (envelope: Record<string, unknown>) => ({ ok: true, envelope: { status: 'ok', summary: 's', assumptions: [], questions: [], ...envelope }, calls: 1, attempts: 1, latencyMs: 1, usage: { inputTokens: 1, outputTokens: 1, cachedTokens: 0 }, models: ['mock'], escalated: false, provider: 'mock' })
const route = (r: Record<string, unknown>) => ok({ route: r })
const session = () => useStudioStore.getState().sessions[WS]
const texts = () => session().chat.filter((c) => c.kind === 'assistant').map((c) => (c as { text: string }).text)
// a request with none of the words the keyword rules look for
const VAGUE = 'I run a small agency and I am drowning in spreadsheets. I need something that keeps my customers and the money they owe me in one place.'

describe('the Studio decides by meaning when the router is on', () => {
  beforeEach(() => { resetWorld(); useStudioStore.getState().reset?.(WS); net.seen = []; setDiscussOnly(WS, false) })
  afterEach(() => forceSemanticRouting(undefined))

  it('router says build: the message enters the build workflow although no keyword says so', async () => {
    forceSemanticRouting(true)
    net.respond = (req) => (req.kind === 'route' ? route({ action: 'decide', tool: 'build_crm', confidence: 0.92, reason: 'describes a business that needs a system' }) : ok({}))
    await sendToStudio(WS, VAGUE)
    expect(net.seen[0].kind).toBe('route')
    expect(net.seen[0].variable.request).toContain('I run a small agency')
    // the Build workflow asks where to save it, before any design is made
    expect(session().asking?.map((q) => q.question)).toEqual([DESTINATION_QUESTION])
    expect(net.seen.filter((r) => r.kind === 'blueprint')).toHaveLength(0)
    // and the person can see what the router did
    const rail = session().chat.find((c) => c.kind === 'steps') as { steps: { agent?: string; detail?: string; status: string }[] }
    expect(rail.steps[0]).toMatchObject({ agent: 'Router', status: 'done' })
    expect(rail.steps[0].detail).toMatch(/build crm/)
  })

  it('router says chat: it is answered as a chat, with nothing built and no design call', async () => {
    forceSemanticRouting(true)
    net.respond = (req) => (req.kind === 'route' ? route({ action: 'decide', tool: 'chat_reply', confidence: 0.9, reply: 'That sounds stressful. What is the biggest pain right now?' }) : ok({}))
    await sendToStudio(WS, VAGUE)
    expect(texts()).toContain('That sounds stressful. What is the biggest pain right now?')
    expect(net.seen.map((r) => r.kind)).toEqual(['route'])
    expect(session().asking ?? null).toBeNull()
  })

  it('Discuss Only: the build ability is not offered, so the message cannot become a build', async () => {
    forceSemanticRouting(true)
    setDiscussOnly(WS, true)
    net.respond = (req) => (req.kind === 'route' ? route({ action: 'decide', tool: 'build_crm', confidence: 0.99 }) : ok({ answer: 'Here is how I would design it.', references: [] }))
    await sendToStudio(WS, VAGUE)
    expect(net.seen[0].variable.request).not.toContain('- build_crm:')
    expect(session().asking ?? null).toBeNull()
    expect(net.seen.filter((r) => r.kind === 'blueprint')).toHaveLength(0)
  })

  it('router unreachable: the built-in rules decide, exactly as before', async () => {
    forceSemanticRouting(true)
    net.respond = (req) => (req.kind === 'route' ? ({ ok: false, code: 'unavailable', message: 'down', retryable: true } as never) : ok({}))
    await sendToStudio(WS, 'Build professional B2B Sales CRM.')
    expect(net.seen[0].kind).toBe('route') // it tried
    expect(session().asking?.map((q) => q.question)).toEqual([DESTINATION_QUESTION]) // the rules still recognised the build
  })

  it('router off: no routing call is made at all', async () => {
    forceSemanticRouting(false)
    net.respond = () => ok({})
    await sendToStudio(WS, 'Build professional B2B Sales CRM.')
    expect(net.seen.some((r) => r.kind === 'route')).toBe(false)
  })
})
