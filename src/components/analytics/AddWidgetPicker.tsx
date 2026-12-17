import { useMemo, useState } from 'react'
import { Check, Database, Plus } from 'lucide-react'
import { STANDARD_WIDGET_KINDS, type WidgetKind } from '#/engine/schema'
import { WIDGET_LABELS } from '#/engine/widgets'
import { ADV_SECTIONS, ADVANCED_WIDGETS, computeAdvanced, type AdvancedWidgetDef, type AdvSection } from '#/analytics/registry'
import { cn } from '#/utils/id'
import { buttonClass } from '#/components/ui/Button'
import { Icon } from '#/components/ui/Icon'
import { Modal } from '#/components/ui/Modal'
import { AdvancedBody } from './AdvancedCharts'
import { BentoBackdrop } from './bento'
import { useAnalyticsInput } from './AdvancedWidgetView'

type Tab = 'standard' | 'advanced'

/** a catalog card: the widget drawn from labelled sample data, never from (or mistaken for) the workspace's numbers */
function PreviewCard({ def }: { def: AdvancedWidgetDef }) {
  return (
    <div className="relative overflow-hidden rounded-[18px] p-3 text-white" style={{ height: def.size.h > 1 ? 232 : 140 }}>
      <BentoBackdrop tone={def.tone} />
      <div className="relative z-[2] flex h-full flex-col">
        <div className="mb-2 flex items-center gap-2">
          <span className="min-w-0 flex-1 truncate text-[13px] font-semibold">{def.title}</span>
          <span className="shrink-0 rounded-full bg-black/70 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-white">Preview</span>
        </div>
        <div className="pointer-events-none min-h-0 flex-1" aria-hidden="true"><AdvancedBody data={def.sample} /></div>
      </div>
    </div>
  )
}

/**
 * Edit dashboard › Add widget. "Standard" keeps the existing widget types (configured in the widget dialog next); "Advanced
 * Analytics" is the catalog of bento widgets, each previewed with sample data labelled Preview and added in one click. Each
 * card says whether this workspace has the data the widget needs.
 */
export function AddWidgetPicker({ open, onClose, onPickStandard, onPickAdvanced }: { open: boolean; onClose: () => void; onPickStandard: (k: WidgetKind) => void; onPickAdvanced: (def: AdvancedWidgetDef) => void }) {
  const [tab, setTab] = useState<Tab>('standard')
  const [section, setSection] = useState<AdvSection | 'all'>('all')
  const [added, setAdded] = useState<Record<string, number>>({})
  const input = useAnalyticsInput()
  const missing = useMemo(() => {
    if (!open || tab !== 'advanced') return {}
    const out: Record<string, string> = {}
    for (const def of ADVANCED_WIDGETS) {
      const d = computeAdvanced(input, { key: def.key, range: def.defaultRange })
      if (d.kind === 'missing') out[def.key] = d.message
    }
    return out
  }, [open, tab, input])
  const list = ADVANCED_WIDGETS.filter((w) => section === 'all' || w.section === section)
  const add = (def: AdvancedWidgetDef) => {
    onPickAdvanced(def)
    setAdded((a) => ({ ...a, [def.key]: (a[def.key] ?? 0) + 1 }))
  }

  return (
    <Modal open={open} onClose={onClose} size="xl" title="Add a widget" description={tab === 'standard' ? 'Pick what to show. You choose the module, field and period next.' : 'Bento-style analytics computed from your CRM. Previews use sample data; the widget on your dashboard shows your real numbers.'}>
      <div role="tablist" aria-label="Widget category" className="mb-3 inline-flex rounded-xl border border-line bg-subtle p-0.5">
        {(['standard', 'advanced'] as const).map((t) => (
          <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => setTab(t)} className={cn('h-8 rounded-[10px] px-3 text-[13px] font-medium transition', tab === t ? 'bg-surface text-fg shadow-sm' : 'text-muted hover:text-fg')}>
            {t === 'standard' ? 'Standard' : 'Advanced Analytics'}
          </button>
        ))}
      </div>

      {tab === 'standard' ? (
        <div role="tabpanel" className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {STANDARD_WIDGET_KINDS.map((k) => (
            <button key={k} type="button" onClick={() => onPickStandard(k)} className="rounded-xl border border-line p-3 text-left transition hover:border-primary hover:bg-subtle">
              <Icon name={WIDGET_LABELS[k].icon} size={18} className="text-link" />
              <div className="mt-1.5 text-[13px] font-semibold">{WIDGET_LABELS[k].label}</div>
              <div className="text-[11px] text-muted">{WIDGET_LABELS[k].hint}</div>
            </button>
          ))}
        </div>
      ) : (
        <div role="tabpanel">
          <div className="mb-3 flex flex-wrap gap-1.5" role="group" aria-label="Section">
            {(['all', ...ADV_SECTIONS] as const).map((s) => (
              <button key={s} type="button" aria-pressed={section === s} onClick={() => setSection(s)} className={cn('h-7 rounded-full border px-3 text-[12px] font-medium transition', section === s ? 'border-primary bg-primary text-white' : 'border-line text-muted hover:border-line-strong hover:text-fg')}>
                {s === 'all' ? 'All' : s}
              </button>
            ))}
          </div>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {list.map((def) => (
              <div key={def.key} className="flex flex-col rounded-[20px] border border-line bg-surface p-1.5">
                <PreviewCard def={def} />
                <div className="flex flex-1 flex-col px-1.5 pb-1 pt-2">
                  <div className="flex items-center gap-2">
                    <span className="text-[11px] font-medium text-muted">{def.section}</span>
                    <span className="text-[11px] text-muted-2">· {def.size.w}×{def.size.h}</span>
                  </div>
                  <p className="mt-0.5 text-[12.5px] text-fg">{def.description}</p>
                  <details className="mt-1 text-[11.5px] text-muted">
                    <summary className="cursor-pointer select-none text-link">How it’s calculated</summary>
                    <p className="mt-1">{def.definition}</p>
                  </details>
                  {missing[def.key] && <p className="mt-1.5 flex items-start gap-1.5 text-[11.5px] text-warning"><Database size={12} className="mt-0.5 shrink-0" aria-hidden="true" />{missing[def.key]} Until then it shows an empty state.</p>}
                  <div className="mt-auto flex items-center justify-end gap-2 pt-2">
                    {added[def.key] ? <span className="inline-flex items-center gap-1 text-[12px] text-success"><Check size={13} aria-hidden="true" />Added{added[def.key] > 1 ? ` ×${added[def.key]}` : ''}</span> : null}
                    <button type="button" onClick={() => add(def)} className={buttonClass('primary')} aria-label={`Add ${def.title}`}>
                      <Plus size={14} aria-hidden="true" />Add
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </Modal>
  )
}
