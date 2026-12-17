import type { CapabilityAgents, CapabilityReadResult } from '#/genius/plan/capabilities'
import type { WorkspaceShape, OpIssue, ProposeScope } from '#/server/genius/propose'
import type { SchemaOp } from '#/server/genius/schemaOps'
import { agentById, type AgentId, type AgentSpec } from './roster'
import { decompose, isAfterTask, isPlanTask, type CoreTask } from './decompose'
import { scopeShape } from './scope'

/**
 * Genius Core: the one intelligence a person talks to. It does not generate anything itself and does not execute anything itself.
 *   1. DECOMPOSE the request into agent tasks with dependencies (deterministic).
 *   2. DELEGATE each plan task to its agent in dependency order. An agent sees the modules earlier agents create in this same plan,
 *      may only return its own kinds of operation, and is only asked if the person holds the permissions its work needs.
 *   3. COMBINE the agents' operations into ONE plan, check it as a whole (unknown modules or fields, repeated ids) and, when it has
 *      problems, ask the agents that own the faulty operations to fix exactly those, once. Problems that remain are reported; a plan
 *      with problems is never offered for approval.
 *   4. After the person approves and the one execution layer has applied the plan and read it back, the read agents (testing,
 *      verification, analytics, reporting) run on the saved state, and their findings are combined with the real results.
 * Genius says only what the results show.
 */
export class CoreError extends Error {
  constructor(public status: number, public code: string, message: string, public details: Record<string, unknown> = {}) { super(message) }
}

export interface CoreDeps {
  /** what the person may do in this workspace (the execution layer checks again on every action) */
  permissions: readonly string[]
  /** the workspace as it is now */
  shape: WorkspaceShape
  history?: string[]
  /** the one proposal step, bound to the model; `scope` narrows it to one agent's part */
  propose: (a: { request: string; shape: WorkspaceShape; promptShape?: WorkspaceShape; history?: string[]; scope?: ProposeScope; onDropped?: (op: SchemaOp) => void }) => Promise<SchemaOp[]>
  /** the existing read-only capability agents */
  capabilities?: CapabilityAgents
}

export type TaskStatus = 'planned' | 'skipped' | 'denied' | 'blocked' | 'done' | 'failed'
export interface TaskReport { id: string; agent: AgentId; label: string; status: TaskStatus; detail: string; opIds: string[] }

export interface CorePlan {
  /** more than one agent worked on this request */
  delegated: boolean
  tasks: CoreTask[]
  reports: TaskReport[]
  ops: SchemaOp[]
  /** read agents that run after the plan is applied */
  after: CoreTask[]
  /** problems that remain after the one repair round; non-empty means the plan must not be offered for approval */
  issues: OpIssue[]
}

const held = (deps: CoreDeps, spec: AgentSpec) => spec.permissions.every((p) => deps.permissions.includes(p))

/** the modules and fields a set of operations adds to a workspace, as later agents see them */
export function withOps(shape: WorkspaceShape, ops: SchemaOp[]): WorkspaceShape {
  const modules = shape.modules.map((m) => ({ ...m, fields: [...m.fields] }))
  for (const o of ops) {
    if (o.op === 'module.create') modules.push({ id: o.module.id, name: o.module.name, fields: o.module.fields.map((f) => ({ id: f.id, label: f.label, type: f.type })) })
    if (o.op === 'field.add') modules.find((m) => m.id === o.moduleId)?.fields.push({ id: o.field.id, label: o.field.label, type: o.field.type })
  }
  return { modules }
}

