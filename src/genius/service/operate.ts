import type { CrmRecord, Field, ID, Module } from '#/types'
import type { GenerateResponse, GenerateWire, Transport, TransportFailure } from '../ai/wire'
import { useRecordStore } from '#/stores/recordStore'
import { currentRole } from '#/engine/service'
import { validateRecordData } from '#/utils/validation'
import { recordTitle } from '#/utils/records'
import { uid } from '#/utils/id'
import { useModuleStore } from '#/stores/moduleStore'
import { createModule } from '#/services/moduleService'
import { fld } from '#/templates/helpers'
import { coerce, matchField } from './bulkDraft'
import { checkConfigApproval, configPlanHash } from './planHash'
import { extractedToText, type Extracted } from './extractData'
import { memoryWords, pickModules, type MemoryDigest } from '../ai/user-memory'
import { memoryForRequest } from '../state/aiMemoryStore'

/**
 * One plain-words instruction about records and email, in any language: add, change, replace, delete, and send an email.
 * The model only decides WHAT; records are named by aliases from a digest the application built, so it can never touch an id it
 * invented. Every step is resolved, mapped to real fields, validated and shown in ONE review (with before and after for changes
 * and the exact email). Nothing runs until the person confirms that exact plan, and each step is read back afterwards.
 */
export interface Change { fieldId: string; label: string; before: string; after: string; value: unknown }
export type OpStep =
  | { kind: 'add'; moduleId: ID; moduleName: string; rows: { values: Record<string, unknown>; lines: { label: string; value: string }[] }[]; skipped: string[] }
  /** `version` is the record's updatedAt when the preview was made: a record changed after that is not touched */
  | { kind: 'update'; moduleId: ID; moduleName: string; targets: { recordId: ID; title: string; version?: string; changes: Change[] }[]; skipped: string[] }
  | { kind: 'delete'; moduleId: ID; moduleName: string; targets: { recordId: ID; title: string; version?: string }[] }
  | { kind: 'email'; to: string; subject: string; body: string }
  /** a video meeting with one attendee; provider '' = whichever of Google Meet or Zoom is connected */
  | { kind: 'meeting'; title: string; startLocal: string; startIso: string; durationMinutes: number; provider: 'zoom' | 'google_meet' | ''; attendee: string; timezone: string }
  /** an email sent automatically when a record is created in the module; the module is created or given an email field when it needs one */
  | { kind: 'email_automation'; moduleName: string; moduleId: ID | null; createModule: boolean; addEmailField: boolean; ruleName: string; subject: string; body: string }

export interface OperatePlan {
  id: string
  workspaceId: ID
  request: string
  summary: string
  steps: OpStep[]
  notes: string[]
  problems: string[]
  permission: { allowed: boolean; message?: string }
  status: 'draft' | 'done' | 'cancelled'
  planHash: string
  createdAt: string
  results?: StepResult[]
}

export interface StepResult { kind: OpStep['kind']; ok: boolean; verified: boolean; detail: string }

const EMAIL = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/
const isFailure = (r: GenerateResponse | TransportFailure): r is TransportFailure => !('calls' in r)

const show = (f: Field | undefined, v: unknown): string => {
  if (v === undefined || v === null || v === '') return '(empty)'
  const o = f?.options?.find((x) => x.id === v)
  return o ? o.label : typeof v === 'boolean' ? (v ? 'Yes' : 'No') : String(v)
}

// ---- the digest the model sees: aliases, never real ids --------------------------------------------------------------------

export interface Digest { text: unknown; alias: Map<string, CrmRecord> }

/** characters of JSON the record digest may take, whatever the record count */
export const DIGEST_CHARS = 24_000
/** a request about many records at once: every record of the module is a candidate, not only the ones it names */
const BROAD = /\b(all|every|each|everyone|everything|whole|list|bulk)\b/i

type DigestRow = { id: string; title: string; values: Record<string, string> }

/**
 * Only the records the request is about: those whose title or values share a word with it (strongest first); every record
 * when it names none or speaks about all of them. Capped by count and by size. Aliases are positions in the module's full
 * record list, so the same record keeps its alias whichever slice is sent.
 */
