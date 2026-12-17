import type { CrmRecord, Field, Module } from '#/types'
import { recordTitle } from '#/utils/records'
import { canonicalJson, sha256Hex } from '../service/sha256'

/**
 * Entity Resolution Engine: natural-language references -> verified canonical CRM entities.
 * Every retrieval path (single lookup, list, search by field, sorted, aggregate) reads through the same `liveRecords` +
 * `fieldValue` functions, so a record found one way is found every way (regression A: "Sara QA" was countable but not findable).
 * Previews are always built from the canonical record at the moment they are shown (regression C: a stale "New" for a record
 * that was "Contacted"), and carry a fingerprint the executor re-checks before writing.
 */
export interface Workspace {
  modules: Module[]
  records: CrmRecord[]
}

export const norm = (s: unknown) =>
  String(s ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[_\-.]+/g, ' ')
    .replace(/[^\p{L}\p{N}@ ]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()

const singular = (w: string) => w.replace(/ies$/, 'y').replace(/(ses|xes|ches|shes)$/, (m) => m.slice(0, -2)).replace(/s$/, '')

// ---- modules and fields --------------------------------------------------------------------------------------------------

export type Resolution<T> = { kind: 'resolved'; value: T; via: string } | { kind: 'ambiguous'; candidates: T[] } | { kind: 'not_found'; suggestions: string[] }

/** "lead", "Leads", "LEADS", the id, or a configured alias; singular/plural and separators ignored. Never a loose guess. */
export function resolveModule(ref: string, modules: Module[], aliases: Record<string, string> = {}): Resolution<Module> {
  const live = modules.filter((m) => !m.archived)
  const byId = live.find((m) => m.id === ref)
  if (byId) return { kind: 'resolved', value: byId, via: 'id' }
  const q = norm(ref)
  const aliased = aliases[q] ? live.find((m) => m.id === aliases[q] || norm(m.name) === norm(aliases[q])) : undefined
  if (aliased) return { kind: 'resolved', value: aliased, via: 'alias' }
  const exact = live.filter((m) => norm(m.name) === q)
  if (exact.length === 1) return { kind: 'resolved', value: exact[0], via: 'exact' }
  const sq = q.split(' ').map(singular).join(' ')
  const sing = live.filter((m) => norm(m.name).split(' ').map(singular).join(' ') === sq)
  if (sing.length === 1) return { kind: 'resolved', value: sing[0], via: 'singular_plural' }
  if (sing.length > 1 || exact.length > 1) return { kind: 'ambiguous', candidates: sing.length ? sing : exact }
  return { kind: 'not_found', suggestions: live.filter((m) => norm(m.name).includes(sq) || sq.includes(singular(norm(m.name)))).map((m) => m.name).slice(0, 5) }
}

/**
 * A field by stable id, API name or label (after a rename the old label is not a match). Similar names are NOT silently
 * mapped: "Company" never becomes "Company Size"; two equal matches are ambiguous.
 */
export function resolveField(m: Module, ref: string): Resolution<Field> {
  const byId = m.fields.find((f) => f.id === ref || f.name === ref)
  if (byId) return { kind: 'resolved', value: byId, via: 'id' }
  const q = norm(ref)
  const exact = m.fields.filter((f) => norm(f.label) === q || norm(f.name) === q)
  if (exact.length === 1) return { kind: 'resolved', value: exact[0], via: 'label' }
  if (exact.length > 1) return { kind: 'ambiguous', candidates: exact }
  const sing = m.fields.filter((f) => singular(norm(f.label)) === singular(q))
  if (sing.length === 1) return { kind: 'resolved', value: sing[0], via: 'singular_plural' }
  return { kind: 'not_found', suggestions: m.fields.filter((f) => norm(f.label).includes(q) || q.includes(norm(f.label))).map((f) => f.label).slice(0, 5) }
}

/** The option id for a dropdown value given as a label or an id; undefined when it is not one of the options. */
export function optionValue(f: Field, v: unknown): string | undefined {
  if (!f.options?.length) return undefined
  const s = String(v ?? '')
  return f.options.find((o) => o.id === s)?.id ?? f.options.find((o) => norm(o.label) === norm(s))?.id
}

/** The value as a person reads it: option labels, Yes/No, '(empty)'. */
export function displayOf(f: Field | undefined, v: unknown): string {
  if (v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length)) return '(empty)'
  if (Array.isArray(v)) return v.map((x) => displayOf(f, x)).join(', ')
  const o = f?.options?.find((x) => x.id === v || x.label === v)
  if (o) return o.label
  if (typeof v === 'boolean') return v ? 'Yes' : 'No'
  if (typeof v === 'object') return JSON.stringify(v)
  return String(v)
}

