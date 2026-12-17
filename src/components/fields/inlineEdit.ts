import type { CrmRecord, Field, FieldAccess, Module } from '#/types'
import { sameValue } from '#/engine/calc'
import { coerceInput } from '#/utils/fieldTypes'

/**
 * The rules behind inline field controls, kept free of React so they are unit-tested.
 *
 *  - which control a field gets (`controlFor`): never a toggle for more than two states;
 *  - whether the person may change it at all (`editableState`);
 *  - what needs a confirmation (`confirmMessage`);
 *  - how a typed value is read (`parseInlineValue`);
 *  - the save itself, optimistic with a rollback and an error message (`commitInline`).
 */

export type Control = 'toggle' | 'select' | 'segmented' | 'date' | 'number' | 'text' | 'readonly'
export type Surface = 'table' | 'card' | 'drawer'

/** values the engine, a formula or the system owns: nobody types into them */
export const isLockedField = (f: Field): boolean => !!f.calculated || !!f.readOnly || f.type === 'formula' || f.type === 'autoId'

const CHOICE = new Set<Field['type']>(['dropdown', 'radio'])
const NUMBERS = new Set<Field['type']>(['number', 'currency', 'percentage'])

/**
 * Which control a field gets.
 *  - yes/no -> toggle
 *  - a choice with exactly 2 options -> toggle (first = off, second = on)
 *  - a choice with 3 or more options -> dropdown, or a segmented control in the drawer when there are 4 or fewer
 *  - date / date-time -> date picker; number / currency / percentage -> number input
 *  - calculated, formula, auto id, read-only -> 'readonly'
 *  - anything else -> 'text': shown as plain value, edited through the full form
 */
export function controlFor(field: Field, surface: Surface = 'table'): Control {
  if (isLockedField(field)) return 'readonly'
  if (field.type === 'yesNo') return 'toggle'
  if (CHOICE.has(field.type)) {
    const n = field.options?.length ?? 0
    if (n === 2) return 'toggle'
    if (n >= 3 && n <= 4 && surface === 'drawer') return 'segmented'
    return 'select'
  }
  if (field.type === 'date' || field.type === 'datetime') return 'date'
  if (NUMBERS.has(field.type)) return 'number'
  return 'text'
}

/** the two values a toggle switches between, and what to call them */
export function toggleValues(field: Field): { off: unknown; on: unknown; offLabel: string; onLabel: string } {
  if (field.type === 'yesNo') return { off: false, on: true, offLabel: 'No', onLabel: 'Yes' }
  const [a, b] = field.options ?? []
  return { off: a?.id ?? '', on: b?.id ?? '', offLabel: a?.label ?? '', onLabel: b?.label ?? '' }
}

export interface EditContext {
  canEditModule: boolean
  access: FieldAccess
  trashed?: boolean
  archived?: boolean
}

export type EditableState = { editable: true } | { editable: false; reason: string }

/** may this person change this field of this record inline? (the reason becomes the tooltip) */
export function editableState(field: Field, c: EditContext): EditableState {
  if (field.calculated) return { editable: false, reason: 'Calculated automatically' }
  if (field.type === 'formula') return { editable: false, reason: 'Calculated from a formula' }
  if (field.type === 'autoId') return { editable: false, reason: 'Generated automatically' }
  if (field.readOnly) return { editable: false, reason: 'This field is read-only' }
  if (c.trashed) return { editable: false, reason: 'This record is in the trash' }
  if (!c.canEditModule || c.access !== 'edit') return { editable: false, reason: 'Your role cannot edit this field' }
  return { editable: true }
}

/** the question to ask before this change is saved, or null when it needs no confirmation */
export function confirmMessage(field: Field, next: unknown): string | null {
  const optionLabel = field.options?.find((o) => o.id === next)?.label
  if (field.sensitive) return `“${field.label}” is marked as sensitive. Change it to ${optionLabel ?? (next === '' || next === null || next === undefined ? 'empty' : String(next))}?`
  if (typeof next === 'string' && field.sensitiveOptions?.includes(next)) return `Set “${field.label}” to ${optionLabel ?? next}? This is a sensitive change.`
  return null
}

export type ParsedInline = { ok: true; value: number | '' } | { ok: false; error: string }

/** read what was typed into an inline number box; blank clears the value */
export function parseInlineValue(field: Field, raw: string): ParsedInline {
  const t = raw.trim().replace(/,/g, '')
  if (t === '') return { ok: true, value: '' }
  const n = Number(t)
  if (!Number.isFinite(n)) return { ok: false, error: `“${raw}” is not a number` }
  if (field.min !== undefined && n < field.min) return { ok: false, error: `${field.label} must be at least ${field.min}` }
  if (field.max !== undefined && n > field.max) return { ok: false, error: `${field.label} must be at most ${field.max}` }
  return { ok: true, value: n }
}

