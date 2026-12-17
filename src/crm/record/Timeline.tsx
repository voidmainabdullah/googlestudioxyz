import { useMemo, useState } from 'react'
import { format, formatDistanceToNow } from 'date-fns'
import type { CrmRecord } from '#/types'
import { useActivities, useCtx } from '#/hooks/useData'
import { useGo } from '#/components/layout/AppLink'
import { Icon } from '#/components/ui/Icon'
import { Switch } from '#/components/ui/controls'
import { Badge, EmptyState } from '#/components/ui/misc'
import { recordTitle } from '#/utils/records'
import { cn } from '#/utils/id'
import type { Engagement, Ref } from '../types'
import { ENGAGEMENT_META } from '../engagements/store'
import { formatMoney, totals } from '../billing/math'
import { useDocStore } from '../documents/store'
import { useWsCollection } from '../persist'
import { openCrmDialog } from '../actions/dialogs'
import { useIdsLinkedTo } from '../components/hooks'
import { recordPath } from '../components/RecordChip'
import { externalTimeline, sortTimeline, useTimelineVersion, type TimelineItem } from '../timeline/registry'
import type { RoleLink } from './AssociatedSection'
import type { useBillingScope } from './BillingSections'

const FILTERS: { id: string; label: string; kinds: string[] }[] = [
  { id: 'all', label: 'All', kinds: [] },
  { id: 'note', label: 'Notes', kinds: ['note'] },
  { id: 'email', label: 'Emails', kinds: ['email'] },
  { id: 'call', label: 'Calls', kinds: ['call'] },
  { id: 'meeting', label: 'Meetings', kinds: ['meeting'] },
  { id: 'whatsapp', label: 'WhatsApp', kinds: ['whatsapp', 'sms', 'linkedin', 'postal'] },
  { id: 'task', label: 'Tasks', kinds: ['task'] },
  { id: 'billing', label: 'Billing', kinds: ['billing'] },
  { id: 'document', label: 'Documents', kinds: ['document'] },
  { id: 'history', label: 'History', kinds: ['history'] },
]
const KNOWN = new Set(FILTERS.flatMap((f) => f.kinds))

/** Pure: engagements -> timeline entries. */
export function engagementItems(list: Engagement[], now = Date.now()): TimelineItem[] {
  return list.map((e) => {
    const m = ENGAGEMENT_META[e.kind]
    const upcoming = !!e.scheduled && new Date(e.at).getTime() > now
    return { id: `eng:${e.id}`, at: e.at, kind: e.kind, icon: m.icon, color: m.color, title: `${upcoming ? `Upcoming ${m.label.toLowerCase()}` : m.label}: ${e.subject}`, body: e.body, meta: [e.durationMin ? `${e.durationMin} min` : '', e.outcome ?? ''].filter(Boolean).join(' · ') || undefined, ref: { kind: 'engagement', id: e.id }, upcoming }
  })
}

