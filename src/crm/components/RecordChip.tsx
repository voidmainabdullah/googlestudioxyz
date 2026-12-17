import { X } from 'lucide-react'
import { useCtx } from '#/hooks/useData'
import { AppLink } from '#/components/layout/AppLink'
import { Icon } from '#/components/ui/Icon'
import { recordTitle } from '#/utils/records'
import { cn } from '#/utils/id'

export const recordPath = (moduleId: string, recordId: string) => `/r/${moduleId}/${recordId}`

/** A linked record as a small clickable pill that opens its detail page. */
export function RecordChip({ recordId, onRemove, className }: { recordId: string; onRemove?: () => void; className?: string }) {
  const ctx = useCtx()
  const r = ctx.records.get(recordId)
  const m = r ? ctx.modules.get(r.moduleId) : undefined
  if (!r || !m) return <span className={cn('inline-flex items-center gap-1 rounded-md bg-subtle px-2 py-0.5 text-xs text-muted', className)}>Deleted record</span>
  return (
    <span className={cn('inline-flex max-w-full items-center gap-1 rounded-md border border-line bg-surface py-0.5 pr-1 pl-1.5 text-xs', className)}>
      <AppLink to={recordPath(m.id, r.id)} className="inline-flex min-w-0 items-center gap-1 hover:underline" title={`${m.name}: open record`}>
        <Icon name={m.icon} size={12} className="shrink-0" colorful />
        <span className="truncate">{recordTitle(m, r, ctx)}</span>
      </AppLink>
      {onRemove && (
        <button type="button" aria-label="Remove link" onClick={onRemove} className="rounded p-0.5 text-muted hover:bg-subtle hover:text-fg">
          <X size={11} />
        </button>
      )}
    </span>
  )
}
