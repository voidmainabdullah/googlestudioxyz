import { canonicalJson, sha256Hex } from '../service/sha256'

/**
 * Event-driven automation (spec 10–12). A committed CRM change emits ONE canonical DomainEvent into an outbox in the same
 * transaction (SQL side: `genius_emit_event` in migration 0350); a dispatcher matches enabled workflows, evaluates conditions
 * against the event snapshot, and runs actions idempotently per (workflow, event). Workflows start disabled, have a dry run,
 * loop prevention, execution history, retry with backoff and a dead-letter queue. Provider-facing actions (email, calendar)
 * only ever report what the provider confirmed.
 */
export const TIMEZONE = 'Asia/Karachi'

export type EventType = 'record.created' | 'record.updated' | 'record.deleted' | 'record.restored' | 'field.changed'

export interface DomainEvent {
  eventId: string
  type: EventType
  tenantId: string
  moduleId: string
  recordId: string
  actorUserId: string | null
  occurredAt: string
  before: Record<string, unknown> | null
  after: Record<string, unknown> | null
  changedFields: string[]
  /** set when an automation action caused this change */
  causation?: { workflowId: string; executionId: string; depth: number }
  correlationId?: string
}

const eq = (a: unknown, b: unknown) => canonicalJson(a ?? null) === canonicalJson(b ?? null)

export function diffRecord(before: Record<string, unknown> | null, after: Record<string, unknown> | null): string[] {
  const keys = new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})])
  return [...keys].filter((k) => !eq(before?.[k], after?.[k])).sort()
}

/** The canonical event for a committed change; editing never produces `record.created`. A no-op update emits nothing. */
export function eventFor(change: { tenantId: string; moduleId: string; recordId: string; actorUserId: string | null; before: Record<string, unknown> | null; after: Record<string, unknown> | null; at: string; deleted?: boolean; restored?: boolean; causation?: DomainEvent['causation']; mutationId?: string }): DomainEvent | null {
  const type: EventType = change.deleted ? 'record.deleted' : change.restored ? 'record.restored' : change.before === null ? 'record.created' : 'record.updated'
  const changedFields = type === 'record.created' ? Object.keys(change.after ?? {}).sort() : diffRecord(change.before, change.after)
  if (type === 'record.updated' && !changedFields.length) return null
  const eventId = `evt_${sha256Hex(canonicalJson({ t: change.tenantId, r: change.recordId, ty: type, m: change.mutationId ?? change.at, a: change.after })).slice(0, 24)}`
  return { eventId, type, tenantId: change.tenantId, moduleId: change.moduleId, recordId: change.recordId, actorUserId: change.actorUserId, occurredAt: change.at, before: change.before, after: change.after, changedFields, causation: change.causation }
}

// ---- outbox -----------------------------------------------------------------------------------------------------------------

export interface OutboxRow {
  event: DomainEvent
  status: 'pending' | 'dispatched' | 'failed'
  attempts: number
}

export interface Outbox {
  append(e: DomainEvent): Promise<boolean>
  pending(limit: number): Promise<DomainEvent[]>
  markDispatched(eventId: string): Promise<void>
}

export class MemoryOutbox implements Outbox {
  rows = new Map<string, OutboxRow>()
  async append(e: DomainEvent) {
    if (this.rows.has(e.eventId)) return false
    this.rows.set(e.eventId, { event: e, status: 'pending', attempts: 0 })
    return true
  }
  async pending(limit: number) {
    return [...this.rows.values()].filter((r) => r.status === 'pending').slice(0, limit).map((r) => r.event)
  }
  async markDispatched(eventId: string) {
    const r = this.rows.get(eventId)
    if (r) r.status = 'dispatched'
  }
}

// ---- triggers and conditions ---------------------------------------------------------------------------------------------

export type Trigger =
  | { kind: 'record_created'; moduleId: string }
  | { kind: 'record_updated'; moduleId: string; fields?: string[] }
  | { kind: 'record_deleted'; moduleId: string }
  /** fires once when the record ENTERS the state: false -> true across this change */
  | { kind: 'field_transition'; moduleId: string; field: string; to?: unknown; from?: unknown }
  /** fires on create when the new record already satisfies the conditions */
  | { kind: 'initial_match'; moduleId: string }