export function buildDigest(modules: Module[], records: CrmRecord[], target: Module | undefined, request: string, cap = 300, maxChars = DIGEST_CHARS): Digest {
  const alias = new Map<string, CrmRecord>()
  const low = request.toLowerCase()
  const q = new Set(memoryWords(request).filter((w) => w.length >= 3))
  const named = modules.filter((m) => m.id === target?.id || low.includes(m.name.toLowerCase()))
  const out: { module: string; records: DigestRow[]; more?: number }[] = []
  let n = 0
  let size = 0
  let base = 0
  for (const m of named) {
    const live = records.filter((x) => x.moduleId === m.id && !x.deletedAt && !x.archived)
    const fields = m.fields.filter((x) => x.type !== 'formula' && x.type !== 'password' && x.type !== 'signature').slice(0, 10)
    const all = live.map((r, i) => {
      const values: Record<string, string> = {}
      for (const f of fields) {
        const v = r.data[f.id]
        if (v !== undefined && v !== null && v !== '' && typeof v !== 'object') values[f.label] = show(f, v).slice(0, 80)
      }
      const row: DigestRow = { id: `r${base + i + 1}`, title: recordTitle(m, r).slice(0, 80), values }
      const s = memoryWords(row.title).filter((w) => q.has(w)).length * 3 + memoryWords(Object.values(values).join(' ')).filter((w) => q.has(w)).length
      return { r, i, row, s }
    })
    base += live.length
    const hits = all.filter((x) => x.s > 0)
    const pick = hits.length && !BROAD.test(request) ? hits.sort((a, b) => b.s - a.s || a.i - b.i) : all
    const rows: DigestRow[] = []
    for (const x of pick) {
      const len = JSON.stringify(x.row).length
      if (n >= cap || size + len > maxChars) break
      n++
      size += len
      alias.set(x.row.id, x.r)
      rows.push(x.row)
    }
    out.push({ module: m.name, records: rows, ...(live.length > rows.length ? { more: live.length - rows.length } : {}) })
  }
  return { text: out, alias }
}

// ---- turning the model's answer into a plan the application owns ---------------------------------------------------------------

interface ModelOp { type: 'add' | 'update' | 'delete' | 'email' | 'email_automation' | 'meeting'; module: string; records: { values: { field: string; value: string }[] }[]; recordIds: string[]; set: { field: string; value: string }[]; to: string; subject: string; body: string; name?: string; start?: string; durationMinutes?: string; provider?: string }
export interface ModelOperate { operations: ModelOp[]; ignored: string[]; unsupported?: string[] }

const can = (key: 'createRecords' | 'editRecords' | 'deleteRecords') => { const r = currentRole(); return !r || !!r.permissions?.[key] }
const DENIED: Record<string, string> = { createRecords: 'create records', editRecords: 'change records', deleteRecords: 'delete records' }
const localTz = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC' } catch { return 'UTC' } }

/**
 * Graceful degradation: a step that cannot be done is left out and listed in `problems` ("could not include"), and every step that
 * can be done stays in the plan. Only a plan with nothing left to do is refused as a whole.
 */
