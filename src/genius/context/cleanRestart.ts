import { z } from 'zod'
import { estimateTokens } from '#/genius/ai/observability'
import { currentTruthFor, factLine, type FactKind, type LedgerPort } from '#/genius/memory/memstrata'
import { scopeShape } from '#/genius/core/scope'
import type { AgentId } from '#/genius/core/roster'
import type { WorkspaceShape } from '#/server/genius/propose'

/**
 * Clean-Restart context. Each task starts from a fresh, exact Task Context Bundle instead of the whole chat so far:
 *   - the request itself, and the few earlier turns it actually depends on (a "yes" is kept with the question it answers);
 *   - only the part of the workspace the task touches, and for an agent only what its job needs;
 *   - the current truth from the MemStrata ledger about those modules, with provenance;
 *   - the durable state of the task if one is in progress (what is applied, what is pending, which batch is next).
 * Old turns and old tool output are not deleted. They stay in the conversation store; they are just not sent to the model.
 * Execution state is not in the chat at all: it is a small checkpoint that is saved and restored (`rehydrate`).
 */

export interface Turn { id: string; role: 'user' | 'assistant' | 'tool'; text: string; at?: string; taskId?: string }

export const TaskState = z.object({
  taskId: z.string().min(1).max(80),
  request: z.string().max(8000),
  status: z.enum(['planning', 'awaiting_approval', 'applying', 'done', 'failed', 'cancelled']),
  planHash: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  /** operation ids */
  applied: z.array(z.string()).max(20_000).default([]),
  pending: z.array(z.string()).max(20_000).default([]),
  failed: z.array(z.object({ id: z.string(), error: z.string().max(300) })).max(500).default([]),
  /** decisions the person made during this task ("keep amounts in USD") */
  decisions: z.array(z.string().max(300)).max(40).default([]),
  batch: z.object({ index: z.number().int().min(0), total: z.number().int().min(1) }).optional(),
  updatedAt: z.string().optional(),
})
export type TaskState = z.infer<typeof TaskState>

export type ContextBundle = {
  taskId: string
  agent?: AgentId
  request: string
  /** the workspace, cut down to what this task touches */
  shape: WorkspaceShape
  /** ledger facts as one line each */
  facts: string[]
  /** earlier turns this task depends on, oldest first */
  turns: Turn[]
  /** the task's own saved progress, as text for the prompt */
  state?: string
  /** what was left out, so it can be said and, if needed, fetched */
  pruned: { turns: number; toolOutputs: number; modules: number; facts: number }
  tokens: number
  budget: number
}

/** what each agent needs to see; everything else is withheld from it */
const AGENT_VIEW: Record<AgentId, { fields: boolean; facts: FactKind[] | 'all' }> = {
  schema: { fields: true, facts: ['schema', 'requirement', 'decision', 'preference'] },
  struct: { fields: true, facts: ['schema', 'decision'] },
  data: { fields: true, facts: ['schema', 'requirement'] },
  dataflow: { fields: true, facts: ['schema', 'decision'] },
  automation: { fields: true, facts: ['schema', 'decision', 'integration'] },
  integration: { fields: false, facts: ['integration'] },
  testing: { fields: true, facts: ['schema', 'decision'] },
  verification: { fields: true, facts: ['schema'] },
  analytics: { fields: true, facts: ['schema', 'requirement'] },
  reporting: { fields: false, facts: ['schema', 'requirement', 'preference'] },
}

const FOLLOW_UP = /^\s*(yes|yep|yeah|ok(ay)?|sure|do it|go ahead|go on|continue|proceed|confirm(ed)?|no|nope|cancel|stop|undo|change (it|that)|that one|haan|han|ji|jee|theek (hai|he)|thik (hai|he)|kar ?do|karo|kardo|chalo|nahi|nahin|ruko|rehne do|wapas)\b[\s.!?]*$/i
export const isFollowUp = (text: string): boolean => text.trim().length <= 40 && FOLLOW_UP.test(text.trim())

const STOP = new Set('the a an and or of to in on for with from by is are be it that this these those please can could would you i me my we our add create make new all any some into at as about then also just not do does did have has had was were will'.split(' '))
const words = (t: string) => new Set((t.toLowerCase().match(/[\p{L}\p{N}_]{3,}/gu) ?? []).filter((w) => !STOP.has(w)))