/** The full activity timeline of a record: history, engagements, tasks, billing, documents, and any registered sources. */
export function Timeline({ record, links, engagements, linkedEngagements, billing }: { record: CrmRecord; links: RoleLink[]; engagements: Engagement[]; linkedEngagements: Engagement[]; billing: ReturnType<typeof useBillingScope> }) {
  const ctx = useCtx()
  const go = useGo()
  const acts = useActivities()
  const docs = useWsCollection(useDocStore)
  const v = useTimelineVersion()
  const [filter, setFilter] = useState('all')
  const [withLinked, setWithLinked] = useState(false)
  const linkedIds = useMemo(() => links.filter((l) => l.module.system !== 'tasks').map((l) => l.record.id), [links])
  const recordIds = useMemo(() => (withLinked ? [record.id, ...linkedIds] : [record.id]), [withLinked, record.id, linkedIds])
  const docRefs = useMemo<Ref[]>(() => recordIds.map((id) => ({ kind: 'record', id })), [recordIds])
  const docIds = useIdsLinkedTo(docRefs, 'document')

  const items = useMemo(() => {
    const out: TimelineItem[] = []
    const ids = new Set(recordIds)
    for (const a of acts) {
      if (!a.recordId || !ids.has(a.recordId) || a.action === 'engagement_logged') continue
      out.push({ id: `act:${a.id}`, at: a.timestamp, kind: 'history', icon: 'History', color: '#94a3b8', title: a.description, meta: ctx.users.get(a.userId ?? '')?.name ?? 'System', viaRecordId: a.recordId !== record.id ? a.recordId : undefined })
    }
    out.push(...engagementItems(withLinked ? linkedEngagements : engagements))
    for (const t of links.filter((l) => l.module.system === 'tasks')) {
      out.push({ id: `task:${t.record.id}`, at: t.record.createdAt, kind: 'task', icon: 'CheckSquare', color: '#0ea5e9', title: `Task: ${recordTitle(t.module, t.record, ctx)}`, ref: { kind: 'record', id: t.record.id } })
    }
    for (const i of billing.invoices) {
      out.push({ id: `inv:${i.id}`, at: i.createdAt, kind: 'billing', icon: 'FileSpreadsheet', color: '#22c55e', title: `Invoice ${i.number} ${i.issued ? 'issued' : 'drafted'}`, meta: formatMoney(totals(i.items).total, i.currency), ref: { kind: 'invoice', id: i.id } })
      if (i.sentAt) out.push({ id: `inv-sent:${i.id}`, at: i.sentAt, kind: 'billing', icon: 'Send', color: '#22c55e', title: `Invoice ${i.number} sent to ${i.sentTo ?? 'the client'}`, ref: { kind: 'invoice', id: i.id } })
    }
    for (const q of billing.quotes) out.push({ id: `quote:${q.id}`, at: q.createdAt, kind: 'billing', icon: 'Receipt', color: '#0ea5e9', title: `Quote ${q.number} created`, meta: formatMoney(totals(q.items).total, q.currency), ref: { kind: 'quote', id: q.id } })
    for (const c of billing.contracts) {
      out.push({ id: `contract:${c.id}`, at: c.createdAt, kind: 'billing', icon: 'PenLine', color: '#a855f7', title: `Contract “${c.title}” created`, ref: { kind: 'contract', id: c.id } })
      if (c.signedAt) out.push({ id: `contract-signed:${c.id}`, at: c.signedAt, kind: 'billing', icon: 'BadgeCheck', color: '#a855f7', title: `Contract “${c.title}” signed`, ref: { kind: 'contract', id: c.id } })
    }
    for (const p of billing.payments) out.push({ id: `pay:${p.id}`, at: p.date.length <= 10 ? `${p.date}T12:00:00.000Z` : p.date, kind: 'billing', icon: 'Banknote', color: '#16a34a', title: `Payment ${p.status === 'succeeded' ? 'received' : p.status}: ${formatMoney(p.amount, p.currency)}`, meta: [p.method, p.reference, p.source ? `via ${p.source.provider}` : ''].filter(Boolean).join(' · ') })
    for (const l of billing.paymentLinks) out.push({ id: `plink:${l.id}`, at: l.createdAt, kind: 'billing', icon: 'Link', color: '#6366f1', title: `Payment link “${l.title}” created`, meta: formatMoney(l.amount, l.currency), ref: { kind: 'paymentLink', id: l.id } })
    for (const d of docs) if (docIds.has(d.id)) out.push({ id: `doc:${d.id}`, at: d.createdAt, kind: 'document', icon: 'FileText', color: '#64748b', title: `Document added: ${d.name}`, ref: { kind: 'document', id: d.id } })
    out.push(...externalTimeline({ record, recordIds }))
    return sortTimeline(out)
  }, [acts, recordIds, record, links, engagements, linkedEngagements, withLinked, billing, docs, docIds, ctx, v]) // eslint-disable-line react-hooks/exhaustive-deps

  const f = FILTERS.find((x) => x.id === filter)!
  const shown = filter === 'all' ? items : filter === 'history' ? items.filter((i) => i.kind === 'history' || !KNOWN.has(i.kind)) : items.filter((i) => f.kinds.includes(i.kind))
  const counts = (fx: (typeof FILTERS)[number]) => (fx.id === 'all' ? items.length : items.filter((i) => fx.kinds.includes(i.kind) || (fx.id === 'history' && !KNOWN.has(i.kind))).length)

  const open = (i: TimelineItem) => {
    if (!i.ref) return i.viaRecordId ? openRecord(i.viaRecordId) : undefined
    const r = i.ref
    if (r.kind === 'engagement') {
      const e = [...engagements, ...linkedEngagements].find((x) => x.id === r.id)
      if (e) openCrmDialog({ type: 'engagement', kind: e.kind, engagementId: e.id, links: [] })
    } else if (r.kind === 'invoice') openCrmDialog({ type: 'invoice', invoiceId: r.id, links: [] })
    else if (r.kind === 'quote') openCrmDialog({ type: 'quote', quoteId: r.id, links: [] })
    else if (r.kind === 'contract') openCrmDialog({ type: 'contract', contractId: r.id, links: [] })
    else if (r.kind === 'paymentLink') openCrmDialog({ type: 'paymentLink', paymentLinkId: r.id, links: [] })
    else if (r.kind === 'document') openCrmDialog({ type: 'viewDocument', documentId: r.id })
    else if (r.kind === 'record') openRecord(r.id)
  }
  const openRecord = (id: string) => {
    const rec = ctx.records.get(id)
    if (rec) go(recordPath(rec.moduleId, rec.id))
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-1.5">
        {FILTERS.map((fx) => {
          const n = counts(fx)
          if (fx.id !== 'all' && n === 0) return null
          return (
            <button key={fx.id} type="button" onClick={() => setFilter(fx.id)} className={cn('rounded-full border px-2.5 py-1 text-xs font-medium transition', filter === fx.id ? 'border-primary bg-primary/10 text-fg' : 'border-line text-muted hover:text-fg')}>
              {fx.label} <span className="tabular-nums opacity-70">{n}</span>
            </button>
          )
        })}
        {linkedIds.length > 0 && <span className="ml-auto"><Switch checked={withLinked} onChange={setWithLinked} label="Include linked records" /></span>}
      </div>
      {shown.length === 0 ? <EmptyState icon="History" title="Nothing here yet" description="Calls, emails, notes, meetings, tasks, invoices, payments and documents linked to this record all appear in this timeline." /> : (
        <ol className="relative space-y-3 border-l border-line pl-5">
          {shown.slice(0, 300).map((i) => {
            const via = i.viaRecordId ? ctx.records.get(i.viaRecordId) : undefined
            const vm = via ? ctx.modules.get(via.moduleId) : undefined
            const clickable = !!i.ref || !!i.viaRecordId
            return (
              <li key={i.id} className="relative">
                <span className="absolute -left-[31px] top-0 flex size-5 items-center justify-center rounded-full border border-line bg-surface" style={{ color: i.color }}><Icon name={i.icon} size={11} className="text-current" /></span>
                <button type="button" disabled={!clickable} onClick={() => open(i)} className={cn('block w-full rounded-lg px-2 py-1 text-left', clickable && 'hover:bg-subtle')}>
                  <div className="flex flex-wrap items-center gap-1.5 text-[13px]">
                    <span className="font-medium">{i.title}</span>
                    {i.upcoming && <Badge color="#8b5cf6">Upcoming</Badge>}
                    {via && vm && <Badge>{recordTitle(vm, via, ctx)}</Badge>}
                  </div>
                  {i.body && <p className="mt-0.5 line-clamp-3 text-[13px] whitespace-pre-wrap text-muted">{i.body}</p>}
                  <div className="mt-0.5 text-xs text-muted" title={format(new Date(i.at), 'PPpp')}>{formatDistanceToNow(new Date(i.at), { addSuffix: true })}{i.meta ? ` · ${i.meta}` : ''}</div>
                </button>
              </li>
            )
          })}
        </ol>
      )}
    </div>
  )
}