export function buildPlan(ws: ID, request: string, modules: Module[], digest: Digest, model: ModelOperate, summary = '', assumptions: string[] = [], now = new Date(), opts: { timezone?: string } = {}): OperatePlan {
  const problems: string[] = []
  const steps: OpStep[] = []
  const notes = [...assumptions]
  for (const u of model.unsupported ?? []) if (u.trim()) problems.push(`Not done in this step: ${u.trim()}. Ask for it as its own message.`)
  const records = useRecordStore.getState().records
  const needs = new Set<'createRecords' | 'editRecords' | 'deleteRecords'>()
  const byName = (n: string) => modules.find((m) => m.name.toLowerCase() === n.trim().toLowerCase())
  const mapPairs = (m: Module, pairs: { field: string; value: string }[], errors: string[]) => {
    const values: Record<string, unknown> = {}
    const skipped: string[] = []
    for (const p of pairs) {
      const f = matchField(m, p.field)
      if (!f || f.type === 'formula' || f.type === 'autoId') { if (p.field.trim()) skipped.push(`${p.field.trim()}: ${p.value}`); continue }
      const c = coerce(f, p.value)
      if (c.ok) values[f.id] = c.value
      else errors.push(`${m.name} › ${f.label}: “${p.value}” is not a valid ${f.type}.`)
    }
    return { values, skipped }
  }
  for (const op of model.operations) {
    if (op.type === 'email') {
      const to = op.to.trim().toLowerCase()
      if (!EMAIL.test(to)) { problems.push(`The email address “${op.to}” is not valid, so that email was not included.`); continue }
      if (!op.subject.trim() || !op.body.trim()) { problems.push('An email needs a subject and a message, so it was not included.'); continue }
      steps.push({ kind: 'email', to, subject: op.subject.trim(), body: op.body.trim() })
      continue
    }
    if (op.type === 'meeting') {
      const to = op.to.trim().toLowerCase()
      const start = new Date(op.start ?? '')
      const mins = Math.floor(Number(op.durationMinutes || '30'))
      if (!EMAIL.test(to)) { problems.push('The meeting has no valid email address for the attendee, so it was not included. Tell me the email address.'); continue }
      if (Number.isNaN(start.getTime())) { problems.push('I could not work out the date and time of the meeting, so it was not included.'); continue }
      if (start.getTime() < now.getTime() - 60_000) { problems.push(`The meeting time (${op.start}) is in the past, so it was not included.`); continue }
      if (!(mins >= 5 && mins <= 1440)) { problems.push('The meeting length must be between 5 minutes and 24 hours, so it was not included.'); continue }
      const provider = op.provider === 'zoom' ? 'zoom' : op.provider === 'google_meet' ? 'google_meet' : ''
      steps.push({ kind: 'meeting', title: (op.name ?? '').trim() || 'Meeting', startLocal: op.start!, startIso: start.toISOString(), durationMinutes: mins, provider, attendee: to, timezone: opts.timezone ?? localTz() })
      continue
    }
    if (op.type === 'email_automation') {
      if (!op.subject.trim() || !op.body.trim()) { problems.push('The automation needs an email subject and message, so it was not included.'); continue }
      const name = (op.module || '').trim()
      if (!name) { problems.push('The automation needs a module, so it was not included.'); continue }
      const m = byName(name)
      const emailField = m?.fields.find((f) => f.type === 'email')
      steps.push({ kind: 'email_automation', moduleName: m?.name ?? name.slice(0, 60), moduleId: m?.id ?? null, createModule: !m, addEmailField: !!m && !emailField, ruleName: (op.name ?? '').trim() || `${m?.name ?? name} auto-reply`, subject: op.subject.trim(), body: op.body.trim() })
      continue
    }
    const m = byName(op.module)
    if (!m) { problems.push(`There is no module called “${op.module}”, so that part was not included.`); continue }
    if (op.type === 'add') {
      needs.add('createRecords')
      const rows = op.records.map((r) => {
        const errs: string[] = []
        const { values, skipped } = mapPairs(m, r.values, errs)
        if (skipped.length) notes.push(`${m.name}: no field for ${skipped.join(', ')}, so it was left out. Add the field first if you want it kept.`)
        const checked = { ...values }
        for (const f of m.fields) if (checked[f.id] === undefined && f.type !== 'formula' && f.type !== 'autoId') checked[f.id] = f.defaultValue as unknown
        for (const [fid, msg] of Object.entries(validateRecordData(m, checked, { existing: records }))) errs.push(`${m.name} › ${m.fields.find((f) => f.id === fid)?.label ?? fid}: ${msg}`)
        if (errs.length) { problems.push(`One new ${m.name} record was not included. ${errs.slice(0, 2).join('; ')}`); return null }
        return { values, lines: Object.entries(values).map(([id, v]) => ({ label: m.fields.find((f) => f.id === id)?.label ?? id, value: show(m.fields.find((f) => f.id === id), v) })) }
      }).filter((r): r is { values: Record<string, unknown>; lines: { label: string; value: string }[] } => !!r && Object.keys(r.values).length > 0)
      if (rows.length) steps.push({ kind: 'add', moduleId: m.id, moduleName: m.name, rows, skipped: [] })
      continue
    }
    const targets: CrmRecord[] = []
    for (const a of op.recordIds) {
      const seen = digest.alias.get(a)
      // the preview shows the record as it is now, not as it was in the digest the model read
      const r = seen ? records.find((x) => x.id === seen.id && !x.deletedAt) : undefined
      if (seen && !r) problems.push(`${recordTitle(m, seen)} was deleted, so it was left alone.`)
      else if (!r || r.moduleId !== m.id) problems.push(`I could not match record “${a}” in ${m.name}, so it was left alone.`)
      else if (!targets.includes(r)) targets.push(r)
    }
    if (!targets.length) { problems.push(`No record in ${m.name} matched that ${op.type}.`); continue }
    if (op.type === 'delete') {
      needs.add('deleteRecords')
      steps.push({ kind: 'delete', moduleId: m.id, moduleName: m.name, targets: targets.map((r) => ({ recordId: r.id, title: recordTitle(m, r), version: r.updatedAt })) })
      continue
    }
    needs.add('editRecords')
    const errs: string[] = []
    const { values, skipped } = mapPairs(m, op.set, errs)
    if (skipped.length) notes.push(`${m.name}: no field for ${skipped.join(', ')}, so it was left out. Add the field first if you want it kept.`)
    if (errs.length) problems.push(...errs.map((e) => `${e} That change was not included.`))
    if (!Object.keys(values).length) { if (!errs.length) problems.push(`There is nothing to change in ${m.name}: ${skipped.length ? 'those values have no field' : 'no values were given'}.`); continue }
    const upd: { recordId: ID; title: string; version?: string; changes: Change[] }[] = []
    for (const r of targets) {
      const merged = { ...r.data, ...values }
      const bad = Object.entries(validateRecordData(m, merged, { existing: records, selfId: r.id })).filter(([fid]) => fid in values)
      if (bad.length) { problems.push(`${recordTitle(m, r)} was not changed. ${m.fields.find((f) => f.id === bad[0][0])?.label ?? bad[0][0]}: ${bad[0][1]}`); continue }
      upd.push({ recordId: r.id, title: recordTitle(m, r), version: r.updatedAt, changes: Object.entries(values).map(([fid, value]) => { const f = m.fields.find((x) => x.id === fid); return { fieldId: fid, label: f?.label ?? fid, before: show(f, r.data[fid]), after: show(f, value), value } }) })
    }
    if (upd.length) steps.push({ kind: 'update', moduleId: m.id, moduleName: m.name, targets: upd, skipped })
  }
  const denied = [...needs].find((k) => !can(k))
  const plan: OperatePlan = {
    id: uid('op'), workspaceId: ws, request, summary: summary || 'Review these changes', steps, notes, problems,
    permission: denied ? { allowed: false, message: `Your role is not allowed to ${DENIED[denied]}.` } : { allowed: true },
    status: 'draft', planHash: '', createdAt: now.toISOString(),
  }
  plan.planHash = operatePlanHash(plan)
  return plan
}

