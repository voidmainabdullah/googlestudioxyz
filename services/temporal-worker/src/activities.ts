import { ApplicationFailure } from '@temporalio/activity'
import type { ActionResult } from './contracts.ts'

export interface ServiceConfig { baseUrl: string; /** machine identity (ZEDUE_SERVICE_TOKEN); never a user credential */ token: string; fetch?: typeof fetch }
let cfg: ServiceConfig | null = null
export const configure = (c: ServiceConfig) => void (cfg = c)

async function call<T>(body: Record<string, unknown>): Promise<T> {
  if (!cfg) throw ApplicationFailure.nonRetryable('worker not configured', 'ConfigError')
  const res = await (cfg.fetch ?? fetch)(`${cfg.baseUrl}/api/genius-runs`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${cfg.token}` }, body: JSON.stringify(body) })
  // 4xx are decisions by the server (replayed token, revoked approval, changed plan): retrying cannot change them
  if (res.status >= 400 && res.status < 500) throw ApplicationFailure.nonRetryable(`rejected (${res.status}): ${(await res.text()).slice(0, 200)}`, res.status === 401 || res.status === 403 ? 'AuthorizationError' : 'ValidationError')
  if (!res.ok) throw new Error(`service error ${res.status}`) // transient: retried by policy
  return (await res.json()) as T
}

/** Trades the single-use bootstrap token for the right to run this exact plan. Runs first and only once (a retry after success is a replay and is refused). */
export const claimRun = (i: { token: string }) => call<{ ok: boolean; runId: string }>({ op: 'claim', token: i.token })
/** Executes ONE approved action. The server loads its content from the stored plan; the runtime sends only ids and the plan hash. Idempotent on the server. */
export const runAction = (i: { runId: string; actionId: string; planHash: string }) => call<ActionResult>({ op: 'action', ...i }).then(({ status, error }) => ({ status, error }))
export const finishRun = (i: { runId: string; planHash: string }) => call<{ state: string; lifecycle: string }>({ op: 'finish', ...i })
