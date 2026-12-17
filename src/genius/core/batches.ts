import { GENERATION_BUDGET } from '#/genius/limits'
import { layers, validatePlan, type ActionResult, type PlannedAction } from '#/genius/plan/dag'
import { advance, type TaskState } from '#/genius/context/cleanRestart'
import type { OpIssue, WorkspaceShape } from '#/server/genius/propose'
import type { SchemaOp } from '#/server/genius/schemaOps'
import { planCore, withOps, type CoreDeps, type CorePlan } from './core'

/**
 * Multi-batch planning and application, for requests too big for one model answer (a 16-module CRM, or 200 modules).
 *
 * PLANNING: after the first plan, the agents are asked once per round for ONLY what the request still needs that the plan does not
 *   cover yet. Each round sees the workspace as it would be with everything planned so far, and every round is checked against it
 *   before it is accepted. It stops when a round adds nothing, or at `maxRounds`; a round that fails its check is dropped and said so.
 * APPLYING: the combined plan is cut into batches that respect dependencies (an operation is never in an earlier batch than the
 *   operations it needs) and a size budget. Batches run in order. The next batch starts only when every operation of the one before
 *   was applied and read back; progress is a TaskState checkpoint, so a stopped run resumes at the first unfinished operation.
 */
export interface BatchBudget { opsPerBatch: number; modulesPerBatch: number; recordsPerBatch: number }
export const defaultBatchBudget = (): BatchBudget => ({ opsPerBatch: GENERATION_BUDGET.patchOps, modulesPerBatch: Math.min(GENERATION_BUDGET.modules, 20), recordsPerBatch: 5000 })

/** does this request ask for more than one answer can hold? */
export function needsBatching(request: string): boolean {
  const items = request.split('\n').filter((l) => /^\s*(?:[-*•]|\d+[.)])\s+\S/.test(l)).length
  return request.length > 700 || items >= 8
}

const weight = (o: SchemaOp, b: BatchBudget) => (o.op === 'records.create' ? Math.max(1, Math.ceil(o.records.length / Math.max(1, b.recordsPerBatch / b.opsPerBatch))) : 1)

/** Cut a validated plan into ordered batches. Order inside the plan is by dependency layer, so a batch only ever needs earlier batches. */
export function splitIntoBatches(actions: PlannedAction[], ops: SchemaOp[], budget: BatchBudget = defaultBatchBudget()): PlannedAction[][] {
  validatePlan(actions)
  const op = new Map(ops.map((o) => [o.id, o]))
  const batches: PlannedAction[][] = []
  let cur: PlannedAction[] = []
  let used = 0
  let modules = 0
  const flush = () => { if (cur.length) batches.push(cur); cur = []; used = 0; modules = 0 }
  for (const layer of layers(actions)) {
    for (const a of layer) {
      const o = op.get(a.id)
      const w = o ? weight(o, budget) : 1
      const isModule = a.type === 'module.create'
      if (cur.length && (used + w > budget.opsPerBatch || (isModule && modules + 1 > budget.modulesPerBatch))) flush()
      cur.push(a)
      used += w
      if (isModule) modules++
    }
  }
  flush()
  return batches
}

export interface BatchedPlan extends CorePlan { rounds: number; stoppedBecause: 'complete' | 'limit' | 'check_failed' | 'single' }