const stepBody = (s: OpStep) =>
  s.kind === 'add' ? ['add', s.moduleId, s.rows.map((r) => r.values)]
  : s.kind === 'update' ? ['update', s.moduleId, s.targets.map((t) => (t.version ? [t.recordId, t.changes.map((c) => [c.fieldId, c.value]), t.version] : [t.recordId, t.changes.map((c) => [c.fieldId, c.value])]))]
  : s.kind === 'delete' ? ['delete', s.moduleId, s.targets.map((t) => (t.version ? [t.recordId, t.version] : t.recordId))]
  : s.kind === 'email' ? ['email', s.to, s.subject, s.body]
  : s.kind === 'meeting' ? ['meeting', s.title, s.startIso, s.durationMinutes, s.provider, s.attendee, s.timezone]
  : ['email_automation', s.moduleId, s.moduleName, s.createModule, s.addEmailField, s.ruleName, s.subject, s.body]
const stepModule = (s: OpStep) => (s.kind === 'email' || s.kind === 'meeting' ? s.kind : s.kind === 'email_automation' ? `automation:${s.moduleName}` : s.moduleId)
const hashInput = (p: Pick<OperatePlan, 'workspaceId' | 'steps'>) => ({ workspaceId: p.workspaceId, kind: 'operate', entity: p.steps.map(stepModule).join(','), body: p.steps.map(stepBody) })
export const operatePlanHash = (p: Pick<OperatePlan, 'workspaceId' | 'steps'>) => configPlanHash(hashInput(p))

// ---- running a confirmed plan, then reading everything back --------------------------------------------------------------------

