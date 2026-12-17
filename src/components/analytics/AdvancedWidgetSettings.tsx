import { useMemo, useState } from 'react'
import { ADVANCED_RANGES, type AdvancedWidgetConfig, type DashboardWidgetShape } from '#/engine/schema'
import { validateWidget } from '#/engine/dashboardService'
import { advancedWidget, computeAdvanced } from '#/analytics/registry'
import { RANGE_LABEL } from '#/analytics/metrics'
import { cn } from '#/utils/id'
import { Button } from '#/components/ui/Button'
import { Modal } from '#/components/ui/Modal'
import { Checkbox, Field as FormField, Input, NumberInput, Select } from '#/components/ui/controls'
import { AdvancedBody } from './AdvancedCharts'
import { BentoBackdrop } from './bento'
import { useAnalyticsInput } from './AdvancedWidgetView'

const CHART_LABEL = { bar: 'Bars', line: 'Line', donut: 'Donut' } as const
const NUMERIC = ['number', 'currency', 'percentage', 'rating', 'decimal']

/**
 * Settings of one Advanced Analytics widget: title, period, team or personal scope, goals, and for custom reports the module,
 * field, grouping and chart. The live preview on the right is computed from the workspace's real data with the edited settings.
 */
export function AdvancedWidgetSettings({ ws, widget, onSave, onClose }: { ws: string; widget: DashboardWidgetShape; onSave: (w: DashboardWidgetShape) => void; onClose: () => void }) {
  const def = advancedWidget(widget.advanced?.key)
  const input = useAnalyticsInput()
  const [title, setTitle] = useState(widget.title)
  const [cfg, setCfg] = useState<AdvancedWidgetConfig>(widget.advanced ?? { key: '' })
  const set = (patch: Partial<AdvancedWidgetConfig>) => setCfg((c) => ({ ...c, ...patch }))
  const opts = def?.options ?? {}
  const mods = input.modules.filter((m) => !m.system)
  const one = mods.find((m) => m.id === cfg.modules?.[0])
  const final = useMemo<DashboardWidgetShape>(() => ({ ...widget, title: title.trim(), advanced: cfg }), [widget, title, cfg])
  const errors = useMemo(() => (final.title ? validateWidget(ws, final) : [{ path: 'title', message: 'Give the widget a title' }]), [ws, final])
  const preview = useMemo(() => computeAdvanced(input, cfg), [input, cfg])

  return (
    <Modal open onClose={onClose} size="xl" title={`Edit widget: ${widget.title}`} description={def ? def.description : 'This analytics widget is no longer available.'}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" disabled={errors.length > 0} onClick={() => onSave(final)}>Save widget</Button></>}>
      <div className="grid gap-5 md:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
        <div className="space-y-3.5">
          <FormField label="Title" required error={!title.trim() ? 'Give the widget a title' : undefined}><Input aria-label="Title" value={title} onChange={(e) => setTitle(e.target.value)} /></FormField>
          {opts.range && (
            <FormField label="Period">
              <Select aria-label="Period" value={cfg.range ?? def?.defaultRange ?? '12m'} onChange={(e) => set({ range: e.target.value as AdvancedWidgetConfig['range'] })}>
                {ADVANCED_RANGES.map((r) => <option key={r} value={r}>{RANGE_LABEL[r]}</option>)}
              </Select>
            </FormField>
          )}
          {opts.scope && (
            <FormField label="Whose records" hint="Mine = records you own, are assigned to, or created.">
              <Select aria-label="Whose records" value={cfg.scope ?? 'team'} onChange={(e) => set({ scope: e.target.value === 'mine' ? 'mine' : undefined })}>
                <option value="team">Whole team</option>
                <option value="mine">Only mine</option>
              </Select>
            </FormField>
          )}
          {opts.goals && (
            <div className="grid gap-3 sm:grid-cols-2">
              <FormField label="Revenue goal"><NumberInput aria-label="Revenue goal" min={0} step={1000} value={cfg.goalRevenue ?? ''} onChange={(v) => set({ goalRevenue: v === '' || v <= 0 ? undefined : v })} /></FormField>
              <FormField label="Deals won goal"><NumberInput aria-label="Deals won goal" min={0} value={cfg.goalDeals ?? ''} onChange={(v) => set({ goalDeals: v === '' || v <= 0 ? undefined : Math.round(v) })} /></FormField>
            </div>
          )}
          {opts.modules === 'one' && (
            <FormField label="Module">
              <Select aria-label="Module" value={cfg.modules?.[0] ?? ''} onChange={(e) => set({ modules: e.target.value ? [e.target.value] : undefined, field: undefined, groupBy: undefined })}>
                <option value="">Choose a module…</option>
                {mods.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
              </Select>
            </FormField>
          )}
          {opts.modules === 'many' && (
            <FormField label="Modules to compare" hint="Up to four. None chosen = your three largest modules.">
              <div className="scroll-thin max-h-40 space-y-1 overflow-y-auto rounded-lg border border-line p-2">
                {mods.map((m) => {
                  const on = cfg.modules?.includes(m.id) ?? false
                  const full = (cfg.modules?.length ?? 0) >= 4
                  return <Checkbox key={m.id} label={m.name} checked={on} disabled={!on && full} onChange={(v) => set({ modules: (v ? [...(cfg.modules ?? []), m.id] : (cfg.modules ?? []).filter((x) => x !== m.id)).slice(0, 4) })} />
                })}
              </div>
            </FormField>
          )}
          {opts.field && (
            <FormField label="Measure">
              <Select aria-label="Measure" disabled={!one} value={cfg.field ?? ''} onChange={(e) => set({ field: e.target.value || undefined })}>
                <option value="">Count of records</option>
                {one?.fields.filter((f) => NUMERIC.includes(f.type)).map((f) => <option key={f.id} value={f.id}>Sum of {f.label}</option>)}
              </Select>
            </FormField>
          )}
          {opts.groupBy && (
            <FormField label="Group by">
              <Select aria-label="Group by" disabled={!one} value={cfg.groupBy ?? ''} onChange={(e) => set({ groupBy: e.target.value || undefined })}>
                <option value="">Created date (over time)</option>
                {one?.fields.filter((f) => f.type === 'date' || f.type === 'datetime').map((f) => <option key={f.id} value={f.id}>{f.label} (over time)</option>)}
                {one?.fields.filter((f) => (f.options?.length ?? 0) > 0).map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
              </Select>
            </FormField>
          )}
          {opts.chart && (
            <FormField label="Chart">
              <div className="flex gap-1.5" role="group" aria-label="Chart">
                {opts.chart.map((c) => (
                  <button key={c} type="button" aria-pressed={(cfg.chart ?? opts.chart?.[0]) === c} onClick={() => set({ chart: c })} className={cn('h-8 rounded-lg border px-3 text-[13px] font-medium', (cfg.chart ?? opts.chart?.[0]) === c ? 'border-primary bg-primary text-white' : 'border-line text-muted hover:text-fg')}>{CHART_LABEL[c]}</button>
                ))}
              </div>
            </FormField>
          )}
          {def && (
            <div className="rounded-lg bg-subtle p-2.5 text-[12px] text-muted">
              <div className="mb-0.5 font-semibold text-fg">How it’s calculated</div>
              {def.definition}
            </div>
          )}
          {errors.length > 0 && title.trim() && <p role="alert" className="text-[12px] text-danger">{errors[0].message}</p>}
        </div>
        <div>
          <div className="mb-1.5 text-[12px] font-medium text-muted">Live preview · your data</div>
          <div className="relative overflow-hidden rounded-[20px] p-3 text-white" style={{ height: 300 }}>
            <BentoBackdrop tone={def?.tone ?? 'graph'} />
            <div className="relative z-[2] flex h-full flex-col">
              <div className="mb-2 truncate text-[13px] font-semibold">{title || 'Untitled'}</div>
              <div className="min-h-0 flex-1"><AdvancedBody data={preview} /></div>
            </div>
          </div>
        </div>
      </div>
    </Modal>
  )
}
