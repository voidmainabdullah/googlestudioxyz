import type { CrmRecord, Module } from '#/types'
import { useCtx, usePerms } from '#/hooks/useData'
import { InlineField } from '#/components/fields/InlineField'
import { FieldLabel } from '#/components/fields/FieldLabel'

/** The "Default Page": the record drawer's existing details grid, unchanged (every field, inline-editable, same layout). */
export function DefaultDetails({ module, record }: { module: Module; record: CrmRecord }) {
  const ctx = useCtx()
  const perms = usePerms()
  const visibleFields = module.fields.filter((f) => perms.fieldAccess(f) !== 'hidden')
  return (
    <div className="space-y-4">
      <dl className="grid gap-x-6 gap-y-4 sm:grid-cols-2">
        {visibleFields.map((f) => (
          <div key={f.id} className={f.width === 'full' || f.type === 'longText' || f.type === 'address' || f.type === 'signature' ? 'sm:col-span-2' : ''}>
            <dt className="mb-1 flex items-center gap-1.5 text-xs font-medium text-muted"><FieldLabel module={module} field={f} /></dt>
            <dd className="text-sm break-words"><InlineField module={module} record={record} field={f} ctx={ctx} surface="drawer" /></dd>
          </div>
        ))}
      </dl>
      {record.source && <p className="text-xs text-muted">Submitted through a form.</p>}
    </div>
  )
}