export interface AutomationApi {
  saveTemplate: (t: Record<string, unknown>) => Promise<{ template: { id: string } }>
  saveRule: (r: Record<string, unknown>) => Promise<{ rule: { id: string } }>
  /** the rules, runs and whether an email provider is connected */
  data: () => Promise<{ runs: { rule_id: string | null; recipient: string | null; status: string; detail: string | null }[]; active: { email: boolean } }>
  invalidate?: () => void
}
export interface MeetingsApi {
  status: () => Promise<{ google: boolean; zoom: boolean }>
  create: (m: { provider: 'zoom' | 'google_meet'; title: string; start: string; durationMinutes: number; timezone: string; participants: { email: string }[] }) => Promise<{ joinUrl?: string; provider?: string }>
}
export interface RunDeps {
  sendEmail: (m: { to: string; subject: string; text: string }) => Promise<{ id?: string }>
  automation?: AutomationApi
  meetings?: MeetingsApi
  /** the signed-in person's own email address, used for the live test */
  authEmail?: () => string | undefined
  sleep?: (ms: number) => Promise<void>
}
export type RunOutcome = { ok: true; status: 'SUCCESS' | 'PARTIAL_SUCCESS' | 'FAILURE'; results: StepResult[] } | { ok: false; message: string }

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

const staleNote = (titles: string[]) => (titles.length ? `; ${titles.slice(0, 3).join(', ')}${titles.length > 3 ? ` and ${titles.length - 3} more` : ''} changed after the preview, so ${titles.length === 1 ? 'it was' : 'they were'} left alone (ask again for a fresh preview)` : '')

/** Module and email field for an automation: the module is created when missing, an email field is added when it has none. */
function ensureModule(ws: ID, s: Extract<OpStep, { kind: 'email_automation' }>): { module: Module; emailFieldId: string; made: string[] } {
  const made: string[] = []
  const existing = (s.moduleId ? useModuleStore.getState().modules.find((m) => m.id === s.moduleId) : undefined) ?? useModuleStore.getState().modules.find((m) => m.workspaceId === ws && m.name.toLowerCase() === s.moduleName.toLowerCase() && !m.archived)
  let module = existing
  if (!module) {
    module = createModule({ workspaceId: ws, name: s.moduleName, fields: [fld('*Name:text'), fld('Email:email'), fld('Status:sel:New,Contacted,Qualified,Customer')] })
    made.push(`Created the module ${module.name} with Name, Email and Status.`)
  } else if (!module.fields.some((f) => f.type === 'email')) {
    const f = fld('Email:email')
    let id = f.id
    while (module.fields.some((x) => x.id === id)) id += '_2'
    useModuleStore.getState().addField(module.id, { ...f, id, name: id })
    module = useModuleStore.getState().modules.find((m) => m.id === module!.id)!
    made.push(`Added an Email field to ${module.name}.`)
  }
  const emailField = module.fields.find((f) => f.type === 'email')!
  return { module, emailFieldId: emailField.id, made }
}