export type Operator = 'eq' | 'neq' | 'gt' | 'gte' | 'lt' | 'lte' | 'contains' | 'not_contains' | 'empty' | 'not_empty' | 'in' | 'not_in' | 'changed' | 'changed_to' | 'changed_from'

export interface Leaf {
  field: string
  op: Operator
  value?: unknown
}

export interface Group {
  all?: Condition[]
  any?: Condition[]
  not?: Condition
}

export type Condition = Leaf | Group

export const MAX_CONDITION_DEPTH = 3
const isLeaf = (c: Condition): c is Leaf => typeof (c as Leaf).field === 'string'

export function conditionDepth(c: Condition | undefined): number {
  if (!c) return 0
  if (isLeaf(c)) return 1
  const kids = [...(c.all ?? []), ...(c.any ?? []), ...(c.not ? [c.not] : [])]
  return 1 + Math.max(0, ...kids.map(conditionDepth))
}

export type FieldTypes = Record<string, 'text' | 'number' | 'date' | 'boolean' | 'select' | 'multi'>

/** Typed validation: unknown fields, operators that do not fit the type, nesting deeper than the bound. */
export function validateCondition(c: Condition | undefined, types: FieldTypes): string[] {
  if (!c) return []
  const errs: string[] = []
  if (conditionDepth(c) > MAX_CONDITION_DEPTH + 1) errs.push(`conditions are nested deeper than ${MAX_CONDITION_DEPTH} groups`)
  const walk = (x: Condition) => {
    if (isLeaf(x)) {
      const t = types[x.field]
      if (!t) errs.push(`unknown field "${x.field}"`)
      else if (['gt', 'gte', 'lt', 'lte'].includes(x.op) && t !== 'number' && t !== 'date') errs.push(`"${x.op}" needs a number or date field, "${x.field}" is ${t}`)
      else if (['gt', 'gte', 'lt', 'lte'].includes(x.op) && t === 'number' && !Number.isFinite(Number(x.value))) errs.push(`"${x.field}" compares against a non-number`)
      return
    }
    if (!x.all && !x.any && !x.not) errs.push('empty condition group')
    ;[...(x.all ?? []), ...(x.any ?? []), ...(x.not ? [x.not] : [])].forEach(walk)
  }
  walk(c)
  return [...new Set(errs)]
}

const num = (v: unknown) => (typeof v === 'number' ? v : Date.parse(String(v)) || Number(v))
const empty = (v: unknown) => v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length)

function leafTrue(l: Leaf, after: Record<string, unknown>, before: Record<string, unknown> | null): boolean {
  const v = after[l.field]
  switch (l.op) {
    case 'eq': return eq(v, l.value) || String(v ?? '').toLowerCase() === String(l.value ?? '').toLowerCase()
    case 'neq': return !(eq(v, l.value) || String(v ?? '').toLowerCase() === String(l.value ?? '').toLowerCase())
    case 'gt': return num(v) > num(l.value)
    case 'gte': return num(v) >= num(l.value)
    case 'lt': return num(v) < num(l.value)
    case 'lte': return num(v) <= num(l.value)
    case 'contains': return Array.isArray(v) ? v.includes(l.value) : String(v ?? '').toLowerCase().includes(String(l.value ?? '').toLowerCase())
    case 'not_contains': return !(Array.isArray(v) ? v.includes(l.value) : String(v ?? '').toLowerCase().includes(String(l.value ?? '').toLowerCase()))
    case 'empty': return empty(v)
    case 'not_empty': return !empty(v)
    case 'in': return Array.isArray(l.value) && l.value.some((x) => eq(x, v))
    case 'not_in': return Array.isArray(l.value) && !l.value.some((x) => eq(x, v))
    case 'changed': return !!before && !eq(before[l.field], v)
    case 'changed_to': return !!before && !eq(before[l.field], v) && eq(v, l.value)
    case 'changed_from': return !!before && !eq(before[l.field], v) && eq(before[l.field], l.value)
  }
}

