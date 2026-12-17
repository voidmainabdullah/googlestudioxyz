import { detectDateOrder, isEmail, isNumeric, isPhone, isUrl, normalizeEmail, parseLooseDate, phoneKey, type DateOrder } from '#/files/values'
import type { CrmRecord, Field, Module } from '#/types'
import { parseImportValue } from '#/utils/csv'
import { defaultValueFor, isEmpty } from '#/utils/fieldTypes'
import { recordTitle, titleField, type Ctx } from '#/utils/records'
import { validateRecordData } from '#/utils/validation'
import { importableFields, type ImportSource, type Mapping } from './mapping'

/** How a row that duplicates an existing record is handled. `skip` is the default: nothing existing is ever touched unasked. */
export type DuplicatePolicy = 'skip' | 'merge' | 'overwrite'
/** A per-row decision that beats the policy. */
export type RowAction = 'skip' | 'merge' | 'overwrite' | 'create'

export interface Issue {
  field: string | null
  level: 'error' | 'warning'
  message: string
}

export interface DuplicateMatch {
  recordId: string
  title: string
  by: 'email' | 'phone' | 'name'
  /** email / phone are strong; a name alone is only a possible duplicate */
  strength: 'strong' | 'weak'
}

export interface FieldChange {
  fieldId: string
  label: string
  from: unknown
  to: unknown
  /** fill = the record had nothing there; overwrite = replaces a different value (only when asked) */
  kind: 'fill' | 'overwrite'
}

export type RowOutcome = 'create' | 'update' | 'skip' | 'invalid'

export interface PlanRow {
  /** spreadsheet row number: the header is row 1 */
  n: number
  data: Record<string, unknown>
  issues: Issue[]
  outcome: RowOutcome
  reason?: string
  match?: DuplicateMatch
  /** an earlier row of this file that is the same person */
  sameAsRow?: number
  changes?: FieldChange[]
  /** values the existing record has that differ from the file and were left alone */
  kept?: { label: string; existing: unknown; incoming: unknown }[]
  patch?: Record<string, unknown>
}

export interface Plan {
  rows: PlanRow[]
  counts: { total: number; create: number; update: number; skip: number; invalid: number; duplicates: number; filled: number; overwritten: number }
  /** problems with the plan as a whole */
  warnings: string[]
}

export interface PlanInput {
  module: Module
  source: Pick<ImportSource, 'headers' | 'rows'>
  mapping: Mapping
  /** every record in the store: this module's, for duplicates and unique checks, and relation targets */
  existing: CrmRecord[]
  ctx: Ctx
  policy?: DuplicatePolicy
  rowActions?: Record<number, RowAction>
}

const str = (v: unknown) => (v === undefined || v === null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v))
const nameKey = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim()

/** The values a record is recognised by. */
export interface Keys {
  emails: string[]
  phones: string[]
  name: string
}

export function recordKeys(m: Module, data: Record<string, unknown>, ctx?: Ctx, rec?: CrmRecord): Keys {
  const emails: string[] = []
  const phones: string[] = []
  for (const f of m.fields) {
    const v = str(data[f.id]).trim()
    if (!v) continue
    if (f.type === 'email' && isEmail(v)) emails.push(normalizeEmail(v))
    if (f.type === 'phone' && isPhone(v)) phones.push(phoneKey(v))
  }
  const tf = titleField(m)
  let name = ''
  if (tf && ['shortText', 'longText'].includes(tf.type)) name = nameKey(str(data[tf.id]))
  else if (rec) name = nameKey(recordTitle(m, rec, ctx))
  return { emails: [...new Set(emails)], phones: [...new Set(phones.filter((p) => p.length >= 7))], name }
}

export interface Indexed {
  rec: CrmRecord
  keys: Keys
}