/** a typed value read loosely: `value` is what gets saved, `hint` a soft note shown beside it; `ok: false` means nothing usable */
export type LooseValue = { ok: true; value: unknown; hint?: string } | { ok: false; hint: string }

const NUMERIC = new Set<Field['type']>(['number', 'currency', 'percentage', 'rating'])
const MULTI = new Set<Field['type']>(['multiSelect', 'checkboxes'])
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ')

/** "$1,200", "12 %", "1.5k", "(40)" -> a number; NaN when there is no number in it */
export function looseNumber(raw: string): number {
  let t = raw.trim().replace(/[\s,_]/g, '').replace(/^[^\d.+\-(]+|[^\d.kmb)%]+$/gi, '')
  const neg = /^\(.*\)$/.test(t)
  t = t.replace(/[()%]/g, '')
  const m = /^([+-]?\d*\.?\d+)([kmb])?$/i.exec(t)
  if (!m) return NaN
  const n = Number(m[1]) * ({ k: 1e3, m: 1e6, b: 1e9 }[(m[2] ?? '').toLowerCase() as 'k'] ?? 1)
  return neg ? -n : n
}

const pad = (n: number) => String(n).padStart(2, '0')
function looseDate(raw: string, withTime: boolean): string | null {
  const t = raw.trim()
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(t)
  const dmy = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(t)
  const parts = iso ? [iso[1], iso[2], iso[3]] : dmy ? [dmy[3], dmy[2], dmy[1]] : null
  if (parts && !withTime) return `${parts[0]}-${pad(Number(parts[1]))}-${pad(Number(parts[2]))}`
  const d = parts ? new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2])) : /^(today|now)$/i.test(t) ? new Date() : /^tomorrow$/i.test(t) ? new Date(Date.now() + 864e5) : new Date(t)
  if (Number.isNaN(d.getTime())) return null
  return withTime ? d.toISOString() : `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/**
 * Read what was typed into an inline editor for ANY field type, without ever refusing loose input: what can be coerced is
 * (numbers with symbols, dates in several forms, yes/no words, option labels), what looks off but can still be stored is kept
 * with a soft hint (an odd email, a number outside the usual range), and only text that cannot become a value of the type at
 * all (letters in a number) comes back `ok: false`, with the hint saying so.
 */
export function looseInlineValue(field: Field, raw: string): LooseValue {
  const t = raw.trim()
  if (t === '') return { ok: true, value: field.type === 'yesNo' ? false : MULTI.has(field.type) || field.type === 'tags' ? [] : '' }
  if (NUMERIC.has(field.type)) {
    const n = looseNumber(t)
    if (!Number.isFinite(n)) return { ok: false, hint: `“${raw}” is not a number, so it was not saved` }
    const value = coerceInput(field, n)
    if (field.min !== undefined && n < field.min) return { ok: true, value, hint: `Below the usual minimum of ${field.min}` }
    if (field.max !== undefined && n > field.max) return { ok: true, value, hint: `Above the usual maximum of ${field.max}` }
    return { ok: true, value }
  }
  switch (field.type) {
    case 'date':
    case 'datetime': {
      const d = looseDate(t, field.type === 'datetime')
      return d ? { ok: true, value: d } : { ok: false, hint: `“${raw}” is not a date, so it was not saved` }
    }
    case 'yesNo':
      if (/^(yes|y|true|1|on|haan|han|ji|✓)$/i.test(t)) return { ok: true, value: true }
      if (/^(no|n|false|0|off|nahi|nahin)$/i.test(t)) return { ok: true, value: false }
      return { ok: false, hint: 'Type yes or no' }
    case 'dropdown':
    case 'radio': {
      const opts = field.options ?? []
      const o = opts.find((x) => norm(x.label) === norm(t) || x.id === t) ?? opts.find((x) => norm(x.label).startsWith(norm(t)))
      return o ? { ok: true, value: o.id } : { ok: false, hint: `No option called “${t}”` }
    }
    case 'multiSelect':
    case 'checkboxes': {
      const parts = t.split(/[,;]+/).map((s) => s.trim()).filter(Boolean)
      const ids = parts.map((p) => (field.options ?? []).find((x) => norm(x.label) === norm(p) || x.id === p)?.id)
      const unknown = parts.filter((_, i) => !ids[i])
      return { ok: true, value: [...new Set(ids.filter((x): x is string => !!x))], ...(unknown.length ? { hint: `Skipped ${unknown.map((u) => `“${u}”`).join(', ')}: not an option` } : {}) }
    }
    case 'tags':
      return { ok: true, value: [...new Set(t.split(/[,;]+/).map((s) => s.trim()).filter(Boolean))] }
    case 'email': {
      const v = t.toLowerCase()
      return EMAIL_RE.test(v) ? { ok: true, value: v } : { ok: true, value: t, hint: 'This does not look like an email address' }
    }
    case 'phone':
      return (t.match(/\d/g) ?? []).length >= 6 ? { ok: true, value: t } : { ok: true, value: t, hint: 'This looks short for a phone number' }
    case 'website': {
      const v = !/^[a-z][a-z0-9+.-]*:/i.test(t) && /^[^\s]+\.[^\s]{2,}$/.test(t) ? `https://${t}` : t
      return /^https?:\/\/[^\s]+\.[^\s]+$/i.test(v) ? { ok: true, value: v } : { ok: true, value: t, hint: 'This does not look like a web address' }
    }
    default: {
      const value = field.type === 'longText' ? raw.replace(/\s+$/, '') : t
      const hint = field.maxLength && value.length > field.maxLength ? `Longer than the usual ${field.maxLength} characters` : undefined
      return { ok: true, value, ...(hint ? { hint } : {}) }
    }
  }
}

