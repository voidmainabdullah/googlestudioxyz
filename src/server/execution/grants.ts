import { layers, type PlannedAction } from '#/genius/plan/dag'
import type { CrmRepository } from '#/server/crm/repository'
import { limits } from '#/genius/limits'
import { mapLimit } from '#/lib/batch'
import { compileSchemaOps, runSchemaAction, SchemaOpsBody, verifySchemaAction, type SchemaOp } from '#/server/genius/schemaOps'
import { ApiError } from '#/server/http'

/**
 * Delegated authorization for machine-executed runs.
 *   1. A signed-in user approves an exact plan. We store the canonical plan, its SHA-256 hash and the user/workspace in execution_runs.
 *   2. We hand the runtime a short-lived, single-use, claim-only token. It carries no user credentials and cannot mutate anything.
 *   3. Every action call is authenticated by the machine identity (checked in the route) AND re-checked here against the persisted
 *      grant: run id, plan hash, expiry, approval state, the action's presence in the stored plan, its dependencies, and the
 *      user's CURRENT permissions in the database. The action content always comes from the stored plan, never from the request.
 */
export const GRANT_TTL_MS = 24 * 3600_000
export const TOKEN_TTL_SEC = 600

// ---------------------------------------------------------------- canonical plan hash
export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`
  if (v && typeof v === 'object') return `{${Object.keys(v as object).sort().filter((k) => (v as Record<string, unknown>)[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonicalJson((v as Record<string, unknown>)[k])}`).join(',')}}`
  return JSON.stringify(v)
}
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('')
const sha256 = async (s: string) => hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))
/** Operations are sorted by id first, so reordering the same plan does not change its hash but changing any operation does. */
export const planHashOf = (ops: SchemaOp[]) => sha256(canonicalJson([...ops].sort((a, b) => a.id.localeCompare(b.id))))

// ---------------------------------------------------------------- bootstrap token (HS256, WebCrypto: runs in a Worker)
export interface TokenClaims { iss: 'zedue'; aud: 'zedue-runtime'; scope: 'run.claim'; sub: string; run: string; ws: string; hash: string; exp: number; jti: string }
const b64u = (b: ArrayBuffer | string) => btoa(typeof b === 'string' ? b : String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const unb64u = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))
const hmacKey = (secret: string, use: 'sign' | 'verify') => crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [use])

export async function signBootstrapToken(secret: string, run: { id: string; ws: string; user: string; hash: string }, now = Date.now(), ttlSec = TOKEN_TTL_SEC): Promise<string> {
  if (secret.length < 32) throw new ApiError(503, 'signing_not_configured', 'The execution signing secret is missing or too short (32+ characters).', { details: {} })
  const claims: TokenClaims = { iss: 'zedue', aud: 'zedue-runtime', scope: 'run.claim', sub: run.user, run: run.id, ws: run.ws, hash: run.hash, exp: Math.floor(now / 1000) + ttlSec, jti: crypto.randomUUID() }
  const body = `${b64u(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))}.${b64u(JSON.stringify(claims))}`
  return `${body}.${b64u(await crypto.subtle.sign('HMAC', await hmacKey(secret, 'sign'), new TextEncoder().encode(body)))}`
}
export async function verifyBootstrapToken(secret: string, token: string, now = Date.now()): Promise<TokenClaims> {
  const bad = () => new ApiError(401, 'invalid_token', 'The execution token is invalid or expired.', { details: {} })
  const [h, p, s] = token.split('.')
  if (!h || !p || !s || secret.length < 32) throw bad()
  try {
    if (JSON.parse(new TextDecoder().decode(unb64u(h))).alg !== 'HS256') throw bad()
    if (!(await crypto.subtle.verify('HMAC', await hmacKey(secret, 'verify'), unb64u(s), new TextEncoder().encode(`${h}.${p}`)))) throw bad()
    const c = JSON.parse(new TextDecoder().decode(unb64u(p))) as TokenClaims
    if (c.iss !== 'zedue' || c.aud !== 'zedue-runtime' || c.scope !== 'run.claim' || !(c.exp * 1000 > now)) throw bad()
    return c
  } catch (e) {
    throw e instanceof ApiError ? e : bad()
  }
}

