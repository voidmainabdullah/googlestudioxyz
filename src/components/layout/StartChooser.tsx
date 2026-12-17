import { STARTER_TEMPLATES } from '#/services/onboarding'
import { Icon } from '#/components/ui/Icon'
import { RadioMark } from '#/components/ui/controls'
import { cn } from '#/utils/id'

/** "Start blank" (default) or "Start from a template". `value` is null for blank, otherwise a template id. */
export function StartChooser({ value, onChange }: { value: string | null; onChange: (id: string | null) => void }) {
  const template = value !== null
  const option = (on: boolean, title: string, hint: string, pick: () => void) => (
    <button type="button" role="radio" aria-checked={on} onClick={pick} className={cn('ui-motion flex w-full cursor-pointer items-start gap-3 rounded-xl border p-3 text-left transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60', on ? 'border-primary bg-subtle' : 'border-line hover:bg-surface')}>
      <RadioMark checked={on} className="mt-0.5" />
      <span className="min-w-0"><span className="block text-[13px] font-medium">{title}</span><span className="mt-0.5 block text-xs text-muted">{hint}</span></span>
    </button>
  )
  return (
    <div role="radiogroup" aria-label="Starting point" className="space-y-2">
      <div className="section-label mb-2">Starting point</div>
      {option(!template, 'Start blank', 'No modules and nothing in the sidebar. Describe your CRM in Studio, or add modules yourself.', () => onChange(null))}
      {option(template, 'Start from a template', 'Begin with a ready-made set of modules, then change anything.', () => onChange(value ?? STARTER_TEMPLATES[0]?.id ?? null))}
      {template && (
        <div className="grid max-h-56 gap-1.5 overflow-y-auto pl-1" role="radiogroup" aria-label="Template">
          {STARTER_TEMPLATES.map((t) => (
            <button key={t.id} type="button" role="radio" aria-checked={value === t.id} onClick={() => onChange(t.id)} className={cn('flex items-center gap-2.5 rounded-lg border px-3 py-2 text-left text-[13px] transition', value === t.id ? 'border-primary bg-subtle' : 'border-line hover:bg-surface')}>
              <Icon name={t.icon} size={15} className="shrink-0 text-muted" />
              <span className="min-w-0 flex-1"><span className="block truncate font-medium">{t.name}</span><span className="block truncate text-xs text-muted">{t.description}</span></span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
