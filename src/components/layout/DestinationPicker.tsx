import { DESTINATION_OPTIONS, type Destination, type DestinationMode } from '#/services/destination'
import { Field, Input, RadioMark } from '#/components/ui/controls'
import { Icon } from '#/components/ui/Icon'
import { cn } from '#/utils/id'

/** Radio list used by New module, Module Builder and Template install: where should this go? */
export function DestinationPicker({ value, onChange, namePlaceholder = 'e.g. Acme Sales', workspaceName }: { value: Destination; onChange: (d: Destination) => void; namePlaceholder?: string; workspaceName?: string }) {
  const set = (mode: DestinationMode) => onChange({ ...value, mode })
  return (
    <div role="radiogroup" aria-label="Where should it go?" className="space-y-2">
      <div className="mb-1.5 text-[13px] font-medium">Where should it go?</div>
      {DESTINATION_OPTIONS.map((o) => {
        const on = value.mode === o.id
        return (
          <div key={o.id} role="radio" aria-checked={on} tabIndex={0} onClick={() => set(o.id)} onKeyDown={(e) => { if (e.target === e.currentTarget && (e.key === ' ' || e.key === 'Enter')) { e.preventDefault(); set(o.id) } }} className={cn('ui-motion flex cursor-pointer items-start gap-3 rounded-xl border p-3 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60', on ? 'border-primary bg-subtle' : 'border-line hover:bg-subtle')}>
            <RadioMark checked={on} className="mt-1" />
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-1.5 text-[13px] font-medium"><Icon name={o.icon} size={14} className="text-muted" />{o.label}{o.id === 'current' && workspaceName ? <span className="font-normal text-muted">· {workspaceName}</span> : null}</span>
              <span className="mt-0.5 block text-xs text-muted">{o.hint}</span>
              {o.id === 'new' && on && (
                <span className="mt-2 block">
                  <Field label="New workspace name" required>
                    <Input autoFocus value={value.workspaceName} onChange={(e) => onChange({ ...value, workspaceName: e.target.value })} placeholder={namePlaceholder} />
                  </Field>
                </span>
              )}
            </span>
          </div>
        )
      })}
    </div>
  )
}