// ---------------------------------------------------------------- persisted runs
export interface RunRow {
  execution_id: string; workspace_id: string; user_id: string; idempotency_key: string; provider: 'inline' | 'cloudflare_workflows' | 'temporal'; provider_execution_id: string
  plan_hash: string; plan: SchemaOp[]; approval_state: 'approved' | 'revoked'; grant_expires_at: string; claimed_at: string | null
  action_status: Record<string, { status: string; error?: string }>; state: 'running' | 'completed' | 'failed' | 'cancelled'; lifecycle: string; verification: unknown
}
export interface RpcLike { rpc: (fn: string, args?: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { message: string } | null }> }
export class RunStore {
  constructor(private readonly db: RpcLike) {}
  private async call<T>(fn: string, args: Record<string, unknown>): Promise<T> {
    const { data, error } = await this.db.rpc(fn, args)
    if (error) throw new ApiError(500, 'run_store_error', 'Could not read or write the execution run.', { details: { fn } })
    return data as T
  }
  create(run: Record<string, unknown>) { return this.call<RunRow>('zedue_run_create', { p_run: run }) }
  get(id: string) { return this.call<RunRow | null>('zedue_run_get', { p_run_id: id }) }
  setProvider(id: string, pid: string) { return this.call<boolean>('zedue_run_set_provider', { p_run_id: id, p_provider_execution_id: pid }) }
  claim(jti: string, id: string) { return this.call<boolean>('zedue_run_claim', { p_jti: jti, p_run_id: id }) }
  recordAction(id: string, actionId: string, status: { status: string; error?: string }) { return this.call<unknown>('zedue_run_action', { p_run_id: id, p_action_id: actionId, p_status: status }) }
  finish(id: string, state: string, lifecycle: string, verification: unknown, error?: string) { return this.call<RunRow>('zedue_run_finish', { p_run_id: id, p_state: state, p_lifecycle: lifecycle, p_verification: verification, p_error: error ?? null }) }
  cancel(id: string) { return this.call<RunRow | null>('zedue_run_cancel', { p_run_id: id }) }
}

export interface GrantDeps {
  store: RunStore
  /** the repository acting AS this user (their own JWT). Revoked membership or permissions make every call fail. */
  repoFor: (userId: string) => CrmRepository | Promise<CrmRepository>
  now?: () => number
}
const fail = (status: number, code: string, message: string) => new ApiError(status, code, message, { details: {} })

/** The signed-in user's approval: validates the plan, membership and permissions, then persists the grant. */
export async function approveRun(d: GrantDeps, a: { userId: string; repo: CrmRepository; workspaceId: string; ops: unknown; provider: RunRow['provider'] }): Promise<{ run: RunRow; actions: PlannedAction[] }> {
  const ops = SchemaOpsBody.parse(a.ops)
  const actions = compileSchemaOps(ops, a.workspaceId) // schema, unknown references, cycles
  const w = (await a.repo.listWorkspaces()).find((x) => x.id === a.workspaceId)
  if (!w) throw fail(404, 'workspace_not_found', 'That workspace does not exist or you are not a member.')
  const held = new Set<string>(w.permissions ?? [])
  const lacking = [...new Set(actions.flatMap((x) => x.permissions))].filter((p) => !held.has(p))
  if (lacking.length) throw fail(403, 'forbidden', `You do not have permission to approve this plan (${lacking.join(', ')}).`)
  const hash = await planHashOf(ops)
  const now = (d.now ?? Date.now)()
  const run = await d.store.create({ execution_id: `run_${crypto.randomUUID()}`, workspace_id: a.workspaceId, user_id: a.userId, idempotency_key: `${a.userId}:${hash}`, provider: a.provider, plan_hash: hash, plan: ops, grant_expires_at: new Date(now + GRANT_TTL_MS).toISOString() })
  return { run, actions }
}

async function loadAuthorizedRun(d: GrantDeps, runId: string, planHash: string): Promise<{ run: RunRow; actions: PlannedAction[] }> {
  const run = await d.store.get(runId)
  if (!run) throw fail(404, 'run_not_found', 'No such execution run.')
  if (run.approval_state !== 'approved' || run.state === 'cancelled') throw fail(403, 'approval_revoked', 'This run is cancelled or its approval was revoked.')
  if (run.state !== 'running') throw fail(409, 'run_finished', 'This run has already finished.')
  if (new Date(run.grant_expires_at).getTime() <= (d.now ?? Date.now)()) throw fail(403, 'grant_expired', 'The approval for this run has expired.')
  if (run.plan_hash !== planHash) throw fail(409, 'plan_changed', 'The plan does not match what the user approved.')
  if ((await planHashOf(run.plan)) !== run.plan_hash) throw fail(409, 'plan_tampered', 'The stored plan no longer matches its approval hash.')
  return { run, actions: compileSchemaOps(run.plan, run.workspace_id) }
}

