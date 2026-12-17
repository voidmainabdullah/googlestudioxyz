import type { ChatItem } from '#/stores/studioStore'
import type { Presentation } from '#/genius/present/contract'
import { ExecutionResultCard } from './response/ExecutionResultCard'

type Item = Extract<ChatItem, { kind: 'serverRun' }>
const KNOWN = ['planned', 'awaiting_approval', 'draft_prepared', 'applying', 'applied', 'published', 'failed', 'blocked', 'cancelled'] as const
const STATUS = ['planned', 'running', 'done', 'failed', 'blocked', 'cancelled'] as const

/** The server run as a chat card: the shared execution card, fed from the run's real statuses. */
export function ServerRunCard({ item, busy, onApprove, onCancel }: { item: Item; busy?: boolean; onApprove: () => void; onCancel: () => void }) {
  const lifecycle = (KNOWN as readonly string[]).includes(item.lifecycle) ? (item.lifecycle as (typeof KNOWN)[number]) : 'failed'
  const actions = item.actions.map((a) => ({ ...a, status: ((STATUS as readonly string[]).includes(a.status) ? a.status : 'planned') as (typeof STATUS)[number] }))
  const p: Presentation = lifecycle === 'awaiting_approval'
    ? { type: 'execution_plan', lifecycle, summary: item.response, planHash: item.planHash, actions }
    : { type: 'execution_result', lifecycle, summary: item.response, runId: item.runId, verified: lifecycle === 'applied' || lifecycle === 'published', published: lifecycle === 'published', actions }
  return <ExecutionResultCard p={p} busy={busy} onApprove={onApprove} onCancel={onCancel} />
}
