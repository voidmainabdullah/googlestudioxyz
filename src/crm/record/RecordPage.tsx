import { useEffect, useMemo, useState } from 'react'
import { format, formatDistanceToNow } from 'date-fns'
import { ArrowLeft, PanelRight } from 'lucide-react'
import { useCtx, useModule, usePerms, useWsId } from '#/hooks/useData'
import { useSettingsStore } from '#/stores/settingsStore'
import { useUiStore } from '#/stores/uiStore'
import { recordContext } from '#/lib/actions'
import { ActionsMenu } from '#/components/actions/ActionsMenu'
import { AppLink } from '#/components/layout/AppLink'
import { Page } from '#/components/layout/Page'
import { Favicon } from '#/components/favicon/FaviconFetcher'
import { Button } from '#/components/ui/Button'
import { Icon } from '#/components/ui/Icon'
import { Badge, EmptyState, Tabs } from '#/components/ui/misc'
import { recordTitle } from '#/utils/records'
import type { Ref } from '../types'
import { ROLE_LABEL, useRoleOf } from '../relations/roles'
import { DEFAULT_QUICK, runRecordAction, useRecordActions } from '../actions/registry'
import { contactChannels } from '../actions/channels'
import { useRecord, useRecordLinks } from '../components/hooks'
import { DEFAULT_PAGE, useModulePages, usePreferredPage } from '../pages/store'
import { PageSwitcher } from '../pages/PageSwitcher'
import { DefaultDetails } from '../pages/DefaultDetails'
import { CustomPageView } from '../pages/CustomPageView'
import { PageBuilder } from '../pages/PageBuilder'
import { recordSections, useTimelineVersion } from '../timeline/registry'
import { AssociatedSections } from './AssociatedSection'
import { ENGAGEMENT_SECTIONS, EngagementSection, TasksSection, useScopedEngagements } from './ActivitySections'
import { ContractsSection, DocumentsSection, InvoicesSection, PaymentsSection, ProductsSection, QuotesSection, useBillingScope } from './BillingSections'
import { SectionCard } from './SectionCard'
import { Timeline } from './Timeline'

type Tab = 'overview' | 'activity'