/** Another live record of the module already holding this value in a unique field: the one rule a loose save still respects. */
export function uniqueConflict(module: Module, recordId: string, patch: Record<string, unknown>, records: CrmRecord[]): Record<string, string> | null {
  for (const [fid, v] of Object.entries(patch)) {
    const f = module.fields.find((x) => x.id === fid)
    if (!f?.unique || v === '' || v === null || v === undefined) continue
    const key = String(v).toLowerCase()
    if (records.some((r) => r.moduleId === module.id && r.id !== recordId && !r.deletedAt && String(r.data[fid] ?? '').toLowerCase() === key)) return { [fid]: `${f.label} must be unique — this value is already used` }
  }
  return null
}

/** a field or option name typed in place: spaces tidied, at most 120 characters; '' when nothing is left */
export const cleanLabel = (raw: string): string => raw.replace(/\s+/g, ' ').trim().slice(0, 120)

export interface CommitDeps {
  /** the record store's update (validated); returns null when the record is gone */
  write: (recordId: string, patch: Record<string, unknown>) => { record?: unknown; errors?: Record<string, string> } | null
  /**
   * optional second try when `write` refuses: saves without the format / range / required checks (stage rules and unique
   * values still apply). With it, a loose value is saved and the refusal becomes a soft hint instead of an error.
   */
  writeLoose?: (recordId: string, patch: Record<string, unknown>) => { record?: unknown; errors?: Record<string, string> } | null
  confirm: (o: { title: string; message?: string; confirmLabel?: string; danger?: boolean }) => Promise<boolean>
  onError: (title: string, message: string) => void
}

export type CommitResult = { status: 'saved'; hint?: string } | { status: 'unchanged' } | { status: 'cancelled' } | { status: 'error'; message: string }

/**
 * Save one field. The caller shows the new value straight away (optimistic) and rolls back unless this returns 'saved' or
 * 'unchanged'. A refused or failing write never leaves a half change behind: when the write throws, the previous value is
 * written back before the error is reported.
 */
export async function commitInline(args: { recordId: string; field: Field; prev: unknown; next: unknown; deps: CommitDeps }): Promise<CommitResult> {
  const { recordId, field, prev, next, deps } = args
  if (sameValue(prev, next)) return { status: 'unchanged' }
  const q = confirmMessage(field, next)
  if (q && !(await deps.confirm({ title: 'Confirm change', message: q, confirmLabel: 'Change', danger: false }))) return { status: 'cancelled' }
  const fail = (message: string): CommitResult => {
    deps.onError(`Could not save ${field.label}`, message)
    return { status: 'error', message }
  }
  let res: ReturnType<CommitDeps['write']>
  let hint: string | undefined
  try {
    res = deps.write(recordId, { [field.id]: next })
    if (res?.errors && deps.writeLoose) {
      hint = Object.values(res.errors)[0]
      res = deps.writeLoose(recordId, { [field.id]: next })
    }
  } catch (e) {
    try {
      deps.write(recordId, { [field.id]: prev })
    } catch {
      /* the original failure is what the person needs to hear about */
    }
    return fail(e instanceof Error ? e.message : 'The change could not be written')
  }
  if (!res) return fail('This record no longer exists')
  if (res.errors) return fail(Object.values(res.errors)[0] ?? 'The value is not valid')
  return hint ? { status: 'saved', hint } : { status: 'saved' }
}