export async function runPlan(plan: OperatePlan, opts: { approvedPlanHash: string }, deps: RunDeps): Promise<RunOutcome> {
  const approval = checkConfigApproval({ ...hashInput(plan), planHash: plan.planHash }, opts.approvedPlanHash)
  if (!approval.ok) return { ok: false, message: approval.error }
  if (plan.status !== 'draft') return { ok: false, message: plan.status === 'done' ? 'This plan was already applied.' : 'This plan was cancelled.' }
  if (!plan.permission.allowed) return { ok: false, message: plan.permission.message ?? 'Your role is not allowed to do this.' }
  if (!plan.steps.length) return { ok: false, message: `There is nothing I can do from that. ${plan.problems.slice(0, 3).join(' ')}`.trim() }
  const store = () => useRecordStore.getState()
  const sleep = deps.sleep ?? wait
  const results: StepResult[] = []
  for (const s of plan.steps) {
    try {
      if (s.kind === 'add') {
        let saved = 0
        let ok = 0
        for (const r of s.rows) {
          const w = store().create(s.moduleId, r.values, { source: 'studio' })
          if (!w.record) continue
          saved += 1
          const got = store().records.find((x) => x.id === w.record!.id)
          if (got && Object.entries(r.values).every(([k, v]) => String(got.data[k] ?? '') === String(v))) ok += 1
        }
        results.push({ kind: 'add', ok: saved === s.rows.length, verified: ok === s.rows.length, detail: `Added ${saved} of ${s.rows.length} record${s.rows.length === 1 ? '' : 's'} to ${s.moduleName}${ok === saved ? ', all read back correctly' : `, ${saved - ok} did not read back exactly`}.` })
      } else if (s.kind === 'update') {
        let done = 0
        let ok = 0
        const stale: string[] = []
        for (const t of s.targets) {
          const live = store().records.find((x) => x.id === t.recordId)
          if (t.version && (!live || live.deletedAt || live.updatedAt !== t.version)) { stale.push(t.title); continue }
          const patch = Object.fromEntries(t.changes.map((c) => [c.fieldId, c.value]))
          const w = store().update(t.recordId, patch, {})
          if (!w || !w.record) continue
          done += 1
          const got = store().records.find((x) => x.id === t.recordId)
          if (got && t.changes.every((c) => String(got.data[c.fieldId] ?? '') === String(c.value))) ok += 1
        }
        results.push({ kind: 'update', ok: done === s.targets.length, verified: ok === s.targets.length, detail: `Changed ${done} of ${s.targets.length} record${s.targets.length === 1 ? '' : 's'} in ${s.moduleName}${ok === done ? ', all read back correctly' : `, ${done - ok} did not read back exactly`}${staleNote(stale)}.` })
      } else if (s.kind === 'delete') {
        const stale: string[] = []
        const fresh = s.targets.filter((t) => {
          const live = store().records.find((x) => x.id === t.recordId)
          const ok = !t.version || (!!live && !live.deletedAt && live.updatedAt === t.version)
          if (!ok) stale.push(t.title)
          return ok
        })
        const r = fresh.length ? store().softDelete(fresh.map((t) => t.recordId)) : { ok: true, removed: 0, message: undefined }
        const gone = fresh.filter((t) => !!store().records.find((x) => x.id === t.recordId)?.deletedAt).length
        results.push({ kind: 'delete', ok: r.ok && gone === s.targets.length, verified: gone === fresh.length, detail: r.ok ? `Moved ${gone} of ${s.targets.length} record${s.targets.length === 1 ? '' : 's'} in ${s.moduleName} to the trash (they can be restored there)${staleNote(stale)}.` : (r.message ?? 'The records could not be deleted.') })
      } else if (s.kind === 'email') {
        const sent = await deps.sendEmail({ to: s.to, subject: s.subject, text: s.body })
        results.push({ kind: 'email', ok: true, verified: !!sent.id, detail: `Email to ${s.to} was accepted by the email service${sent.id ? ` (id ${sent.id})` : ''}. Delivery to the inbox is not confirmed by the service yet.` })
      } else if (s.kind === 'meeting') {
        if (!deps.meetings) throw new Error('Meetings are not available here.')
        const st = await deps.meetings.status()
        const provider = s.provider || (st.google ? 'google_meet' : st.zoom ? 'zoom' : '')
        const label = provider === 'zoom' ? 'Zoom' : 'Google Meet'
        if (!provider || (provider === 'google_meet' && !st.google) || (provider === 'zoom' && !st.zoom)) {
          results.push({ kind: 'meeting', ok: false, verified: false, detail: `${provider ? `${label} is not connected` : 'Neither Google Meet nor Zoom is connected'}. Connect ${provider ? label : 'one of them'} on the Meetings page, then ask again: the invitation for ${s.attendee} was not created.` })
          continue
        }
        const m = await deps.meetings.create({ provider, title: s.title, start: s.startIso, durationMinutes: s.durationMinutes, timezone: s.timezone, participants: [{ email: s.attendee }] })
        results.push({ kind: 'meeting', ok: true, verified: !!m.joinUrl, detail: m.joinUrl ? `${label} meeting “${s.title}” is booked for ${s.startLocal.replace('T', ' ')} (${s.timezone}). ${s.attendee} was invited. Join link: ${m.joinUrl}` : `${label} accepted the meeting but returned no join link. Check the Meetings page.` })
      } else {
        if (!deps.automation) throw new Error('Automations are not available here.')
        const { module, emailFieldId, made } = ensureModule(plan.workspaceId, s)
        const tpl = await deps.automation.saveTemplate({ channel: 'email', moduleRef: module.id, name: s.ruleName.slice(0, 110) + ' template', subject: s.subject, body: s.body })
        const rule = await deps.automation.saveRule({ channel: 'email', name: s.ruleName, trigger: 'record.created', moduleRef: module.id, templateId: tpl.template.id, recipientField: emailFieldId, conditions: {}, enabled: true })
        deps.automation.invalidate?.()
        const who = deps.authEmail?.()
        const setup = `${made.join(' ')} Saved the email template and the automation “${s.ruleName}” (runs when a record is created in ${module.name}).`.trim()
        if (!who) { results.push({ kind: 'email_automation', ok: true, verified: false, detail: `${setup} I could not find your sign-in email, so the live test was skipped. Add a record with your own email to test it.` }); continue }
        // live test: a record with the signed-in person's own address triggers the automation exactly like a real one
        const titleF = module.fields.find((f) => f.id === module.titleFieldId) ?? module.fields.find((f) => f.type === 'shortText')
        const values: Record<string, unknown> = { [emailFieldId]: who }
        if (titleF && titleF.id !== emailFieldId) values[titleF.id] = 'Automation test'
        const rec = store().create(module.id, values, { source: 'automation-test' })
        if (!rec.record) { results.push({ kind: 'email_automation', ok: true, verified: false, detail: `${setup} The test record could not be created: ${Object.values(rec.errors ?? {}).join('; ')}.` }); continue }
        let run: { status: string; detail: string | null } | undefined
        let active = true
        for (let i = 0; i < 6 && !run; i++) {
          await sleep(i === 0 ? 3000 : 2000)
          const d = await deps.automation.data()
          active = d.active.email
          run = d.runs.find((r) => r.rule_id === rule.rule.id && (r.recipient ?? '').toLowerCase() === who.toLowerCase())
          if (!active) break
        }
        const note = ` A test record “Automation test” with your email was added to ${module.name}; delete it when you are done.`
        if (run?.status === 'sent') results.push({ kind: 'email_automation', ok: true, verified: true, detail: `All clear! ${setup} The live test email was sent to ${who}. Please check your inbox (${who}) to confirm it arrived.${note}` })
        else if (run) results.push({ kind: 'email_automation', ok: true, verified: false, detail: `${setup} The live test did not send (${run.status}${run.detail ? `: ${run.detail}` : ''}). ${/domain|verify|403|sender/i.test(run.detail ?? '') ? 'The sending domain is probably not verified with the email provider.' : 'Check the email provider connection in Integrations.'}${note}` })
        else if (!active) results.push({ kind: 'email_automation', ok: true, verified: false, detail: `${setup} No email provider is connected yet, so nothing was sent. Connect Resend in Integrations, then add a record to test it.${note}` })
        else results.push({ kind: 'email_automation', ok: true, verified: false, detail: `${setup} No send was recorded within about 15 seconds, so I cannot confirm it. Open Integrations › Automations to see the run log.${note}` })
      }
    } catch (e) {
      results.push({ kind: s.kind, ok: false, verified: false, detail: `${s.kind === 'email' ? 'The email was not sent' : s.kind === 'meeting' ? 'The meeting was not created' : 'This step failed'}: ${e instanceof Error ? e.message : 'unknown problem'}` })
    }
  }
  const good = results.filter((r) => r.ok && r.verified).length
  // saved but not confirmed (a test that did not send, an email the service has not confirmed) counts as partly done, not as a failure
  const done = results.filter((r) => r.ok).length
  return { ok: true, status: good === results.length ? 'SUCCESS' : done === 0 ? 'FAILURE' : 'PARTIAL_SUCCESS', results }
}

