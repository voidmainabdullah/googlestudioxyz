import { useState, type ReactNode } from 'react'
import { FileText } from 'lucide-react'
import { cn } from '#/utils/id'
import { groupRows, type RowGroup } from '#/lib/views'
import type { LayoutProps } from './layoutProps'
import { Cell, RowActions, RowTitle } from './RowParts'

const PAGE = 60

function Grouped<T>({ props, children }: { props: LayoutProps<T>; children: (rows: T[], g: RowGroup<T>) => ReactNode }) {
  const [limit, setLimit] = useState(PAGE)
  const groups = props.groupField ? groupRows(props.rows, props.groupField) : [{ id: 'all', label: '', rows: props.rows }]
  let budget = limit
  return (
    <div className="space-y-4">
      {groups.map((g) => {
        const rows = g.rows.slice(0, Math.max(0, budget))
        budget -= rows.length
        if (!rows.length && props.groupField) return null
        return (
          <section key={g.id} aria-label={props.groupField ? g.label : undefined}>
            {props.groupField && (
              <h3 className="mb-1.5 flex items-center gap-1.5 px-1 text-[12px] font-medium text-muted">
                {g.color && <span className="size-2 rounded-full" style={{ background: g.color }} />}
                <span className="text-fg">{g.label}</span>
                <span className="tabular-nums text-muted-2">{g.rows.length}</span>
              </h3>
            )}
            {children(rows, g)}
          </section>
        )
      })}
      {props.rows.length > limit && (
        <button type="button" onClick={() => setLimit((l) => l + PAGE)} className="w-full rounded-lg py-2 text-center text-xs font-medium text-link hover:bg-subtle">Show more ({props.rows.length - limit})</button>
      )}
    </div>
  )
}

/** One compact line per row: title, then the next few fields. */
export function ListLayout<T>(props: LayoutProps<T>) {
  const { adapter, fields, preview } = props
  const rest = fields.filter((f) => f.id !== adapter.config.titleField).slice(0, 4)
  return (
    <Grouped props={props}>
      {(rows) => (
        <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface">
          {rows.map((r) => (
            <li key={adapter.rowId(r)} className="group/row flex min-h-11 items-center gap-3 px-3 py-1.5 text-[13px] hover:bg-subtle/50">
              <RowTitle adapter={adapter} row={r} fields={adapter.fields} preview={preview} className="w-56 shrink-0 sm:w-72" />
              <span className="hidden min-w-0 flex-1 items-center gap-4 text-muted md:flex">
                {rest.map((f) => <span key={f.id} className="min-w-0 max-w-48 truncate" title={f.label}><Cell adapter={adapter} field={f} row={r} /></span>)}
              </span>
              <RowActions adapter={adapter} row={r} preview={preview} className="ml-auto" />
            </li>
          ))}
        </ul>
      )}
    </Grouped>
  )
}

/** Detail cards: title plus labelled fields. */
export function CardLayout<T>(props: LayoutProps<T>) {
  const { adapter, fields, preview } = props
  const rest = fields.filter((f) => f.id !== adapter.config.titleField).slice(0, 6)
  return (
    <Grouped props={props}>
      {(rows) => (
        <ul className="grid grid-cols-[repeat(auto-fill,minmax(250px,1fr))] gap-3">
          {rows.map((r) => (
            <li key={adapter.rowId(r)} className="group/row rounded-xl border border-line bg-surface p-3 text-[13px] transition hover:border-line-strong">
              <div className="mb-2 flex items-start gap-2">
                <RowTitle adapter={adapter} row={r} fields={adapter.fields} preview={preview} className="flex-1" />
                <RowActions adapter={adapter} row={r} preview={preview} />
              </div>
              <dl className="space-y-1">
                {rest.map((f) => (
                  <div key={f.id} className="flex items-center gap-2 text-xs">
                    <dt className="w-20 shrink-0 truncate text-muted">{f.label}</dt>
                    <dd className="min-w-0 flex-1 truncate"><Cell adapter={adapter} field={f} row={r} /></dd>
                  </div>
                ))}
              </dl>
            </li>
          ))}
        </ul>
      )}
    </Grouped>
  )
}

/** Picture-first tiles; rows without a picture show their lead icon (favicon, file type) large. */
export function GalleryLayout<T>(props: LayoutProps<T>) {
  const { adapter, fields, preview } = props
  const sub = fields.find((f) => f.id === adapter.config.subtitleField) ?? fields.find((f) => f.id !== adapter.config.titleField)
  return (
    <Grouped props={props}>
      {(rows) => (
        <ul className="grid grid-cols-[repeat(auto-fill,minmax(190px,1fr))] gap-3">
          {rows.map((r) => {
            const img = adapter.imageOf?.(r)
            return (
              <li key={adapter.rowId(r)} className="group/row overflow-hidden rounded-xl border border-line bg-surface text-[13px] transition hover:border-line-strong">
                <button type="button" onClick={() => preview(r)} aria-label="Quick preview" className="relative flex aspect-[4/3] w-full items-center justify-center bg-subtle">
                  {img ? <img src={img} alt="" loading="lazy" className="size-full object-cover" /> : <span className={cn('flex size-14 items-center justify-center rounded-2xl bg-surface text-muted shadow-sm [&_img]:size-8 [&_svg]:size-7')}>{adapter.renderLead?.(r) ?? <FileText aria-hidden />}</span>}
                </button>
                <div className="flex items-start gap-1 p-2.5">
                  <div className="min-w-0 flex-1">
                    <RowTitle adapter={adapter} row={r} fields={adapter.fields} preview={preview} />
                    {sub && <div className="mt-0.5 truncate text-xs text-muted"><Cell adapter={adapter} field={sub} row={r} /></div>}
                  </div>
                  <RowActions adapter={adapter} row={r} preview={preview} />
                </div>
              </li>
            )
          })}
        </ul>
      )}
    </Grouped>
  )
}