export async function planCore(request: string, deps: CoreDeps, checkOps: (ops: SchemaOp[], shape: WorkspaceShape) => OpIssue[], opts: { repairRounds?: number } = {}): Promise<CorePlan> {
  const tasks = decompose(request)
  const planTasks = tasks.filter(isPlanTask)
  const after = tasks.filter(isAfterTask)
  const external = tasks.filter((t) => agentById(t.agent).mode === 'external')
  const reports: TaskReport[] = []
  const say = (t: CoreTask, status: TaskStatus, detail: string, opIds: string[] = []) => { reports.push({ id: t.id, agent: t.agent, label: agentById(t.agent).label, status, detail, opIds }) }

  // an integration is checked before anything is planned for it
  for (const t of external) {
    const need = deps.capabilities?.integration?.detect(t.instruction)
    if (!need) { say(t, 'blocked', 'I could not tell which integration this needs, so nothing was planned for it.'); continue }
    const st = await deps.capabilities!.integration!.check(need)
    if (!st.connected) say(t, 'blocked', `${need.provider} is not connected (status: ${st.status}), so nothing was planned for it.`)
    else if (st.missingScopes.length) say(t, 'blocked', `${need.provider} is connected but lacks ${st.missingScopes.join(', ')}.`)
    else say(t, 'planned', `${need.provider} is connected with the permissions it needs.`)
  }

  // one job, or a plain request: the single proposal step as it always was
  if (planTasks.length <= 1 && !after.length && !external.length) {
    const ops = planTasks.length === 1 && !held(deps, agentById(planTasks[0].agent))
      ? (() => { throw new CoreError(403, 'forbidden', `You do not have permission to do this (${agentById(planTasks[0].agent).permissions.join(', ')}). Nothing was changed.`) })()
      : await deps.propose({ request, shape: deps.shape, promptShape: scopeShape(deps.shape, `${request} ${(deps.history ?? []).join(' ')}`).shape, history: deps.history })
    return { delegated: false, tasks, reports, ops, after, issues: [] }
  }

  const byAgent = new Map<AgentId, SchemaOp[]>()
  const seen = new Set<string>()
  let virtual = deps.shape
  const delegate = async (t: CoreTask, fix?: string[]) => {
    const spec = agentById(t.agent)
    const dropped: SchemaOp[] = []
    const scoped = scopeShape(virtual, `${request} ${(deps.history ?? []).join(' ')}`)
    const ask = (problems?: string[]) => deps.propose({
      request: `${request}\n\nYour part of this request: ${t.instruction}`,
      shape: virtual, promptShape: scoped.shape, history: deps.history,
      scope: { agent: spec.label, brief: spec.brief, allow: spec.ops, ...(problems?.length ? { fix: problems } : {}) },
      onDropped: (o) => dropped.push(o),
    })
    let ops: SchemaOp[]
    try {
      ops = await ask(fix)
    } catch (e) {
      // an agent whose answer was refused (unknown field, unusable plan) is shown the reason and asked once more
      ops = await ask([...(fix ?? []), (e instanceof Error ? e.message : 'the plan was not usable').replace(/ Nothing was changed\.$/, '')])
    }
    return { ops, dropped }
  }
  const unique = (agent: AgentId, ops: SchemaOp[]) => ops.map((o) => {
    let id = o.id
    for (let n = 2; seen.has(id); n++) id = `${o.id}_${agent}${n > 2 ? n : ''}`
    seen.add(id)
    return id === o.id ? o : ({ ...o, id } as SchemaOp)
  })

  for (const t of planTasks) {
    const spec = agentById(t.agent)
    if (!held(deps, spec)) { say(t, 'denied', `You do not have permission for this part (${spec.permissions.join(', ')}), so ${spec.label} did not plan it.`); continue }
    const blockedBy = t.dependsOn.map((d) => reports.find((r) => r.id === d)).find((r) => r && (r.status === 'denied' || r.status === 'blocked'))
    if (blockedBy) { say(t, 'blocked', `It builds on ${blockedBy.label}, which could not plan its part.`); continue }
    let r: { ops: SchemaOp[]; dropped: SchemaOp[] }
    try {
      r = await delegate(t)
    } catch (e) {
      say(t, 'failed', `${spec.label} could not produce a usable plan for its part: ${e instanceof Error ? e.message.replace(/ Nothing was changed\.$/, '') : 'error'}`)
      continue
    }
    const ops = unique(t.agent, r.ops)
    byAgent.set(t.agent, ops)
    virtual = withOps(virtual, ops)
    say(t, ops.length ? 'planned' : 'skipped', ops.length ? `${ops.length} operation${ops.length === 1 ? '' : 's'}${r.dropped.length ? `; ${r.dropped.length} outside its job left to other agents` : ''}` : 'nothing to change for this part', ops.map((o) => o.id))
  }

  // the combined plan is checked as a whole; the agents that own faulty operations fix them, once
  const combine = () => planTasks.flatMap((t) => byAgent.get(t.agent) ?? [])
  let issues = checkOps(combine(), deps.shape)
  for (let round = 0; issues.length && round < (opts.repairRounds ?? 1); round++) {
    const owners = new Map<AgentId, string[]>()
    for (const i of issues) {
      const owner = planTasks.find((t) => (byAgent.get(t.agent) ?? []).some((o) => o.id === i.opId))
      if (owner) owners.set(owner.agent, [...(owners.get(owner.agent) ?? []), i.message.replace(/ Nothing was changed\.$/, '')])
    }
    if (!owners.size) break
    for (const [agent, problems] of owners) {
      const t = planTasks.find((x) => x.agent === agent)!
      virtual = withOps(deps.shape, planTasks.filter((x) => x.agent !== agent).flatMap((x) => byAgent.get(x.agent) ?? []))
      try {
        const r = await delegate(t, problems)
        for (const o of byAgent.get(agent) ?? []) seen.delete(o.id)
        byAgent.set(agent, unique(agent, r.ops))
        const rep = reports.find((x) => x.id === t.id)
        if (rep) { rep.detail += ' (corrected once after the plan was checked)'; rep.opIds = (byAgent.get(agent) ?? []).map((o) => o.id) }
      } catch { /* the problems stay and are reported */ }
    }
    issues = checkOps(combine(), deps.shape)
  }
  for (const i of issues) {
    const rep = reports.find((r) => i.opId && r.opIds.includes(i.opId))
    if (rep) { rep.status = 'failed'; rep.detail = i.message }
  }
  // a part nobody could plan is a hole in the plan: it is reported as a problem, not left out silently
  for (const r of reports) if (r.status === 'failed' && !issues.some((i) => i.message === r.detail)) issues = [...issues, { code: 'agent_failed', message: r.detail }]
  return { delegated: true, tasks, reports, ops: combine(), after, issues }
}

