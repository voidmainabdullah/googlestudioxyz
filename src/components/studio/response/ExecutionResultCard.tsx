import { actionTitle, readableId } from './actionTitle'
import { Check, CircleDashed, Loader2, ShieldAlert, X } from 'lucide-react'
import { LIFECYCLE_LABEL, type Presentation } from '#/genius/present/contract'
import { Button } from '#/components/ui/Button'
import { cn } from '#/utils/id'

type Plan = Extract<Presentation, { type: 'execution_plan' | 'execution_result' }>
const STEPS = ['Proposed', 'Applied', 'Published'] as const
/** Which of the three stages is reached. A proposal is not applied, and applied is not published. */
const stage = (l: Plan['lifecycle']) => (l === 'published' ? 2 : l === 'applied' ? 1 : 0)

/**
 * Proposal, applied change and published change are visibly different states. A green "Applied" appears only for a verified
 * result; a failed or blocked run shows exactly which actions failed and which were blocked by them.
 */
export function ExecutionResultCard({ p, busy, onApprove, onCancel }: { p: Plan; busy?: boolean; onApprove?: () => void; onCancel?: () => void }) {
  const nameOf = (id: string) => { const d = p.actions.find((x) => x.id === id); return d ? actionTitle(d).name : readableId(id) }
  const failedIds = new Set(p.actions.filter((a) => a.status === 'failed').map((a) => a.id))
  const verified = p.type === 'execution_result' ? p.verified : false
  const good = p.lifecycle === 'applied' || p.lifecycle === 'published'
  const s = stage(p.lifecycle)
  return (
    <section className="rise-in w-full max-w-[min(100%,720px)] rounded-xl border border-line p-3 text-[13px]" aria-label="Changes" data-testid="execution-card" data-lifecycle={p.lifecycle}>
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-medium">{p.actions.length} change{p.actions.length === 1 ? '' : 's'}</h3>
        <span role="status" className={cn('rounded-full border px-2 py-0.5 text-[11px] font-medium', good && verified ? 'border-success/40 text-success' : p.lifecycle === 'failed' ? 'border-danger/40 text-danger' : 'border-line text-muted')} data-testid="execution-state">{LIFECYCLE_LABEL[p.lifecycle]}</span>
      </div>
      <ol className="mt-2 flex items-center gap-1 text-[11px] text-muted" aria-label="Progress">
        {STEPS.map((l, i) => <li key={l} className={cn('flex items-center gap-1', i <= s && (p.lifecycle === 'failed' ? '' : 'text-fg'))}><span className={cn('size-1.5 rounded-full', i <= s && p.lifecycle !== 'failed' ? 'bg-fg' : 'bg-line')} aria-hidden="true" />{l}{i < 2 && <span aria-hidden="true" className="mx-1 text-line">/</span>}</li>)}
      </ol>
      <ul className="mt-2 space-y-1.5">
        {p.actions.map((a) => {
          const blockedBy = a.dependsOn.filter((d) => failedIds.has(d))
          return (
            <li key={a.id} className="flex items-start gap-2" data-testid={`action-${a.id}`} data-status={a.status}>
              <span className="mt-0.5" aria-hidden="true">{a.status === 'done' ? <Check size={14} className="text-success" /> : a.status === 'failed' ? <X size={14} className="text-danger" /> : a.status === 'blocked' ? <ShieldAlert size={14} className="text-muted" /> : a.status === 'running' ? <Loader2 size={14} className="animate-spin" /> : <CircleDashed size={14} className="text-muted" />}</span>
              <span className="min-w-0">
                <span className="font-medium">{actionTitle(a).verb}</span> <span className="text-muted">· {actionTitle(a).name}</span> <span className="sr-only">status</span><span className="text-muted">· {a.status}</span>
                {a.dependsOn.length > 0 && <span className="block text-xs text-muted">{blockedBy.length ? `blocked: ${blockedBy.map(nameOf).join(', ')} failed` : `after ${a.dependsOn.map(nameOf).join(', ')}`}</span>}
                {a.error && <span className="block text-xs text-danger">{a.error}</span>}
              </span>
            </li>
          )
        })}
      </ul>
      {p.summary && <p className="mt-2 whitespace-pre-line text-muted">{p.summary}</p>}
      {p.type === 'execution_result' && good && <p className="mt-1 text-xs text-muted">{p.published ? 'Published.' : 'Applied to your workspace and confirmed by reading it back. Not published.'}</p>}
      {p.type === 'execution_plan' && p.lifecycle === 'awaiting_approval' && onApprove && (
        <div className="mt-3 flex gap-2"><Button onClick={onApprove} disabled={busy} data-testid="server-run-approve">Approve and run</Button><Button variant="ghost" onClick={onCancel} disabled={busy}>Cancel</Button></div>
      )}
    </section>
  )
}