/** AND/OR/NOT over the event snapshot (never a re-read of a record that may have changed since). */
export function evaluate(c: Condition | undefined, after: Record<string, unknown>, before: Record<string, unknown> | null = null, depth = 0): boolean {
  if (!c) return true
  if (depth > MAX_CONDITION_DEPTH + 1) return false
  if (isLeaf(c)) return leafTrue(c, after, before)
  if (c.not && evaluate(c.not, after, before, depth + 1)) return false
  if (c.all && !c.all.every((x) => evaluate(x, after, before, depth + 1))) return false
  if (c.any && !c.any.some((x) => evaluate(x, after, before, depth + 1))) return false
  return true
}

/** Does this event fire this trigger? Transitions fire on entering the state, not while it merely stays qualified. */
export function triggerFires(t: Trigger, e: DomainEvent, conditions?: Condition): boolean {
  if (t.moduleId !== e.moduleId) return false
  switch (t.kind) {
    case 'record_created': return e.type === 'record.created'
    case 'record_deleted': return e.type === 'record.deleted'
    case 'record_updated': return e.type === 'record.updated' && (!t.fields?.length || t.fields.some((f) => e.changedFields.includes(f)))
    case 'initial_match': return e.type === 'record.created' && evaluate(conditions, e.after ?? {}, null)
    case 'field_transition': {
      if (e.type !== 'record.updated' && e.type !== 'record.created') return false
      const now = e.after?.[t.field]
      const was = e.before?.[t.field]
      const matchesNow = t.to === undefined ? !empty(now) : eq(now, t.to)
      const matchedBefore = e.before === null ? false : t.to === undefined ? !empty(was) : eq(was, t.to)
      const fromOk = t.from === undefined || eq(was, t.from)
      return matchesNow && !matchedBefore && fromOk && (e.type === 'record.updated' ? e.changedFields.includes(t.field) : false)
    }
  }
}

// ---- dynamic field mapping -------------------------------------------------------------------------------------------------

/** "{{record.name}}" / "{{before.stage}}" / "{{actor}}" from the event snapshot; unknown paths stay visible as missing. */
export function renderTemplate(tpl: string, e: DomainEvent): { text: string; missing: string[] } {
  const missing: string[] = []
  const text = tpl.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_, path: string) => {
    const [root, ...rest] = path.split('.')
    const src: Record<string, unknown> | null = root === 'record' ? e.after : root === 'before' ? e.before : root === 'event' ? (e as unknown as Record<string, unknown>) : null
    const v = root === 'actor' ? e.actorUserId : rest.reduce<unknown>((acc, k) => (acc && typeof acc === 'object' ? (acc as Record<string, unknown>)[k] : undefined), src)
    if (v === undefined || v === null) {
      missing.push(path)
      return ''
    }
    return String(v)
  })
  return { text, missing }
}

// ---- workflows --------------------------------------------------------------------------------------------------------------

export type WorkflowAction =
  | { kind: 'update_field'; field: string; value: unknown }
  | { kind: 'create_task'; title: string; dueInDays?: number }
  | { kind: 'send_email'; to: string; subject: string; body: string }
  | { kind: 'schedule_meeting'; title: string; attendee: string; durationMinutes: number }
  | { kind: 'notify'; message: string }

export interface Workflow {
  id: string
  tenantId: string
  name: string
  enabled: boolean
  trigger: Trigger
  conditions?: Condition
  actions: WorkflowAction[]
  maxRetries: number
  version: number
}

/** A new workflow from a plan: always disabled until the person activates it (an R3 action with its own approval). */
export function draftWorkflow(w: Omit<Workflow, 'enabled' | 'maxRetries' | 'version'> & Partial<Pick<Workflow, 'maxRetries'>>): Workflow {
  return { ...w, enabled: false, maxRetries: w.maxRetries ?? 3, version: 1 }
}

export function validateWorkflow(w: Workflow, types: FieldTypes, all: Workflow[] = []): string[] {
  const errs = [...validateCondition(w.conditions, types)]
  if (!w.actions.length) errs.push('a workflow needs at least one action')
  if (w.trigger.kind === 'field_transition' && !types[w.trigger.field]) errs.push(`unknown trigger field "${w.trigger.field}"`)
  for (const a of w.actions) if (a.kind === 'update_field' && !types[a.field]) errs.push(`unknown field "${a.field}" in an update action`)
  const loop = detectLoops([...all.filter((x) => x.id !== w.id), w])
  if (loop.length) errs.push(`these workflows would trigger each other in a loop: ${loop.join(' -> ')}`)
  return errs
}

