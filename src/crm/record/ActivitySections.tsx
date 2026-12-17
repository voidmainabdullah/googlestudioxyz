import { useMemo } from 'react'
import { format, formatDistanceToNow } from 'date-fns'
import { useCtx } from '#/hooks/useData'
import { useRecordStore } from '#/stores/recordStore'
import { useGo } from '#/components/layout/AppLink'
import { Button } from '#/components/ui/Button'
import { Checkbox } from '#/components/ui/controls'
import { Icon } from '#/components/ui/Icon'
import { Badge } from '#/components/ui/misc'
import { recordTitle, safeDate } from '#/utils/records'
import { cn } from '#/utils/id'
import type { Engagement, EngagementKind, Ref } from '../types'
import { ENGAGEMENT_META, useEngagementStore } from '../engagements/store'
import { useWsCollection } from '../persist'
import { openCrmDialog } from '../actions/dialogs'
import { useIdsLinkedTo } from '../components/hooks'
import { recordPath } from '../components/RecordChip'
import type { RoleLink } from './AssociatedSection'
import { Empty, SectionCard, SectionRow } from './SectionCard'

const DONE = /^(done|completed?|closed|finished)$/i

/** Tasks (records of the Tasks module) linked to this record: tick to complete, click to open. */
export function TasksSection({ self, links, canEdit }: { self: Ref; links: RoleLink[]; canEdit: boolean }) {
  const ctx = useCtx()
  const go = useGo()
  const tasks = links.filter((l) => l.module.system === 'tasks')
  const tm = tasks[0]?.module
  const status = tm?.fields.find((f) => f.id === 'status') ?? tm?.fields.find((f) => f.type === 'dropdown' && /status/i.test(f.label))
  const due = tm?.fields.find((f) => f.id === 'due') ?? tm?.fields.find((f) => f.type === 'date')
  const doneOpt = status?.options?.find((o) => DONE.test(o.label))
  const openOpt = status?.options?.find((o) => !DONE.test(o.label))
  const isDone = (data: Record<string, unknown>) => !!status && !!doneOpt && data[status.id] === doneOpt.id
  const sorted = [...tasks].sort((a, b) => Number(isDone(a.record.data)) - Number(isDone(b.record.data)) || String(due ? a.record.data[due.id] ?? '9' : '').localeCompare(String(due ? b.record.data[due.id] ?? '9' : '')))
  const openCount = tasks.filter((t) => !isDone(t.record.data)).length
  return (
    <SectionCard id="sec-tasks" title="Tasks" icon="CheckSquare" count={openCount} actions={canEdit && <Button size="xs" variant="ghost" icon="Plus" onClick={() => openCrmDialog({ type: 'task', links: [self] })}>New</Button>}>
      {sorted.length === 0 ? <Empty>No tasks yet.</Empty> : (
        <ul className="-mx-2 space-y-0.5">
          {sorted.map((t) => {
            const done = isDone(t.record.data)
            const d = due ? safeDate(t.record.data[due.id]) : null
            const late = d && !done && d.getTime() < new Date().setHours(0, 0, 0, 0)
            return (
              <li key={t.record.id} className="flex items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-subtle">
                {status && doneOpt && (
                  <Checkbox checked={done} aria-label={done ? 'Mark as not done' : 'Mark as done'} onChange={(v) => useRecordStore.getState().update(t.record.id, { [status.id]: v ? doneOpt.id : openOpt?.id ?? '' }, { validate: false })} />
                )}
                <button type="button" onClick={() => go(recordPath(t.module.id, t.record.id))} className="min-w-0 flex-1 text-left">
                  <span className={cn('block truncate text-[13px] font-medium', done && 'text-muted line-through')}>{recordTitle(t.module, t.record, ctx)}</span>
                </button>
                {d && <span className={cn('shrink-0 text-xs', late ? 'font-medium text-danger' : 'text-muted')}>{format(d, 'MMM d')}</span>}
              </li>
            )
          })}
        </ul>
      )}
    </SectionCard>
  )
}

export const ENGAGEMENT_SECTIONS: { id: string; title: string; kinds: EngagementKind[]; add: EngagementKind; icon: string }[] = [
  { id: 'notes', title: 'Notes', kinds: ['note'], add: 'note', icon: 'NotebookText' },
  { id: 'emails', title: 'Emails', kinds: ['email'], add: 'email', icon: 'Mail' },
  { id: 'whatsapp', title: 'WhatsApp', kinds: ['whatsapp'], add: 'whatsapp', icon: 'MessageSquare' },
  { id: 'calls', title: 'Calls', kinds: ['call'], add: 'call', icon: 'Phone' },
  { id: 'meetings', title: 'Meetings', kinds: ['meeting'], add: 'meeting', icon: 'CalendarCheck' },
  { id: 'messages', title: 'Other messages', kinds: ['sms', 'linkedin', 'postal'], add: 'sms', icon: 'Send' },
]

/** Engagements linked to the record, or to one of `scope` (the record plus its linked records). */
export function useScopedEngagements(scope: Ref[]): Engagement[] {
  const all = useWsCollection(useEngagementStore)
  const ids = useIdsLinkedTo(scope, 'engagement')
  return useMemo(() => all.filter((e) => ids.has(e.id)).sort((a, b) => b.at.localeCompare(a.at)), [all, ids])
}

export function EngagementSection({ spec, self, engagements, canEdit }: { spec: (typeof ENGAGEMENT_SECTIONS)[number]; self: Ref; engagements: Engagement[]; canEdit: boolean }) {
  const list = engagements.filter((e) => spec.kinds.includes(e.kind))
  const upcoming = list.filter((e) => e.scheduled && new Date(e.at).getTime() > Date.now())
  return (
    <SectionCard id={`sec-${spec.id}`} title={spec.title} icon={spec.icon} count={list.length} defaultOpen={list.length > 0 || spec.id === 'notes'}
      actions={canEdit && (
        <>
          {spec.add === 'meeting' && <Button size="xs" variant="ghost" icon="CalendarPlus" onClick={() => openCrmDialog({ type: 'engagement', kind: 'meeting', scheduled: true, links: [self] })}>Schedule</Button>}
          <Button size="xs" variant="ghost" icon="Plus" onClick={() => openCrmDialog({ type: 'engagement', kind: spec.add, links: [self] })}>{spec.add === 'note' ? 'Add' : 'Log'}</Button>
        </>
      )}>
      {list.length === 0 ? <Empty>Nothing logged yet.</Empty> : (
        <ul className="-mx-2 space-y-0.5">
          {list.slice(0, 25).map((e) => {
            const meta = ENGAGEMENT_META[e.kind]
            return (
              <SectionRow key={e.id} icon={<Icon name={meta.icon} size={14} />} color={meta.color} title={e.subject}
                meta={[e.body?.slice(0, 140), e.outcome].filter(Boolean).join(' · ') || meta.label}
                onClick={() => openCrmDialog({ type: 'engagement', kind: e.kind, engagementId: e.id, links: [] })}
                right={<>{upcoming.includes(e) && <Badge color="#8b5cf6">Upcoming</Badge>}{e.direction && <span className="text-xs text-muted">{e.direction === 'inbound' ? 'In' : 'Out'}</span>}<span className="text-xs text-muted" title={format(new Date(e.at), 'PPpp')}>{formatDistanceToNow(new Date(e.at), { addSuffix: true })}</span></>} />
            )
          })}
          {list.length > 25 && <li className="px-2 py-1 text-xs text-muted">{list.length - 25} more in the timeline.</li>}
        </ul>
      )}
    </SectionCard>
  )
}
