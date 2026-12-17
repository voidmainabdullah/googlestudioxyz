import { describe, expect, it } from 'vitest'
import { advance, buildTaskContext, cleanRestart, isFollowUp, rehydrate, renderBundle, taskBoundary, TaskState, type Turn } from '#/genius/context/cleanRestart'
import { InMemoryLedger } from '#/genius/memory/memstrata'

const field = (id: string) => ({ id, label: id, type: 'shortText' })
const shape = { modules: [{ id: 'deals', name: 'Deals', fields: [field('title'), field('stage')] }, { id: 'accounts', name: 'Accounts', fields: [field('name')] }, { id: 'tickets', name: 'Tickets', fields: [field('subject')] }] }
const turns: Turn[] = [
  { id: 't1', role: 'user', text: 'Create a tickets module with subject and priority' },
  { id: 't2', role: 'assistant', text: 'Created Tickets with 2 fields.' },
  { id: 't3', role: 'tool', text: 'x'.repeat(5000) },
  { id: 't4', role: 'user', text: 'Show deals by stage in a dashboard' },
  { id: 't5', role: 'assistant', text: 'Do you want it as a bar chart or a pie chart?' },
]

describe('Clean-Restart context engine', () => {
  it('sends only the turns the request depends on and never replays old tool output', async () => {
    const b = await buildTaskContext({ taskId: 'k2', request: 'Add an amount field to the Deals module', shape, history: turns })
    expect(b.turns.map((t) => t.id)).toEqual(['t4']) // shares "deals"; the tickets exchange and the tool dump are left out
    expect(b.pruned.toolOutputs).toBe(1)
    expect(JSON.stringify(b)).not.toContain('xxxxx')
  })
  it('keeps the question a short reply answers', async () => {
    expect(isFollowUp('yes')).toBe(true)
    expect(isFollowUp('haan kar do')).toBe(false)
    expect(isFollowUp('kar do')).toBe(true)
    const b = await buildTaskContext({ taskId: 'k3', request: 'bar chart', shape, history: turns })
    expect(b.turns.map((t) => t.id)).toEqual(['t4', 't5'])
    const y = await buildTaskContext({ taskId: 'k3', request: 'yes', shape, history: turns })
    expect(y.turns.at(-1)?.text).toContain('bar chart or a pie chart')
  })
  it('adds the ledger\u2019s current truth about the modules in play, and an agent sees only what its job needs', async () => {
    const l = new InMemoryLedger()
    await l.assert('w', { subject: 'module:deals', predicate: 'schema', kind: 'schema', value: { fields: 2 }, source: 'genius', sourceRef: 'run_1' })
    await l.assert('w', { subject: 'module:deals', predicate: 'preference:currency', kind: 'preference', value: 'USD', source: 'user' })
    const all = await buildTaskContext({ taskId: 'k', request: 'Fix the Deals module', shape, ledger: l, workspaceId: 'w' })
    expect(all.facts.length).toBe(2)
    const rep = await buildTaskContext({ taskId: 'k', request: 'Fix the Deals module', agent: 'verification', shape, ledger: l, workspaceId: 'w' })
    expect(rep.facts.length).toBe(1) // verification reads schema facts only
    const rpt = await buildTaskContext({ taskId: 'k', request: 'Fix the Deals module', agent: 'reporting', shape, ledger: l, workspaceId: 'w' })
    expect(rpt.shape.modules.every((m) => m.fields.length === 0)).toBe(true) // reporting gets names, not fields
    expect(renderBundle(all)).toContain('current truth')
  })
  it('stays inside its token budget by dropping the oldest turns first', async () => {
    const long: Turn[] = Array.from({ length: 8 }, (_, i) => ({ id: `d${i}`, role: 'user' as const, text: `deals deals deals note ${i} ${'y'.repeat(900)}`, taskId: 'k' }))
    const b = await buildTaskContext({ taskId: 'k', request: 'deals update', shape, history: long, budget: 900 })
    expect(b.tokens).toBeLessThanOrEqual(900)
    expect(b.turns.at(-1)?.id).toBe('d7')
  })
  it('decides continue or restart, and carries an unfinished task across a clean restart', () => {
    const open = TaskState.parse({ taskId: 'a', request: 'Create a deals module with stage and amount', status: 'awaiting_approval' })
    expect(taskBoundary('yes', open)).toBe('continue')
    expect(taskBoundary('also add the amount field to the deals module', open)).toBe('continue')
    expect(taskBoundary('Create a tickets module for support', open)).toBe('restart')
    expect(taskBoundary('yes', { ...open, status: 'done' })).toBe('restart')
    const r = cleanRestart(open, { taskId: 'b', request: 'Create a tickets module' })
    expect(r.carry?.taskId).toBe('a')
    expect(r.fresh).toMatchObject({ taskId: 'b', status: 'planning', applied: [] })
  })
  it('checkpoints and rehydrates execution state', () => {
    let s = TaskState.parse({ taskId: 'a', request: 'r', status: 'applying', pending: ['m1', 'm2', 'm3'] })
    s = advance(s, { applied: ['m1'], failed: [{ id: 'm2', error: 'boom' }], batch: { index: 0, total: 2 }, decision: 'amounts in USD' })
    expect(s).toMatchObject({ applied: ['m1'], pending: ['m2', 'm3'], failed: [{ id: 'm2', error: 'boom' }], decisions: ['amounts in USD'] })
    s = advance(s, { applied: ['m2'] })
    expect(s.failed).toEqual([])
    expect(rehydrate(JSON.parse(JSON.stringify(s)))).toEqual(s)
    expect(rehydrate({ taskId: '', status: 'nope' })).toBeUndefined()
  })
})