// ---- asking the model -------------------------------------------------------------------------------------------------------------

const lite = (m: Module) => ({ name: m.name, fields: m.fields.filter((f) => f.type !== 'formula' && f.type !== 'autoId').slice(0, 40).map((f) => ({ label: f.label, type: f.type, ...(f.options?.length ? { options: f.options.slice(0, 30).map((o) => o.label) } : {}), ...(f.required ? { required: true } : {}) })) })

/** The modules the request is about in detail; every other module by name only. */
export function moduleContext(live: Module[], request: string, target: Module | undefined, memory?: MemoryDigest) {
  const picked = pickModules(live.slice(0, 30), request, { target, names: memory?.modules.map((m) => m.name) })
  const ids = new Set(picked.map((m) => m.id))
  const others = live.filter((m) => !ids.has(m.id)).slice(0, 60).map((m) => m.name)
  return { modules: picked.map(lite), ...(others.length ? { others } : {}) }
}

export type OperateOutcome =
  | { kind: 'plan'; plan: OperatePlan }
  /** every operation was "add": the existing data flow (which can ask before creating fields) takes it from here */
  | { kind: 'add_only'; module: Module; text: string; notes: string[] }
  | { kind: 'ask'; question: string }
  | { kind: 'none'; message: string }
  | { kind: 'unavailable'; why: string; message?: string }

