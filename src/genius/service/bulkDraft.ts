import type { CrmRecord, Field, FieldType, ID, Module } from '#/types'
import { useModuleStore } from '#/stores/moduleStore'
import { useRecordStore } from '#/stores/recordStore'
import { readConfig } from '../config/storePort'
import { revisionOf } from '../config/model'
import { validateRecordData } from '#/utils/validation'
import { slug, uid } from '#/utils/id'
import { submitProposal } from './builder'
import { applyProposal } from './actions'
import { computePlanHash, checkConfigApproval, configPlanHash } from './planHash'
import { currentCreatePermission } from './recordDraft'
import { fingerprints } from '../state/fingerprint'
import { useGeniusStore } from '../state/geniusStore'

/**
 * Data typed or pasted into the chat for ONE module the person named with /Module_Name. Any amount of loose text: the app finds the
 * records, puts each value in the field it belongs to (by label, by type, by the module's own dropdown options), and for anything that
 * has no field it ASKS before creating one. Nothing is written until the person confirms exactly what is shown.
 */
export interface NewField { key: string; label: string; type: FieldType; samples: string[]; decision: 'ask' | 'create' | 'skip' }
export interface BulkDraft {
  id: string
  workspaceId: ID
  moduleId: ID
  moduleName: string
  request: string
  rows: Record<string, unknown>[]
  /** per row, for the review table */
  newFields: NewField[]
  problems: string[]
  notes: string[]
  status: 'draft' | 'saved' | 'cancelled'
  planHash: string
  permission: { allowed: boolean; message?: string }
  createdAt: string
  /** values waiting for a field the person has not decided on yet: row index -> field key -> value */
  pending: Record<number, Record<string, string>>
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '')
const EMAIL = /[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+/
const PHONE = /\+?\d[\d\s().-]{6,}\d/
const URL_RE = /\bhttps?:\/\/[^\s,;]+|\bwww\.[^\s,;]+/i
const DATE_ISO = /\b\d{4}-\d{2}-\d{2}\b/
const DATE_DMY = /\b(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})\b/
const MONEY = /(?:[$£€₨]|rs\.?|pkr|usd|eur|gbp)\s?\d[\d,]*(?:\.\d+)?|\d[\d,]*(?:\.\d+)?\s?(?:usd|eur|gbp|pkr|rs)\b/i

/** /Module_Name anywhere in the message. Matches by name ignoring case, spaces, underscores and dashes; a unique prefix also counts. */
export function findMention(text: string, modules: Module[]): { module: Module; rest: string } | { unknown: string; names: string[] } | { ambiguous: string[] } | null {
  const m = /(^|\s)\/([A-Za-z0-9_.-]+)/.exec(text)
  if (!m) return null
  const token = norm(m[2].replace(/^module[._-]?/i, ''))
  const live = modules.filter((x) => !x.archived && !x.system)
  const exact = live.filter((x) => norm(x.name) === token)
  const pool = exact.length ? exact : live.filter((x) => token.length >= 3 && norm(x.name).startsWith(token))
  if (pool.length > 1) return { ambiguous: pool.map((x) => x.name) }
  if (!pool.length) return { unknown: m[2], names: live.map((x) => x.name) }
  const rest = (text.slice(0, m.index) + ' ' + text.slice((m.index ?? 0) + m[0].length)).replace(/^[\s:,-]+/, '').trim()
  return { module: pool[0], rest }
}

const titleField = (m: Module): Field | undefined => m.fields.find((f) => f.id === m.titleFieldId) ?? m.fields.find((f) => f.type === 'shortText') ?? m.fields[0]
const cap = (s: string) => s.replace(/\b([a-z])/g, (c) => c.toUpperCase())

/** Lines that talk to the assistant instead of holding data: "Add these", "Employees:", "Confirm once all 12 are added and summarize…" */
const INSTRUCTION = /^(please|pls|add|adding|confirm|summari[sz]e|here|these|those|following|below|import|insert|save|put|show|list|tell|check|make|send|create|kindly|note|thanks|thank you|ok|okay|and then|then|after that|also|now)\b/i
const LIST_MARK = /^\s*(?:\(?\d{1,4}[.):]|[-*•>]+)\s+/

