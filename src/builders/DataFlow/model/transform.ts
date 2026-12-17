import type { CrmRecord, Field, Module } from '#/types'
import type { FieldMapping, MappingCondition, MappingConfig } from './types'

export const isBlank = (v: unknown) => v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0)

/** A value as a person reads it: choice ids become labels, arrays are joined. */
export function display(f: Field | undefined, v: unknown): string {
  if (isBlank(v)) return ''
  if (Array.isArray(v)) return v.map((x) => display(f, x)).join(', ')
  if (f?.options?.length && typeof v === 'string') return f.options.find((o) => o.id === v)?.label ?? v
  if (typeof v === 'object') return JSON.stringify(v)
  return String(v)
}

function conditionHolds(c: MappingCondition, data: Record<string, unknown>, fields: Field[]): boolean {
  const f = fields.find((x) => x.id === c.fieldId)
  const raw = data[c.fieldId]
  const text = display(f, raw).toLowerCase()
  const want = (c.value ?? '').toLowerCase()
  const num = Number(raw)
  switch (c.op) {
    case 'empty': return isBlank(raw)
    case 'not_empty': return !isBlank(raw)
    case 'equals': return text === want || String(raw ?? '').toLowerCase() === want
    case 'not_equals': return text !== want && String(raw ?? '').toLowerCase() !== want
    case 'contains': return text.includes(want)
    case 'not_contains': return !text.includes(want)
    case 'greater': return Number.isFinite(num) && num > Number(c.value)
    case 'less': return Number.isFinite(num) && num < Number(c.value)
    default: return true
  }
}

export function conditionsPass(cfg: Pick<MappingConfig, 'conditions' | 'conditionMode'>, data: Record<string, unknown>, fields: Field[]): boolean {
  if (!cfg.conditions.length) return true
  const res = cfg.conditions.map((c) => conditionHolds(c, data, fields))
  return cfg.conditionMode === 'any' ? res.some(Boolean) : res.every(Boolean)
}

export type Outcome =
  | { action: 'write'; value: unknown; text: string }
  | { action: 'clear'; text: string }
  | { action: 'skip'; reason: string }

/**
 * What one mapping does to one value: value map, then transformation, then null handling, then the conflict policy against
 * the value already in the target. Pure, so the inspector preview and an engine can share it.
 */
export function applyMapping(cfg: MappingConfig, sourceField: Field | undefined, raw: unknown, existing?: unknown): Outcome {
  let v: unknown = raw
  const asText = display(sourceField, raw)
  const hit = cfg.valueMap.find((e) => e.from.trim() !== '' && (e.from === asText || e.from === String(raw ?? '')))
  if (hit) v = hit.to

  if (!isBlank(v)) {
    switch (cfg.transform) {
      case 'trim': v = String(v).trim(); break
      case 'uppercase': v = String(display(sourceField, v)).toUpperCase(); break
      case 'lowercase': v = String(display(sourceField, v)).toLowerCase(); break
      case 'to_text': v = display(sourceField, v); break
      case 'to_number': {
        const digits = String(v).replace(/[^0-9.+-]/g, '')
        const n = Number(digits)
        if (!/[0-9]/.test(digits) || !Number.isFinite(n)) return { action: 'skip', reason: `“${display(sourceField, v)}” is not a number` }
        v = n
        break
      }
      case 'round': {
        const n = Number(v)
        if (!Number.isFinite(n)) return { action: 'skip', reason: `“${display(sourceField, v)}” is not a number` }
        v = Math.round(n)
        break
      }
      case 'date_only': {
        const d = new Date(String(v))
        if (Number.isNaN(d.getTime())) return { action: 'skip', reason: `“${display(sourceField, v)}” is not a date` }
        v = d.toISOString().slice(0, 10)
        break
      }
      case 'template': v = (cfg.template ?? '{{value}}').split('{{value}}').join(display(sourceField, v)); break
      default: break
    }
  }

  if (isBlank(v)) {
    if (cfg.nullHandling === 'skip') return { action: 'skip', reason: 'source is empty' }
    if (cfg.nullHandling === 'clear') {
      if (cfg.conflictPolicy === 'keep_existing' && !isBlank(existing)) return { action: 'skip', reason: 'target already has a value' }
      return { action: 'clear', text: '(cleared)' }
    }
    v = cfg.defaultValue ?? ''
  }

  if (cfg.conflictPolicy === 'keep_existing' || cfg.conflictPolicy === 'only_if_empty') {
    if (!isBlank(existing)) return { action: 'skip', reason: 'target already has a value' }
  }
  return { action: 'write', value: v, text: display(hit ? undefined : sourceField, v) }
}

export interface PreviewRow {
  recordId: string
  title: string
  before: string
  outcome: Outcome
}

export interface Preview {
  rows: PreviewRow[]
  total: number
  writes: number
  skipped: number
  /** target records that already hold a value in the target field */
  targetFilled: number
}

/** Runs a mapping against the first few source records (nothing is written). */
export function previewMapping(m: FieldMapping, modules: Module[], records: CrmRecord[], limit = 6): Preview {
  const src = modules.find((x) => x.id === m.source.moduleId)
  const tgt = modules.find((x) => x.id === m.target.moduleId)
  const sf = src?.fields.find((f) => f.id === m.source.fieldId)
  const titleId = src?.titleFieldId ?? src?.fields[0]?.id
  const sourceRecs = records.filter((r) => r.moduleId === m.source.moduleId && !r.deletedAt && !r.archived)
  const targetFilled = tgt ? records.filter((r) => r.moduleId === tgt.id && !r.deletedAt && !isBlank(r.data[m.target.fieldId])).length : 0
  let writes = 0
  let skipped = 0
  const rows: PreviewRow[] = []
  for (const r of sourceRecs) {
    const outcome: Outcome = conditionsPass(m, r.data, src?.fields ?? []) ? applyMapping(m, sf, r.data[m.source.fieldId]) : { action: 'skip', reason: 'conditions not met' }
    if (outcome.action === 'skip') skipped++
    else writes++
    if (rows.length < limit) rows.push({ recordId: r.id, title: display(src?.fields.find((f) => f.id === titleId), titleId ? r.data[titleId] : '') || r.id, before: display(sf, r.data[m.source.fieldId]), outcome })
  }
  return { rows, total: sourceRecs.length, writes, skipped, targetFilled }
}