/** Static loop check: a workflow whose update actions can fire itself or another workflow that fires it back. */
export function detectLoops(ws: Workflow[]): string[] {
  const writes = (w: Workflow) => w.actions.filter((a): a is Extract<WorkflowAction, { kind: 'update_field' }> => a.kind === 'update_field').map((a) => a.field)
  const firesOn = (w: Workflow, fields: string[]) => w.trigger.kind === 'record_updated' ? (!w.trigger.fields?.length ? fields.length > 0 : w.trigger.fields.some((f) => fields.includes(f))) : w.trigger.kind === 'field_transition' ? fields.includes(w.trigger.field) : false
  const edges = new Map(ws.map((w) => [w.id, ws.filter((x) => x.trigger.moduleId === w.trigger.moduleId && firesOn(x, writes(w))).map((x) => x.id)]))
  const seen = new Set<string>()
  const path: string[] = []
  const dfs = (id: string): string[] | null => {
    if (path.includes(id)) return [...path.slice(path.indexOf(id)), id]
    if (seen.has(id)) return null
    seen.add(id)
    path.push(id)
    for (const n of edges.get(id) ?? []) { const c = dfs(n); if (c) return c }
    path.pop()
    return null
  }
  for (const w of ws) { const c = dfs(w.id); if (c) return c.map((id) => ws.find((x) => x.id === id)?.name ?? id) }
  return []
}

export const MAX_AUTOMATION_DEPTH = 3

// ---- providers (honesty contracts) ----------------------------------------------------------------------------------------

export type EmailOutcome =
  | { status: 'sent'; providerMessageId: string }
  | { status: 'queued'; providerMessageId?: string }
  | { status: 'failed'; error: string }
  | { status: 'not_configured' }

export interface EmailProvider {
  send(m: { to: string; subject: string; body: string; idempotencyKey: string }): Promise<EmailOutcome>
}

/** The only sentence the assistant may say about an email: "sent" requires a provider message id. */
export function describeEmail(o: EmailOutcome, to: string): string {
  switch (o.status) {
    case 'sent': return o.providerMessageId ? `Email sent to ${to} (provider id ${o.providerMessageId}).` : `The provider did not confirm the email to ${to}, so I can't say it was sent.`
    case 'queued': return `The email to ${to} is queued with the provider; it has not been confirmed as delivered yet.`
    case 'failed': return `The email to ${to} was NOT sent: ${o.error}.`
    case 'not_configured': return `No email provider is connected, so nothing was sent to ${to}. I can draft it for you instead.`
  }
}

export interface Slot {
  start: string
  end: string
}

export type CalendarOutcome =
  | { status: 'scheduled'; eventId: string; start: string; end: string; timezone: string }
  | { status: 'unknown'; idempotencyKey: string }
  | { status: 'failed'; error: string }
  | { status: 'not_configured' }

export interface CalendarProvider {
  freeBusy(from: string, to: string, timezone: string): Promise<{ busy: Slot[] } | null>
  createEvent(e: { title: string; attendee: string; start: string; end: string; timezone: string; idempotencyKey: string }): Promise<CalendarOutcome>
  getEvent(eventId: string): Promise<{ eventId: string; start: string; end: string } | null>
  findByIdempotencyKey?(key: string): Promise<{ eventId: string; start: string; end: string } | null>
}

/** Free slots ONLY from the provider's free/busy answer; when availability is unknown, there are no slots (never invented). */
export async function availableSlots(p: CalendarProvider | null, from: string, to: string, minutes: number, timezone = TIMEZONE): Promise<{ known: boolean; slots: Slot[] }> {
  if (!p) return { known: false, slots: [] }
  const fb = await p.freeBusy(from, to, timezone).catch(() => null)
  if (!fb) return { known: false, slots: [] }
  const busy = [...fb.busy].sort((a, b) => a.start.localeCompare(b.start))
  const slots: Slot[] = []
  let cursor = Date.parse(from)
  const end = Date.parse(to)
  const step = minutes * 60_000
  for (const b of [...busy, { start: to, end: to }]) {
    const bs = Date.parse(b.start)
    while (cursor + step <= Math.min(bs, end)) {
      slots.push({ start: new Date(cursor).toISOString(), end: new Date(cursor + step).toISOString() })
      cursor += step
    }
    cursor = Math.max(cursor, Date.parse(b.end))
  }
  return { known: true, slots }
}

