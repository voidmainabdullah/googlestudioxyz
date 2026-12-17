import { describe, expect, it } from 'vitest'
import { buildGenius } from '#/genius/plan/graph'
import type { PlannedAction } from '#/genius/plan/dag'

const A = (id: string, dependsOn: string[] = []): PlannedAction => ({ id, type: id, workspaceId: 'w', input: {}, dependsOn, permissions: [], risk: 'low', sideEffects: 'internal', idempotencyKey: id })

const make = () => {
  const ran: string[] = []
  const graph = buildGenius({
    hasModules: true, knownNames: ['Students', 'Fees'],
    plan: async () => [A('mod'), A('field', ['mod'])],
    read: async () => 'Students: 3',
    authorize: () => true,
    run: async (a) => void ran.push(a.id),
  })
  return { graph, ran }
}

describe('genius graph', () => {
  it('read-only requests never plan or mutate', async () => {
    const { graph, ran } = make()
    const out = await graph.invoke({ request: 'Analyze my Students and Fees data. Do not modify anything.', approved: false }, { configurable: { thread_id: 't1' } })
    expect(out.route).toBe('read')
    expect(out.response).toBe('Students: 3')
    expect(ran).toEqual([])
  })
  it('writes stop at awaiting_approval with nothing executed', async () => {
    const { graph, ran } = make()
    const out = await graph.invoke({ request: 'add a Parent Phone field to Students', approved: false }, { configurable: { thread_id: 't2' } })
    expect(out.lifecycle).toBe('awaiting_approval')
    expect(ran).toEqual([])
  })
  it('approved writes execute in dependency order and report applied', async () => {
    const { graph, ran } = make()
    const out = await graph.invoke({ request: 'add a Parent Phone field to Students', approved: true }, { configurable: { thread_id: 't3' } })
    expect(ran).toEqual(['mod', 'field'])
    expect(out.lifecycle).toBe('applied')
  })
})