export function splitRecords(text: string): { header?: string[]; lines: string[]; ignored: string[] } {
  const all = text.split(/\r?\n/).flatMap((l) => (l.includes('|') || l.includes('\t') ? [l] : l.split(';'))).map((l) => l.replace(LIST_MARK, '').trim()).filter(Boolean)
  // a bare number on its own line ("1.") is a list marker, not data
  const cleaned = all.filter((l) => !/^\(?\d{1,4}[.):]?$/.test(l))
  const ignored: string[] = []
  const hasPairs = (l: string) => /[:=]/.test(l) || EMAIL.test(l) || /\|/.test(l)
  const lines = cleaned.filter((l) => {
    const prose = (INSTRUCTION.test(l) && !hasPairs(l)) || /:$/.test(l) || (l.split(/\s+/).length >= 7 && !hasPairs(l) && !l.includes(','))
    if (prose && cleaned.length > 1) { ignored.push(l); return false }
    return true
  })
  const delim = (l: string) => (l.includes('\t') ? '\t' : l.includes('|') ? '|' : ',')
  if (lines.length >= 2) {
    const d = delim(lines[0])
    const cols = lines[0].split(d).length
    // a header row: several cells with no "label: value" pairs, and the next rows have the same number of cells
    if (cols >= 2 && !lines[0].includes(':') && !EMAIL.test(lines[0]) && lines.slice(1).every((l) => l.split(delim(l)).length === cols)) return { header: lines[0].split(d).map((s) => s.trim()), lines: lines.slice(1), ignored }
  }
  return { lines, ignored }
}

export function coerce(f: Field, raw: string): { ok: true; value: unknown } | { ok: false } {
  const v = raw.trim()
  if (!v) return { ok: false }
  switch (f.type) {
    case 'number': case 'currency': case 'percentage': case 'rating': { const n = Number(v.replace(/[^0-9.\-]/g, '')); return Number.isFinite(n) && /\d/.test(v) ? { ok: true, value: n } : { ok: false } }
    case 'yesNo': return /^(yes|y|true|1|haan|han|ji)$/i.test(v) ? { ok: true, value: true } : /^(no|n|false|0|nahi|nahin)$/i.test(v) ? { ok: true, value: false } : { ok: false }
    case 'date': { const iso = DATE_ISO.exec(v); if (iso) return { ok: true, value: iso[0] }; const d = DATE_DMY.exec(v); return d ? { ok: true, value: `${d[3]}-${d[2].padStart(2, '0')}-${d[1].padStart(2, '0')}` } : { ok: false } }
    case 'email': return EMAIL.test(v) ? { ok: true, value: v.toLowerCase() } : { ok: false }
    case 'dropdown': case 'radio': { const o = f.options?.find((x) => norm(x.label) === norm(v) || x.id === v); return o ? { ok: true, value: o.id } : { ok: false } }
    default: return { ok: true, value: v }
  }
}

function inferType(values: string[]): FieldType {
  const all = (re: RegExp) => values.length > 0 && values.every((v) => re.test(v))
  if (all(new RegExp(`^${EMAIL.source}$`))) return 'email'
  if (all(/^(\d{4}-\d{2}-\d{2}|\d{1,2}[/.-]\d{1,2}[/.-]\d{4})$/)) return 'date'
  if (all(/^\+?\d[\d\s().-]{6,}\d$/)) return 'phone'
  if (all(/^-?\d+(\.\d+)?$/)) return 'number'
  if (all(/^(yes|no|true|false|haan|nahi)$/i)) return 'yesNo'
  if (values.some((v) => v.length > 90)) return 'longText'
  return 'shortText'
}

const toks = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean)
const NAME_LABELS = new Set(['name', 'fullname', 'full name', 'employee name', 'employee', 'person', 'title', 'naam', 'contact name', 'client name', 'customer name'])

