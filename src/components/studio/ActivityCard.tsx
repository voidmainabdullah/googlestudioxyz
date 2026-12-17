import { useEffect, useMemo, useState } from 'react'
import { AlertTriangle, Boxes, Check, Eye, FileText, Hammer, PenTool, Search, ShieldCheck, Wand2, Wrench } from 'lucide-react'
import type { ChatItem } from '#/stores/studioStore'
import { DEFAULT_TOOL_REGISTRY, ThinkingState, type ToolDefinition } from '#/components/ui/ai-agent-response'
import { STUDIO_TOOL_PREFIX, studioTrace } from '#/genius/studioTrace'
import { STATUS_DONE_APPLIED, STATUS_DONE_PLAIN, STATUS_DONE_READY } from '#/utils/activityText'
import { formatElapsed } from '#/utils/duration'

type Steps = Extract<ChatItem, { kind: 'steps' }>

/** a ticking clock that only runs while `on`; the display stops on the exact value the task ended with */
export function useElapsed(item: Pick<Steps, 'running' | 'startedAt' | 'ms'>): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!item.running) return
    setNow(Date.now())
    const t = setInterval(() => setNow(Date.now()), 500)
    return () => clearInterval(t)
  }, [item.running])
  return item.running ? Math.max(0, now - item.startedAt) : (item.ms ?? 0)
}

export function doneText(result: Steps['result']): string {
  return result === 'applied' ? STATUS_DONE_APPLIED : result === 'draft' ? STATUS_DONE_READY : STATUS_DONE_PLAIN
}

/** the headline: how long it has been going, or how it ended */
export function headline(item: Steps, elapsed: string): string {
  if (item.running) return `Working · ${elapsed}`
  if (item.outcome === 'waiting') return 'Waiting for your answer'
  if (item.outcome === 'failed') return `Stopped after ${elapsed}`
  if (item.outcome === 'cancelled') return `Cancelled after ${elapsed}`
  return `Completed in ${elapsed}`
}

const tool = (id: string, label: string, icon: ToolDefinition['icon']): [string, ToolDefinition] => [`${STUDIO_TOOL_PREFIX}${id}`, { name: `${STUDIO_TOOL_PREFIX}${id}`, label, icon }]

export const STUDIO_TOOL_REGISTRY: Record<string, ToolDefinition> = {
  ...DEFAULT_TOOL_REGISTRY,
  ...Object.fromEntries([
    tool('context', 'Modules', Boxes),
    tool('find', 'Search', Search),
    tool('handle', 'Search', Search),
    tool('design', 'Design', Wand2),
    tool('build', 'Build', Hammer),
    tool('validate', 'Check', ShieldCheck),
    tool('verify', 'Verify', ShieldCheck),
    tool('repair', 'Fix', Wrench),
    tool('prepare', 'Preview', Eye),
    tool('preview', 'Preview', Eye),
    tool('apply', 'Apply', PenTool),
    tool('summary', 'Summary', FileText),
    tool('core', 'Genius Core', Wand2),
    tool('agent', 'Agent', Hammer),
  ]),
}

/**
 * The activity of one Genius task as an agent activity rail: a shimmering header while it works, the thought block (the
 * pipeline working out the request), then one chip per real pipeline step with its status, detail and duration. It opens
 * while the task runs and folds itself when the task settles; the finished rail stays in the chat to be read again.
 */
export function ActivityCard({ item }: { item: Steps }) {
  const ms = useElapsed(item)
  const elapsed = formatElapsed(ms)
  // a running step shows how long it has been going; the clock moves once a second, not on every tick
  const tick = item.running ? Math.floor(ms / 1000) : 0
  const nodes = useMemo(() => studioTrace({ steps: item.steps, running: item.running, outcome: item.outcome, now: item.running ? item.startedAt + tick * 1000 : undefined }), [item.steps, item.running, item.outcome, item.startedAt, tick])
  const waiting = !item.running && item.outcome === 'waiting'
  const failed = !item.running && item.outcome === 'failed'
  const finished = !item.running && (!item.outcome || item.outcome === 'done')
  return (
    <div className="rise-in" data-testid="activity-card" data-state={item.running ? 'running' : (item.outcome ?? 'done')}>
      <ThinkingState nodes={nodes} tools={STUDIO_TOOL_REGISTRY} working={item.running} workingLabel={headline(item, elapsed)} defaultExpanded={waiting ? true : undefined} />
      {finished && (
        <p className="rise-in mt-0.5 flex items-center gap-1.5 pl-[3px] text-[12.5px] text-muted"><Check size={13} className="text-success" />{doneText(item.result)}</p>
      )}
      {failed && (
        <p className="rise-in mt-0.5 flex items-center gap-1.5 pl-[3px] text-[12.5px] text-fg"><AlertTriangle size={12} className="text-danger" />This could not be completed</p>
      )}
    </div>
  )
}
