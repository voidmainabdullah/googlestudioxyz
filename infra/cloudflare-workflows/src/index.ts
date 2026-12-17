import { NonRetryableError } from 'cloudflare:workflows'
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from 'cloudflare:workers'

export interface Env { EXECUTE_PLAN: Workflow<ExecuteInput>; ZEDUE_BASE_URL: string; ZEDUE_SERVICE_TOKEN: string }
/** Identity and ordering only; the operation itself stays in the server's stored, hashed plan. */
export interface WorkflowAction { id: string; type: string; dependsOn: string[]; idempotencyKey: string }
export interface ExecuteInput { runId: string; workspaceId: string; planHash: string; bootstrapToken: string; actions: WorkflowAction[] }
export interface Outcome { id: string; status: 'done' | 'failed' | 'blocked'; error?: string }
export interface ExecuteOutput { runId: string; workspaceId: string; outcomes: Outcome[]; lifecycle: string }

export function layers(actions: WorkflowAction[]): WorkflowAction[][] {
  const ids = new Set(actions.map((a) => a.id))
  for (const a of actions) for (const d of a.dependsOn) if (!ids.has(d) || d === a.id) throw new Error(`invalid dependency ${d} on ${a.id}`)
  const rem = new Map(actions.map((a) => [a.id, new Set(a.dependsOn)]))
  const by = new Map(actions.map((a) => [a.id, a]))
  const out: WorkflowAction[][] = []
  while (rem.size) {
    const ready = [...rem].filter(([, d]) => d.size === 0).map(([id]) => id).sort()
    if (!ready.length) throw new Error('dependency cycle')
    out.push(ready.map((id) => by.get(id)!))
    for (const id of ready) rem.delete(id)
    for (const d of rem.values()) for (const id of ready) d.delete(id)
  }
  return out
}

/**
 * Execution runtime for an ALREADY APPROVED run. It holds no operation content and no user credentials. Every call goes to
 * /api/genius-runs with the machine identity and is checked server-side against the persisted grant.
 */
export class ExecutePlanWorkflow extends WorkflowEntrypoint<Env, ExecuteInput> {
  private async call(path: string, body: unknown): Promise<{ status: number; json: any }> {
    const res = await fetch(`${this.env.ZEDUE_BASE_URL}/api/genius-runs`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${this.env.ZEDUE_SERVICE_TOKEN}` }, body: JSON.stringify(body) })
    if (res.status >= 500) throw new Error(`service error ${res.status}`) // transient: retried by the step policy
    return { status: res.status, json: await res.json().catch(() => ({})) }
  }
  async run(event: WorkflowEvent<ExecuteInput>, step: WorkflowStep): Promise<ExecuteOutput> {
    const input = event.payload
    const plan = layers(input.actions)
    // single use token: this step must not retry (a retry after success would be a replay and is refused)
    await step.do('claim', { retries: { limit: 0, delay: '1 second' }, timeout: '1 minute' }, async () => {
      const r = await this.call('claim', { op: 'claim', token: input.bootstrapToken })
      if (r.status !== 200) throw new NonRetryableError(`claim rejected (${r.status})`)
      return { ok: true }
    })
    const outcomes = new Map<string, Outcome>()
    for (const layer of plan) {
      const settled = await Promise.all(layer.map(async (a): Promise<Outcome> => {
        try {
          return await step.do(`action:${a.id}`, { retries: { limit: 5, delay: '2 seconds', backoff: 'exponential' }, timeout: '2 minutes' }, async () => {
            const r = await this.call('action', { op: 'action', runId: input.runId, actionId: a.id, planHash: input.planHash })
            if (r.status !== 200) return { id: a.id, status: 'failed' as const, error: `rejected (${r.status})` } // 4xx: a server decision, not retried
            const st = String(r.json.status)
            return { id: a.id, status: (st === 'done' ? 'done' : st === 'blocked' ? 'blocked' : 'failed') as Outcome['status'], ...(r.json.error ? { error: String(r.json.error) } : {}) }
          })
        } catch (e) { return { id: a.id, status: 'failed', error: e instanceof Error ? e.message : String(e) } }
      }))
      for (const o of settled) outcomes.set(o.id, o)
    }
    const fin = await step.do('finish', { retries: { limit: 5, delay: '2 seconds', backoff: 'exponential' }, timeout: '1 minute' }, async () => {
      const r = await this.call('finish', { op: 'finish', runId: input.runId, planHash: input.planHash })
      return { lifecycle: String(r.json.lifecycle ?? 'failed') }
    })
    return { runId: input.runId, workspaceId: input.workspaceId, lifecycle: fin.lifecycle, outcomes: input.actions.map((a) => outcomes.get(a.id) ?? { id: a.id, status: 'blocked' as const }) }
  }
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const auth = req.headers.get('authorization') ?? ''
    const expected = `Bearer ${env.ZEDUE_SERVICE_TOKEN}`
    if (!env.ZEDUE_SERVICE_TOKEN || auth.length !== expected.length || !crypto.subtle || !timingSafeEqual(auth, expected)) return new Response('unauthorized', { status: 401 })
    const url = new URL(req.url)
    if (req.method === 'POST' && url.pathname === '/start') {
      const input = (await req.json()) as ExecuteInput
      if (!input.runId || !input.planHash || !input.bootstrapToken || !Array.isArray(input.actions)) return new Response('bad payload', { status: 400 })
      const id = `run-${input.runId}`.slice(0, 100)
      try { return Response.json({ id: (await env.EXECUTE_PLAN.get(id)).id, reused: true }) } catch { /* not started yet */ }
      return Response.json({ id: (await env.EXECUTE_PLAN.create({ id, params: input })).id, reused: false })
    }
    const status = url.pathname.match(/^\/status\/(.+)$/)
    if (req.method === 'GET' && status) return Response.json(await (await env.EXECUTE_PLAN.get(status[1]!)).status())
    const cancel = url.pathname.match(/^\/cancel\/(.+)$/)
    if (req.method === 'POST' && cancel) { await (await env.EXECUTE_PLAN.get(decodeURIComponent(cancel[1]!))).terminate(); return Response.json({ ok: true }) }
    return new Response('not found', { status: 404 })
  },
}

function timingSafeEqual(a: string, b: string): boolean {
  let d = 0
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return d === 0
}
