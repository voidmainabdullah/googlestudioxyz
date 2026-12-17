import { Drawer } from '#/components/ui/Modal'
import { Button } from '#/components/ui/Button'
import { fieldText, type ViewField } from '#/lib/views'
import type { ViewAdapter } from './adapter'

/** A read-only side panel with every field of a row and a way into the full record. */
export function QuickPreview<T>({ adapter, row, onClose }: { adapter: ViewAdapter<T>; row: T | null; onClose: () => void }) {
  const title = row ? titleOf(adapter, row) : ''
  return (
    <Drawer open={!!row} onClose={onClose} title={title || 'Preview'} subtitle={`Quick preview · ${adapter.noun}`} width="max-w-md"
      actions={row && <>
        {adapter.renderActions?.(row)}
        {adapter.onOpen && <Button size="sm" variant="primary" icon="ExternalLink" onClick={() => { adapter.onOpen!(row); onClose() }}>Open</Button>}
      </>}
    >
      {row && (
        <dl className="divide-y divide-line">
          {adapter.fields.map((f) => (
            <div key={f.id} className="grid grid-cols-[8rem_1fr] gap-3 py-2 text-[13px]">
              <dt className="truncate text-muted">{f.label}</dt>
              <dd className="min-w-0 break-words">{renderCell(adapter, f, row)}</dd>
            </div>
          ))}
        </dl>
      )}
    </Drawer>
  )
}

export function titleOf<T>(adapter: ViewAdapter<T>, row: T): string {
  const f = adapter.fields.find((x) => x.id === adapter.config.titleField)
  return (f ? fieldText(f, row) : '') || `Untitled ${adapter.noun}`
}

export function renderCell<T>(adapter: ViewAdapter<T>, f: ViewField<T>, row: T) {
  if (adapter.renderValue) return adapter.renderValue(f, row)
  const t = fieldText(f, row)
  return t || <span className="text-muted/60">—</span>
}
