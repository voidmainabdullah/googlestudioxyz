import { describe, expect, it } from 'vitest'
import { applyInBatches, needsBatching, planCoreBatched, splitIntoBatches } from '#/genius/core/batches'
import { TaskState } from '#/genius/context/cleanRestart'
import type { ActionResult } from '#/genius/plan/dag'
import { checkOps } from '#/server/genius/propose'
import { compileSchemaOps, type SchemaOp } from '#/server/genius/schemaOps'

const mod = (id: string, links?: string): SchemaOp => ({ id, op: 'module.create', module: { id, name: id, fields: [{ id: 'name', label: 'Name', type: 'shortText' }, ...(links ? [{ id: 'link', label: 'Link', type: 'relationship', relation: { moduleId: links, cardinality: 'many-to-one' } }] : [])] } })
const chain = (n: number): SchemaOp[] => Array.from({ length: n }, (_, i) => mod(`m${i}`, i ? `m${i - 1}` : undefined))
const TINY = { opsPerBatch: 5, modulesPerBatch: 4, recordsPerBatch: 100 }

describe('multi-batch planning and application', () => {
  it('cuts a plan into dependency-ordered batches inside the budget', () => {
    const ops = chain(10)
    const batches = splitIntoBatches(compileSchemaOps(ops, 'w'), ops, TINY)
    expect(batches.map((b) => b.length)).toEqual([4, 4, 2])
    const seen = new Set<string>()
    for (const b of batches) { for (const a of b) for (const d of a.dependsOn) expect(seen.has(d) || b.some((x) => x.id === d)).toBe(true); b.forEach((a) => seen.add(a.id)) }
  })
  it('a 200-module plan is just more batches', () => {
    const ops = chain(200)
    expect(splitIntoBatches(compileSchemaOps(ops, 'w'), ops, { ...TINY, opsPerBatch: 40, modulesPerBatch: 20 }).length).toBe(10)
  })
  it('applies batch by batch, saves a checkpoint after each, and resumes where it stopped', async () => {
    const ops = chain(6)
    const batches = splitIntoBatches(compileSchemaOps(ops, 'w'), ops, { ...TINY, modulesPerBatch: 2 })
    const ran: string[][] = []
    const saves: TaskState[] = []
    let failOn: string | null = 'm3'
    const runBatch = async (b: { id: string }[]): Promise<ActionResult[]> => { ran.push(b.map((a) => a.id)); return b.map((a) => (a.id === failOn ? { id: a.id, status: 'failed', error: 'boom' } : { id: a.id, status: 'done' })) }
    const s0 = TaskState.parse({ taskId: 't', request: 'r', status: 'planning' })
    const first = await applyInBatches(batches, s0, { runBatch, save: (s) => void saves.push(s) })
    expect(first.stoppedAt).toBe(1)
    expect(first.state.applied).toEqual(['m0', 'm1', 'm2'])
    expect(first.state.failed).toEqual([{ id: 'm3', error: 'boom' }])
    expect(ran).toEqual([['m0', 'm1'], ['m2', 'm3']]) // batch 3 never started
    failOn = null
    ran.length = 0
    const resumed = await applyInBatches(batches, JSON.parse(JSON.stringify(saves.at(-1))), { runBatch })
    expect(ran).toEqual([['m3'], ['m4', 'm5']]) // m0 to m2 are not run again
    expect(resumed.state).toMatchObject({ status: 'done', failed: [] })
    expect(resumed.state.applied.length).toBe(6)
  })
  it('does not start a batch whose prerequisites were not applied', async () => {
    const ops = chain(4)
    const batches = splitIntoBatches(compileSchemaOps(ops, 'w'), ops, { ...TINY, modulesPerBatch: 2 })
    const r = await applyInBatches(batches.slice(1), TaskState.parse({ taskId: 't', request: 'r', status: 'applying' }), { runBatch: async () => { throw new Error('must not run') } })
    expect(r.stoppedAt).toBe(0)
    expect(r.text).toMatch(/m2 needs m1/)
  })

  it('detects a request that is too big for one answer', () => {
    expect(needsBatching('Create a deals module')).toBe(false)
    expect(needsBatching(Array.from({ length: 9 }, (_, i) => `${i + 1}. Module ${i}`).join('\n'))).toBe(true)
  })
  it('asks only for what is still missing, checks each round, and stops when nothing is left', async () => {
    const request = Array.from({ length: 9 }, (_, i) => `${i + 1}. Module m${i}`).join('\n')
    const calls: string[] = []
    const propose = async (a: { request: string }): Promise<SchemaOp[]> => {
      calls.push(a.request.includes('ALREADY planned') ? 'more' : 'first')
      const planned = (a.request.match(/module\.create (m\d)/g) ?? []).length
      if (planned === 0) return [mod('m0'), mod('m1'), mod('m2')]
      if (planned < 9) return [mod(`m${planned}`), mod(`m${planned + 1}`), mod(`m${planned + 2}`)]
      return []
    }
    const plan = await planCoreBatched(request, { permissions: ['schema.manage'], shape: { modules: [] }, propose }, checkOps)
    expect(plan.ops.map((o) => o.id)).toEqual(['m0', 'm1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7', 'm8'])
    expect(plan.stoppedBecause).toBe('complete')
    expect(plan.rounds).toBe(3)
    expect(calls).toEqual(['first', 'more', 'more', 'more'])
  })
  it('drops a round that does not check out and says so', async () => {
    const request = Array.from({ length: 9 }, (_, i) => `${i + 1}. Module m${i}`).join('\n')
    let n = 0
    const propose = async (): Promise<SchemaOp[]> => (n++ === 0 ? [mod('m0')] : [mod('bad', 'ghost')])
    const plan = await planCoreBatched(request, { permissions: ['schema.manage'], shape: { modules: [] }, propose }, checkOps)
    expect(plan.ops.map((o) => o.id)).toEqual(['m0'])
    expect(plan.stoppedBecause).toBe('check_failed')
    expect(plan.reports.some((r) => /left out/.test(r.detail))).toBe(true)
  })
})