/** The full detail page of a contact, company, deal (or any record): fields, linked records, activity, billing and documents. */
export function RecordPage({ moduleId, recordId }: { moduleId: string; recordId: string }) {
  const module = useModule(moduleId)
  const record = useRecord(recordId)
  const ctx = useCtx()
  const perms = usePerms()
  const ws = useWsId()
  const roleOf = useRoleOf()
  const role = roleOf(module)
  const links = useRecordLinks(record)
  const pages = useModulePages(module?.id)
  const preferred = usePreferredPage(module?.id)
  const [pageId, setPageId] = useState<string | null>(null)
  const [editing, setEditing] = useState<string | null>(null)
  const [tab, setTab] = useState<Tab>('overview')
  const actions = useRecordActions(record)
  useTimelineVersion()

  const self = useMemo<Ref>(() => ({ kind: 'record', id: recordId }), [recordId])
  const linkedKey = links.map((l) => l.record.id).join(',')
  // contacts and companies also show the billing of their deals
  const billingScope = useMemo<Ref[]>(() => [self, ...(role === 'contact' || role === 'company' ? links.filter((l) => l.role === 'deal').map((l) => ({ kind: 'record', id: l.record.id })) : [])], [self, role, linkedKey]) // eslint-disable-line react-hooks/exhaustive-deps
  const allScope = useMemo<Ref[]>(() => [self, ...links.filter((l) => l.module.system !== 'tasks').map((l) => ({ kind: 'record', id: l.record.id }))], [self, linkedKey]) // eslint-disable-line react-hooks/exhaustive-deps
  const billing = useBillingScope(billingScope)
  const engagements = useScopedEngagements(useMemo(() => [self], [self]))
  const linkedEngagements = useScopedEngagements(allScope)

  useEffect(() => {
    setPageId(null)
    if (module && record) useSettingsStore.getState().addRecent(ws, { moduleId: module.id, recordId: record.id, label: recordTitle(module, record) })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recordId])

  if (!module || !record) {
    return (
      <Page title="Record not found">
        <EmptyState icon="SearchX" title="This record no longer exists" description="It may have been deleted, or the link is wrong." action={<AppLink to={module ? `/m/${module.id}` : '/modules'} className="text-[13px] font-medium text-link hover:underline">Back to {module?.name ?? 'modules'}</AppLink>} />
      </Page>
    )
  }

  const title = recordTitle(module, record, ctx)
  const canEdit = perms.canModule(module, 'edit') && !record.deletedAt
  const canManagePages = perms.canModule(module, 'edit')
  const current = pageId ?? preferred
  const page = current === DEFAULT_PAGE ? undefined : pages.find((p) => p.id === current)
  const editPage = editing ? pages.find((p) => p.id === editing) : undefined
  const ch = contactChannels(module, record)
  const quick = DEFAULT_QUICK[role].map((id) => actions.find((a) => a.id === id)).filter((a): a is NonNullable<typeof a> => !!a)
  const extra = recordSections().filter((s) => !s.roles || s.roles.includes(role))

  return (
    <Page title={title} wide>
      <div className="mx-auto max-w-[1400px] space-y-5">
        <div className="flex flex-wrap items-start gap-3">
          <AppLink to={`/m/${module.id}`} className="mt-1 rounded-lg p-1.5 text-muted hover:bg-subtle hover:text-fg" title={`Back to ${module.name}`}><ArrowLeft size={16} /></AppLink>
          <span className="flex size-10 shrink-0 items-center justify-center rounded-xl" style={{ background: `color-mix(in srgb, ${module.color} 16%, transparent)`, color: module.color }}>
            {ch.website ? <Favicon url={ch.website} size={20} /> : <Icon name={module.icon} size={20} />}
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="truncate text-xl font-semibold">{title}</h1>
              <Badge>{role === 'none' ? (module.singularName ?? module.name) : ROLE_LABEL[role].one}</Badge>
              {record.archived && <Badge>Archived</Badge>}
              {record.deletedAt && <Badge color="#ea4335">In trash</Badge>}
            </div>
            <p className="mt-0.5 flex flex-wrap items-center gap-x-3 text-xs text-muted">
              <span>{module.name} · created {format(new Date(record.createdAt), 'MMM d, yyyy')} · updated {formatDistanceToNow(new Date(record.updatedAt), { addSuffix: true })}</span>
              {ch.email && <a href={`mailto:${ch.email}`} className="text-link hover:underline">{ch.email}</a>}
              {ch.phone && <a href={`tel:${ch.phone}`} className="text-link hover:underline">{ch.phone}</a>}
              {ch.website && <a href={/^https?:/i.test(ch.website) ? ch.website : `https://${ch.website}`} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-link hover:underline"><Favicon url={ch.website} size={12} />{ch.website.replace(/^https?:\/\//i, '')}</a>}
            </p>
          </div>
          <div className="flex items-center gap-1">
            <Button size="sm" variant="ghost" iconRight={<PanelRight size={14} />} onClick={() => useUiStore.getState().showRecord(module.id, record.id)}>Quick view</Button>
            <ActionsMenu label="Record actions" context={recordContext(module, record)} />
          </div>
        </div>

        {canEdit && quick.length > 0 && (
          <div className="flex flex-wrap gap-1.5" role="toolbar" aria-label="Quick actions">
            {quick.map((a) => <Button key={a.id} size="sm" icon={a.icon} title={a.hint} onClick={() => runRecordAction(a.id, record)}>{a.label}</Button>)}
          </div>
        )}

        <Tabs<Tab> value={tab} onChange={setTab} tabs={[{ id: 'overview', label: 'Overview', icon: 'LayoutDashboard' }, { id: 'activity', label: 'Activity timeline', icon: 'History' }]} />

        {tab === 'activity' ? (
          <Timeline record={record} links={links} engagements={engagements} linkedEngagements={linkedEngagements} billing={billing} />
        ) : (
          <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,420px)]">
            <div className="min-w-0 space-y-4">
              <section className="rounded-xl border border-line bg-surface p-4">
                <div className="mb-4 flex items-center justify-between gap-2">
                  <h2 className="text-[13px] font-semibold">Info</h2>
                  <PageSwitcher module={module} pages={pages} current={page ? page.id : DEFAULT_PAGE} preferred={preferred} onSelect={setPageId} onEdit={setEditing} canManage={canManagePages} />
                </div>
                {page ? <CustomPageView page={page} module={module} record={record} onEdit={canManagePages ? () => setEditing(page.id) : undefined} /> : <DefaultDetails module={module} record={record} />}
              </section>
              {ENGAGEMENT_SECTIONS.map((s) => <EngagementSection key={s.id} spec={s} self={self} engagements={engagements} canEdit={canEdit} />)}
            </div>
            <div className="min-w-0 space-y-4">
              <AssociatedSections record={record} module={module} role={role} links={links} />
              <TasksSection self={self} links={links} canEdit={canEdit} />
              <ProductsSection self={self} data={billing} canEdit={canEdit} />
              <QuotesSection self={self} data={billing} canEdit={canEdit} />
              <ContractsSection self={self} data={billing} canEdit={canEdit} />
              <InvoicesSection self={self} data={billing} canEdit={canEdit} />
              <PaymentsSection self={self} data={billing} canEdit={canEdit} />
              <DocumentsSection self={self} scope={billingScope} data={billing} canEdit={canEdit} />
              {extra.map((s) => <SectionCard key={s.id} id={`sec-${s.id}`} title={s.title} icon={s.icon}>{s.render({ record })}</SectionCard>)}
            </div>
          </div>
        )}
      </div>
      {editPage && <PageBuilder page={editPage} module={module} onClose={() => setEditing(null)} />}
    </Page>
  )
}
