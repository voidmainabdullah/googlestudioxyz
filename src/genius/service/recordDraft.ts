import type { CrmRecord, Field, ID, Module } from '#/types'
import { toCanonical } from '../ai/multilingual'
import { useModuleStore } from '#/stores/moduleStore'
import { useRecordStore } from '#/stores/recordStore'
import { validateRecordData } from '#/utils/validation'
import { currentRole } from '#/engine/service'
import { uid } from '#/utils/id'
import { checkConfigApproval, configPlanHash } from './planHash'

/**
 * "add employee Abdullah in data": a record written from plain words. Deterministic (no model call, no guessing between
 * modules), shown as a draft with the exact values, and written only when the person confirms that exact draft. After the
 * write the record is read back from the store and compared with what was approved.
 */
export interface RecordDraft {
  id: string
  workspaceId: ID
  moduleId: ID
  moduleName: string
  request: string
  /** field id -> value, exactly what will be written */
  values: Record<string, unknown>
  /** the same values with their field labels, for the review */
  lines: { label: string; value: string }[]
  /** what stops the write (a required field with no value, an invalid email...) */
  problems: string[]
  assumptions: string[]
  summary: string
  status: 'draft' | 'saved' | 'cancelled'
  savedId?: string
  planHash: string
  permission: { allowed: boolean; message?: string }
  createdAt: string
}

export type RecordDraftOutcome = { kind: 'draft'; draft: RecordDraft } | { kind: 'ambiguous'; message: string; options: string[] } | null

const NOT_RECORD = /^(?:a |an |the |new )*(field|column|property|module|table|dashboard|widget|chart|workflow|automation|form|view|relationship|formula|calculation|rule|role|permission|pipeline|stage|section|tab|crm|system|app)\b/
const ADD = /^(?:please |pls |plz )?(?:add|create|new|insert|register|enter|put|save|record|make)\s+(.+)$/
const TAIL = /\s+(?:in|into|to|inside|under|on)\s+(?:the\s+|my\s+|our\s+)?(?:data|records?|database|crm|module|list|system|table|workspace)\b.*$/
const LEAD = /^(?:(?:a|an|the|new|named|called|name|is|:|-)\s+)+/

const singular = (w: string) => (w.endsWith('ies') ? `${w.slice(0, -3)}y` : w.endsWith('ses') || w.endsWith('xes') ? w.slice(0, -2) : w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w)
const words = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter(Boolean)

function distance(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 2) return 9
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)])
  for (let j = 1; j <= b.length; j++) d[0][j] = j
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
  return d[a.length][b.length]
}

/** modules whose (singular) name matches the first 1 to 3 words of `tokens`, tolerating one typo in longer words */
function matchModules(tokens: string[], modules: Module[]): { module: Module; used: number }[] {
  const out: { module: Module; used: number }[] = []
  for (const m of modules) {
    const name = words(m.name).map(singular)
    const n = name.length
    if (n > tokens.length) continue
    const got = tokens.slice(0, n).map(singular)
    const ok = name.every((w, i) => got[i] === w || (w.length >= 5 && distance(got[i], w) <= 1))
    if (ok) out.push({ module: m, used: n })
  }
  return out
}

const titleField = (m: Module): Field | undefined => m.fields.find((f) => f.id === m.titleFieldId) ?? m.fields.find((f) => f.type === 'shortText') ?? m.fields[0]
const cap = (s: string) => s.replace(/\b([a-z])/g, (c) => c.toUpperCase())

export function currentCreatePermission(): { allowed: boolean; message?: string } {
  const r = currentRole()
  if (!r || r.permissions?.createRecords) return { allowed: true }
  return { allowed: false, message: 'Your role is not allowed to create records.' }
}