/** What an applied plan and the read agents' findings add up to. Built only from results that exist. */
export interface CoreFinding { agent: AgentId; label: string; text: string; ok: boolean }

export async function finishCore(after: CoreTask[], deps: Pick<CoreDeps, 'capabilities'> & { readBack?: () => Promise<{ ok: boolean; text: string }> }): Promise<CoreFinding[]> {
  const out: CoreFinding[] = []
  for (const t of after) {
    const spec = agentById(t.agent)
    try {
      if (t.agent === 'verification' && deps.readBack) {
        const rb = await deps.readBack()
        const more = deps.capabilities ? await deps.capabilities.read('verify', t.instruction) : ''
        out.push({ agent: t.agent, label: spec.label, ok: rb.ok, text: [rb.text, typeof more === 'string' ? more : more.text].filter(Boolean).join('\n') })
        continue
      }
      if (!deps.capabilities || !spec.capability) { out.push({ agent: t.agent, label: spec.label, ok: false, text: 'This agent is not available here.' }); continue }
      const r: CapabilityReadResult = await deps.capabilities.read(spec.capability, t.instruction)
      out.push({ agent: t.agent, label: spec.label, ok: true, text: typeof r === 'string' ? r : r.text })
    } catch (e) {
      out.push({ agent: t.agent, label: spec.label, ok: false, text: `Could not run: ${e instanceof Error ? e.message : 'error'}` })
    }
  }
  return out
}

export interface Failure { op: SchemaOp; error: string }

/**
 * Self-repair of a run that did not finish. The agents that own the failed operations are shown what went wrong and propose
 * corrected operations. The result is ONLY a proposal: it has its own approval hash, and nothing in it runs until the person approves
 * it. Operations that already succeeded are not repeated (they would be no-ops anyway: every action is idempotent).
 */
export async function planRepair(request: string, failures: Failure[], deps: CoreDeps, checkOps: (ops: SchemaOp[], shape: WorkspaceShape) => OpIssue[]): Promise<{ ops: SchemaOp[]; issues: OpIssue[] }> {
  const agentOf = (op: SchemaOp): AgentSpec => ([...ROSTER_PLAN].find((a) => a.ops.includes(op.op)) ?? agentById('schema'))
  const groups = new Map<AgentId, Failure[]>()
  for (const f of failures) groups.set(agentOf(f.op).id, [...(groups.get(agentOf(f.op).id) ?? []), f])
  const out: SchemaOp[] = []
  let virtual = deps.shape
  for (const [id, fs] of groups) {
    const spec = agentById(id)
    const ops = await deps.propose({
      request: `${request}\n\nYour part: redo ${fs.map((f) => f.op.id).join(', ')}. They failed when they were applied.`,
      shape: virtual, promptShape: scopeShape(virtual, request).shape, history: deps.history,
      scope: { agent: spec.label, brief: spec.brief, allow: spec.ops, fix: fs.map((f) => `${f.op.id} (${f.op.op}): ${f.error}`) },
    })
    out.push(...ops)
    virtual = withOps(virtual, ops)
  }
  return { ops: out, issues: checkOps(out, deps.shape) }
}
import { ROSTER } from './roster'
const ROSTER_PLAN = ROSTER.filter((a) => a.mode === 'plan')
