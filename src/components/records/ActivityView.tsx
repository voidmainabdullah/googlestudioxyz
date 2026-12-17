import { useMemo, useState } from 'react'
import { formatDistanceToNow } from 'date-fns'
import { FilePlus2, Pencil, RotateCcw, Trash2 } from 'lucide-react'
import { useActivities } from '#/hooks/useData'
import { activityKind, groupByDay, moduleActivity, type ActivityKind } from '#/services/viewData'
import { safeDate } from '#/utils/records'
import { Avatar, EmptyState, Segmented } from '#/components/ui/misc'
import { cn } from '#/utils/id'
import { Pager, usePaged } from './ViewShared'
import type { ViewProps } from './viewTypes'

type Filter = ActivityKind | 'all'

const KIND: Record<ActivityKind, { icon: typeof Pencil; tone: string; label: string }> = {
  created: { icon: FilePlus2, tone: 'bg-st-done-bg text-st-done', label: 'Created' },
  updated: { icon: Pencil, tone: 'bg-st-progress-bg text-st-progress', label: 'Edited' },
  deleted: { icon: Trash2, tone: 'bg-danger/15 text-danger', label: 'Deleted' },
  other: { icon: RotateCcw, tone: 'bg-st-todo-bg text-st-todo', label: 'Changed' },
}

/** Activity: the module's audit trail (record created / edited / deleted / restored), newest first, from the activity log. */
export function ActivityView({ module, ctx, onOpen, search }: ViewProps) {
  const all = useActivities()
  const [kind, setKind] = useState<Filter>('all')
  const items = useMemo(() => moduleActivity(all, module.id, { kind, query: search }), [all, module.id, kind, search])
  const [page, setPage] = usePaged(items, 40, kind)
  const days = useMemo(() => groupByDay(page.items), [page.items])

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-[13px] text-muted">{items.length} event{items.length === 1 ? '' : 's'} on {module.name.toLowerCase()}</span>
        <Segmented<Filter> value={kind} onChange={setKind} options={[{ id: 'all', label: 'All' }, { id: 'created', label: 'Created' }, { id: 'updated', label: 'Edited' }, { id: 'deleted', label: 'Deleted' }]} />
      </div>
      {items.length === 0 ? (
        <EmptyState icon="Activity" title={search || kind !== 'all' ? 'No matching activity' : 'No activity yet'} description={search || kind !== 'all' ? 'Try another filter or clear the search.' : `Creating, editing or deleting ${module.name.toLowerCase()} records shows up here.`} />
      ) : (
        <>
          <div className="space-y-4">
            {days.map((d) => (
              <section key={d.day} aria-label={d.label}>
                <h3 className="mb-1.5 text-xs font-semibold text-muted">{d.label}</h3>
                <ol className="divide-y divide-line/70 overflow-hidden rounded-xl border border-line bg-surface">
                  {d.items.map((a) => {
                    const k = KIND[activityKind(a)]
                    const I = k.icon
                    const user = a.userId ? ctx.users.get(a.userId) : undefined
                    const rec = a.recordId ? ctx.records.get(a.recordId) : undefined
                    const openable = !!rec && !rec.deletedAt
                    const when = safeDate(a.timestamp)
                    return (
                      <li key={a.id}>
                        <button type="button" disabled={!openable} onClick={() => a.recordId && onOpen(a.recordId)} className={cn('flex w-full items-start gap-3 px-3 py-2.5 text-left text-[13px] focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-primary', openable ? 'hover:bg-subtle' : 'cursor-default')}>
                          <span className={cn('mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full', k.tone)} title={k.label}><I size={14} /></span>
                          <span className="min-w-0 flex-1">
                            <span className="block">{a.description}</span>
                            <span className="mt-0.5 flex items-center gap-1.5 text-xs text-muted">
                              {user && <><Avatar name={user.name} size={14} />{user.name} · </>}
                              <time dateTime={a.timestamp} title={when?.toLocaleString()}>{when ? formatDistanceToNow(when, { addSuffix: true }) : ''}</time>
                            </span>
                          </span>
                        </button>
                      </li>
                    )
                  })}
                </ol>
              </section>
            ))}
          </div>
          <Pager page={page} onPage={setPage} label="events" />
        </>
      )}
    </div>
  )
}
