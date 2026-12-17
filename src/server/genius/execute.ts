import { z } from 'zod'
import type { BaseCheckpointSaver } from '@langchain/langgraph'
import { classifyTurn } from '#/genius/intelligence/conversationGate'
import { buildGenius } from '#/genius/plan/graph'
import type { Capability, CapabilityAgents } from '#/genius/plan/capabilities'
import type { ActionResult, LifecycleState } from '#/genius/plan/dag'
import type { CrmRepository } from '#/server/crm/repository'
import type { ExecutionProvider, RuntimeProvider } from '#/server/execution/provider'
import { approveRun, planHashOf, runInline, signBootstrapToken, type GrantDeps, type RunRow } from '#/server/execution/grants'
import type { StartPayload } from '#/server/execution/adapters'
import { ApiError } from '#/server/http'
import { presentationFromData, type Presentation, type ToolResultLike } from '#/genius/present/contract'
import { compileSchemaOps, opLabel, previewSchemaOps, SchemaOpsBody, verifySchemaAction, type SchemaOp } from './schemaOps'
import { decompose, isAfterTask } from '#/genius/core/decompose'
import { finishCore, planRepair, CoreError, type CoreDeps, type CoreFinding } from '#/genius/core/core'
import { planCoreBatched } from '#/genius/core/batches'
import type { LedgerPort } from '#/genius/memory/memstrata'
import { noopTracer, type Tracer, type TraceHandle } from '#/genius/observability/tracing'
import { recordAppliedPlan } from './ledger'
import { checkOps } from './propose'

/**
 * POST /api/genius-execute, the one request path from the Genius UI to the database:
 *   message -> LangGraph (read | write) -> model proposes typed ops (or the UI sends back the exact ops it showed) -> dependency DAG
 *   -> awaiting_approval (nothing is changed) -> user approves the exact plan hash -> persisted grant (execution_runs)
 *   -> ONE runtime (inline, Cloudflare Workflows or Temporal) -> per-action grant checks -> CrmRepository -> read-back -> report.
 */
export const GeniusExecuteBody = z.object({
  workspaceId: z.string().regex(/^[A-Za-z0-9_-]{1,80}$/),
  request: z.string().trim().min(1).max(8000),
  /** the exact operations the user reviewed (second call); omitted on the first call, where the model proposes them */
  ops: SchemaOpsBody.optional(),
  /** hash the user reviewed; an approval whose ops hash differently is refused */
  planHash: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  approved: z.boolean().optional(),
  threadId: z.string().regex(/^[A-Za-z0-9_-]{1,60}$/).optional(),
  /** a few earlier chat lines for follow-ups such as "add nh hwa" */
  history: z.array(z.string().max(1000)).max(10).optional(),
  /** the UI already has its own answer path: when this is a read-only request, route it back without answering */
  writeOnly: z.boolean().optional(),
  /** the Discuss Only switch: changes are explained in text, never planned, approved or applied */
  discussOnly: z.boolean().optional(),
}).strict()
export type GeniusExecuteBody = z.infer<typeof GeniusExecuteBody>

export interface ExecuteDeps {
  repo: CrmRepository
  userId: string
  grants: GrantDeps
  secret: string
  hasModules: boolean
  knownNames?: string[]
  /** the read-only data assistant; `steps` are the real tool outputs it used (the only source of figures in summaries and reports) */
  answer: (request: string) => Promise<string | { text: string; steps?: ToolResultLike[] }>
  /** answers a conversational turn from the chat so far (no CRM read, no plan); `history` is "user: ..." / "assistant: ..." lines */
  converse?: (request: string, history: string[]) => Promise<string>
  propose: (request: string, history?: string[]) => Promise<SchemaOp[]>
  /** the same proposal step with a scope: Genius Core uses it to delegate parts of one request to its plan agents (without it the request is proposed whole, as before) */
  proposeScoped?: CoreDeps['propose']
  runtime: { wanted: RuntimeProvider; note?: string }
  providers?: Partial<Record<RuntimeProvider, ExecutionProvider>>
  checkpointer?: BaseCheckpointSaver
  /** capability agents of the orchestrator (read-only reporting/analysis/dry run/verify, integration checks) */
  capabilities?: CapabilityAgents
  /** MemStrata: what an applied plan teaches the workspace's memory (best effort, never decides whether a run succeeded) */
  ledger?: LedgerPort
  /** tracing (Langfuse-compatible); nothing here ever changes the outcome of a request */
  tracer?: Tracer
}

