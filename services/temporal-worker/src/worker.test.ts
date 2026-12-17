import { TestWorkflowEnvironment } from '@temporalio/testing'
import { Worker } from '@temporalio/worker'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import * as activities from './activities.ts'
import { TASK_QUEUE, type ExecuteInput } from './contracts.ts'
import { executeApprovedRun } from './workflows.ts'

let env: TestWorkflowEnvironment
beforeAll(async () => { env = await TestWorkflowEnvironment.createLocal() }, 120_000)
afterAll(async () => { await env?.teardown() })

const act = (id: string, dependsOn: string[] = []) => ({ id, type: id, dependsOn, idempotencyKey: `k-${id}` })
const input = (actions: ExecuteInput['actions'], token = `tok-${Math.random()}`): ExecuteInput => ({ runId: `run_${Math.random()}`, workspaceId: 'w', planHash: 'a'.repeat(64), bootstrapToken: token, actions })

/** A miniature of the server contract: single-use claim, per-action status, blocked dependents. The REAL server logic is covered by tests/sql in the app repo. */
function fakeServer(decide: (actionId: string, attempt: number) => number | 'ok') {
  const used = new Set<string>(), attempts = new Map<string, number>(), seen: { headers: Record<string, string>; body: any }[] = [], done = new Set<string>()
  const fn = (async (_u: string, init: any) => {
    const body = JSON.parse(init.body)
    seen.push({ headers: init.headers, body })
    const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status })
    if (body.op === 'claim') return used.has(body.token) ? json({ code: 'token_replayed' }, 409) : (used.add(body.token), json({ ok: true, runId: 'r' }))
    if (body.op === 'finish') return json({ state: 'completed', lifecycle: 'applied' })
    const n = (attempts.get(body.actionId) ?? 0) + 1
    attempts.set(body.actionId, n)
    const d = decide(body.actionId, n)
    if (d !== 'ok') return json({ error: 'x' }, d)
    return json({ ok: true, status: 'done' })
  }) as typeof fetch
  return { fn, seen, attempts, used, done }
}

async function run(i: ExecuteInput, srv: ReturnType<typeof fakeServer>, after?: (h: any) => Promise<void>) {
  activities.configure({ baseUrl: 'http://svc', token: 'machine-token-machine-token-machine-0000', fetch: srv.fn })
  const worker = await Worker.create({ connection: env.nativeConnection, taskQueue: TASK_QUEUE, workflowsPath: fileURLToPath(new URL('./workflows.ts', import.meta.url)), activities })
  return worker.runUntil(async () => {
    const h = await env.client.workflow.start(executeApprovedRun, { taskQueue: TASK_QUEUE, workflowId: `t-${i.runId}`, args: [i] })
    if (after) await after(h)
    return h.result()
  })
}

describe('temporal worker (local dev server): approved runs only', () => {
  it('claims once, then executes layer by layer sending only ids and the plan hash with the machine identity', async () => {
    const srv = fakeServer(() => 'ok')
    const i = input([act('b', ['a']), act('a')])
    const out = await run(i, srv)
    const ops = srv.seen.map((s) => s.body.op === 'action' ? `action:${s.body.actionId}` : s.body.op)
    expect(ops).toEqual(['claim', 'action:a', 'action:b', 'finish'])
    expect(out.lifecycle).toBe('applied')
    for (const s of srv.seen) {
      expect(s.headers.authorization).toBe('Bearer machine-token-machine-token-machine-0000')
      expect(Object.keys(s.body)).not.toContain('action')
      expect(JSON.stringify(s.body)).not.toMatch(/cookie|service_role|access_token/)
    }
    expect(srv.seen.find((s) => s.body.op === 'action')!.body.planHash).toBe(i.planHash)
  }, 60_000)

  it('retries transient server errors on an action but never retries the claim', async () => {
    const srv = fakeServer((_id, n) => (n < 3 ? 503 : 'ok'))
    const out = await run(input([act('a')]), srv)
    expect(srv.attempts.get('a')).toBe(3)
    expect(out.lifecycle).toBe('applied')
    expect(srv.seen.filter((s) => s.body.op === 'claim')).toHaveLength(1)
  }, 60_000)

  it('does not retry a rejected action (403) and still runs unrelated actions', async () => {
    const srv = fakeServer((id) => (id === 'a' ? 403 : 'ok'))
    const out = await run(input([act('a'), act('b', ['a']), act('c')]), srv)
    expect(srv.attempts.get('a')).toBe(1)
    expect(out.outcomes.find((o) => o.id === 'c')?.status).toBe('done')
    expect(out.outcomes.find((o) => o.id === 'a')?.status).toBe('failed')
  }, 60_000)

  it('a replayed bootstrap token fails the run before any action', async () => {
    const srv = fakeServer(() => 'ok')
    const i = input([act('a')], 'same-token')
    await run(i, srv)
    srv.seen.length = 0
    await expect(run({ ...i, runId: 'run_second' }, srv)).rejects.toThrow()
    expect(srv.seen.map((s) => s.body.op)).toEqual(['claim'])
  }, 60_000)

  it('cancellation stops further steps', async () => {
    const srv = fakeServer(() => 'ok')
    const i = input([act('a')])
    const out = await run(i, srv, async (h) => { await h.cancel() }).catch((e) => e)
    expect(JSON.stringify(out)).toMatch(/cancel/i)
  }, 60_000)

  it('rejects cyclic plans without calling the server', async () => {
    const srv = fakeServer(() => 'ok')
    await expect(run(input([act('a', ['b']), act('b', ['a'])]), srv)).rejects.toThrow()
    expect(srv.seen).toHaveLength(0)
  }, 60_000)
})
