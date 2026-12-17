import { useMemo } from 'react'
import { Link2, X } from 'lucide-react'
import type { CrmRecord, Module } from '#/types'
import { useAllModules, useCtx, usePerms } from '#/hooks/useData'
import { useGo } from '#/components/layout/AppLink'
import { Button } from '#/components/ui/Button'
import { Icon } from '#/components/ui/Icon'
import { Badge } from '#/components/ui/misc'
import { RecordFieldValue } from '#/components/fields/FieldValue'
import { recordTitle } from '#/utils/records'
import { confirmDialog, toast } from '#/utils/toast'
import type { ModuleRole } from '../types'
import type { LinkedRecord } from '../relations/engine'
import { ROLE_LABEL, useRoleOf } from '../relations/roles'
import { unlinkRecords } from '../relations/store'
import { openCrmDialog } from '../actions/dialogs'
import { contactChannels } from '../actions/channels'
import { recordPath } from '../components/RecordChip'
import { Empty, SectionCard, SectionRow } from './SectionCard'

export type RoleLink = LinkedRecord & { role: ModuleRole }

/** Which associated groups a record page shows for each role (the spec's contacts<->companies, company->deals, deal->both). */
export const ASSOCIATED_ROLES: Record<ModuleRole, ModuleRole[]> = {
  contact: ['company', 'deal'],
  company: ['contact', 'deal'],
  deal: ['contact', 'company'],
  none: ['contact', 'company', 'deal'],
}

/** A couple of useful values for a linked record row: email/phone, else the first filled currency / dropdown / date fields. */
function KeyValues({ module, record }: { module: Module; record: CrmRecord }) {
  const ctx = useCtx()
  const ch = contactChannels(module, record)
  if (ch.email || ch.phone) return <>{[ch.email, ch.phone].filter(Boolean).join(' · ')}</>
  const picks = module.fields.filter((f) => ['currency', 'dropdown', 'date', 'number'].includes(f.type) && record.data[f.id] !== undefined && record.data[f.id] !== '' && record.data[f.id] !== null).slice(0, 2)
  if (!picks.length) return <>{module.singularName ?? module.name}</>
  return (
    <span className="inline-flex items-center gap-2">
      {picks.map((f) => <span key={f.id} className="inline-flex items-center gap-1"><span className="text-muted">{f.label}:</span><RecordFieldValue module={module} record={record} field={f} ctx={ctx} compact /></span>)}
    </span>
  )
}

function LinkRow({ link, from, canEdit }: { link: RoleLink; from: CrmRecord; canEdit: boolean }) {
  const ctx = useCtx()
  const go = useGo()
  const unlink = async () => {
    if (!(await confirmDialog({ title: `Unlink “${recordTitle(link.module, link.record, ctx)}”?`, message: 'Both records stay; only the link between them is removed.', confirmLabel: 'Unlink' }))) return
    if (!unlinkRecords(from.id, link.record.id)) toast.warning('Could not unlink', 'This link comes from a formula or a field you cannot edit.')
  }
  return (
    <SectionRow
      icon={<Icon name={link.module.icon} size={14} />}
      color={link.module.color}
      title={recordTitle(link.module, link.record, ctx)}
      meta={<KeyValues module={link.module} record={link.record} />}
      onClick={() => go(recordPath(link.module.id, link.record.id))}
      right={
        <>
          {link.via === 'field' && <Badge>{link.module.fields.find((f) => f.id === link.fieldId)?.label ?? 'Field'}</Badge>}
          {canEdit && <span role="button" tabIndex={0} aria-label="Unlink" title="Unlink" onClick={(e) => { e.stopPropagation(); void unlink() }} onKeyDown={(e) => { if (e.key === 'Enter') { e.stopPropagation(); void unlink() } }} className="rounded p-1 text-muted hover:bg-danger/10 hover:text-danger"><X size={13} /></span>}
        </>
      }
    />
  )
}

/** Associated contacts / companies / deals (and any other linked modules), each clickable, with link / unlink. */
export function AssociatedSections({ record, module, role, links }: { record: CrmRecord; module: Module; role: ModuleRole; links: RoleLink[] }) {
  const perms = usePerms()
  const modules = useAllModules()
  const roleOf = useRoleOf()
  const canEdit = perms.canModule(module, 'edit') && !record.deletedAt
  const groups = ASSOCIATED_ROLES[role].filter((r) => r !== role || role === 'none')
  const other = useMemo(() => {
    const out = new Map<string, RoleLink[]>()
    for (const l of links) {
      if (l.module.system === 'tasks' || groups.includes(l.role)) continue
      out.set(l.module.id, [...(out.get(l.module.id) ?? []), l])
    }
    return out
  }, [links, groups.join(',')]) // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <>
      {groups.map((g) => {
        const list = links.filter((l) => l.role === g && l.module.system !== 'tasks')
        const has = modules.some((m) => !m.archived && roleOf(m) === g)
        const label = ROLE_LABEL[g]
        if (!has && !list.length) return null
        return (
          <SectionCard key={g} id={`sec-${g}`} title={label.many} icon={label.icon} count={list.length}
            actions={canEdit && <Button size="xs" variant="ghost" icon="Link2" onClick={() => openCrmDialog({ type: 'linkRecord', recordId: record.id, roles: [g], title: `Link ${label.many.toLowerCase()}` })}>Link</Button>}>
            {list.length ? <ul className="-mx-2 space-y-0.5">{list.map((l) => <LinkRow key={l.record.id} link={l} from={record} canEdit={canEdit} />)}</ul> : <Empty>No {label.many.toLowerCase()} linked yet. Use Link to pick an existing one — or create it from the picker if it does not exist.</Empty>}
          </SectionCard>
        )
      })}
      {[...other.entries()].map(([mid, list]) => {
        const m = list[0]!.module
        return (
          <SectionCard key={mid} title={m.name} icon={m.icon} count={list.length}
            actions={canEdit && <Button size="xs" variant="ghost" icon="Link2" onClick={() => openCrmDialog({ type: 'linkRecord', recordId: record.id })}>Link</Button>}>
            <ul className="-mx-2 space-y-0.5">{list.map((l) => <LinkRow key={l.record.id} link={l} from={record} canEdit={canEdit} />)}</ul>
          </SectionCard>
        )
      })}
      {canEdit && <button type="button" onClick={() => openCrmDialog({ type: 'linkRecord', recordId: record.id })} className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-dashed border-line py-2 text-[13px] text-muted hover:border-line-strong hover:text-fg"><Link2 size={13} />Link another record</button>}
    </>
  )
}