export interface ExecuteResponse {
  ok: boolean
  route: 'read' | 'write' | 'conversation'
  lifecycle: LifecycleState
  runtime?: RuntimeProvider
  runId?: string
  planHash?: string
  response: string
  /** gate result for read/conversation turns: what kind of message this was, and whether a change request was held back by Discuss Only */
  kind?: string
  suppressed?: boolean
  quick?: boolean
  /** typed presentation (validated on the client): which interface this response should use */
  presentation?: Presentation
  ops?: SchemaOp[]
  actions: { id: string; type: string; label?: string; dependsOn: string[]; status: string; error?: string }[]
  /** which orchestrator capability handled the turn, when one did */
  capability?: Capability
  /** the specialist agents that worked on the plan, with what each did (present when more than one was involved) */
  agents?: { id: string; agent: string; label: string; status: string; detail: string; opIds: string[] }[]
  /** a run that did not finish: corrected operations from the agents that own the failed ones. A PROPOSAL: it needs its own approval and nothing in it has run. */
  repair?: { ops: SchemaOp[]; planHash: string; summary: string }
}

const asActions = (xs: { id: string; type: string; label?: string; dependsOn: string[]; status: string; error?: string }[]) =>
  xs.map((a) => ({ id: a.id, type: a.type, ...(a.label ? { label: a.label.slice(0, 160) } : {}), dependsOn: a.dependsOn, status: (['planned', 'running', 'done', 'failed', 'blocked', 'cancelled'].includes(a.status) ? a.status : 'planned') as 'planned', ...(a.error ? { error: a.error.slice(0, 300) } : {}) }))

const statusOf = (run: RunRow, id: string) => run.action_status?.[id]

export async function handleGeniusExecute(d: ExecuteDeps, body: GeniusExecuteBody): Promise<ExecuteResponse> {
  const tracer = d.tracer ?? noopTracer
  const trace = tracer.trace('genius.execute', { tenantId: body.workspaceId, userId: d.userId, sessionId: body.threadId, tags: [body.approved ? 'approved' : 'proposal'], metadata: { requestChars: body.request.length, hasOps: !!body.ops, discussOnly: !!body.discussOnly } })
  try {
    const out = await runGeniusExecute(d, body, trace)
    trace.update({ route: out.route, lifecycle: out.lifecycle, capability: out.capability })
    const acts = out.actions ?? []
    if (acts.length) trace.score('ops_success_rate', acts.filter((a) => a.status === 'done').length / acts.length)
    trace.end({ output: { route: out.route, lifecycle: out.lifecycle }, level: out.ok ? 'DEFAULT' : 'WARNING' })
    return out
  } catch (e) {
    trace.end({ level: 'ERROR', statusMessage: e instanceof Error ? e.message : 'error' })
    throw e
  } finally {
    await tracer.flush()
  }
}

