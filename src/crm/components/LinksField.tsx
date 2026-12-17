import { useState } from 'react'
import { Button } from '#/components/ui/Button'
import type { Ref } from '../types'
import { RecordChip } from './RecordChip'
import { LinkPicker } from './LinkPicker'

/** The "Linked to" control of an editor: the records an object belongs to, as chips, plus a picker to add more. */
export function LinksField({ value, onChange, label = 'Linked to' }: { value: Ref[]; onChange: (v: Ref[]) => void; label?: string }) {
  const [open, setOpen] = useState(false)
  const recs = value.filter((r) => r.kind === 'record')
  return (
    <div className="space-y-1.5">
      <div className="text-[13px] font-medium">{label}</div>
      <div className="flex flex-wrap items-center gap-1.5">
        {recs.map((r) => <RecordChip key={r.id} recordId={r.id} onRemove={() => onChange(value.filter((x) => !(x.kind === r.kind && x.id === r.id)))} />)}
        <Button size="xs" variant="ghost" icon="Link2" onClick={() => setOpen(true)}>{recs.length ? 'Link more' : 'Link contact, company or deal'}</Button>
      </div>
      <LinkPicker open={open} onClose={() => setOpen(false)} excludeIds={recs.map((r) => r.id)} onPick={(id) => onChange([...value, { kind: 'record', id }])} />
    </div>
  )
}
