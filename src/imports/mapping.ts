import { inferKind, type ColumnKind } from '#/files/tables'
import { isEmail, isPhone } from '#/files/values'
import type { Field, Module } from '#/types'

/** Field types an import can never write (computed, or files). Same set the CSV import wizard uses. */
export const NOT_IMPORTABLE = new Set(['formula', 'autoId', 'file', 'image', 'document', 'signature'])

/** The fields of a module that an import can fill: not computed, not read-only, not system columns. */
export function importableFields(m: Module): Field[] {
  return m.fields.filter((f) => !NOT_IMPORTABLE.has(f.type) && !f.readOnly && !f.id.startsWith('__'))
}

export interface ImportSource {
  name: string
  headers: string[]
  rows: string[][]
}

export interface Candidate {
  column: number
  score: number
  reason: string
}

export type MatchStatus = 'confident' | 'ambiguous' | 'unmapped'

export interface FieldMatch {
  fieldId: string
  /** source columns that feed the field, in order (more than one = joined with a space, e.g. first + last name) */
  columns: number[]
  score: number
  reason: string
  status: MatchStatus
  /** other columns that could fit, best first, for the picker */
  candidates: Candidate[]
}

/** fieldId -> columns. The user's confirmed choice; an empty list means "don't import this field". */
export type Mapping = Record<string, number[]>

export interface MappingProposal {
  matches: FieldMatch[]
  mapping: Mapping
  /** columns no field uses (shown so nothing is dropped unnoticed) */
  unusedColumns: number[]
}

const CONFIDENT = 0.85
const AMBIGUOUS_FLOOR = 0.45
const MARGIN = 0.12

export const norm = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '')
const words = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').split(/[^a-z0-9]+/).filter(Boolean)

/** Header names that mean the same thing. Each row is one concept; the first entry is its label. */
const GROUPS: string[][] = [
  ['name', 'fullname', 'customername', 'contactname', 'clientname', 'customer', 'contact', 'client', 'person', 'leadname', 'accountname'],
  ['firstname', 'fname', 'givenname', 'first'],
  ['lastname', 'lname', 'surname', 'familyname', 'last'],
  ['company', 'companyname', 'organization', 'organisation', 'org', 'business', 'employer', 'account'],
  ['email', 'emailaddress', 'mail', 'emailid', 'eaddress', 'workemail', 'primaryemail'],
  ['phone', 'phonenumber', 'telephone', 'tel', 'mobile', 'mobilenumber', 'cell', 'cellphone', 'contactnumber', 'workphone'],
  ['website', 'url', 'site', 'web', 'homepage', 'websiteurl'],
  ['address', 'streetaddress', 'street', 'addr', 'addressline1'],
  ['city', 'town'],
  ['state', 'province', 'region', 'county'],
  ['zip', 'zipcode', 'postcode', 'postalcode', 'postal'],
  ['country', 'nation'],
  ['title', 'jobtitle', 'position', 'role', 'designation'],
  ['amount', 'value', 'price', 'total', 'revenue', 'dealvalue', 'dealamount', 'cost', 'budget'],
  ['notes', 'note', 'comments', 'comment', 'description', 'details', 'remarks', 'memo'],
  ['status', 'stage'],
  ['date', 'createddate', 'datecreated', 'created', 'createdat'],
  ['duedate', 'due', 'deadline', 'enddate', 'dueon'],
  ['startdate', 'start', 'begindate'],
  ['source', 'leadsource', 'origin', 'channel'],
  ['owner', 'assignedto', 'assignee', 'salesrep', 'accountmanager', 'rep'],
  ['tags', 'tag', 'labels', 'label', 'categories'],
  ['priority', 'importance', 'urgency'],
  ['quantity', 'qty', 'units', 'count'],
]
const VAGUE = new Set(['contact', 'customer', 'client', 'person', 'account', 'value', 'total', 'cost', 'budget', 'date', 'created', 'start', 'due', 'role', 'position', 'count', 'units', 'label', 'state', 'origin', 'channel', 'description', 'details', 'site', 'web', 'first', 'last'])
const groupOf = (n: string) => GROUPS.findIndex((g) => g.includes(n))