export function draftRecord(workspaceId: ID, request: string, modules?: Module[], now = new Date()): RecordDraftOutcome {
  const mods = (modules ?? useModuleStore.getState().modules).filter((m) => m.workspaceId === workspaceId && !m.archived && !m.system)
  if (!mods.length) return null
  const canonical = toCanonical(request).replace(/\s+/g, ' ').trim()
  const lower = canonical.toLowerCase()
  const m1 = ADD.exec(lower)
  // the verb may also come after the data, as in Roman Urdu word order: "employee ahmed khan add karo"
  const verbAt = m1 ? -1 : lower.search(/\b(add|create|insert|register)\b/)
  if (!m1 && verbAt < 0) return null
  // the original spelling and case of the value are kept: the real text is cut where the lowercase copy was
  const rest = (m1 ? canonical.slice(canonical.length - m1[1].length) : `${canonical.slice(0, verbAt)} ${canonical.slice(verbAt).replace(/^\w+\s*/, '')}`).replace(/\s+/g, ' ').trim().replace(LEAD, '')
  if (NOT_RECORD.test(rest.toLowerCase())) return null
  const tokens = words(rest.replace(TAIL, ''))
  const hits = matchModules(tokens, mods)
  if (!hits.length) return null
  const best = Math.max(...hits.map((h) => h.used))
  const top = hits.filter((h) => h.used === best)
  if (top.length > 1) return { kind: 'ambiguous', message: `“${top.map((h) => h.module.name).join('” and “')}” both fit. Which module should the record go in?`, options: top.map((h) => h.module.name) }
  const { module, used } = top[0]

  // what is left after the module name is the record's own data
  let value = rest.replace(TAIL, '').trim().split(/\s+/).slice(used).join(' ')
  value = value.replace(LEAD, '').trim()
  // "add employees module": a request about structure, not a record
  if (NOT_RECORD.test(value.toLowerCase())) return null
  const values: Record<string, unknown> = {}
  const assumptions: string[] = []
  const take = (re: RegExp, type: Field['type'], coerce: (s: string) => unknown = (s) => s) => {
    const hit = re.exec(value)
    const f = module.fields.find((x) => x.type === type && values[x.id] === undefined)
    if (!hit || !f) return
    values[f.id] = coerce(hit[0])
    value = value.replace(hit[0], ' ').replace(/\b(email|e-mail|phone|mobile|number|cell|with|and)\b\s*[:=]?\s*$/i, ' ').replace(/\s+/g, ' ').trim()
    assumptions.push(`Put ${hit[0]} in “${f.label}”.`)
  }
  take(/[^\s@]+@[^\s@]+\.[^\s@]+/, 'email', (s) => s.toLowerCase())
  take(/\+?\d[\d\s-]{6,}\d/, 'phone', (s) => s.trim())
  value = value.replace(/\b(email|e-mail|phone|mobile|with|and)\b\s*[:=]?/gi, ' ').replace(/\s+/g, ' ').trim()

  const tf = titleField(module)
  if (tf && value) {
    values[tf.id] = tf.type === 'longText' || tf.type === 'shortText' ? cap(value) : value
    assumptions.push(`Used “${cap(value)}” as the ${tf.label.toLowerCase()}.`)
  }
  if (!Object.keys(values).length) return null

  // what would stop the write is found now, so the review shows it instead of failing at the end
  const checked = { ...values }
  for (const f of module.fields) if (checked[f.id] === undefined && f.type !== 'formula' && f.type !== 'autoId') checked[f.id] = f.defaultValue as unknown
  const errs = validateRecordData(module, checked, { existing: useRecordStore.getState().records })
  const problems = Object.entries(errs).map(([fid, msg]) => `${module.fields.find((f) => f.id === fid)?.label ?? fid}: ${msg}`)
  const lines = Object.entries(values).map(([fid, v]) => ({ label: module.fields.find((f) => f.id === fid)?.label ?? fid, value: String(v) }))
  const permission = currentCreatePermission()
  const draft: RecordDraft = {
    id: uid('rdraft'), workspaceId, moduleId: module.id, moduleName: module.name, request, values, lines, problems, assumptions,
    summary: `Add a record to ${module.name}: ${lines.map((l) => `${l.label} = ${l.value}`).join(', ')}.`,
    status: 'draft', planHash: '', permission, createdAt: now.toISOString(),
  }
  draft.planHash = recordPlanHash(draft)
  return { kind: 'draft', draft }
}

export const recordPlanHash = (d: Pick<RecordDraft, 'workspaceId' | 'moduleId' | 'values'>) => configPlanHash({ workspaceId: d.workspaceId, kind: 'records', entity: d.moduleId, body: d.values })

export interface RecordVerification { status: 'SUCCESS' | 'PARTIAL_SUCCESS' | 'FAILURE'; checked: number; verified: number; mismatched: string[] }
export type ConfirmRecordResult = { ok: true; record: CrmRecord; verification: RecordVerification } | { ok: false; message: string }

/** Write the approved record. Needs the hash of this exact draft; reads the record back from the store afterwards. */
export function confirmRecordDraft(draft: RecordDraft, opts: { approvedPlanHash: string }): ConfirmRecordResult {
  const approval = checkConfigApproval({ workspaceId: draft.workspaceId, kind: 'records', entity: draft.moduleId, body: draft.values, planHash: draft.planHash }, opts.approvedPlanHash)
  if (!approval.ok) return { ok: false, message: approval.error }
  if (draft.status !== 'draft') return { ok: false, message: draft.status === 'saved' ? 'This record was already added.' : 'This draft was cancelled.' }
  const perm = currentCreatePermission()
  if (!perm.allowed) return { ok: false, message: perm.message ?? 'Your role is not allowed to create records.' }
  if (draft.problems.length) return { ok: false, message: `It cannot be added yet: ${draft.problems.join('; ')}. Nothing was saved.` }
  const res = useRecordStore.getState().create(draft.moduleId, draft.values, { source: 'studio' })
  if (!res.record) return { ok: false, message: `Nothing was saved: ${Object.values(res.errors ?? {}).join('; ') || 'the record was refused'}.` }
  // never trust the write's own answer: read the record back from the store and compare every approved value
  const stored = useRecordStore.getState().records.find((r) => r.id === res.record!.id)
  const entries = Object.entries(draft.values)
  const mismatched = stored ? entries.filter(([k, v]) => String(stored.data[k] ?? '') !== String(v)).map(([k]) => draft.lines.find((l) => l.value === String(draft.values[k]))?.label ?? k) : entries.map(([k]) => k)
  const verified = entries.length - mismatched.length
  const status = !stored ? 'FAILURE' : mismatched.length === 0 ? 'SUCCESS' : verified === 0 ? 'FAILURE' : 'PARTIAL_SUCCESS'
  return { ok: true, record: res.record, verification: { status, checked: entries.length, verified, mismatched } }
}
