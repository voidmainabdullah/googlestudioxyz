import type { DetailLine, TraceNode } from '#/components/ui/ai-agent-response'
import type { StepEvent, StepId } from '#/genius/service/run'
import type { TaskOutcome } from '#/stores/studioStore'
import { friendlyStatus } from '#/utils/activityText'

/**
 * Turns the Genius pipeline's step events into activity-rail nodes. Every node is a step `runGenius` (or the apply of a
 * drafted configuration) really emitted, with its own label, status, detail and measured duration. The steps where the
 * pipeline works out what was asked (understanding it, the requirements, what to ask, how to do it) form the thought block;
 * the steps that do the work are tool chips. Nothing is added, replayed or timed here.
 */

/** steps that are the pipeline deciding what to do: shown as sentences of the thought block */
const THINKING = new Set<StepId>(['understand', 'requirements', 'clarify', 'route'])

/** a title for steps whose label is only their id (the apply of a configuration emits `apply` / `verify`) */
const TITLE: Partial<Record<StepId, string>> = {
  apply: 'Applying the changes',
  verify: 'Verifying the changes',
  summary: 'Preparing the summary',
}

export const STUDIO_TOOL_PREFIX = 'genius_'

const seconds = (ms: number) => (ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`)

function title(s: StepEvent): string {
  const label = s.label?.trim()
  if (!label || label === s.id) return TITLE[s.id] ?? s.id.replace(/_/g, ' ')
  return friendlyStatus(label)
}

function sentence(s: StepEvent): string {
  const t = title(s)
  const d = s.detail ? friendlyStatus(s.detail) : ''
  const text = d ? `${t}: ${d}` : t
  return /[.!?…]$/.test(text) ? text : `${text}.`
}

/** a step that was still running when its task ended was interrupted, not finished */
function nodeStatus(s: StepEvent, live: boolean, outcome?: TaskOutcome): NonNullable<TraceNode['status']> {
  if (s.status === 'error') return 'failed'
  if (s.status === 'running') return live ? 'running' : outcome === 'failed' ? 'failed' : 'completed'
  return 'completed'
}

export interface StudioTraceInput {
  steps: StepEvent[]
  /** the task is still working */
  running: boolean
  outcome?: TaskOutcome
  /** the current time (ms since epoch); with it a running step shows how long it has been going */
  now?: number
}

export function studioTrace({ steps, running, outcome, now }: StudioTraceInput): TraceNode[] {
  const nodes: TraceNode[] = []
  const thinking = steps.filter((s) => THINKING.has(s.id))
  if (thinking.length) {
    const ms = thinking.reduce((n, s) => n + (s.ms ?? 0), 0)
    const live = running && thinking.some((s) => s.status === 'running')
    nodes.push({ id: 'thought', type: 'reasoning', sentences: thinking.map(sentence), durationSeconds: ms / 1000, status: live ? 'running' : 'completed' })
  }
  for (const s of steps) {
    if (THINKING.has(s.id) || s.status === 'skipped') continue
    const status = nodeStatus(s, running, outcome)
    const detail = s.detail ? friendlyStatus(s.detail) : ''
    const details: DetailLine[] = []
    if (detail) details.push({ text: detail, tone: s.status === 'error' ? 'error' : undefined })
    // the specifics (the problems found, the parts being fixed): problems are shown as problems
    for (const l of s.lines ?? []) details.push({ text: friendlyStatus(l), tone: s.id === 'validate' ? 'error' : 'muted' })
    if (s.ms !== undefined) details.push({ text: `took ${seconds(s.ms)}`, tone: 'muted' })
    else if (status === 'running' && s.startedAt && now) details.push({ text: `running for ${seconds(Math.max(0, now - s.startedAt))}`, tone: 'muted' })
    if (s.status === 'running' && !running) details.push({ text: outcome === 'cancelled' ? 'Stopped before it finished.' : 'Did not finish.', tone: 'muted' })
    nodes.push({
      id: s.key ?? s.id,
      type: 'tool',
      toolName: `${STUDIO_TOOL_PREFIX}${s.id}`,
      primary: title(s),
      secondary: [s.agent, detail ? (detail.length > 60 ? `${detail.slice(0, 59)}…` : detail) : s.ms !== undefined ? seconds(s.ms) : status === 'running' && s.startedAt && now ? `${seconds(Math.max(0, now - s.startedAt))}` : undefined].filter(Boolean).join(' · ') || undefined,
      status,
      ...(details.length ? { details } : {}),
    })
  }
  return nodes
}
