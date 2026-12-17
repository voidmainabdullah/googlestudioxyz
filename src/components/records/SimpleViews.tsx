import { recordTitle, valueOf } from '#/utils/records'
import { Checkbox } from '#/components/ui/controls'
import { Icon } from '#/components/ui/Icon'
import { FieldValue } from '#/components/fields/FieldValue'
import { InlineField } from '#/components/fields/InlineField'
import { FieldLabel } from '#/components/fields/FieldLabel'
import { Thumb } from '#/components/fields/FileInput'
import { cn } from '#/utils/id'
import type { FileMeta } from '#/types'
import { Pager, usePaged } from './ViewShared'
import { RowActions } from './RowActions'
import type { ViewProps } from './viewTypes'

export function ListView({ module, records, ctx, fields, selected, onSelect, onOpen, onDelete }: ViewProps) {
  const [, ...rest] = fields
  const [page, setPage] = usePaged(records, 50)
  return (
    <>
    <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface">
      {page.items.map((r) => (
        <li key={r.id} onClick={() => onOpen(r.id)} className={cn('group/row flex cursor-pointer items-center gap-3 px-3 py-2.5 hover:bg-subtle', selected.has(r.id) && 'bg-subtle')}>
          <span onClick={(e) => e.stopPropagation()}>
            <Checkbox checked={selected.has(r.id)} onChange={(v) => { const n = new Set(selected); v ? n.add(r.id) : n.delete(r.id); onSelect(n) }} label={<span className="sr-only">Select</span>} />
          </span>
          <span className="flex size-8 shrink-0 items-center justify-center rounded-lg" style={{ background: `color-mix(in srgb, ${module.color} 14%, transparent)`, color: module.color }}><Icon name={module.icon} size={15} /></span>
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm font-medium">{recordTitle(module, r, ctx)}</div>
            <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
              {rest.slice(0, 4).map((f) => { const v = valueOf(module, r, f, ctx); return v === '' || v == null ? null : <span key={f.id} className="inline-flex items-center gap-1"><FieldValue field={f} value={v} ctx={ctx} compact /></span> })}
            </div>
          </div>
          <RowActions module={module} record={r} onDelete={onDelete} />
        </li>
      ))}
    </ul>
    <Pager page={page} onPage={setPage} />
    </>
  )
}

export function CardView({ module, records, ctx, fields, onOpen, onDelete }: ViewProps) {
  const [page, setPage] = usePaged(records, 24)
  return (
    <>
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
      {page.items.map((r) => (
        <div key={r.id} onClick={() => onOpen(r.id)} className="group/row cursor-pointer rounded-xl border border-line bg-surface p-4 transition hover:border-line-strong">
          <div className="mb-3 flex items-center gap-2">
            <span className="flex size-8 items-center justify-center rounded-lg" style={{ background: `color-mix(in srgb, ${module.color} 14%, transparent)`, color: module.color }}><Icon name={module.icon} size={15} /></span>
            <h3 className="min-w-0 flex-1 truncate text-sm font-semibold">{recordTitle(module, r, ctx)}</h3>
            <RowActions module={module} record={r} onDelete={onDelete} />
          </div>
          <dl className="space-y-1.5 text-[13px]">
            {fields.slice(1, 7).map((f) => (
              <div key={f.id} className="flex items-center gap-2"><dt className="flex w-24 shrink-0 text-muted"><FieldLabel module={module} field={f} /></dt><dd className="min-w-0 flex-1 truncate"><InlineField module={module} record={r} field={f} ctx={ctx} surface="card" /></dd></div>
            ))}
          </dl>
        </div>
      ))}
    </div>
    <Pager page={page} onPage={setPage} />
    </>
  )
}

export function GalleryView({ module, records, config, ctx, fields, onOpen, onDelete }: ViewProps) {
  const [page, setPage] = usePaged(records, 24)
  const img = module.fields.find((f) => f.id === config.imageFieldId) ?? module.fields.find((f) => f.type === 'image') ?? module.fields.find((f) => f.type === 'file' || f.type === 'document')
  return (
    <>
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
      {page.items.map((r) => {
        const files = img ? ((r.data[img.id] as FileMeta[] | undefined) ?? []) : []
        const keys = fields.filter((f) => f.id !== img?.id && f.id !== fields[0]?.id && f.type !== 'longText' && f.type !== 'file' && f.type !== 'image' && f.type !== 'document').slice(0, 3)
        return (
          <div key={r.id} onClick={() => onOpen(r.id)} className="group/row cursor-pointer overflow-hidden rounded-xl border border-line bg-surface transition hover:border-line-strong">
            <div className="flex aspect-[4/3] items-center justify-center bg-subtle">
              {files[0] ? <Thumb file={files.find((f) => f.type.startsWith('image/')) ?? files[0]} fill /> : <Icon name={module.icon} size={34} className="text-muted/40" />}
            </div>
            <div className="p-3">
              <div className="flex items-center gap-1">
                <div className="min-w-0 flex-1 truncate text-sm font-semibold">{recordTitle(module, r, ctx)}</div>
                <RowActions module={module} record={r} onDelete={onDelete} />
              </div>
              {keys.map((f) => (
                <div key={f.id} className="mt-1 flex min-w-0 items-center gap-1.5 text-xs text-muted"><span className="flex w-14 shrink-0"><FieldLabel module={module} field={f} /></span><span className="min-w-0 flex-1 truncate text-fg"><InlineField module={module} record={r} field={f} ctx={ctx} surface="card" /></span></div>
              ))}
            </div>
          </div>
        )
      })}
    </div>
    <Pager page={page} onPage={setPage} />
    </>
  )
}
