/**
 * Typed action plan as a dependency DAG. Pure and deterministic: no I/O. The executor calls injected handlers
 * (the existing TypeScript services); it never mutates anything itself.
 */
import { mapLimit } from '#/lib/batch'

export type ActionStatus = 'planned' | 'running' | 'done' | 'failed' | 'blocked' | 'cancelled'
export type LifecycleState = 'planned' | 'draft_prepared' | 'awaiting_approval' | 'applying' | 'applied' | 'published' | 'failed' | 'blocked' | 'cancelled'

export interface PlannedAction {
  id: string
  type: string
  workspaceId: string
  target?: string
  input: Record<string, unknown>
  dependsOn: string[]
  permissions: string[]
  risk: 'low' | 'medium' | 'high'
  sideEffects: 'none' | 'internal' | 'external'
  idempotencyKey: string
}

export interface ActionResult {
  id: string
  status: ActionStatus
  output?: unknown
  error?: string
  blockedBy?: string[]
  verified?: boolean
}

export class PlanError extends Error {}

/** Throws on duplicate ids, unknown dependencies, self-dependencies and cycles. */
export function validatePlan(actions: PlannedAction[]): void {
  const ids = new Set<string>()
  for (const a of actions) {
    if (ids.has(a.id)) throw new PlanError(`duplicate action id ${a.id}`)
    ids.add(a.id)
  }
  for (const a of actions) {
    for (const d of a.dependsOn) {
      if (d === a.id) throw new PlanError(`action ${a.id} depends on itself`)
      if (!ids.has(d)) throw new PlanError(`action ${a.id} depends on unknown action ${d}`)
    }
  }
  layers(actions)
}

/** Kahn layering: each layer's actions are independent and may run in parallel. Throws on a cycle. */
export function layers(actions: PlannedAction[]): PlannedAction[][] {
  const remaining = new Map(actions.map((a) => [a.id, new Set(a.dependsOn)]))
  const byId = new Map(actions.map((a) => [a.id, a]))
  const out: PlannedAction[][] = []
  while (remaining.size) {
    const ready = [...remaining].filter(([, deps]) => deps.size === 0).map(([id]) => id).sort()
    if (!ready.length) throw new PlanError(`dependency cycle among: ${[...remaining.keys()].sort().join(', ')}`)
    out.push(ready.map((id) => byId.get(id)!))
    for (const id of ready) remaining.delete(id)
    for (const deps of remaining.values()) for (const id of ready) deps.delete(id)
  }
  return out
}

export interface ExecuteHooks {
  /** performs the mutation through existing services; receives outputs of prerequisites */
  run: (a: PlannedAction, upstream: Record<string, unknown>) => Promise<unknown>
  /** reads back persisted state; false means the write did not stick */
  verify?: (a: PlannedAction, output: unknown) => Promise<boolean>
  /** previously completed idempotency keys: those actions are not run again */
  completed?: Map<string, unknown>
  authorize?: (a: PlannedAction) => boolean
  /** how many actions of one layer run at the same time (default: no bound, which is only right for small plans) */
  concurrency?: number
}

export async function executePlan(actions: PlannedAction[], hooks: ExecuteHooks): Promise<ActionResult[]> {
  validatePlan(actions)
  const results = new Map<string, ActionResult>()
  for (const layer of layers(actions)) {
    await mapLimit(layer, hooks.concurrency ?? Number.MAX_SAFE_INTEGER, async (a) => {
        const bad = a.dependsOn.filter((d) => results.get(d)?.status !== 'done')
        if (bad.length) return void results.set(a.id, { id: a.id, status: 'blocked', blockedBy: bad, error: `blocked by ${bad.join(', ')}` })
        if (hooks.authorize && !hooks.authorize(a)) return void results.set(a.id, { id: a.id, status: 'failed', error: 'not authorized' })
        if (hooks.completed?.has(a.idempotencyKey)) return void results.set(a.id, { id: a.id, status: 'done', output: hooks.completed.get(a.idempotencyKey), verified: true })
        try {
          const upstream: Record<string, unknown> = {}
          for (const d of a.dependsOn) upstream[d] = results.get(d)!.output
          const output = await hooks.run(a, upstream)
          const verified = hooks.verify ? await hooks.verify(a, output) : true
          results.set(a.id, verified ? { id: a.id, status: 'done', output, verified } : { id: a.id, status: 'failed', output, verified, error: 'verification failed: persisted state does not match' })
        } catch (e) {
          results.set(a.id, { id: a.id, status: 'failed', error: e instanceof Error ? e.message : String(e) })
        }
    })
  }
  return actions.map((a) => results.get(a.id)!)
}

/** Final report generated only from actual results. */
export function report(actions: PlannedAction[], results: ActionResult[]): { state: LifecycleState; partial: boolean; text: string } {
  const by = (s: ActionStatus) => results.filter((r) => r.status === s)
  const name = (id: string) => actions.find((a) => a.id === id)?.type ?? id
  const done = by('done'), failed = by('failed'), blocked = by('blocked')
  const lines: string[] = []
  if (done.length) lines.push(`Completed (${done.length}): ${done.map((r) => name(r.id)).join(', ')}`)
  for (const r of failed) lines.push(`Failed: ${name(r.id)} (${r.error})`)
  for (const r of blocked) lines.push(`Blocked: ${name(r.id)} (${r.blockedBy?.length ? `waiting on ${r.blockedBy.map(name).join(', ')}` : r.error ?? 'a prerequisite did not complete'})`)
  if (!lines.length) lines.push('Nothing to do.')
  // Applied only when every action is done and verified. A mix is reported as failed/blocked with partial=true so a draft or a
  // half-finished run is never described as applied. Nothing here is ever 'published': publication is verified separately.
  const partial = done.length > 0 && done.length < results.length
  const state: LifecycleState = done.length === results.length ? 'applied' : failed.length ? 'failed' : 'blocked'
  return { state, partial, text: lines.join('\n') }
}