const TYPE_KIND: Partial<Record<string, ColumnKind[]>> = {
  email: ['email'],
  phone: ['phone'],
  website: ['url'],
  date: ['date'],
  datetime: ['date'],
  number: ['number'],
  currency: ['number'],
  percentage: ['number'],
}

/** How well a header (and the values under it) fits a field: a score 0..1 and the reason shown to the person. */
export function scoreColumn(f: Field, header: string, values: string[]): Candidate & { name: number; value: number } {
  const h = norm(header)
  const label = norm(f.label)
  const name = norm(f.name)
  let nameScore = 0
  let reason = ''
  if (h && (h === label || h === name)) {
    nameScore = 1
    reason = 'same name'
  } else if (h) {
    const gh = groupOf(h)
    const fieldGroups = new Set([groupOf(label), groupOf(name)].filter((g) => g >= 0))
    if (gh >= 0 && fieldGroups.has(gh)) {
      // "Contact" or "Value" could mean several things: a likely match, but worth a confirmation
      nameScore = VAGUE.has(h) ? 0.7 : 0.85
      reason = VAGUE.has(h) ? 'a general header that could mean this field' : 'similar name'
    } else if (h.length >= 3 && label.length >= 3 && (h.includes(label) || label.includes(h))) {
      nameScore = 0.7
      reason = 'name contains the field name'
    } else {
      const a = new Set(words(header))
      const b = new Set([...words(f.label), ...words(f.name)])
      const inter = [...a].filter((w) => b.has(w)).length
      const union = new Set([...a, ...b]).size
      if (inter) {
        nameScore = Math.min(0.65, (inter / union) * 0.9)
        reason = 'shares words with the field name'
      }
    }
  }

  const nonEmpty = values.map((v) => v.trim()).filter(Boolean)
  const kind = inferKind(nonEmpty)
  let valueScore = 0
  const kinds = TYPE_KIND[f.type]
  if (kinds?.includes(kind)) {
    valueScore = f.type === 'email' ? 0.9 : f.type === 'phone' ? 0.85 : f.type === 'website' ? 0.8 : kind === 'date' ? 0.55 : 0.4
    reason = reason ? `${reason}, and the values fit` : `values look like ${f.type === 'website' ? 'web addresses' : `${f.type}s`}`
  }
  let score = Math.max(nameScore, valueScore)
  if (nameScore > 0 && valueScore > 0) score = Math.min(1, score + 0.05)
  // an email / phone field must not take a column whose values are clearly not emails / phones, however it is named
  if (nonEmpty.length && (f.type === 'email' || f.type === 'phone') && nameScore > 0) {
    const ok = nonEmpty.filter(f.type === 'email' ? isEmail : isPhone).length / nonEmpty.length
    if (ok < 0.5) {
      score *= 0.5
      reason = `${reason}, but most values are not valid ${f.type === 'email' ? 'emails' : 'phone numbers'}`
    }
  }
  return { column: -1, score: Math.round(score * 100) / 100, reason, name: nameScore, value: valueScore }
}

/**
 * Propose which source column feeds each field. Names are matched first (exact, synonyms, partial), then what the values
 * look like (emails, phones, dates, numbers). One column feeds at most one field. Anything not clearly right is flagged
 * `ambiguous` so the UI asks before it is used; nothing is imported on a guess.
 */
