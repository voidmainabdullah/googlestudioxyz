import { useState } from 'react'
import { ChevronDown } from 'lucide-react'
import type { CrmRecord, Module } from '#/types'
import { useCtx, usePerms } from '#/hooks/useData'
import { InlineField } from '#/components/fields/InlineField'
import { FieldLabel } from '#/components/fields/FieldLabel'
import { EmptyState } from '#/components/ui/misc'
import { cn } from '#/utils/id'
import type { CustomPage } from '../types'

const COLS = { 1: '', 2: 'sm:grid-cols-2', 3: 'sm:grid-cols-2 lg:grid-cols-3' } as const

/** A custom page drawn for one record. Every field is the record's real field: inline edits save straight to the record. */
export function CustomPageView({ page, module, record, onEdit }: { page: CustomPage; module: Module; record: CrmRecord; onEdit?: () => void }) {
  const ctx = useCtx()
  const perms = usePerms()
  const byId = new Map(module.fields.map((f) => [f.id, f]))
  const [closed, setClosed] = useState<Set<string>>(() => new Set(page.sections.filter((s) => s.collapsed).map((s) => s.id)))
  const sections = page.sections.map((s) => ({ ...s, fields: s.fieldIds.map((id) => byId.get(id)).filter((f) => f && perms.fieldAccess(f) !== 'hidden') as Module['fields'] }))
  if (!sections.some((s) => s.fields.length)) {
    return <EmptyState icon="LayoutTemplate" title="This page has no fields yet" description="Edit the page to choose fields and arrange them in sections." action={onEdit ? <button type="button" className="text-[13px] font-medium text-link hover:underline" onClick={onEdit}>Edit page</button> : undefined} />
  }
  return (
    <div className="space-y-4">
      {sections.map((s) => {
        const open = !closed.has(s.id)
        return (
          <section key={s.id} className="rounded-xl border border-line">
            <button type="button" aria-expanded={open} onClick={() => setClosed((c) => { const n = new Set(c); if (n.has(s.id)) n.delete(s.id); else n.add(s.id); return n })} className="flex w-full items-center gap-2 px-4 py-2.5 text-left">
              <ChevronDown size={14} className={cn('text-muted transition-transform', !open && '-rotate-90')} />
              <h3 className="flex-1 text-[13px] font-semibold">{s.title || 'Untitled section'}</h3>
              <span className="text-xs text-muted">{s.fields.length}</span>
            </button>
            {open && (
              <dl className={cn('grid gap-x-6 gap-y-4 border-t border-line px-4 py-4', COLS[s.columns])}>
                {s.fields.length === 0 && <p className="text-[13px] text-muted">No fields in this section.</p>}
                {s.fields.map((f) => (
                  <div key={f.id} className={s.columns > 1 && (f.type === 'longText' || f.type === 'address' || f.type === 'signature') ? 'sm:col-span-full' : ''}>
                    <dt className="mb-1 text-xs font-medium text-muted"><FieldLabel module={module} field={f} /></dt>
                    <dd className="text-sm break-words"><InlineField module={module} record={record} field={f} ctx={ctx} surface="drawer" /></dd>
                  </div>
                ))}
              </dl>
            )}
          </section>
        )
      })}
    </div>
  )
}
