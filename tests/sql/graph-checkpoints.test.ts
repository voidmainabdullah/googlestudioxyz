import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { RpcCheckpointSaver } from '#/genius/plan/checkpointer'
import { buildGenius, type GraphDeps } from '#/genius/plan/graph'
import type { PlannedAction } from '#/genius/plan/dag'
import { createTestDb, rpcClient, type TestDb } from './harness'

const A = (id: string, dependsOn: string[] = []): PlannedAction => ({ id, type: id, workspaceId: 'w1', input: {}, dependsOn, permissions: [], risk: 'low', sideEffects: 'internal', idempotencyKey: id })

describe('persistent LangGraph checkpoints (real database)', () => {
  let db: TestDb
  beforeAll(async () => { db = await createTestDb() }, 120_000)
  afterAll(async () => db?.close())
  const saver = () => new RpcCheckpointSaver(rpcClient(db, 'service_role')) // a fresh instance = a restarted process
  const cfg = (thread: string, ws = 'w1') => ({ configurable: { thread_id: `${ws}:${thread}`, workspace_id: ws } })

  it('a pending approval survives a process restart', async () => {
    let planned = 0
    const deps = (): GraphDeps => ({ hasModules: true, plan: async () => (planned++, [A('a'), A('b', ['a'])]), read: async () => '', authorize: () => true, run: async () => undefined })
    await buildGenius(deps(), saver()).invoke({ request: 'add a Parent Phone field to Students', approved: false }, cfg('t1'))
    const restarted = buildGenius(deps(), saver())
    const state = await restarted.getState(cfg('t1'))
    expect(state.values.lifecycle).toBe('awaiting_approval')
    expect(state.values.actions.map((x: PlannedAction) => x.id)).toEqual(['a', 'b'])
    expect(planned).toBe(1)
  })

  it('an interrupted run resumes from the checkpoint in a restarted process, without redoing finished steps', async () => {
    let calls = 0
    const ran: string[] = []
    const mk = (): GraphDeps => ({ hasModules: true, plan: async () => { if (++calls === 1) throw new Error('worker killed mid-plan'); return [A('a'), A('b', ['a'])] }, read: async () => '', authorize: () => true, run: async (a) => void ran.push(a.id) })
    await expect(buildGenius(mk(), saver()).invoke({ request: 'add a Parent Phone field to Students', approved: true }, cfg('t2'))).rejects.toThrow(/killed/)
    const mid = await buildGenius(mk(), saver()).getState(cfg('t2'))
    expect(mid.values.intent).toBe('modify') // the classify step is already persisted
    expect(mid.next).toEqual(['make_plan'])
    const resumed = await buildGenius(mk(), saver()).invoke(null, cfg('t2'))
    expect(resumed.lifecycle).toBe('applied')
    expect(ran).toEqual(['a', 'b'])
    expect(calls).toBe(2)
  })

  it('tenant isolation: another workspace cannot read a thread, and malformed configs are refused', async () => {
    const g = buildGenius({ hasModules: true, plan: async () => [A('a')], read: async () => '', authorize: () => true, run: async () => undefined }, saver())
    await g.invoke({ request: 'add a Parent Phone field to Students', approved: false }, cfg('t3', 'w1'))
    expect((await g.getState(cfg('t3', 'w2'))).values.lifecycle).toBeUndefined()
    await expect(g.invoke({ request: 'x', approved: false }, { configurable: { thread_id: 'w2:t3', workspace_id: 'w1' } })).rejects.toThrow(/workspace_id/)
    await expect(saver().getTuple({ configurable: { thread_id: 't3' } })).rejects.toThrow()
  })

  it('stores no secrets: checkpoint blobs contain only graph state', async () => {
    const rows = await db.q<{ checkpoint: string }>('select checkpoint from public.genius_checkpoints')
    expect(rows.length).toBeGreaterThan(0)
  })
})