export function proposeMapping(fields: Field[], source: Pick<ImportSource, 'headers' | 'rows'>): MappingProposal {
  const cols = source.headers.map((h, i) => ({ i, h, values: source.rows.slice(0, 200).map((r) => r[i] ?? '') }))
  // every field x column score above the noise floor
  const table = new Map<string, Candidate[]>()
  for (const f of fields) {
    const list: Candidate[] = []
    for (const c of cols) {
      const s = scoreColumn(f, c.h, c.values)
      if (s.score >= 0.3) list.push({ column: c.i, score: s.score, reason: s.reason })
    }
    table.set(f.id, list.sort((a, b) => b.score - a.score))
  }

  // greedy assignment, highest score first, one column per field and one field per column
  const pairs = fields.flatMap((f) => (table.get(f.id) ?? []).map((c) => ({ f, ...c }))).sort((a, b) => b.score - a.score || a.column - b.column)
  const taken = new Set<number>()
  const chosen = new Map<string, Candidate>()
  for (const p of pairs) {
    if (taken.has(p.column) || chosen.has(p.f.id)) continue
    chosen.set(p.f.id, { column: p.column, score: p.score, reason: p.reason })
    taken.add(p.column)
  }

  const matches: FieldMatch[] = fields.map((f) => {
    const cand = table.get(f.id) ?? []
    const pick = chosen.get(f.id)
    if (!pick || pick.score < AMBIGUOUS_FLOOR) return { fieldId: f.id, columns: [], score: pick?.score ?? 0, reason: pick ? `Weak guess: ${pick.reason}` : 'No matching column', status: 'unmapped', candidates: cand }
    // contested: another candidate for THIS field, or another field wanting THIS column, is nearly as good
    const rival = cand.find((c) => c.column !== pick.column && pick.score - c.score < MARGIN && c.score >= AMBIGUOUS_FLOOR)
    const contender = fields.some((o) => o.id !== f.id && (table.get(o.id) ?? []).some((c) => c.column === pick.column && pick.score - c.score < MARGIN && c.score >= AMBIGUOUS_FLOOR))
    const confident = pick.score >= CONFIDENT && !rival && !contender
    const why = rival ? `${pick.reason}; “${source.headers[rival.column]}” fits too` : contender ? `${pick.reason}; another field could use this column` : pick.reason
    return { fieldId: f.id, columns: [pick.column], score: pick.score, reason: why, status: confident ? 'confident' : 'ambiguous', candidates: cand }
  })

  // "First name" + "Last name" columns feed a single name field: propose them joined, and ask
  const gFirst = cols.find((c) => groupOf(norm(c.h)) === groupOf('firstname'))
  const gLast = cols.find((c) => groupOf(norm(c.h)) === groupOf('lastname'))
  if (gFirst && gLast) {
    const nameField = fields.find((f) => ['shortText', 'longText'].includes(f.type) && groupOf(norm(f.label)) === groupOf('name'))
    const m = nameField && matches.find((x) => x.fieldId === nameField.id)
    const ownerOf = (col: number) => matches.find((x) => x.columns.includes(col))?.fieldId
    const free = [gFirst.i, gLast.i].every((c) => ownerOf(c) === undefined || ownerOf(c) === nameField?.id)
    if (m && free && m.status !== 'confident') {
      m.columns = [gFirst.i, gLast.i]
      m.score = 0.8
      m.reason = `Joined “${gFirst.h}” + “${gLast.h}”`
      m.status = 'ambiguous'
    }
  }

  const mapping: Mapping = {}
  for (const m of matches) mapping[m.fieldId] = m.status === 'unmapped' ? [] : m.columns
  const used = new Set(Object.values(mapping).flat())
  return { matches, mapping, unusedColumns: cols.map((c) => c.i).filter((i) => !used.has(i)) }
}

/** Fields that still need the person's attention before an import may run: ambiguous guesses not yet confirmed, and required fields with no column. */
export function unresolvedFields(fields: Field[], proposal: MappingProposal, mapping: Mapping, confirmed: ReadonlySet<string>): { needsConfirmation: Field[]; missingRequired: Field[] } {
  const needsConfirmation: Field[] = []
  const missingRequired: Field[] = []
  for (const f of fields) {
    const cols = mapping[f.id] ?? []
    if (!cols.length) {
      if (f.required) missingRequired.push(f)
      continue
    }
    const m = proposal.matches.find((x) => x.fieldId === f.id)
    // a guess is settled once confirmed, or once the person chose a different column themselves
    const untouched = m && m.status === 'ambiguous' && cols.join(',') === m.columns.join(',')
    if (untouched && !confirmed.has(f.id)) needsConfirmation.push(f)
  }
  return { needsConfirmation, missingRequired }
}

/** Keep one column per field and one field per column when the person picks a column in the UI. */
export function setColumn(mapping: Mapping, fieldId: string, columns: number[]): Mapping {
  const next: Mapping = {}
  for (const [k, v] of Object.entries(mapping)) next[k] = k === fieldId ? columns : v.some((c) => columns.includes(c)) ? [] : v
  return next
}
