import type { CatalogField } from './types'
import { MULTI_OPTION_TYPES, OPTION_TYPES, UNWRITABLE_TYPES, valueTypeOf } from './catalog'
import type { ExprType } from './expr'

export class CoerceError extends Error {
  constructor(public code: 'type_incompatible' | 'no_matching_option' | 'unwritable', message: string) {
    super(message)
  }
}

export const isBlank = (v: unknown) => v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0)

const isPlain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
/** jsonb-style equality, with blank values (null, '', []) equal to each other */
export function sameValue(a: unknown, b: unknown): boolean {
  if (isBlank(a) && isBlank(b)) return true
  if (a === b) return true
  if (typeof a === 'number' && typeof b === 'number') return a === b
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => sameValue(x, b[i]))
  if (isPlain(a) && isPlain(b)) return Object.keys(a).length === Object.keys(b).length && Object.keys(a).every((k) => sameValue(a[k], b[k]))
  return false
}

const norm = (s: string) => s.trim().toLowerCase()
function optionId(target: CatalogField, v: unknown, sourceField?: CatalogField): string {
  const opts = target.options ?? []
  const s = String(v)
  const byId = opts.find((o) => o.id === s)
  if (byId) return byId.id
  const label = sourceField?.options?.find((o) => o.id === s)?.label ?? s
  const byLabel = opts.find((o) => norm(o.label) === norm(label))
  if (byLabel) return byLabel.id
  throw new CoerceError('no_matching_option', `"${label}" is not an option of ${target.label} (options: ${opts.map((o) => o.label).join(', ') || 'none'})`)
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/

/**
 * Converts a computed value so it fits the target field, or throws CoerceError. Never guesses: text that is not a number is not
 * written into a number field, and a label that matches no option is not written into a dropdown.
 */
export function coerceToField(value: unknown, target: CatalogField, sourceField?: CatalogField): unknown {
  if (UNWRITABLE_TYPES.has(target.type)) throw new CoerceError('unwritable', `${target.label} is computed (${target.type}) and cannot be written by a flow`)
  if (isBlank(value)) return null
  const t = target.type
  if (OPTION_TYPES.has(t)) {
    if (Array.isArray(value)) {
      if (value.length !== 1) throw new CoerceError('type_incompatible', `${target.label} holds one choice, got ${value.length}`)
      return optionId(target, value[0], sourceField)
    }
    if (typeof value === 'object') throw new CoerceError('type_incompatible', `${target.label} needs one choice`)
    return optionId(target, value, sourceField)
  }
  if (MULTI_OPTION_TYPES.has(t)) {
    const list = Array.isArray(value) ? value : [value]
    if (t === 'tags' && !target.options?.length) return list.map((x) => String(x))
    return [...new Set(list.map((x) => optionId(target, x, sourceField)))]
  }
  if (Array.isArray(value) && t !== 'relationship') {
    if (value.length === 1) return coerceToField(value[0], target, sourceField)
    throw new CoerceError('type_incompatible', `${target.label} holds one value, got a list of ${value.length}`)
  }
  const vt = valueTypeOf(target)
  if (vt === 'number') {
    if (typeof value === 'number' && Number.isFinite(value)) return value
    if (typeof value === 'string' && /^-?\d+(\.\d+)?$/.test(value.trim())) return Number(value.trim())
    throw new CoerceError('type_incompatible', `${target.label} is a number field; "${String(value)}" is not a number`)
  }
  if (vt === 'boolean') {
    if (typeof value === 'boolean') return value
    if (typeof value === 'string' && /^(true|false|yes|no)$/i.test(value.trim())) return /^(true|yes)$/i.test(value.trim())
    if (value === 0 || value === 1) return value === 1
    throw new CoerceError('type_incompatible', `${target.label} is yes/no; "${String(value)}" is not`)
  }
  if (vt === 'date') {
    if (typeof value === 'string' && (ISO_DAY.test(value) || ISO_TIME.test(value)) && !Number.isNaN(new Date(value).getTime())) return t === 'date' ? value.slice(0, 10) : value
    throw new CoerceError('type_incompatible', `${target.label} is a date field; "${String(value)}" is not a date (YYYY-MM-DD)`)
  }
  if (t === 'relationship') {
    const ids = (Array.isArray(value) ? value : [value]).map(String)
    const many = target.relation?.cardinality === 'one-to-many' || target.relation?.cardinality === 'many-to-many'
    if (!many && ids.length > 1) throw new CoerceError('type_incompatible', `${target.label} links to one record, got ${ids.length}`)
    return many ? ids : ids[0]
  }
  if (typeof value === 'object') throw new CoerceError('type_incompatible', `${target.label} is a text field; cannot store an object`)
  // text: a choice from the source is written as its label, not its internal id
  if (sourceField?.options?.length && typeof value === 'string') return sourceField.options.find((o) => o.id === value)?.label ?? value
  return typeof value === 'boolean' ? (value ? 'Yes' : 'No') : String(value)
}

/**
 * Static compatibility of a direct copy (no expression): null = compatible, otherwise why not. Used by the validator so a flow
 * that can never succeed is rejected before it is saved, not discovered on the first run.
 */
export function copyIncompatibility(source: CatalogField, target: CatalogField): string | null {
  if (UNWRITABLE_TYPES.has(target.type)) return `${target.label} is computed (${target.type}) and cannot be written`
  if (OPTION_TYPES.has(target.type) || MULTI_OPTION_TYPES.has(target.type)) {
    if (target.type === 'tags' && !target.options?.length) return null
    if (OPTION_TYPES.has(source.type) || MULTI_OPTION_TYPES.has(source.type)) {
      if (OPTION_TYPES.has(target.type) && MULTI_OPTION_TYPES.has(source.type)) return `${source.label} holds several choices; ${target.label} holds one`
      const unmapped = (source.options ?? []).filter((o) => { try { optionId(target, o.id, source); return false } catch { return true } })
      return unmapped.length ? `options of ${source.label} with no match in ${target.label}: ${unmapped.map((o) => o.label).join(', ')} (use a value mapping)` : null
    }
    return `${source.label} (${source.type}) cannot be copied into the choice field ${target.label}; use a value mapping`
  }
  return typeIncompatibility(valueTypeOf(source), target, source.relation?.objectId)
}

/** an expression/constant of static type `t` written into `target`: null = compatible */
export function typeIncompatibility(t: ExprType, target: CatalogField, linkedObject?: string): string | null {
  if (UNWRITABLE_TYPES.has(target.type)) return `${target.label} is computed (${target.type}) and cannot be written`
  if (t === 'any' || t === 'null') return null
  if (target.type === 'relationship') return t === 'text' || t === 'text[]' ? (linkedObject && target.relation && linkedObject !== target.relation.objectId ? `${target.label} links to ${target.relation.objectId}, not ${linkedObject}` : null) : `${target.label} is a link; got ${t}`
  const want = valueTypeOf(target)
  if (OPTION_TYPES.has(target.type) || MULTI_OPTION_TYPES.has(target.type)) return t === 'text' || t === 'text[]' ? null : `${target.label} is a choice field; got ${t}`
  if (want === 'text') return t.endsWith('[]') ? `${target.label} holds one value; got a list` : null
  if (want === t) return null
  if (want === 'date' && t === 'text') return null // ISO text is checked at run time
  return `${target.label} is ${want}; the value is ${t}`
}