export async function operateWithModel(c: { workspaceId: ID; correlationId: string; modules: Module[]; target?: Module; request: string; instruction: string; transport: Transport; today?: string; signal?: AbortSignal }): Promise<OperateOutcome> {
  if (c.signal?.aborted) return { kind: 'unavailable', why: 'cancelled' }
  const live = c.modules.filter((m) => !m.archived && !m.system)
  const digest = buildDigest(live, useRecordStore.getState().records.filter((r) => r.workspaceId === c.workspaceId), c.target, c.instruction)
  const memory = memoryForRequest(c.workspaceId, c.instruction)
  const wire: GenerateWire = {
    workspaceId: c.workspaceId, correlationId: c.correlationId, operation: 'modify', kind: 'operate', mode: 'generate',
    // deciding what to do from a clear instruction is quick work; the strong model thinks for over a minute
    tier: 'fast',
    variable: { request: c.instruction.slice(0, 20_000), context: moduleContext(live, c.instruction, c.target, memory), data: { records: digest.text }, ...(memory ? { memory } : {}), meta: { projectId: c.workspaceId.slice(0, 80), revisionId: 'n/a', today: `${(c.today ?? new Date().toISOString().slice(0, 10))} (${new Date(c.today ?? Date.now()).toLocaleDateString('en-US', { weekday: 'long' })})`, timezone: localTz(), hint: c.target?.name ?? '' } as never },
  }
  let res: GenerateResponse | TransportFailure = { ok: false, code: 'unavailable', message: '', retryable: true }
  // one automatic second try for a failure that is only temporary (overloaded model, dropped connection): the person should not have to press retry
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      res = await c.transport(wire)
    } catch {
      return { kind: 'unavailable', why: 'network' }
    }
    if (c.signal?.aborted) return { kind: 'unavailable', why: 'cancelled' }
    const bad = isFailure(res) || !res.ok
    const retryable = bad && ((res as { retryable?: boolean }).retryable ?? false) && (res as { code?: string }).code !== 'rate_limited'
    if (!retryable) break
    await new Promise((r) => setTimeout(r, 1200))
  }
  if (isFailure(res) || !res.ok) return { kind: 'unavailable', why: isFailure(res) ? res.code : (res as { code: string }).code, message: (res as { message?: string }).message || undefined }
  const env = res.envelope
  if (env.status === 'needs_clarification') return { kind: 'ask', question: env.questions?.[0]?.question ?? 'Which one do you mean?' }
  const x = env.operate as ModelOperate | undefined
  if (env.status !== 'ok' || !x?.operations?.length) return { kind: 'none', message: env.summary ?? 'I could not find an operation in that message.' }
  if (x.operations.every((o) => o.type === 'add')) {
    const m = live.find((mm) => mm.name.toLowerCase() === x.operations[0].module.trim().toLowerCase()) ?? c.target
    if (!m) return { kind: 'none', message: 'I could not tell which module those records belong in. Type / and pick one.' }
    const ex: Extracted = { module: m.name, ignored: x.ignored ?? [], records: x.operations.filter((o) => o.module.trim().toLowerCase() === m.name.toLowerCase()).flatMap((o) => o.records) }
    return { kind: 'add_only', module: m, text: extractedToText(ex), notes: [...(env.assumptions ?? [])] }
  }
  return { kind: 'plan', plan: buildPlan(c.workspaceId, c.request, live, digest, x, env.summary ?? '', env.assumptions ?? []) }
}

/** Does this look like an operation rather than plain data? Used to decide between the data flow and the operations flow. */
export const OPERATION_WORDS = /\b(delete|remove|erase|rename|replace|change|update|edit|set|mark|move|send|e-?mail|mail|write to|tell|notify|description|note|meeting|meet|zoom|google meet|schedule|automation|auto-?reply|welcome email|follow-?up email)\b/i
