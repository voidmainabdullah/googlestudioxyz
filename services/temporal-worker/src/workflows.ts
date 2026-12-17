import { ApplicationFailure, CancellationScope, defineQuery, isCancellation, proxyActivities, setHandler, sleep } from '@temporalio/workflow'
import type * as activities from './activities.ts'
import type { ActionOutcome, ExecuteInput, ExecuteOutput } from './contracts.ts'

export const statusQuery = defineQuery<{ state: string; outcomes: ActionOutcome[] }>('status')

// Idempotent on the server, so retrying is safe. Authorization and validation rejections are not retried.
const act = proxyActivities<typeof activities>({
  startToCloseTimeout: '2 minutes',
  retry: { initialInterval: '2s', backoffCoefficient: 2, maximumInterval: '1 minute', maximumAttempts: 5, nonRetryableErrorTypes: ['ValidationError', 'AuthorizationError', 'ConfigError'] },
})
// The claim token is single use: never retry it.
const claimOnce = proxyActivities<typeof activities>({ startToCloseTimeout: '1 minute', retry: { maximumAttempts: 1 } })

function layers<T extends { id: string; dependsOn: string[] }>(actions: T[]): T[][] {
  const ids = new Set(actions.map((a) => a.id))
  for (const a of actions) for (const d of a.dependsOn) if (!ids.has(d) || d === a.id) throw ApplicationFailure.nonRetryable(`invalid dependency ${d} on ${a.id}`, 'ValidationError')
  const remaining = new Map(actions.map((a) => [a.id, new Set(a.dependsOn)]))
  const byId = new Map(actions.map((a) => [a.id, a]))
  const out: T[][] = []
  while (remaining.size) {
    const ready = [...remaining].filter(([, d]) => d.size === 0).map(([id]) => id).sort()
    if (!ready.length) throw ApplicationFailure.nonRetryable('dependency cycle', 'ValidationError')
    out.push(ready.map((id) => byId.get(id)!))
    for (const id of ready) remaining.delete(id)
    for (const d of remaining.values()) for (const id of ready) d.delete(id)
  }
  return out
}

/**
 * Durable runner for an ALREADY APPROVED run. It holds no operation content and no user credentials; every step is authorised by
 * the server against the persisted grant. Cancellation stops further steps (the server also refuses them once approval is revoked).
 */
export async function executeApprovedRun(input: ExecuteInput): Promise<ExecuteOutput> {
  const outcomes = new Map<string, ActionOutcome>()
  let state = 'claiming'
  setHandler(statusQuery, () => ({ state, outcomes: [...outcomes.values()] }))
  const result = (lifecycle: string): ExecuteOutput => ({ runId: input.runId, workspaceId: input.workspaceId, lifecycle, outcomes: input.actions.map((a) => outcomes.get(a.id) ?? { id: a.id, status: 'blocked' as const }) })
  try {
    const plan = layers(input.actions)
    await claimOnce.claimRun({ token: input.bootstrapToken })
    state = 'applying'
    for (const layer of plan) {
      await Promise.all(layer.map(async (a) => {
        try {
          const r = await act.runAction({ runId: input.runId, actionId: a.id, planHash: input.planHash })
          outcomes.set(a.id, { id: a.id, status: r.status === 'done' ? 'done' : r.status === 'blocked' ? 'blocked' : 'failed', ...(r.error ? { error: r.error } : {}) })
        } catch (e) {
          if (isCancellation(e)) throw e
          outcomes.set(a.id, { id: a.id, status: 'failed', error: e instanceof Error ? e.message : String(e) })
        }
      }))
    }
    const fin = await act.finishRun({ runId: input.runId, planHash: input.planHash })
    state = fin.lifecycle
    return result(fin.lifecycle)
  } catch (e) {
    if (isCancellation(e)) {
      state = 'cancelled'
      await CancellationScope.nonCancellable(() => sleep(0))
      return result('cancelled')
    }
    throw e
  }
}