/** Records looked up by email, phone and name in constant time (an import can be thousands of rows). The first record added wins a key. */
export class KeyIndex {
  private email = new Map<string, Indexed>()
  private phone = new Map<string, Indexed>()
  private name = new Map<string, Indexed[]>()
  add(item: Indexed) {
    for (const e of item.keys.emails) if (!this.email.has(e)) this.email.set(e, item)
    for (const p of item.keys.phones) if (!this.phone.has(p)) this.phone.set(p, item)
    if (item.keys.name) this.name.set(item.keys.name, [...(this.name.get(item.keys.name) ?? []), item])
  }
  byEmail = (e: string) => this.email.get(e)
  byPhone = (p: string) => this.phone.get(p)
  byName = (n: string) => this.name.get(n) ?? []
}

export function indexRecords(m: Module, existing: CrmRecord[], ctx?: Ctx): KeyIndex {
  const index = new KeyIndex()
  for (const rec of existing) if (rec.moduleId === m.id && !rec.deletedAt) index.add({ rec, keys: recordKeys(m, rec.data, ctx, rec) })
  return index
}

/**
 * Is this row the same person as something already known? Email or phone equality is a strong match. A name match alone is
 * weak, and is dropped when both sides have an email (or phone) and they differ: two John Smiths are not one person.
 */
export function matchKeys(keys: Keys, pool: KeyIndex): { item: Indexed; by: DuplicateMatch['by']; strength: DuplicateMatch['strength'] } | null {
  for (const e of keys.emails) {
    const it = pool.byEmail(e)
    if (it) return { item: it, by: 'email', strength: 'strong' }
  }
  for (const p of keys.phones) {
    const it = pool.byPhone(p)
    if (it) return { item: it, by: 'phone', strength: 'strong' }
  }
  if (keys.name) {
    for (const it of pool.byName(keys.name)) {
      const conflict = (a: string[], b: string[]) => a.length > 0 && b.length > 0 && !a.some((x) => b.includes(x))
      if (conflict(keys.emails, it.keys.emails) || conflict(keys.phones, it.keys.phones)) continue
      return { item: it, by: 'name', strength: 'weak' }
    }
  }
  return null
}

const KEEP_AS_TEXT = new Set(['shortText', 'longText'])

/** Parse one cell for a field, strictly: a bad email, phone, number, date or option is an error, never silently stored. */
export function parseCell(f: Field, raw: string, ctx: Ctx, targets: CrmRecord[], dateOrder: DateOrder): { value?: unknown; issues: Issue[] } {
  const s = raw.trim()
  const issues: Issue[] = []
  const err = (message: string) => issues.push({ field: f.label, level: 'error', message })
  if (s === '') return { issues }
  switch (f.type) {
    case 'email':
      if (!isEmail(s)) err(`“${s}” is not a valid email address`)
      return { value: s, issues }
    case 'phone':
      if (!isPhone(s)) err(`“${s}” is not a valid phone number (7 to 15 digits)`)
      return { value: s, issues }
    case 'website':
      if (!isUrl(s)) err(`“${s}” is not a valid web address`)
      return { value: s, issues }
    case 'number':
    case 'currency':
    case 'percentage':
    case 'rating':
      if (!isNumeric(s)) err(`“${s}” is not a number`)
      break
    case 'date':
    case 'datetime': {
      const d = parseLooseDate(s, dateOrder)
      if (!d) {
        err(`“${s}” is not a valid date`)
        return { issues }
      }
      if (d.ambiguous) issues.push({ field: f.label, level: 'warning', message: `“${s}” could be day/month or month/day; read as month/day (${d.date})` })
      const iso = f.type === 'date' ? d.date : `${d.date}T${d.time ?? '00:00'}:00.000Z`
      return { value: iso, issues }
    }
  }
  if (issues.length) return { issues }
  const p = parseImportValue(f, s, ctx, targets)
  if (p.error) {
    err(p.error)
    return { issues }
  }
  return { value: p.value, issues }
}

const defaults = (fields: Field[]) => {
  const d: Record<string, unknown> = {}
  for (const f of fields) d[f.id] = defaultValueFor(f)
  return d
}

