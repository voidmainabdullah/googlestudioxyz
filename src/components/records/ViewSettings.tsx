import type { Module, ViewConfig, ViewType } from '#/types'
import { assigneeField, dateFieldsOf, estimateField } from '#/services/viewData'
import { guessLngField, locationFields, pickGeoField } from '#/services/geo'
import { Field as FormField, Select } from '#/components/ui/controls'

/** the view types that have their own settings (the Customize → View settings popover) */
export const HAS_SETTINGS: ViewType[] = ['calendar', 'timeline', 'gallery', 'lanes', 'workload', 'map', 'team']

/** toolbar chips that do nothing for a view are hidden for it */
export const HIDE_GROUP: ViewType[] = ['dashboard', 'activity', 'team', 'workload', 'map', 'calendar', 'timeline']
export const HIDE_SORT: ViewType[] = ['dashboard', 'activity', 'team', 'workload']
export const HIDE_FIELDS: ViewType[] = ['dashboard', 'activity', 'team', 'workload', 'map', 'mindmap']

export function ViewSettings({ module, type, config, onChange }: { module: Module; type: ViewType; config: ViewConfig; onChange: (p: Partial<ViewConfig>) => void }) {
  const dates = dateFieldsOf(module)
  const people = module.fields.filter((f) => f.type === 'user' || ((f.type === 'dropdown' || f.type === 'radio') && /assign|owner|rep\b|agent/i.test(`${f.name} ${f.label}`)))
  const numbers = module.fields.filter((f) => f.type === 'number' || f.type === 'currency' || f.type === 'percentage')
  const pick = (value: string | undefined, key: keyof ViewConfig) => onChange({ [key]: value || undefined } as Partial<ViewConfig>)
  const dateSelect = (label: string, key: 'dateFieldId' | 'endDateFieldId', empty: string, fallback?: string) => (
    <FormField label={label}>
      <Select value={config[key] ?? fallback ?? ''} onChange={(e) => pick(e.target.value, key)}>
        <option value="">{empty}</option>
        {dates.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
      </Select>
    </FormField>
  )
  const personSelect = (
    <FormField label="Person field">
      <Select value={config.assigneeFieldId ?? assigneeField(module)?.id ?? ''} onChange={(e) => pick(e.target.value, 'assigneeFieldId')}>
        <option value="">Choose…</option>
        {people.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
      </Select>
    </FormField>
  )
  return (
    <div className="space-y-3 p-2">
      {(type === 'calendar') && dateSelect('Date field', 'dateFieldId', 'Choose…')}
      {(type === 'timeline' || type === 'lanes') && (
        <>
          {dateSelect('Start date field', 'dateFieldId', 'Choose…')}
          {dateSelect('End date field', 'endDateFieldId', 'Same as start')}
        </>
      )}
      {type === 'workload' && (
        <>
          {personSelect}
          {dateSelect('Start / due date field', 'dateFieldId', 'Choose…')}
          {dateSelect('End date field', 'endDateFieldId', 'Same as start')}
          <FormField label="Estimate field" hint="Hours per record. Without one, each record counts as 1.">
            <Select value={config.estimateFieldId ?? estimateField(module)?.id ?? ''} onChange={(e) => pick(e.target.value, 'estimateFieldId')}>
              <option value="">Count records</option>
              {numbers.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
            </Select>
          </FormField>
          <FormField label="Capacity per person per day" hint={estimateField(module, config.estimateFieldId) ? 'Hours. A week is 5 working days.' : 'Records. A week is 5 working days.'}>
            <input
              type="number"
              min={1}
              max={999}
              step={1}
              value={config.capacity ?? ''}
              placeholder={estimateField(module, config.estimateFieldId) ? '8' : '3'}
              onChange={(e) => { const n = Number(e.target.value); onChange({ capacity: e.target.value && Number.isFinite(n) && n > 0 ? n : undefined }) }}
              className="h-9 w-full rounded-lg border border-line-strong bg-surface px-3 text-[13px] focus-visible:outline-2 focus-visible:outline-primary"
            />
          </FormField>
        </>
      )}
      {type === 'team' && (
        <>
          {personSelect}
          {dateSelect('Due date field', 'dateFieldId', 'First date field')}
        </>
      )}
      {type === 'map' && (
        <>
          <FormField label="Location field" hint="An address (city is enough), a “lat, lng” text field, or a latitude number field.">
            <Select value={config.geoFieldId ?? pickGeoField(module)?.id ?? ''} onChange={(e) => pick(e.target.value, 'geoFieldId')}>
              <option value="">Choose…</option>
              {locationFields(module).map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
            </Select>
          </FormField>
          {pickGeoField(module, config.geoFieldId)?.type === 'number' && (
            <FormField label="Longitude field">
              <Select value={config.lngFieldId ?? guessLngField(module, pickGeoField(module, config.geoFieldId))?.id ?? ''} onChange={(e) => pick(e.target.value, 'lngFieldId')}>
                <option value="">Choose…</option>
                {numbers.filter((f) => f.id !== (config.geoFieldId ?? pickGeoField(module)?.id)).map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
              </Select>
            </FormField>
          )}
        </>
      )}
      {type === 'gallery' && (
        <FormField label="Cover image field">
          <Select value={config.imageFieldId ?? ''} onChange={(e) => pick(e.target.value, 'imageFieldId')}>
            <option value="">Choose…</option>
            {module.fields.filter((f) => f.type === 'image' || f.type === 'file' || f.type === 'document').map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
          </Select>
        </FormField>
      )}
    </div>
  )
}