/** Runtime step 1: trade the bootstrap token for permission to start this exact run. Single use. */
export async function claimRun(d: GrantDeps, secret: string, token: string): Promise<{ runId: string; planHash: string; actionIds: string[] }> {
  const c = await verifyBootstrapToken(secret, token, (d.now ?? Date.now)())
  const { run, actions } = await loadAuthorizedRun(d, c.run, c.hash)
  if (run.user_id !== c.sub || run.workspace_id !== c.ws) throw fail(403, 'token_mismatch', 'The token does not belong to this run.')
  if (!(await d.store.claim(c.jti, run.execution_id))) throw fail(409, 'token_replayed', 'This execution token was already used.')
  return { runId: run.execution_id, planHash: run.plan_hash, actionIds: actions.map((a) => a.id) }
}

/** Runtime step 2 (repeatable, idempotent): execute ONE action of the stored plan as the approving user. */
export async function runApprovedAction(d: GrantDeps, a: { runId: string; actionId: string; planHash: string }): Promise<{ status: string; error?: string }> {
  const { run, actions } = await loadAuthorizedRun(d, a.runId, a.planHash)
  if (!run.claimed_at) throw fail(403, 'not_claimed', 'The run has not been claimed with its bootstrap token.')
  const action = actions.find((x) => x.id === a.actionId)
  if (!action) throw fail(403, 'action_not_approved', 'That action is not part of the approved plan.')
  const prior = run.action_status[action.id]
  if (prior && (prior.status === 'done' || prior.status === 'blocked' || prior.status === 'failed')) return prior
  const record = async (s: { status: string; error?: string }) => (await d.store.recordAction(run.execution_id, action.id, s), s)
  const bad = action.dependsOn.filter((x) => run.action_status[x]?.status !== 'done')
  if (bad.length) return record({ status: 'blocked', error: `blocked by ${bad.join(', ')}` })
  try {
    const repo = await d.repoFor(run.user_id)
    const w = (await repo.listWorkspaces()).find((x) => x.id === run.workspace_id)
    const held = new Set<string>(w?.permissions ?? [])
    if (!w || !action.permissions.every((p) => held.has(p))) return record({ status: 'failed', error: 'permission revoked or workspace no longer accessible' })
    await runSchemaAction(repo, run.workspace_id, action)
    if (!(await verifySchemaAction(repo, run.workspace_id, action))) return record({ status: 'failed', error: 'verification failed: persisted state does not match' })
    return record({ status: 'done' })
  } catch (e) {
    return record({ status: 'failed', error: e instanceof Error ? e.message.slice(0, 300) : 'error' })
  }
}

/** Runtime step 3: actions never reported (their prerequisites failed) are blocked; the run's final state is computed from persisted statuses. */
export async function finishRun(d: GrantDeps, a: { runId: string; planHash: string }): Promise<RunRow> {
  const { run, actions } = await loadAuthorizedRun(d, a.runId, a.planHash)
  const status: RunRow['action_status'] = { ...run.action_status }
  for (const x of actions) if (!status[x.id]) { status[x.id] = { status: 'blocked', error: 'prerequisite did not complete' }; await d.store.recordAction(run.execution_id, x.id, status[x.id]!) }
  const vals = actions.map((x) => status[x.id]!.status)
  const all = vals.every((s) => s === 'done')
  return d.store.finish(run.execution_id, all ? 'completed' : 'failed', all ? 'applied' : vals.includes('failed') ? 'failed' : 'blocked', { actions: status, partial: !all && vals.includes('done') })
}

/** Inline runtime: the very same grant path (token claim, per-action grant checks, finish), executed in-process layer by layer. */
export async function runInline(d: GrantDeps, secret: string, run: RunRow): Promise<RunRow> {
  const actions = compileSchemaOps(run.plan, run.workspace_id)
  await claimRun(d, secret, await signBootstrapToken(secret, { id: run.execution_id, ws: run.workspace_id, user: run.user_id, hash: run.plan_hash }, (d.now ?? Date.now)()))
  // layer by layer (a layer's actions do not depend on each other), at most `concurrency` at the same time: a plan of thousands of actions never opens thousands of database calls at once
  for (const layer of layers(actions)) await mapLimit(layer, limits().concurrency, (x) => runApprovedAction(d, { runId: run.execution_id, actionId: x.id, planHash: run.plan_hash }))
  return finishRun(d, { runId: run.execution_id, planHash: run.plan_hash })
}