// ---- the one record path every retrieval uses ----------------------------------------------------------------------------

export const liveRecords = (ws: Workspace, moduleId?: string) => ws.records.filter((r) => !r.deletedAt && !r.archived && (!moduleId || r.moduleId === moduleId))

export interface RecordView {
  id: string
  moduleId: string
  moduleName: string
  title: string
  fields: Record<string, string>
  version: string
}

export function viewOf(m: Module, r: CrmRecord): RecordView {
  const fields: Record<string, string> = {}
  for (const f of m.fields) if (f.type !== 'password' && f.type !== 'signature' && !f.id.startsWith('__')) fields[f.label] = displayOf(f, r.data[f.id])
  return { id: r.id, moduleId: m.id, moduleName: m.name, title: recordTitle(m, r), fields, version: r.updatedAt }
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const searchable = (m: Module, r: CrmRecord) => [recordTitle(m, r), ...m.fields.filter((f) => f.type !== 'password').map((f) => displayOf(f, r.data[f.id]))].map(norm)

export interface EntityRegisterEntry {
  /** what the person called it ("Ahmed", "that deal") */
  mention: string
  recordId: string
  moduleId: string
  at: string
}

export type RecordResolution =
  | { kind: 'resolved'; record: CrmRecord; module: Module; via: 'id' | 'email' | 'exact' | 'alias' | 'partial' | 'register' }
  | { kind: 'ambiguous'; candidates: RecordView[] }
  | { kind: 'not_found'; suggestions: RecordView[] }

const DEICTIC = /^(it|this|that|this one|that one|that record|this record|the same|usko|isko|use|ise|wo|woh|ye|yeh|wo wala|ye wala|اسے|اس کو)$/

/**
 * One record from a reference: canonical id, email, exact title/name, a remembered mention in this conversation, then a
 * unique partial match. Duplicate names are reported as ambiguous with the candidates, never guessed; ids are never invented.
 */
export function resolveRecord(ref: string, ws: Workspace, o: { module?: string; register?: EntityRegisterEntry[]; aliases?: Record<string, string> } = {}): RecordResolution {
  const mods = o.module ? (() => { const r = resolveModule(o.module!, ws.modules, o.aliases); return r.kind === 'resolved' ? [r.value] : [] })() : ws.modules.filter((m) => !m.archived)
  const modById = new Map(ws.modules.map((m) => [m.id, m]))
  const pool = mods.flatMap((m) => liveRecords(ws, m.id))
  const found = (record: CrmRecord, via: Extract<RecordResolution, { kind: 'resolved' }>['via']): RecordResolution => ({ kind: 'resolved', record, module: modById.get(record.moduleId)!, via })
  const raw = ref.trim()
  const byId = pool.find((r) => r.id === raw)
  if (byId) return found(byId, 'id')
  const q = norm(raw)
  if (o.register?.length) {
    const hit = [...o.register].reverse().find((e) => DEICTIC.test(q) || norm(e.mention) === q)
    const rec = hit ? pool.find((r) => r.id === hit.recordId) : undefined
    if (rec) return found(rec, 'register')
  }
  if (EMAIL.test(raw)) {
    const hits = pool.filter((r) => modById.get(r.moduleId)!.fields.some((f) => f.type === 'email' && norm(r.data[f.id]) === q))
    if (hits.length === 1) return found(hits[0], 'email')
    if (hits.length > 1) return { kind: 'ambiguous', candidates: hits.map((r) => viewOf(modById.get(r.moduleId)!, r)) }
  }
  const exact = pool.filter((r) => norm(recordTitle(modById.get(r.moduleId)!, r)) === q)
  if (exact.length === 1) return found(exact[0], 'exact')
  if (exact.length > 1) return { kind: 'ambiguous', candidates: exact.map((r) => viewOf(modById.get(r.moduleId)!, r)) }
  const aliasId = o.aliases?.[q]
  const aliased = aliasId ? pool.find((r) => r.id === aliasId) : undefined
  if (aliased) return found(aliased, 'alias')
  const words = q.split(' ').filter((w) => w.length > 1)
  const partial = words.length ? pool.filter((r) => { const s = searchable(modById.get(r.moduleId)!, r); return words.every((w) => s.some((v) => v.split(' ').some((t) => t.startsWith(w)) || v === w)) }) : []
  if (partial.length === 1) return found(partial[0], 'partial')
  if (partial.length > 1) return { kind: 'ambiguous', candidates: partial.slice(0, 8).map((r) => viewOf(modById.get(r.moduleId)!, r)) }
  return { kind: 'not_found', suggestions: pool.filter((r) => words.some((w) => searchable(modById.get(r.moduleId)!, r).some((v) => v.includes(w)))).slice(0, 5).map((r) => viewOf(modById.get(r.moduleId)!, r)) }
}

/** Search by text across one module (or all): same matching as resolveRecord, every hit returned. */
export function searchRecords(ws: Workspace, query: string, o: { module?: string; limit?: number } = {}): RecordView[] {
  const mods = o.module ? (() => { const r = resolveModule(o.module!, ws.modules); return r.kind === 'resolved' ? [r.value] : [] })() : ws.modules.filter((m) => !m.archived)
  const words = norm(query).split(' ').filter((w) => w.length > 1)
  const out: RecordView[] = []
  for (const m of mods) for (const r of liveRecords(ws, m.id)) {
    const s = searchable(m, r)
    if (!words.length || words.every((w) => s.some((v) => v.includes(w)))) out.push(viewOf(m, r))
  }
  return out.slice(0, o.limit ?? 50)
}

/** Sorted list (newest first by default, or by a field) through the same record path. */
export function sortedRecords(ws: Workspace, module: Module, o: { by?: string; desc?: boolean; limit?: number } = {}): RecordView[] {
  const f = o.by ? resolveField(module, o.by) : null
  const field = f?.kind === 'resolved' ? f.value : null
  const key = (r: CrmRecord) => (field ? r.data[field.id] : r.createdAt)
  const recs = [...liveRecords(ws, module.id)].sort((a, b) => {
    const x = key(a)
    const y = key(b)
    const c = typeof x === 'number' && typeof y === 'number' ? x - y : String(x ?? '').localeCompare(String(y ?? ''), undefined, { numeric: true })
    return o.desc === false ? c : -c
  })
  return recs.slice(0, o.limit ?? 20).map((r) => viewOf(module, r))
}

/** Count (optionally grouped by a field's displayed value) through the same record path. */
export function aggregateRecords(ws: Workspace, module: Module, groupBy?: string): { total: number; groups?: Record<string, number> } {
  const recs = liveRecords(ws, module.id)
  if (!groupBy) return { total: recs.length }
  const f = resolveField(module, groupBy)
  if (f.kind !== 'resolved') return { total: recs.length }
  const groups: Record<string, number> = {}
  for (const r of recs) {
    const k = displayOf(f.value, r.data[f.value.id])
    groups[k] = (groups[k] ?? 0) + 1
  }
  return { total: recs.length, groups }
}

// ---- canonical previews ------------------------------------------------------------------------------------------------

export function recordFingerprint(r: Pick<CrmRecord, 'data' | 'updatedAt' | 'deletedAt'>): string {
  return sha256Hex(canonicalJson({ d: r.data, u: r.updatedAt, x: r.deletedAt ?? null })).slice(0, 32)
}

export interface CanonicalPreview {
  recordId: string
  moduleId: string
  title: string
  fields: { fieldId: string; label: string; raw: unknown; display: string }[]
  version: string
  fingerprint: string
}

/** The preview of an existing record, read from the canonical record right now (never from a digest, cache or the model). */
export function canonicalPreview(ws: Workspace, recordId: string): CanonicalPreview | null {
  const r = ws.records.find((x) => x.id === recordId && !x.deletedAt)
  const m = r ? ws.modules.find((x) => x.id === r.moduleId) : undefined
  if (!r || !m) return null
  return {
    recordId: r.id,
    moduleId: m.id,
    title: recordTitle(m, r),
    fields: m.fields.filter((f) => f.type !== 'password' && f.type !== 'signature' && f.type !== 'formula' && !f.id.startsWith('__')).map((f) => ({ fieldId: f.id, label: f.label, raw: r.data[f.id] ?? null, display: displayOf(f, r.data[f.id]) })),
    version: r.updatedAt,
    fingerprint: recordFingerprint(r),
  }
}

/** Field-by-field comparison of a preview against the canonical record; [] means the preview is exact. */
export function comparePreview(p: CanonicalPreview, ws: Workspace): { fieldId: string; label: string; shown: string; actual: string }[] {
  const now = canonicalPreview(ws, p.recordId)
  if (!now) return [{ fieldId: '*', label: 'record', shown: p.title, actual: '(deleted)' }]
  const out: { fieldId: string; label: string; shown: string; actual: string }[] = []
  for (const f of p.fields) {
    const cur = now.fields.find((x) => x.fieldId === f.fieldId)
    if (!cur || canonicalJson(cur.raw) !== canonicalJson(f.raw) || cur.display !== f.display) out.push({ fieldId: f.fieldId, label: f.label, shown: f.display, actual: cur?.display ?? '(missing)' })
  }
  return out
}