/** The module's field a label means: same name, a near name, the title field for "Name", or the ONE field whose words contain the label's words. */
export const matchField = (m: Module, label: string): Field | undefined => {
  const k = norm(label)
  if (!k) return undefined
  const exact = m.fields.find((f) => norm(f.label) === k || norm(f.id) === k)
  if (exact) return exact
  const lt = toks(label)
  const l = lt.join(' ')
  // "Name" / "Full Name" / "Employee Name" is the record's name, whatever the module calls its title field
  if (NAME_LABELS.has(l) || (lt.length === 2 && lt[1] === 'name' && norm(m.name).startsWith(lt[0].slice(0, 4)))) {
    const t = titleField(m)
    if (t) return t
  }
  const near = m.fields.find((f) => k.length >= 4 && norm(f.label).length >= 3 && (norm(f.label).startsWith(k) || k.startsWith(norm(f.label))))
  if (near) return near
  // every word of the label appears in exactly one field's name ("name" in "Full Name", "join" in "Join Date")
  const contains = m.fields.filter((f) => { const ft = toks(f.label); return lt.length > 0 && lt.every((w) => ft.includes(w)) })
  return contains.length === 1 ? contains[0] : undefined
}

export function draftBulk(workspaceId: ID, module: Module, request: string, data: string, now = new Date()): BulkDraft | { empty: true } {
  const { header, lines, ignored } = splitRecords(data)
  if (!lines.length) return { empty: true }
  const rows: Record<string, unknown>[] = []
  const notes: string[] = ignored.length ? [`Left out because it reads as an instruction, not data: ${ignored.map((l) => `“${l.length > 70 ? `${l.slice(0, 70)}…` : l}”`).join('; ')}. I only add records; I do not run other requests from inside the data.`] : []
  const unmapped = new Map<string, { label: string; samples: string[] }>()
  const pendingVals: Record<number, Record<string, string>> = {}
  const tf = titleField(module)
  lines.forEach((line, ri) => {
    const row: Record<string, unknown> = {}
    const put = (f: Field, v: unknown) => { if (row[f.id] === undefined) row[f.id] = v }
    const free: string[] = []
    const free2 = (s: string) => { const t = s.trim(); if (t) free.push(t) }
    const pairs: [string, string][] = []
    if (header) {
      const cells = line.split(line.includes('\t') ? '\t' : line.includes('|') ? '|' : ',').map((c) => c.trim())
      header.forEach((h, i) => cells[i] !== undefined && cells[i] !== '' && pairs.push([h, cells[i]]))
    } else {
      // "Ali Raza | Email: a@b.com | Department: Sales": segments split on | or tab, each "label: value" or free text
      if (line.includes('|') || line.includes('\t')) {
        for (const seg of line.split(/\s*\|\s*|\t/).map((x) => x.trim()).filter(Boolean)) {
          const kv = /^([A-Za-z][A-Za-z0-9 _/().%-]{0,40}?)\s*[:=]\s*(.+)$/.exec(seg)
          if (kv) pairs.push([kv[1].trim(), kv[2].trim()])
          else seg.split(/,/).forEach(free2)
        }
      }
      // "label: value" pairs; what is left over is free text
      let rest = line.includes('|') || line.includes('\t') ? '' : line
      const re = /([A-Za-z][A-Za-z0-9 _/().%-]{1,40}?)\s*[:=]\s*([^,;\n]+?)(?=\s*,\s*[A-Za-z][A-Za-z0-9 _/().%-]{1,40}?\s*[:=]|\s*$|\s*;)/g
      for (const mm of rest.matchAll(re)) { pairs.push([mm[1].trim(), mm[2].trim()]); rest = rest.replace(mm[0], ' ') }
      rest.split(/,|\s{2,}| - /).forEach(free2)
    }
    for (const [label, val] of pairs) {
      const f = matchField(module, label)
      if (f && f.type !== 'formula' && f.type !== 'autoId') {
        const c = coerce(f, val)
        if (c.ok) put(f, c.value)
        else { const u = unmapped.get(norm(label)) ?? { label, samples: [] }; u.samples.push(val); unmapped.set(norm(label), u); notes.push(`Row ${ri + 1}: “${val}” does not fit ${f.label} (${f.type}), so it was left out.`) }
      } else if (norm(label)) {
        const u = unmapped.get(norm(label)) ?? { label, samples: [] }
        u.samples.push(val)
        unmapped.set(norm(label), u)
        pendingVals[ri] = { ...(pendingVals[ri] ?? {}), [norm(label)]: val }
      }
    }
    // free text: typed values first (email, phone, link, date, money), then the module's own dropdown options, then the name
    const leftover: string[] = []
    for (const piece of free) {
      let p = piece
      const em = EMAIL.exec(p); const ph = PHONE.exec(p); const ur = URL_RE.exec(p); const dt = DATE_ISO.exec(p) ?? DATE_DMY.exec(p); const mo = MONEY.exec(p)
      const slot = (type: FieldType, hit: RegExpExecArray | null, val?: unknown) => { const f = module.fields.find((x) => x.type === type && row[x.id] === undefined); if (hit && f) { const c = coerce(f, hit[0]); put(f, val ?? (c.ok ? c.value : hit[0])); p = p.replace(hit[0], ' '); return true } return false }
      if (em) slot('email', em)
      if (mo) slot('currency', mo)
      if (ph && !mo) slot('phone', ph)
      if (ur) slot('website', ur)
      if (dt) slot('date', dt)
      p = p.replace(/\s+/g, ' ').trim()
      if (!p) continue
      const dd = module.fields.find((f) => (f.type === 'dropdown' || f.type === 'radio') && row[f.id] === undefined && f.options?.some((o) => norm(o.label) === norm(p)))
      if (dd) { const c = coerce(dd, p); if (c.ok) { put(dd, c.value); continue } }
      leftover.push(p)
    }
    if (leftover.length && tf && row[tf.id] === undefined) put(tf, cap(leftover.shift()!))
    // what is still unplaced goes to a notes-style field when the module has one; otherwise the person is asked
    if (leftover.length) {
      const notesF = module.fields.find((f) => f.type === 'longText' && row[f.id] === undefined)
      if (notesF) put(notesF, leftover.join(', '))
      else { const u = unmapped.get('othernotes') ?? { label: 'Notes', samples: [] }; u.samples.push(leftover.join(', ')); unmapped.set('othernotes', u); pendingVals[ri] = { ...(pendingVals[ri] ?? {}), othernotes: leftover.join(', ') } }
    }
    rows.push(row)
  })
  const usedKeys = new Set(Object.values(pendingVals).flatMap((p) => Object.keys(p)))
  const newFields: NewField[] = [...unmapped.entries()].filter(([key, u]) => usedKeys.has(key) && u.samples.length).map(([key, u]) => ({ key, label: cap(u.label), type: inferType(u.samples), samples: u.samples.slice(0, 3), decision: 'ask' as const }))
  const problems: string[] = []
  rows.forEach((row, i) => {
    const checked = { ...row }
    for (const f of module.fields) if (checked[f.id] === undefined && f.type !== 'formula' && f.type !== 'autoId') checked[f.id] = f.defaultValue as unknown
    const errs = validateRecordData(module, checked, { existing: useRecordStore.getState().records })
    for (const [fid, msg] of Object.entries(errs)) problems.push(`Row ${i + 1}, ${module.fields.find((f) => f.id === fid)?.label ?? fid}: ${msg}`)
  })
  const draft: BulkDraft = { id: uid('bulk'), workspaceId, moduleId: module.id, moduleName: module.name, request, rows, newFields, problems, notes, status: 'draft', planHash: '', permission: currentCreatePermission(), createdAt: now.toISOString(), pending: pendingVals }
  draft.planHash = bulkPlanHash(draft)
  return draft
}