/** modules the text names (by id or by name) */
export const namedModules = (shape: WorkspaceShape, text: string): string[] => {
  const t = text.toLowerCase()
  return shape.modules.filter((m) => t.includes(m.id.toLowerCase()) || t.includes(m.name.toLowerCase())).map((m) => m.id)
}

/**
 * Is this request a new task, or the continuation of the one in `state`? A short reply continues a task that is still open.
 * A task that is finished or failed is over: the next request starts clean, unless it is a short follow-up about it.
 */
export function taskBoundary(request: string, state: TaskState | undefined): 'continue' | 'restart' {
  if (!state) return 'restart'
  const open = state.status === 'planning' || state.status === 'awaiting_approval' || state.status === 'applying'
  if (isFollowUp(request)) return open ? 'continue' : 'restart'
  if (!open) return 'restart'
  const a = words(state.request), b = words(request)
  let shared = 0
  for (const w of b) if (a.has(w)) shared++
  return shared >= 2 || request.trim().split(/\s+/).length <= 3 ? 'continue' : 'restart'
}

export interface BuildInput {
  taskId: string
  request: string
  agent?: AgentId
  shape: WorkspaceShape
  history?: Turn[]
  state?: TaskState
  ledger?: LedgerPort
  workspaceId?: string
  /** estimated tokens the bundle may use */
  budget?: number
}

const stateText = (s: TaskState): string => [
  `Task: ${s.request.slice(0, 300)}`,
  `Status: ${s.status}${s.batch ? ` (batch ${s.batch.index + 1} of ${s.batch.total})` : ''}`,
  s.applied.length ? `Already applied and read back (do not repeat): ${s.applied.slice(-60).join(', ')}` : '',
  s.pending.length ? `Still to do: ${s.pending.slice(0, 60).join(', ')}` : '',
  s.failed.length ? `Failed: ${s.failed.slice(0, 10).map((f) => `${f.id} (${f.error})`).join('; ')}` : '',
  s.decisions.length ? `Decisions made: ${s.decisions.join('; ')}` : '',
].filter(Boolean).join('\n')

const cut = (shape: WorkspaceShape, fields: boolean): WorkspaceShape => (fields ? shape : { modules: shape.modules.map((m) => ({ id: m.id, name: m.name, fields: [] })) })
const size = (b: Pick<ContextBundle, 'request' | 'shape' | 'facts' | 'turns' | 'state'>) => estimateTokens(JSON.stringify(b.shape)) + estimateTokens(b.request) + b.facts.reduce((n, f) => n + estimateTokens(f), 0) + b.turns.reduce((n, t) => n + estimateTokens(t.text), 0) + estimateTokens(b.state ?? '')

export async function buildTaskContext(i: BuildInput): Promise<ContextBundle> {
  const budget = i.budget ?? 6000
  const view = i.agent ? AGENT_VIEW[i.agent] : { fields: true, facts: 'all' as const }
  const history = i.history ?? []
  const continuing = !!i.state && i.state.taskId === i.taskId

  // 1. turns: this task's own turns, the question a short reply answers, and turns that share a subject with the request
  const subjects = namedModules(i.shape, i.request)
  const mine = words(i.request)
  // a short message only makes sense with the exchange before it
  const dependent = isFollowUp(i.request) || i.request.trim().split(/\s+/).length <= 6
  const keep = new Set<string>()
  history.forEach((t, idx) => {
    if (t.role === 'tool') { if (t.taskId && t.taskId === i.taskId) keep.add(t.id); return }
    if (t.taskId && t.taskId === i.taskId) keep.add(t.id)
    const w = words(t.text)
    let shared = 0
    for (const x of mine) if (w.has(x)) shared++
    if (shared >= 2 || namedModules(i.shape, t.text).some((m) => subjects.includes(m))) keep.add(t.id)
    if (dependent && idx >= history.length - 2) keep.add(t.id) // "yes" or "add nh hwa" mean the exchange just before
  })
  let turns = history.filter((t) => keep.has(t.id)).slice(-8)
  // an old tool output is never replayed: its conclusion is in the ledger or the task state
  const toolOutputs = history.filter((t) => t.role === 'tool').length
  turns = turns.filter((t) => t.role !== 'tool').map((t) => ({ ...t, text: t.text.length > 1200 ? `${t.text.slice(0, 1200)}...` : t.text }))

  // 2. the workspace, cut to the task and then to the agent's need
  const scoped = scopeShape(i.shape, `${i.request} ${turns.map((t) => t.text).join(' ')}`, 12_000)
  const shape = cut(scoped.shape, view.fields)

  // 3. current truth from the ledger about the modules in play (and the workspace itself)
  let facts: string[] = []
  let droppedFacts = 0
  if (i.ledger && i.workspaceId) {
    try {
      const inPlay = [...new Set([...subjects, ...shape.modules.filter((m) => m.fields.length).map((m) => m.id)])].slice(0, 25)
      const found = await currentTruthFor(i.ledger, i.workspaceId, ['workspace', ...inPlay.map((m) => `module:${m}`)], { kinds: view.facts === 'all' ? undefined : [...view.facts], limit: 40 })
      facts = found.map(factLine)
    } catch { /* memory unavailable: the task still works from the workspace itself */ }
  }

  const bundle: ContextBundle = { taskId: i.taskId, ...(i.agent ? { agent: i.agent } : {}), request: i.request, shape, facts, turns, ...(continuing && i.state ? { state: stateText(i.state) } : {}), pruned: { turns: history.length - turns.length - toolOutputs, toolOutputs, modules: scoped.omitted, facts: 0 }, tokens: 0, budget }

  // 4. fit the budget: oldest turns go first, then the least certain facts, then field detail of modules nobody named
  while (size(bundle) > budget && bundle.turns.length > 1) bundle.turns.shift(), bundle.pruned.turns++
  while (size(bundle) > budget && bundle.facts.length > 5) bundle.facts.pop(), droppedFacts++
  if (size(bundle) > budget) bundle.shape = { modules: bundle.shape.modules.map((m) => (subjects.includes(m.id) ? m : { ...m, fields: m.fields.slice(0, 12) })) }
  bundle.pruned.facts = droppedFacts
  bundle.tokens = size(bundle)
  return bundle
}