const same = (a: unknown, b: unknown) => {
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => str(x).toLowerCase() === str(b[i]).toLowerCase())
  return str(a).trim().toLowerCase() === str(b).trim().toLowerCase()
}

/**
 * Turn the file into a plan WITHOUT writing anything: every row is parsed, validated against the module's own rules,
 * checked for duplicates (against existing records and earlier rows of the same file) and given an outcome:
 * create, update (merge), skip or invalid. Nothing existing changes unless the policy or the row's own choice says so.
 */
export function buildPlan(input: PlanInput): Plan {
  const { module: m, source, mapping, existing, ctx } = input
  const policy = input.policy ?? 'skip'
  const fields = importableFields(m)
  const mapped = fields.filter((f) => (mapping[f.id] ?? []).length > 0)
  const warnings: string[] = []
  if (!mapped.length) warnings.push('No column is mapped to a field yet.')
  const order = new Map<string, DateOrder>()
  for (const f of mapped) if (f.type === 'date' || f.type === 'datetime') order.set(f.id, detectDateOrder(source.rows.map((r) => r[(mapping[f.id] ?? [])[0]] ?? '')))
  const targets = new Map<string, CrmRecord[]>()
  const targetsOf = (f: Field) => {
    if (!f.relation) return []
    const hit = targets.get(f.relation.moduleId)
    if (hit) return hit
    const list = existing.filter((r) => r.moduleId === f.relation!.moduleId && !r.deletedAt)
    targets.set(f.relation.moduleId, list)
    return list
  }

  const pool = indexRecords(m, existing, ctx)
  const seenInFile = new KeyIndex()
  const base = defaults(m.fields)
  const rows: PlanRow[] = []
  const uniqueSeen = new Map<string, Set<string>>()
  /** a row that would be written but has an error is invalid and writes nothing */
  const finish = (row: PlanRow) => {
    const errors = rowErrors(row)
    if ((row.outcome === 'create' || row.outcome === 'update') && errors.length) {
      row.outcome = 'invalid'
      row.reason = errors.join('; ')
    }
    rows.push(row)
  }

  source.rows.forEach((cells, i) => {
    const n = i + 2
    const data: Record<string, unknown> = {}
    const issues: Issue[] = []
    for (const f of mapped) {
      const cols = mapping[f.id]
      const raw = cols.length === 1 ? (cells[cols[0]] ?? '') : cols.map((c) => (cells[c] ?? '').trim()).filter(Boolean).join(' ')
      if (cols.length > 1 && !KEEP_AS_TEXT.has(f.type)) {
        issues.push({ field: f.label, level: 'error', message: 'Only text fields can be joined from several columns' })
        continue
      }
      const r = parseCell(f, raw, ctx, targetsOf(f), order.get(f.id) ?? 'unknown')
      issues.push(...r.issues)
      if (r.value !== undefined && !isEmpty(r.value)) data[f.id] = r.value
    }
    const row: PlanRow = { n, data, issues, outcome: 'create' }
    const keys = recordKeys(m, data, ctx)
    const blank = Object.keys(data).length === 0 && !issues.some((x) => x.level === 'error')
    if (blank) {
      Object.assign(row, { outcome: 'skip', reason: 'Row has no values in the mapped columns' })
      rows.push(row)
      return
    }
    const action = input.rowActions?.[n]

    // 1. an earlier row of this same file
    const earlier = matchKeys(keys, seenInFile)
    seenInFile.add({ rec: { id: String(n) } as CrmRecord, keys })
    // 2. an existing record
    const hit = matchKeys(keys, pool)

    if (earlier && action !== 'create') {
      row.sameAsRow = Number(earlier.item.rec.id)
      row.outcome = 'skip'
      row.reason = `Same ${earlier.by} as row ${row.sameAsRow} in this file${earlier.strength === 'weak' ? ' (possible duplicate)' : ''}`
      rows.push(row)
      return
    }

    if (hit) {
      row.match = { recordId: hit.item.rec.id, title: recordTitle(m, hit.item.rec, ctx), by: hit.by, strength: hit.strength }
      const choice: RowAction = action ?? (policy === 'skip' ? 'skip' : policy)
      if (choice !== 'create') {
        if (choice === 'skip') {
          row.outcome = 'skip'
          row.reason = `Already exists: “${row.match.title}” (same ${hit.by}${hit.strength === 'weak' ? ', possible duplicate' : ''})`
        } else {
          const prev = hit.item.rec
          const changes: FieldChange[] = []
          const kept: NonNullable<PlanRow['kept']> = []
          const patch: Record<string, unknown> = {}
          for (const f of mapped) {
            const incoming = data[f.id]
            if (incoming === undefined || isEmpty(incoming)) continue
            const current = prev.data[f.id]
            if (isEmpty(current)) {
              patch[f.id] = incoming
              changes.push({ fieldId: f.id, label: f.label, from: undefined, to: incoming, kind: 'fill' })
            } else if (!same(current, incoming)) {
              if (choice === 'overwrite') {
                patch[f.id] = incoming
                changes.push({ fieldId: f.id, label: f.label, from: current, to: incoming, kind: 'overwrite' })
              } else kept.push({ label: f.label, existing: current, incoming })
            }
          }
          row.patch = patch
          row.changes = changes
          row.kept = kept
          if (changes.length) {
            row.outcome = 'update'
            row.reason = `Matches “${row.match.title}” by ${hit.by}`
            // the merged record must satisfy the module's rules, exactly as an edit in the app would
            const errs = validateRecordData(m, { ...prev.data, ...patch }, { existing, selfId: prev.id, previous: prev })
            for (const [k, msg] of Object.entries(errs)) issues.push({ field: m.fields.find((f) => f.id === k)?.label ?? k, level: 'error', message: msg })
          } else {
            row.outcome = 'skip'
            row.reason = kept.length ? `Already exists; ${kept.length} differing value${kept.length === 1 ? '' : 's'} kept (not overwritten)` : `Already exists and up to date: “${row.match.title}”`
          }
        }
        finish(row)
        return
      }
    }

    // a new record: it must pass the module's own validation (required fields, unique, ranges...)
    const errs = validateRecordData(m, { ...base, ...data }, { existing })
    for (const [k, msg] of Object.entries(errs)) issues.push({ field: m.fields.find((f) => f.id === k)?.label ?? k, level: 'error', message: msg })
    // unique fields must also be unique inside the file (the store would reject the second row at write time)
    for (const f of m.fields) {
      if (!f.unique || data[f.id] === undefined) continue
      const set = uniqueSeen.get(f.id) ?? new Set<string>()
      const k = str(data[f.id]).toLowerCase()
      if (set.has(k)) issues.push({ field: f.label, level: 'error', message: `“${str(data[f.id])}” appears more than once in this file and must be unique` })
      set.add(k)
      uniqueSeen.set(f.id, set)
    }
    row.outcome = 'create'
    finish(row)
  })

  return { rows, counts: countPlan(rows), warnings }
}

export function countPlan(rows: PlanRow[]): Plan['counts'] {
  const c = { total: rows.length, create: 0, update: 0, skip: 0, invalid: 0, duplicates: 0, filled: 0, overwritten: 0 }
  for (const r of rows) {
    c[r.outcome]++
    if (r.match || r.sameAsRow) c.duplicates++
    for (const ch of r.changes ?? []) if (r.outcome === 'update') c[ch.kind === 'fill' ? 'filled' : 'overwritten']++
  }
  return c
}

/** The message shown for an invalid row: every error, with its field. */
export const rowErrors = (r: PlanRow) => r.issues.filter((x) => x.level === 'error').map((x) => (x.field ? `${x.field}: ${x.message}` : x.message))