/** Create, then read the event back; a timeout is reconciled by idempotency key before anyone retries (no duplicates). */
export async function scheduleMeeting(p: CalendarProvider | null, m: { title: string; attendee: string; start: string; end: string; idempotencyKey: string; timezone?: string }): Promise<CalendarOutcome> {
  if (!p) return { status: 'not_configured' }
  const timezone = m.timezone ?? TIMEZONE
  let out: CalendarOutcome
  try {
    out = await p.createEvent({ ...m, timezone })
  } catch {
    out = { status: 'unknown', idempotencyKey: m.idempotencyKey }
  }
  if (out.status === 'unknown' && p.findByIdempotencyKey) {
    const found = await p.findByIdempotencyKey(m.idempotencyKey).catch(() => null)
    if (found) return { status: 'scheduled', eventId: found.eventId, start: found.start, end: found.end, timezone }
  }
  if (out.status !== 'scheduled') return out
  const back = await p.getEvent(out.eventId).catch(() => null)
  if (!back) return { status: 'unknown', idempotencyKey: m.idempotencyKey }
  return { status: 'scheduled', eventId: back.eventId, start: back.start, end: back.end, timezone }
}

export function describeMeeting(o: CalendarOutcome, title: string): string {
  switch (o.status) {
    case 'scheduled': return `"${title}" is on the calendar (event ${o.eventId}), ${o.start} (${o.timezone}).`
    case 'unknown': return `I couldn't confirm whether "${title}" was created; I'll check before retrying so it isn't booked twice.`
    case 'failed': return `"${title}" was NOT scheduled: ${o.error}.`
    case 'not_configured': return `No calendar is connected, so "${title}" was not scheduled.`
  }
}

// ---- dispatcher -----------------------------------------------------------------------------------------------------------

export interface ActionContext {
  event: DomainEvent
  workflow: Workflow
  executionId: string
  idempotencyKey: string
  depth: number
}

export type ActionRunner = (a: WorkflowAction, ctx: ActionContext) => Promise<{ ok: boolean; detail: string; externalId?: string; retryable?: boolean }>

export interface WorkflowExecution {
  executionId: string
  workflowId: string
  eventId: string
  idempotencyKey: string
  status: 'skipped' | 'succeeded' | 'failed' | 'retrying' | 'dead_letter' | 'dry_run'
  attempts: number
  steps: { action: WorkflowAction['kind']; ok: boolean; detail: string; externalId?: string }[]
  reason?: string
  nextAttemptAt?: string
  startedAt: string
  finishedAt?: string
}

export const backoffMs = (attempt: number) => Math.min(60_000 * 2 ** (attempt - 1), 3_600_000)

export class Dispatcher {
  executions = new Map<string, WorkflowExecution>()
  deadLetter: WorkflowExecution[] = []

  constructor(private workflows: () => Workflow[], private run: ActionRunner, private clock: () => Date = () => new Date()) {}

  static keyFor(workflowId: string, eventId: string) {
    return `wf:${workflowId}:${eventId}`
  }

  /** Which enabled workflows does this event start, and which does it skip (with the reason)? */
  match(e: DomainEvent): { workflow: Workflow; fires: boolean; reason?: string }[] {
    return this.workflows().filter((w) => w.tenantId === e.tenantId).map((w) => {
      if (!w.enabled) return { workflow: w, fires: false, reason: 'disabled' }
      if ((e.causation?.depth ?? 0) >= MAX_AUTOMATION_DEPTH) return { workflow: w, fires: false, reason: 'automation_depth_limit' }
      if (e.causation?.workflowId === w.id) return { workflow: w, fires: false, reason: 'self_triggered' }
      if (!triggerFires(w.trigger, e, w.conditions)) return { workflow: w, fires: false, reason: 'trigger_not_matched' }
      if (!evaluate(w.conditions, e.after ?? {}, e.before)) return { workflow: w, fires: false, reason: 'conditions_false' }
      return { workflow: w, fires: true }
    })
  }