/** the bundle as the text a model is given */
export function renderBundle(b: ContextBundle): string {
  return [
    b.facts.length ? `Known about this workspace (current truth, with source):\n${b.facts.map((f) => `- ${f}`).join('\n')}` : '',
    b.state ? `Progress of this task:\n${b.state}` : '',
    b.turns.length ? `Earlier messages this depends on:\n${b.turns.map((t) => `${t.role}: ${t.text}`).join('\n')}` : '',
    b.pruned.modules ? `(${b.pruned.modules} other modules are not shown.)` : '',
  ].filter(Boolean).join('\n\n')
}

/**
 * Clean restart: the one small object that carries across a task boundary. Everything the next task needs lives in the ledger and the
 * workspace; the unfinished task, if any, is carried as its state.
 */
export function cleanRestart(prev: TaskState | undefined, next: { taskId: string; request: string }): { carry?: TaskState; fresh: TaskState; summary: string } {
  const open = prev && (prev.status === 'awaiting_approval' || prev.status === 'applying' || prev.status === 'planning')
  const fresh: TaskState = TaskState.parse({ taskId: next.taskId, request: next.request, status: 'planning', updatedAt: new Date().toISOString() })
  return {
    ...(open ? { carry: prev } : {}),
    fresh,
    summary: prev ? `Previous task "${prev.request.slice(0, 80)}" ${prev.status}: ${prev.applied.length} applied, ${prev.failed.length} failed${open ? ', still open' : ''}.` : 'No previous task.',
  }
}

/** restore a saved task checkpoint; anything that does not validate is refused rather than half used */
export function rehydrate(saved: unknown): TaskState | undefined {
  const r = TaskState.safeParse(saved)
  return r.success ? r.data : undefined
}

/** record progress on the task state (pure; the caller saves the result as the checkpoint) */
export function advance(s: TaskState, p: { applied?: string[]; failed?: { id: string; error: string }[]; status?: TaskState['status']; batch?: TaskState['batch']; decision?: string; planHash?: string }): TaskState {
  const applied = [...new Set([...s.applied, ...(p.applied ?? [])])]
  const failed = [...s.failed.filter((f) => !applied.includes(f.id) && !(p.failed ?? []).some((x) => x.id === f.id)), ...(p.failed ?? []).map((f) => ({ id: f.id, error: f.error.slice(0, 300) }))]
  return {
    ...s, applied, failed, pending: s.pending.filter((id) => !applied.includes(id)),
    ...(p.status ? { status: p.status } : {}), ...(p.batch ? { batch: p.batch } : {}), ...(p.planHash ? { planHash: p.planHash } : {}),
    decisions: p.decision ? [...s.decisions, p.decision].slice(-40) : s.decisions, updatedAt: new Date().toISOString(),
  }
}