export async function planCoreBatched(request: string, deps: CoreDeps, checkOps: (ops: SchemaOp[], shape: WorkspaceShape) => OpIssue[], opts: { maxRounds?: number; force?: boolean } = {}): Promise<BatchedPlan> {
  const first = await planCore(request, deps, checkOps)
  if (!(opts.force || needsBatching(request)) || first.issues.length || !first.ops.length) return { ...first, rounds: 1, stoppedBecause: 'single' }
  const maxRounds = opts.maxRounds ?? 6
  let ops = [...first.ops]
  const reports = [...first.reports]
  const seen = new Set(ops.map((o) => o.id))
  let rounds = 1
  let stopped: BatchedPlan['stoppedBecause'] = 'limit'
  while (rounds < maxRounds) {
    const virtual = withOps(deps.shape, ops)
    const done = ops.map((o) => `${o.op} ${o.id}`).join(', ')
    let more: SchemaOp[] = []
    try {
      more = await deps.propose({
        request: `${request}\n\nThese operations are ALREADY planned (do not repeat them, do not redo them): ${done.slice(0, 6000)}.\nReturn ONLY the operations the request still needs that are not covered yet. If everything is covered, return [].`,
        shape: virtual, history: deps.history,
      })
    } catch { stopped = 'check_failed'; break }
    more = more.filter((o) => !seen.has(o.id))
    if (!more.length) { stopped = 'complete'; break }
    const issues = checkOps([...ops, ...more], deps.shape)
    if (issues.length) { reports.push({ id: `batch_${rounds + 1}`, agent: 'schema', label: 'Batch planner', status: 'failed', detail: `Round ${rounds + 1} was left out because it did not check out: ${issues[0].message.replace(/ Nothing was changed\.$/, '')}`, opIds: more.map((o) => o.id) }); stopped = 'check_failed'; break }
    for (const o of more) seen.add(o.id)
    ops = [...ops, ...more]
    rounds++
    reports.push({ id: `batch_${rounds}`, agent: 'schema', label: 'Batch planner', status: 'planned', detail: `Round ${rounds} added ${more.length} operation${more.length === 1 ? '' : 's'}`, opIds: more.map((o) => o.id) })
  }
  return { ...first, ops, reports, delegated: true, rounds, stoppedBecause: stopped }
}

export interface BatchPorts {
  /** runs one batch through the one execution layer (authorization, ordered execution, read-back) */
  runBatch: (batch: PlannedAction[]) => Promise<ActionResult[]>
  /** called after each batch with the updated checkpoint so it can be saved */
  save?: (s: TaskState) => Promise<void> | void
}
export interface BatchOutcome { state: TaskState; batches: number; ran: number; stoppedAt?: number; text: string }

/**
 * Apply batches in order, resuming from the checkpoint. Operations already in `state.applied` are not run again (and every action
 * is idempotent anyway). A batch with a failure stops the run: later batches may depend on it, and what was applied stays applied.
 */
export async function applyInBatches(batches: PlannedAction[][], state: TaskState, ports: BatchPorts): Promise<BatchOutcome> {
  let s = advance({ ...state, pending: batches.flat().map((a) => a.id).filter((id) => !state.applied.includes(id)) }, { status: 'applying', batch: { index: 0, total: Math.max(1, batches.length) } })
  let ran = 0
  for (let i = 0; i < batches.length; i++) {
    const pendingHere = batches[i].filter((a) => !s.applied.includes(a.id))
    if (!pendingHere.length) continue
    // what an operation needs from an earlier batch has been applied and read back (or the run stopped there); inside the batch the DAG orders it
    const here = new Set(pendingHere.map((a) => a.id))
    const unmet = pendingHere.flatMap((a) => a.dependsOn.filter((d) => !here.has(d) && !s.applied.includes(d)).map((d) => `${a.id} needs ${d}`))
    if (unmet.length) {
      s = advance(s, { failed: unmet.map((u) => ({ id: u.split(' ')[0], error: u })), status: 'failed' })
      await ports.save?.(s)
      return { state: s, batches: batches.length, ran, stoppedAt: i, text: `Stopped before batch ${i + 1} of ${batches.length}: ${unmet.slice(0, 3).join('; ')} has not been applied.` }
    }
    const todo = pendingHere.map((a) => ({ ...a, dependsOn: a.dependsOn.filter((d) => here.has(d)) }))
    s = advance(s, { batch: { index: i, total: batches.length } })
    const results = await ports.runBatch(todo)
    ran++
    const ok = results.filter((r) => r.status === 'done').map((r) => r.id)
    const bad = results.filter((r) => r.status !== 'done').map((r) => ({ id: r.id, error: r.error ?? r.status }))
    s = advance(s, { applied: ok, failed: bad, status: bad.length ? 'failed' : 'applying' })
    await ports.save?.(s)
    if (bad.length) return { state: s, batches: batches.length, ran, stoppedAt: i, text: `Stopped at batch ${i + 1} of ${batches.length}: ${bad.length} operation${bad.length === 1 ? '' : 's'} did not complete (${bad.slice(0, 3).map((b) => `${b.id}: ${b.error}`).join('; ')}). ${s.applied.length} applied so far; run it again to continue from here.` }
  }
  s = advance(s, { status: 'done' })
  await ports.save?.(s)
  return { state: s, batches: batches.length, ran, text: `All ${batches.length} batch${batches.length === 1 ? '' : 'es'} applied and read back (${s.applied.length} operations).` }
}
