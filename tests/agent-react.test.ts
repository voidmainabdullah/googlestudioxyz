import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { runReAct, type ModelTurn, type ToolSpec } from '#/genius/agent/react'

const tools = (log: string[] = []): ToolSpec[] => [
  { name: 'list_modules', readOnly: true, description: 'list', schema: z.object({}).strict(), run: () => { log.push('list_modules'); return ['Leads', 'Deals'] } },
  { name: 'describe_module', readOnly: true, description: 'describe', schema: z.object({ module: z.string().min(1) }).strict(), run: ({ module }) => { log.push(`describe:${module}`); return { name: module, fields: 3 } } },
  { name: 'create_table', readOnly: false, description: 'create', schema: z.object({ name: z.string() }).strict(), run: () => { log.push('CREATED'); return 'x' } },
]
const script = (turns: ModelTurn[]) => { let i = 0; const seen: string[][] = []; return { model: async (m: { content: string }[]) => { seen.push(m.map((x) => x.content)); return turns[Math.min(i++, turns.length - 1)] }, seen } }

describe('ReAct loop: reason, act, observe', () => {
  it('thinks, calls tools (in parallel), reads the observations and then finishes', async () => {
    const log: string[] = []
    const s = script([{ thought: 'look first', calls: [{ name: 'list_modules', args: {} }, { name: 'describe_module', args: { module: 'Deals' } }] }, { final: { tool: 'modify_crm' } }])
    const r = await runReAct({ model: s.model, tools: tools(log), messages: [{ role: 'user', content: 'add a field to deals' }] })
    expect(r.status).toBe('final')
    expect(r.final).toEqual({ tool: 'modify_crm' })
    expect(log.sort()).toEqual(['describe:Deals', 'list_modules'])
    expect(r.steps[0].calls.map((c) => c.name)).toEqual(['list_modules', 'describe_module'])
    expect(s.seen[1].join('\n')).toContain('list_modules -> ["Leads","Deals"]') // the model saw what the tools returned
  })

  it('returns invalid arguments to the model so it can correct itself', async () => {
    const s = script([{ calls: [{ name: 'describe_module', args: { module: '' } }] }, { calls: [{ name: 'describe_module', args: { module: 'Leads' } }] }, { final: 'ok' }])
    const r = await runReAct({ model: s.model, tools: tools(), messages: [{ role: 'user', content: 'x' }] })
    expect(r.status).toBe('final')
    expect(r.steps[0].calls[0]).toMatchObject({ ok: false })
    expect(s.seen[1].join('\n')).toMatch(/Invalid arguments for describe_module/)
    expect(r.steps[1].calls[0]).toMatchObject({ ok: true })
  })

  it('an unknown tool is an observation, not a crash', async () => {
    const s = script([{ calls: [{ name: 'drop_database', args: {} }] }, { final: 'ok' }])
    const r = await runReAct({ model: s.model, tools: tools(), messages: [{ role: 'user', content: 'x' }] })
    expect(r.status).toBe('final')
    expect(s.seen[1].join('\n')).toMatch(/There is no tool called "drop_database"/)
  })

  it('never runs a tool that changes things: it becomes a proposal', async () => {
    const log: string[] = []
    const s = script([{ calls: [{ name: 'create_table', args: { name: 'leads' } }] }, { final: 'done' }])
    const r = await runReAct({ model: s.model, tools: tools(log), messages: [{ role: 'user', content: 'x' }] })
    expect(log).not.toContain('CREATED')
    expect(r.proposals).toEqual([{ name: 'create_table', args: { name: 'leads' } }])
    // only when explicitly allowed
    const r2 = await runReAct({ model: script([{ calls: [{ name: 'create_table', args: { name: 'leads' } }] }, { final: 'done' }]).model, tools: tools(log), messages: [{ role: 'user', content: 'x' }], allowWrites: true })
    expect(log).toContain('CREATED')
    expect(r2.proposals).toEqual([])
  })

  it('stops at the step limit (circuit breaker) however much the model wants to continue', async () => {
    let n = 0
    const model = async (): Promise<ModelTurn> => ({ calls: [{ name: 'describe_module', args: { module: `m${n++}` } }] })
    const r = await runReAct({ model, tools: tools(), messages: [{ role: 'user', content: 'x' }], maxSteps: 4 })
    expect(r.status).toBe('max_steps')
    expect(r.steps).toHaveLength(4)
  })

  it('detects a model that keeps repeating the same call', async () => {
    const model = async (): Promise<ModelTurn> => ({ calls: [{ name: 'list_modules', args: {} }] })
    const r = await runReAct({ model, tools: tools(), messages: [{ role: 'user', content: 'x' }], maxSteps: 10 })
    expect(r.status).toBe('loop_detected')
    expect(r.steps.length).toBeLessThanOrEqual(4)
    expect(r.steps[1].calls[0].cached).toBe(true)
  })

  it('reports a failing model and an abort', async () => {
    const bad = await runReAct({ model: async () => { throw new Error('down') }, tools: tools(), messages: [{ role: 'user', content: 'x' }] })
    expect(bad).toMatchObject({ status: 'model_error', error: 'down' })
    const ctl = new AbortController(); ctl.abort()
    expect((await runReAct({ model: async () => ({ final: 1 }), tools: tools(), messages: [{ role: 'user', content: 'x' }], signal: ctl.signal })).status).toBe('aborted')
    expect((await runReAct({ model: async () => ({}), tools: tools(), messages: [{ role: 'user', content: 'x' }] })).status).toBe('model_error')
  })

  it('a failing tool is an observation the model can react to', async () => {
    const t: ToolSpec[] = [{ name: 'boom', readOnly: true, description: 'x', schema: z.object({}).strict(), run: () => { throw new Error('nope') } }]
    const s = script([{ calls: [{ name: 'boom', args: {} }] }, { final: 'handled' }])
    const r = await runReAct({ model: s.model, tools: t, messages: [{ role: 'user', content: 'x' }] })
    expect(r.final).toBe('handled')
    expect(s.seen[1].join('\n')).toContain('boom FAILED: nope')
  })
})
