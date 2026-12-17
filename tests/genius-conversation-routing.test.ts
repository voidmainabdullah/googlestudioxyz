import { describe, expect, it, vi } from 'vitest'
import { buildGenius } from '#/genius/plan/graph'
import { classifyTurn, parseHistory } from '#/genius/intelligence/conversationGate'
import type { PlannedAction } from '#/genius/plan/dag'

const A = (id: string): PlannedAction => ({ id, type: id, workspaceId: 'w', input: {}, dependsOn: [], permissions: [], risk: 'low', sideEffects: 'internal', idempotencyKey: id })
const make = (history?: string[]) => {
  const read = vi.fn(async () => 'Students: 3')
  const plan = vi.fn(async () => [A('mod')])
  const converse = vi.fn(async (_r: string, _h: string[]) => 'Let us think about that together.')
  const graph = buildGenius({ hasModules: true, knownNames: ['Students', 'Fees'], history, read, plan, converse, authorize: () => true, run: async () => undefined })
  const go = (request: string, id: string) => graph.invoke({ request, approved: false }, { configurable: { thread_id: id } })
  return { go, read, plan, converse }
}

describe('graph keeps a conversation a conversation', () => {
  it('"baat sun" is answered with a deterministic reply: no read, no plan, route conversation', async () => {
    const m = make()
    const out = await m.go('baat sun', 'c1')
    expect(out.route).toBe('conversation')
    expect(out.response).toMatch(/Sun raha hoon/)
    expect(m.read).not.toHaveBeenCalled()
    expect(m.plan).not.toHaveBeenCalled()
  })

  it('a question or brainstorm goes to the conversation node with the history, never to a CRM read', async () => {
    const m = make(['user: baat sun', 'assistant: Haan, bolo. Sun raha hoon.'])
    const out = await m.go('what do you think about my onboarding process?', 'c2')
    expect(out.route).toBe('conversation')
    expect(out.response).toBe('Let us think about that together.')
    expect(m.converse).toHaveBeenCalledWith('what do you think about my onboarding process?', ['user: baat sun', 'assistant: Haan, bolo. Sun raha hoon.'])
    expect(m.read).not.toHaveBeenCalled()
  })

  it('without a converse dependency the conversation ends with an empty response instead of a data read', async () => {
    const read = vi.fn(async () => 'Students: 3')
    const g = buildGenius({ hasModules: true, read, plan: async () => [], authorize: () => true })
    const out = await g.invoke({ request: 'how does a pipeline work?', approved: false }, { configurable: { thread_id: 'c3' } })
    expect(out.route).toBe('conversation')
    expect(out.response).toBe('')
    expect(read).not.toHaveBeenCalled()
  })

  it('data questions still read and changes still plan', async () => {
    const m = make()
    expect((await m.go('show me overdue fees', 'c4')).route).toBe('read')
    expect(m.read).toHaveBeenCalledTimes(1)
    const w = await m.go('add a Parent Phone field to Students', 'c5')
    expect(w.route).toBe('write')
    expect(w.lifecycle).toBe('awaiting_approval')
  })

  it('a yes/no that answers a pending proposal never becomes a CRM read', async () => {
    const m = make(['assistant: Plan ready with 2 actions. Approve to apply.'])
    const out = await m.go('haan', 'c6')
    expect(out.route).toBe('conversation')
    expect(m.read).not.toHaveBeenCalled()
  })
})

describe('the gate reads the conversation it belongs to', () => {
  it('parses "user:" / "assistant:" lines and drops the message being classified', () => {
    expect(parseHistory(['user: hi', 'assistant: hello', 'user: fees automation'], 'fees automation')).toEqual([{ role: 'user', text: 'hi' }, { role: 'assistant', text: 'hello' }])
    expect(parseHistory(['hello there'])).toEqual([{ role: 'user', text: 'hello there' }])
  })

  it('a bare noun phrase asks one question on its own, but not in the middle of a conversation', () => {
    expect(classifyTurn('fees automation')).toMatchObject({ kind: 'ambiguous', route: 'conversation' })
    const inChat = classifyTurn('fees automation', { history: ['user: baat sun', 'assistant: Haan, bolo. Sun raha hoon.'] })
    expect(inChat).toMatchObject({ kind: 'conversation', route: 'conversation', mutating: false })
    expect(inChat.clarify).toBeUndefined()
    expect(inChat.signals).toContain('context:stays-conversation')
  })

  it('the answer to "set it up now, or talk it through first?" is read as that answer', () => {
    const asked = ['user: fees automation', 'assistant: Do you want me to set this up now, or talk it through first?']
    expect(classifyTurn('set it up now', { history: asked })).toMatchObject({ route: 'write', mutating: true })
    expect(classifyTurn('let us talk it through first', { history: asked })).toMatchObject({ route: 'conversation', mutating: false })
    const roman = ['user: fees automation', 'assistant: Kya main ye abhi bana doon, ya pehle iske baare mein baat karein?']
    expect(classifyTurn('pehle baat karte hain', { history: roman })).toMatchObject({ route: 'conversation' })
    expect(classifyTurn('abhi bana do', { history: roman })).toMatchObject({ route: 'write' })
  })

  it('Discuss Only still stops a change that the context asked for', () => {
    const asked = ['assistant: Do you want me to set this up now, or talk it through first?']
    expect(classifyTurn('set it up now', { history: asked, discussOnly: true })).toMatchObject({ route: 'conversation', mutating: false, suppressed: true })
  })

  it('the same message without history is classified exactly as before', () => {
    for (const m of ['baat sun', 'show me overdue fees', 'add a Parent Phone field to Students', 'what is a pipeline?']) expect(classifyTurn(m, { history: [] })).toEqual(classifyTurn(m))
  })
})