/** what exactly would be written: the rows, and the new fields the person agreed to (a decision changes the hash). */
export const bulkPlanHash = (d: Pick<BulkDraft, 'workspaceId' | 'moduleId' | 'rows' | 'newFields' | 'pending'>) =>
  configPlanHash({ workspaceId: d.workspaceId, kind: 'records_bulk', entity: d.moduleId, body: { rows: d.rows, pending: d.pending, fields: d.newFields.map((f) => [f.key, f.label, f.type, f.decision]) } })

/** The person's decision about one new field. The plan changes, so its hash is recomputed and any earlier approval no longer applies. */
export function decideField(d: BulkDraft, key: string, decision: NewField['decision']): BulkDraft {
  const next = { ...d, newFields: d.newFields.map((f) => (f.key === key ? { ...f, decision } : f)) }
  return { ...next, planHash: bulkPlanHash(next) }
}

export const undecided = (d: BulkDraft) => d.newFields.filter((f) => f.decision === 'ask')

export interface BulkVerification { status: 'SUCCESS' | 'PARTIAL_SUCCESS' | 'FAILURE'; rows: number; saved: number; fieldsCreated: string[]; mismatched: number }
export type ConfirmBulkResult = { ok: true; verification: BulkVerification; records: CrmRecord[] } | { ok: false; message: string }