async function runGeniusExecute(d: ExecuteDeps, body: GeniusExecuteBody, trace: TraceHandle): Promise<ExecuteResponse> {
  const ws = body.workspaceId
  let ops: SchemaOp[] = body.ops ?? []
  let run: RunRow | undefined
  let pending = false
  let readSteps: ToolResultLike[] = []
  let delegation: string[] = []
  let agents: ExecuteResponse['agents']
  let findings: CoreFinding[] = []
  const graph = buildGenius({
    discussOnly: body.discussOnly,
    forceWrite: !!body.ops && !body.discussOnly,
    hasModules: d.hasModules,
    knownNames: d.knownNames,
    history: body.history,
    // the UI has its own answer path for conversation (writeOnly); otherwise the conversation is answered as one, never as a CRM read
    converse: async (req, history) => {
      if (body.writeOnly) return ''
      if (d.converse) return d.converse(req, history)
      const r = await d.answer(req)
      return typeof r === 'string' ? r : r.text
    },
    capabilities: d.capabilities && {
      ...d.capabilities,
      read: async (c, req) => {
        const r = await d.capabilities!.read(c, req)
        if (typeof r === 'string') return r
        readSteps = (r.steps ?? []) as ToolResultLike[]
        return r.text
      },
    },
    read: async (req) => {
      // writeOnly: the UI has its own answer path for conversation; only data questions are answered here
      if (body.writeOnly) { const k = classifyTurn(req, { discussOnly: body.discussOnly, hasModules: d.hasModules, knownNames: d.knownNames }).kind; if (k !== 'read' && k !== 'analysis') return '' }
      const r = await d.answer(req)
      if (typeof r === 'string') return r
      readSteps = r.steps ?? []
      return r.text
    },
    plan: async () => {
      if (!ops.length && d.proposeScoped) {
        const ws0 = (await d.repo.listWorkspaces()).find((w) => w.id === ws)
        if (!ws0) throw new ApiError(404, 'workspace_not_found', 'That workspace does not exist or you are not a member.', { details: {} })
        const snap = await d.repo.snapshot(ws)
        const shape = { modules: (snap.modules ?? []).filter((m) => !m.deletedAt).map((m) => ({ id: m.id, name: m.name, fields: m.fields as unknown as { id: string; label: string; type: string }[] })) }
        try {
          const planSpan = trace.span('plan', body.request)
          const cp = await planCoreBatched(body.request, { permissions: ws0.permissions ?? [], shape, history: body.history, propose: d.proposeScoped, capabilities: d.capabilities }, checkOps).catch((e) => { planSpan.end({ level: 'ERROR', statusMessage: e instanceof Error ? e.message : 'error' }); throw e })
          planSpan.end({ output: { ops: cp.ops.length, rounds: cp.rounds, issues: cp.issues.length }, level: cp.issues.length ? 'WARNING' : 'DEFAULT', metadata: { agents: cp.tasks.map((t) => t.agent), stoppedBecause: cp.stoppedBecause } })
          if (cp.issues.length) throw new ApiError(422, 'plan_invalid', `${cp.issues.slice(0, 3).map((i) => i.message.replace(/ Nothing was changed\.$/, '')).join(' ')} Nothing was changed.`, { details: { issues: cp.issues } })
          ops = cp.ops
          if (cp.delegated) { delegation = cp.reports.map((r) => `${r.label}: ${r.detail}`); agents = cp.reports.map((r) => ({ id: r.id, agent: r.agent, label: r.label, status: r.status, detail: r.detail, opIds: r.opIds })) }
        } catch (e) {
          if (e instanceof CoreError) throw new ApiError(e.status, e.code, e.message, { details: e.details })
          throw e
        }
      } else if (!ops.length) ops = await d.propose(body.request, body.history)
      if (!ops.length) throw new ApiError(422, 'no_plan', 'I did not find anything to change in that message. Nothing was changed.', { details: {} })
      if (body.planHash && body.planHash !== (await planHashOf(ops))) throw new ApiError(409, 'plan_changed', 'The plan changed after you reviewed it. Review it again before approving.', { details: {} })
      return compileSchemaOps(ops, ws)
    },
    execute: async (actions) => {
      const wanted = d.runtime.wanted
      const execSpan = trace.span('execute', { actions: actions.length, runtime: wanted })
      const approved = await approveRun(d.grants, { userId: d.userId, repo: d.repo, workspaceId: ws, ops, provider: wanted })
      run = approved.run
      if (wanted === 'inline') {
        run = await runInline(d.grants, d.secret, run)
        if (d.ledger) {
          const applied = new Set(actions.filter((a) => statusOf(run!, a.id)?.status === 'done').map((a) => a.id))
          const n = await recordAppliedPlan(d.ledger, ws, ops, { runId: run.execution_id, userId: d.userId, applied })
          trace.event('ledger.recorded', { facts: n })
        }
        const after = decompose(body.request).filter(isAfterTask)
        if (after.length) {
          const compiled = compileSchemaOps(ops, ws)
          findings = await finishCore(after, {
            capabilities: d.capabilities,
            // the verification agent reads every approved change back from the database again, independently of the run's own checks
            readBack: async () => {
              const bad: string[] = []
              for (const a of compiled) if (!(await verifySchemaAction(d.repo, ws, a).catch(() => false))) bad.push(a.id)
              return bad.length ? { ok: false, text: `Read back from the database: ${compiled.length - bad.length} of ${compiled.length} changes found as approved. NOT found: ${bad.join(', ')}.` } : { ok: true, text: `Read back from the database: all ${compiled.length} changes were found as approved.` }
            },
          })
        }
      } else if (run.provider_execution_id === 'pending') {
        const provider = d.providers?.[wanted]
        if (!provider) throw new ApiError(503, 'runtime_unavailable', `${wanted} is not configured. Nothing was started.`, { details: {} })
        const payload: StartPayload = { runId: run.execution_id, workspaceId: ws, planHash: run.plan_hash, bootstrapToken: await signBootstrapToken(d.secret, { id: run.execution_id, ws, user: d.userId, hash: run.plan_hash }), actions: actions.map((a) => ({ id: a.id, type: a.type, dependsOn: a.dependsOn, idempotencyKey: a.idempotencyKey })) }
        try {
          const { providerExecutionId } = await provider.start({ executionId: run.execution_id, workspaceId: ws, workflowType: 'genius.execute', workflowVersion: 1, idempotencyKey: run.idempotency_key, payload, traits: { longRunning: true, crossSystem: false, needsApprovalWait: false, workerNative: wanted === 'cloudflare_workflows' } })
          await d.grants.store.setProvider(run.execution_id, providerExecutionId)
        } catch (e) {
          await d.grants.store.cancel(run.execution_id) // never silently switch provider: the run is cancelled, not re-routed
          throw new ApiError(502, 'runtime_start_failed', `${wanted} could not start the run (${e instanceof Error ? e.message : 'error'}). Nothing was changed.`, { details: {} })
        }
        pending = true
      } else pending = run.state === 'running' // duplicate submission: the run is already started, do not start it again
      const results: ActionResult[] = actions.map((a) => {
        const s = statusOf(run!, a.id)
        return { id: a.id, status: (s?.status as ActionResult['status']) ?? (pending ? 'running' : 'blocked'), ...(s?.error ? { error: s.error } : {}) }
      })
      execSpan.end({ output: { done: results.filter((r) => r.status === 'done').length, total: results.length }, level: results.some((r) => r.status === 'failed') ? 'WARNING' : 'DEFAULT' })
      return { results, lifecycle: pending ? 'applying' : (run.lifecycle as LifecycleState), text: results.map((r) => `${r.status}: ${r.id}${r.error ? ` (${r.error})` : ''}`).join('\n') }
    },
  }, d.checkpointer)
  const out = await graph.invoke({ request: body.request, approved: !!body.approved }, { configurable: { thread_id: `${ws}:${body.threadId ?? crypto.randomUUID()}`, workspace_id: ws } })
  if (out.route === 'conversation') {
    const kind = out.kind
    const presentation: Presentation | undefined = out.response ? { type: out.quick || kind !== 'question' ? 'conversation' : 'explanation', markdown: out.response } : undefined
    return { ok: true, route: 'conversation', lifecycle: out.lifecycle ?? 'applied', response: out.response ?? '', actions: [], kind, suppressed: out.suppressed, quick: !!out.quick, ...(presentation ? { presentation } : {}) }
  }
  if (out.route === 'read') {
    const kind = out.kind
    const presentation: Presentation | undefined = !out.response ? undefined
      : out.quick ? { type: 'conversation', markdown: out.response }
      : (kind === 'read' || kind === 'analysis') ? (presentationFromData({ request: body.request, answer: out.response, steps: readSteps, wantReport: kind === 'analysis' }) ?? { type: 'answer', markdown: out.response })
      : { type: kind === 'question' ? 'explanation' : 'conversation', markdown: out.response }
    const cap = out.capability ? { capability: out.capability } : {}
    if (out.capability && out.response && !out.quick) {
      const wantReport = out.capability === 'report' || out.capability === 'full_report' || out.capability === 'analytics' || out.capability === 'analyze'
      const p: Presentation = (readSteps.length ? presentationFromData({ request: body.request, answer: out.response, steps: readSteps, wantReport }) : undefined) ?? { type: 'answer', markdown: out.response }
      return { ok: true, route: 'read', lifecycle: out.lifecycle, response: out.response, actions: [], kind, ...cap, presentation: p }
    }
    return { ok: true, route: 'read', lifecycle: out.lifecycle, response: out.response, actions: [], kind, suppressed: out.suppressed, quick: !!out.quick, ...cap, ...(presentation ? { presentation } : {}) }
  }
  // the Integration agent stopped before planning (not connected, or missing scopes): nothing was planned or changed
  if (out.lifecycle === 'blocked' && !out.actions) return { ok: false, route: 'write', lifecycle: 'blocked', response: out.response, actions: [], ...(out.capability ? { capability: out.capability } : {}), presentation: { type: 'answer', markdown: out.response } }
  const planHash = await planHashOf(ops)
  const labelOf = (id: string) => opLabel(ops.find((o) => o.id === id))
  const meta = out.actions.map((a) => ({ id: a.id, type: a.type, ...(labelOf(a.id) ? { label: labelOf(a.id) } : {}), dependsOn: a.dependsOn }))
  if (out.lifecycle === 'awaiting_approval') {
    const actions = meta.map((m) => ({ ...m, status: 'planned' }))
    // structural and data-flow ops show their impact (and validation) before the user approves
    const notes = await previewSchemaOps(d.repo, ws, ops).catch(() => [] as string[])
    const response = [out.response, ...(delegation.length ? ['Genius delegated this to:', ...delegation.map((x) => `- ${x}`)] : []), ...notes].join('\n')
    return { ok: true, route: 'write', lifecycle: 'awaiting_approval', planHash, ops, response, actions, ...(agents ? { agents } : {}), ...(out.capability ? { capability: out.capability } : {}), presentation: { type: 'execution_plan', lifecycle: 'awaiting_approval', summary: response.slice(0, 1000), planHash, actions: asActions(actions) } }
  }
  const results = out.results ?? []
  const done = results.filter((r) => r.status === 'done').length
  const applied = out.lifecycle === 'applied'
  const note = d.runtime.note ? ` ${d.runtime.note}` : ''
  const finalActions = meta.map((m) => { const r = results.find((x) => x.id === m.id); return { ...m, status: r?.status ?? 'blocked', ...(r?.error ? { error: r.error } : {}) } })
  let repair: ExecuteResponse['repair']
  if (!applied && !pending && d.proposeScoped) {
    const failed = results.filter((r) => r.status === 'failed').map((r) => ({ op: ops.find((o) => o.id === r.id)!, error: r.error ?? 'failed' })).filter((f) => f.op)
    if (failed.length) {
      try {
        const ws0 = (await d.repo.listWorkspaces()).find((w) => w.id === ws)
        const snap = await d.repo.snapshot(ws)
        const shape = { modules: (snap.modules ?? []).filter((m) => !m.deletedAt).map((m) => ({ id: m.id, name: m.name, fields: m.fields as unknown as { id: string; label: string; type: string }[] })) }
        const r = await planRepair(body.request, failed, { permissions: ws0?.permissions ?? [], shape, propose: d.proposeScoped }, checkOps)
        if (r.ops.length && !r.issues.length) repair = { ops: r.ops, planHash: await planHashOf(r.ops), summary: `Corrected ${failed.length} operation${failed.length === 1 ? '' : 's'} that failed. Review and approve to apply the correction.` }
      } catch { /* no correction is offered; the failure is reported as it is */ }
    }
  }
  const base = pending ? `Approved and started on ${run?.provider}. Results will appear as each step is verified.${note}`
      : applied ? `Applied ${done} change${done === 1 ? '' : 's'} and confirmed each by reading it back. Workflows were created disabled. Nothing is published or sent.${note}`
      : `${done > 0 ? 'Partly applied' : 'Not applied'} (${done} of ${results.length} done). Nothing is published.\n${out.response}`
  // what the read agents found on the saved state (testing, verification, analytics, reporting); only what they actually returned
  const response = [base, ...findings.map((f) => `${f.label}${f.ok ? '' : ' (problem)'}: ${f.text}`)].join('\n\n')
  return {
    presentation: { type: 'execution_result', lifecycle: out.lifecycle as 'applied', summary: response.slice(0, 2000), runId: run?.execution_id, verified: applied, published: false, actions: asActions(finalActions) },
    ok: applied || pending, route: 'write', lifecycle: out.lifecycle, runtime: run?.provider, runId: run?.execution_id, planHash,
    response,
    ...(repair ? { repair } : {}),
    actions: meta.map((m) => { const r = results.find((x) => x.id === m.id); return { ...m, status: r?.status ?? 'blocked', ...(r?.error ? { error: r.error } : {}) } }),
  }
}
