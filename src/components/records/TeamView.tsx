import { useMemo, useState } from 'react'
import { format } from 'date-fns'
import { recordTitle, safeDate } from '#/utils/records'
import { buildTeam, dueField, type TeamMember } from '#/services/viewData'
import { useUsers } from '#/hooks/useData'
import { Avatar, EmptyState } from '#/components/ui/misc'
import { cn } from '#/utils/id'
import { NeedField, Pager, usePaged } from './ViewShared'
import type { ViewProps } from './viewTypes'

/** Team: each member / assignee with their record counts and open items, soonest due first. */
export function TeamView(props: ViewProps) {
  const { module, records, config, ctx } = props
  const users = useUsers()
  const team = useMemo(() => buildTeam(module, records, users, { assigneeFieldId: config.assigneeFieldId, dueFieldId: config.dateFieldId }, ctx), [module, records, users, config.assigneeFieldId, config.dateFieldId, ctx])
  const [page, setPage] = usePaged(team.members, 12)

  if (!team.field) return <NeedField props={props} icon="Users" title="Team needs an assignee field" description="Add a Person field so records can be shared out across your team." type="user" label="Assignee" configKey="assigneeFieldId" />
  if (!team.members.length) return <EmptyState icon="Users" title="No team members yet" description="Invite people in Settings → People, then assign them records." />

  const due = dueField(module, config.dateFieldId)
  const totals = team.members.reduce((a, m) => ({ total: a.total + m.total, open: a.open + m.open, overdue: a.overdue + m.overdue }), { total: 0, open: 0, overdue: 0 })

  return (
    <div className="space-y-3">
      <p className="text-[13px] text-muted">
        {team.members.length} {team.members.length === 1 ? 'person' : 'people'} by <strong className="text-fg">{team.field.label}</strong> · {totals.total} record{totals.total === 1 ? '' : 's'} · {totals.open} open
        {totals.overdue > 0 && <> · <span className="text-danger">{totals.overdue} overdue</span></>}
      </p>
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {page.items.map((m) => <MemberCard key={m.key} m={m} props={props} dueName={due?.label} dueId={due?.id} />)}
      </div>
      <Pager page={page} onPage={setPage} label="people" />
    </div>
  )
}

function MemberCard({ m, props, dueId, dueName }: { m: TeamMember; props: ViewProps; dueId?: string; dueName?: string }) {
  const { module, ctx, onOpen } = props
  const [all, setAll] = useState(false)
  const shown = all ? m.openRecords : m.openRecords.slice(0, 5)
  const pct = m.total ? Math.round((m.done / m.total) * 100) : 0
  return (
    <section aria-label={m.label} className="rounded-xl border border-line bg-surface p-3.5">
      <div className="flex items-center gap-2.5">
        <Avatar name={m.label} size={32} />
        <div className="min-w-0 flex-1">
          <h3 className="truncate text-sm font-semibold">{m.label}</h3>
          {m.user?.email && <p className="truncate text-xs text-muted">{m.user.email}</p>}
        </div>
      </div>
      <dl className="mt-3 grid grid-cols-4 gap-1 text-center">
        <Stat label="Total" value={m.total} />
        <Stat label="Open" value={m.open} />
        <Stat label="Done" value={m.done} tone="text-st-done" />
        <Stat label="Overdue" value={m.overdue} tone={m.overdue ? 'text-danger' : undefined} />
      </dl>
      <div className="mt-2.5 h-1.5 overflow-hidden rounded-full bg-subtle" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label={`${pct}% done`}>
        <div className="h-full rounded-full bg-st-done" style={{ width: `${pct}%` }} />
      </div>
      <div className="mt-3">
        {m.openRecords.length === 0 ? <p className="py-2 text-center text-xs text-muted">{m.total ? 'Nothing open. All caught up.' : 'No records assigned.'}</p> : (
          <ul className="space-y-0.5">
            {shown.map((r) => {
              const d = dueId ? safeDate(r.data[dueId]) : null
              const late = !!d && d < new Date(new Date().setHours(0, 0, 0, 0))
              return (
                <li key={r.id}>
                  <button type="button" onClick={() => onOpen(r.id)} className="flex w-full items-center gap-2 rounded-md px-1.5 py-1 text-left text-[13px] hover:bg-subtle focus-visible:outline-2 focus-visible:outline-primary">
                    <span className="min-w-0 flex-1 truncate">{recordTitle(module, r, ctx)}</span>
                    {d && <span title={dueName} className={cn('shrink-0 text-xs', late ? 'text-danger' : 'text-muted')}>{format(d, 'MMM d')}</span>}
                  </button>
                </li>
              )
            })}
          </ul>
        )}
        {m.openRecords.length > 5 && <button type="button" onClick={() => setAll((a) => !a)} className="mt-1 px-1.5 text-xs font-medium text-link hover:underline">{all ? 'Show fewer' : `Show all ${m.openRecords.length} open`}</button>}
      </div>
    </section>
  )
}

function Stat({ label, value, tone }: { label: string; value: number; tone?: string }) {
  return <div className="rounded-lg bg-subtle/60 py-1.5"><dd className={cn('text-base font-semibold tabular-nums', tone)}>{value}</dd><dt className="text-[10px] text-muted">{label}</dt></div>
}