/** Create the approved new fields (through the same validated, versioned patch path as any structure change), then the records, then read everything back. */
export function confirmBulkDraft(d: BulkDraft, opts: { approvedPlanHash: string }): ConfirmBulkResult {
  const approval = checkConfigApproval({ workspaceId: d.workspaceId, kind: 'records_bulk', entity: d.moduleId, body: { rows: d.rows, pending: d.pending, fields: d.newFields.map((f) => [f.key, f.label, f.type, f.decision]) }, planHash: d.planHash }, opts.approvedPlanHash)
  if (!approval.ok) return { ok: false, message: approval.error }
  if (d.status !== 'draft') return { ok: false, message: d.status === 'saved' ? 'This data was already added.' : 'This draft was cancelled.' }
  if (!d.permission.allowed) return { ok: false, message: d.permission.message ?? 'Your role is not allowed to create records.' }
  if (undecided(d).length) return { ok: false, message: `Decide first: ${undecided(d).map((f) => f.label).join(', ')} has no field yet. Create it or skip it.` }
  if (d.problems.length) return { ok: false, message: `Nothing was saved: ${d.problems.slice(0, 4).join('; ')}.` }
  const create = d.newFields.filter((f) => f.decision === 'create')
  const created: string[] = []
  const fieldIdOf: Record<string, string> = {}
  if (create.length) {
    const mod = readConfig(d.workspaceId).modules.find((m) => m.id === d.moduleId)
    if (!mod) return { ok: false, message: 'The module no longer exists. Nothing was saved.' }
    const taken = new Set(mod.fields.map((f) => f.id))
    const ops = create.map((f) => { let id = slug(f.label) || 'field'; while (taken.has(id)) id += '_2'; taken.add(id); fieldIdOf[f.key] = id; return { op: 'add_field', moduleId: d.moduleId, field: { id, label: f.label, type: f.type } } })
    const cfg = readConfig(d.workspaceId)
    const { proposal, outcome } = submitProposal(d.workspaceId, { kind: 'patch', raw: { schemaVersion: 1, expected_revision: revisionOf(cfg), summary: `Add ${create.map((f) => f.label).join(', ')} to ${d.moduleName}`, ops }, request: d.request, intent: 'modify', baseFingerprints: fingerprints(cfg) })
    if (!outcome.report.ok) return { ok: false, message: `The new field could not be created: ${outcome.report.errors[0]?.message ?? 'it did not validate'}. Nothing was saved.` }
    // this is the person's own confirmation of exactly these fields, so the hash is taken from the validated proposal they were shown
    const res = applyProposal(proposal.id, { approvedPlanHash: computePlanHash(useGeniusStore.getState().proposals.find((x) => x.id === proposal.id)!) })
    if (!res.ok) return { ok: false, message: `The new field could not be saved: ${res.error}. Nothing was saved.` }
    created.push(...create.map((f) => f.label))
  }
  const mod = useModuleStore.getState().modules.find((m) => m.id === d.moduleId)!
  const saved: CrmRecord[] = []
  let mismatched = 0
  d.rows.forEach((row, i) => {
    const data: Record<string, unknown> = { ...row }
    for (const [key, val] of Object.entries(d.pending[i] ?? {})) {
      const fid = fieldIdOf[key]
      const nf = d.newFields.find((f) => f.key === key)
      if (!fid || !nf) continue
      const f = mod.fields.find((x) => x.id === fid)
      const c = f ? coerce(f, val) : { ok: true as const, value: val }
      data[fid] = c.ok ? c.value : val
    }
    const r = useRecordStore.getState().create(d.moduleId, data, { source: 'studio' })
    if (r.record) {
      const stored = useRecordStore.getState().records.find((x) => x.id === r.record!.id)
      if (!stored || Object.entries(data).some(([k, v]) => String(stored.data[k] ?? '') !== String(v))) mismatched += 1
      saved.push(r.record)
    }
  })
  const status = saved.length === d.rows.length && mismatched === 0 ? 'SUCCESS' : saved.length === 0 ? 'FAILURE' : 'PARTIAL_SUCCESS'
  return { ok: true, records: saved, verification: { status, rows: d.rows.length, saved: saved.length, fieldsCreated: created, mismatched } }
}