  /** Run every matching workflow once for this event; re-dispatching the same event is a no-op per workflow. */
  async dispatch(e: DomainEvent): Promise<WorkflowExecution[]> {
    const out: WorkflowExecution[] = []
    for (const m of this.match(e)) {
      if (!m.fires) continue
      const key = Dispatcher.keyFor(m.workflow.id, e.eventId)
      const prior = this.executions.get(key)
      if (prior && prior.status !== 'retrying') { out.push(prior); continue }
      out.push(await this.attempt(m.workflow, e, prior))
    }
    return out
  }

  private async attempt(w: Workflow, e: DomainEvent, prior?: WorkflowExecution): Promise<WorkflowExecution> {
    const key = Dispatcher.keyFor(w.id, e.eventId)
    const ex: WorkflowExecution = prior ?? { executionId: `wfx_${sha256Hex(key).slice(0, 16)}`, workflowId: w.id, eventId: e.eventId, idempotencyKey: key, status: 'retrying', attempts: 0, steps: [], startedAt: this.clock().toISOString() }
    ex.attempts++
    const done = new Set(ex.steps.flatMap((s, i) => (s?.ok ? [i] : [])))
    const steps = [...ex.steps]
    let failed: { detail: string; retryable: boolean } | null = null
    for (let i = 0; i < w.actions.length; i++) {
      if (done.has(i)) continue
      const a = w.actions[i]
      const r = await this.run(a, { event: e, workflow: w, executionId: ex.executionId, idempotencyKey: `${key}:${i}`, depth: (e.causation?.depth ?? 0) + 1 }).catch((err: unknown) => ({ ok: false, detail: err instanceof Error ? err.message : String(err), retryable: true }))
      steps[i] = { action: a.kind, ok: r.ok, detail: r.detail, externalId: 'externalId' in r ? r.externalId : undefined }
      if (!r.ok) { failed = { detail: r.detail, retryable: r.retryable !== false }; break }
    }
    ex.steps = steps
    if (!failed) ex.status = 'succeeded'
    else if (failed.retryable && ex.attempts < w.maxRetries) {
      ex.status = 'retrying'
      ex.nextAttemptAt = new Date(this.clock().getTime() + backoffMs(ex.attempts)).toISOString()
    } else {
      ex.status = 'dead_letter'
      ex.reason = failed.detail
      this.deadLetter.push(ex)
    }
    if (ex.status !== 'retrying') ex.finishedAt = this.clock().toISOString()
    this.executions.set(key, ex)
    return ex
  }

  /** Re-run a dead-lettered execution (an explicit, audited replay); succeeded steps are not repeated. */
  async replay(executionId: string, e: DomainEvent): Promise<WorkflowExecution | null> {
    const ex = this.deadLetter.find((x) => x.executionId === executionId)
    const w = ex ? this.workflows().find((x) => x.id === ex.workflowId) : undefined
    if (!ex || !w) return null
    this.deadLetter = this.deadLetter.filter((x) => x !== ex)
    ex.status = 'retrying'
    ex.attempts = 0
    return this.attempt({ ...w, maxRetries: Math.max(w.maxRetries, 1) }, e, ex)
  }

  /** What WOULD happen for this event, with nothing executed; works on disabled workflows too. */
  dryRun(w: Workflow, e: DomainEvent): { fires: boolean; reason?: string; actions: { kind: WorkflowAction['kind']; preview: string; missing: string[] }[] } {
    const fires = triggerFires(w.trigger, e, w.conditions) && evaluate(w.conditions, e.after ?? {}, e.before)
    const reason = !triggerFires(w.trigger, e, w.conditions) ? 'trigger_not_matched' : !fires ? 'conditions_false' : undefined
    const actions = w.actions.map((a) => {
      const parts = a.kind === 'send_email' ? [a.to, a.subject, a.body] : a.kind === 'create_task' ? [a.title] : a.kind === 'notify' ? [a.message] : a.kind === 'schedule_meeting' ? [a.title, a.attendee] : [String(a.value)]
      const rendered = parts.map((p) => renderTemplate(p, e))
      return { kind: a.kind, preview: rendered.map((r) => r.text).join(' | '), missing: rendered.flatMap((r) => r.missing) }
    })
    return { fires, reason, actions }
  }
}
