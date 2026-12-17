import { canonicalJson, sha256Hex } from '../service/sha256'
import { effectiveRisk, isMutation, operationById, permitted, type PermissionMap, type Risk } from './operations'

/**
 * The Action Engine. One lifecycle for every change the assistant makes:
 *
 *   DRAFT -> AWAITING_APPROVAL -> APPROVED -> EXECUTING -> VERIFIED
 *   terminal: REJECTED, EXPIRED, SUPERSEDED, FAILED, PARTIALLY_APPLIED, CANCELLED
 *
 * - Pending actions live in a store (Postgres in production, see SupabaseActionStore), never only in Worker memory.
 * - Approval is bound to the canonical plan hash of the exact operation, targets and parameters, plus tenant, user and expiry.
 * - Every transition is a compare-and-set on the current status: two concurrent approvals cannot both win, and an executed
 *   action can never execute again.
 * - Execution re-checks permission and preconditions (record versions), applies, READS BACK, compares, journals, invalidates
 *   caches and reports exactly what happened, including partial success.
 */
export type ActionStatus = 'draft' | 'awaiting_approval' | 'approved' | 'executing' | 'verified' | 'rejected' | 'expired' | 'superseded' | 'failed' | 'partially_applied' | 'cancelled'

export const TERMINAL: ReadonlySet<ActionStatus> = new Set(['verified', 'rejected', 'expired', 'superseded', 'failed', 'partially_applied', 'cancelled'])

export const TRANSITIONS: Record<ActionStatus, ActionStatus[]> = {
  draft: ['awaiting_approval', 'cancelled', 'superseded'],
  awaiting_approval: ['approved', 'rejected', 'expired', 'superseded', 'cancelled'],
  approved: ['executing', 'expired', 'cancelled'],
  executing: ['verified', 'failed', 'partially_applied'],
  verified: [],
  rejected: [],
  expired: [],
  superseded: [],
  failed: [],
  partially_applied: [],
  cancelled: [],
}

export const canTransition = (from: ActionStatus, to: ActionStatus) => TRANSITIONS[from].includes(to)

export interface Owner {
  tenantId: string
  userId: string
}

export interface PendingAction {
  id: string
  tenantId: string
  userId: string
  conversationId: string
  operationId: string
  targetIds: string[]
  validatedParams: unknown
  canonicalPlanHash: string
  preconditions: Record<string, string>
  risk: Exclude<Risk, 'R0'>
  status: ActionStatus
  expiresAt: string
  idempotencyKey: string
  sourceMessageIds: string[]
  summary: string
  /** opaque one-time token the approval must present (stored hashed in the database) */
  approvalTokenHash: string
  supersedes?: string | null
  result?: ExecutionReport | null
  createdAt: string
  updatedAt: string
}

export interface JournalEntry {
  actionId: string
  tenantId: string
  userId: string
  operationId: string
  targetId: string
  before: unknown
  after: unknown
  at: string
}

export interface ApprovalRecord {
  actionId: string
  tenantId: string
  userId: string
  decision: 'approved' | 'rejected' | 'superseded' | 'expired'
  planHash: string
  via: 'button' | 'chat' | 'system'
  at: string
}

export interface ActionStore {
  insert(a: PendingAction): Promise<PendingAction>
  get(owner: Owner, id: string): Promise<PendingAction | null>
  findByIdempotencyKey(owner: Owner, key: string): Promise<PendingAction | null>
  listOpen(owner: Owner, conversationId: string): Promise<PendingAction[]>
  /** compare-and-set: only rows whose status is in `from` change; returns the new row or null when someone else won */
  transition(owner: Owner, id: string, from: ActionStatus[], to: ActionStatus, patch?: Partial<PendingAction>): Promise<PendingAction | null>
  recordApproval(r: ApprovalRecord): Promise<void>
  recordExecution(e: { actionId: string; tenantId: string; userId: string; idempotencyKey: string; status: ActionStatus; report: ExecutionReport | null; at: string }): Promise<void>
  journal(entries: JournalEntry[]): Promise<void>
}

// ---- canonical plan hash -------------------------------------------------------------------------------------------------

export interface PlanInput {
  tenantId: string
  userId: string
  conversationId: string
  operationId: string
  targetIds: string[]
  params: unknown
  preconditions?: Record<string, string>
}

/** The hash an approval binds to. Any material change (target, value, recipient, subject, time, trigger, condition, version) changes it. */
export function canonicalPlanHash(p: PlanInput): string {
  return sha256Hex(canonicalJson({ v: 2, tenant: p.tenantId, user: p.userId, conversation: p.conversationId, op: p.operationId, targets: [...p.targetIds].sort(), params: p.params ?? null, pre: p.preconditions ?? {} }))
}

const newId = () => (globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(16)}-${Math.random().toString(16).slice(2)}`)
const newToken = () => sha256Hex(`${newId()}:${newId()}:${Date.now()}`)

// ---- execution contract --------------------------------------------------------------------------------------------------

export interface UnitResult {
  targetId: string
  ok: boolean
  /** the value read back after the write (never the value the executor intended) */
  after?: unknown
  before?: unknown
  error?: string
  providerRef?: string
}

export interface Executor {
  /** current versions of the targets; a mismatch with the approved preconditions stops execution before any write */
  checkPreconditions?(a: PendingAction): Promise<{ ok: true } | { ok: false; changed: string[] }>
  apply(a: PendingAction): Promise<UnitResult[]>
  /** read every applied unit back from the source of truth and say whether it matches what was approved */
  readBack(a: PendingAction, applied: UnitResult[]): Promise<{ targetId: string; verified: boolean; actual?: unknown }[]>
  invalidate?(a: PendingAction): void | Promise<void>
}

export interface ExecutionReport {
  status: 'verified' | 'partially_applied' | 'failed'
  applied: number
  verified: number
  failed: number
  total: number
  units: (UnitResult & { verified: boolean })[]
  message: string
}

export type EngineResult<T> = { ok: true; value: T } | { ok: false; code: 'not_found' | 'unknown_operation' | 'invalid_params' | 'not_pending' | 'expired' | 'hash_mismatch' | 'token_mismatch' | 'already_decided' | 'permission_denied' | 'data_changed' | 'read_only'; message: string; action?: PendingAction }

export interface ProposeInput {
  conversationId: string
  operationId: string
  targetIds: string[]
  params: unknown
  preconditions?: Record<string, string>
  sourceMessageIds: string[]
  summary: string
  ttlMs?: number
  supersedes?: string | null
}

export const DEFAULT_TTL_MS = 30 * 60_000

export class ActionEngine {
  constructor(private store: ActionStore, private owner: Owner, private clock: () => Date = () => new Date()) {}

  private now() {
    return this.clock().toISOString()
  }

  /** Validate and persist a new pending action (or return the identical one already waiting: same idempotency key). */
  async propose(p: ProposeInput): Promise<EngineResult<PendingAction>> {
    const op = operationById(p.operationId)
    if (!op) return { ok: false, code: 'unknown_operation', message: `“${p.operationId}” is not a registered operation.` }
    if (!isMutation(op)) return { ok: false, code: 'read_only', message: 'Read-only operations run immediately and never wait for approval.' }
    const parsed = op.inputSchema.safeParse(p.params)
    if (!parsed.success) return { ok: false, code: 'invalid_params', message: `The plan is incomplete: ${parsed.error.issues.slice(0, 2).map((i) => `${i.path.join('.') || 'value'} ${i.message}`).join('; ')}.` }
    const plan: PlanInput = { ...this.owner, conversationId: p.conversationId, operationId: op.operationId, targetIds: p.targetIds, params: parsed.data, preconditions: p.preconditions }
    const hash = canonicalPlanHash(plan)
    const idempotencyKey = sha256Hex(`${this.owner.tenantId}:${p.conversationId}:${hash}`)
    const existing = await this.store.findByIdempotencyKey(this.owner, idempotencyKey)
    if (existing && existing.status === 'awaiting_approval' && Date.parse(existing.expiresAt) > this.clock().getTime()) return { ok: true, value: existing }
    const at = this.now()
    const risk = effectiveRisk(op, p.targetIds.length) as Exclude<Risk, 'R0'>
    const action: PendingAction = {
      id: newId(),
      ...this.owner,
      conversationId: p.conversationId,
      operationId: op.operationId,
      targetIds: [...p.targetIds],
      validatedParams: parsed.data,
      canonicalPlanHash: hash,
      preconditions: p.preconditions ?? {},
      risk,
      status: 'awaiting_approval',
      expiresAt: new Date(this.clock().getTime() + (p.ttlMs ?? DEFAULT_TTL_MS)).toISOString(),
      idempotencyKey: existing ? sha256Hex(`${idempotencyKey}:${at}`) : idempotencyKey,
      sourceMessageIds: p.sourceMessageIds,
      summary: p.summary.slice(0, 300),
      approvalTokenHash: '',
      supersedes: p.supersedes ?? null,
      result: null,
      createdAt: at,
      updatedAt: at,
    }
    const token = newToken()
    action.approvalTokenHash = sha256Hex(token)
    const saved = await this.store.insert(action)
    approvalTokens.set(saved.id, token)
    return { ok: true, value: saved }
  }

  /** The opaque one-time token for the preview card (kept only in this isolate; the store keeps its hash). */
  tokenFor(actionId: string): string | undefined {
    return approvalTokens.get(actionId)
  }

  async listOpen(conversationId: string): Promise<PendingAction[]> {
    const open = await this.store.listOpen(this.owner, conversationId)
    const now = this.clock().getTime()
    const live: PendingAction[] = []
    for (const a of open) {
      if (a.status === 'awaiting_approval' && Date.parse(a.expiresAt) <= now) {
        await this.expire(a)
        continue
      }
      live.push(a)
    }
    return live
  }

  private async expire(a: PendingAction) {
    const done = await this.store.transition(this.owner, a.id, ['awaiting_approval', 'approved'], 'expired', { updatedAt: this.now() })
    if (done) await this.store.recordApproval({ actionId: a.id, ...this.owner, decision: 'expired', planHash: a.canonicalPlanHash, via: 'system', at: this.now() })
  }

  /** Approve exactly the plan that was shown: the hash must match, the action must be waiting and not expired. */
  async approve(id: string, o: { planHash: string; token?: string; via?: 'button' | 'chat'; permissions?: PermissionMap }): Promise<EngineResult<PendingAction>> {
    const a = await this.store.get(this.owner, id)
    if (!a) return { ok: false, code: 'not_found', message: 'That action does not exist.' }
    if (a.status !== 'awaiting_approval') return { ok: false, code: 'already_decided', message: `That action is already ${a.status.replace('_', ' ')}.`, action: a }
    if (Date.parse(a.expiresAt) <= this.clock().getTime()) {
      await this.expire(a)
      return { ok: false, code: 'expired', message: 'That plan expired before it was approved. Ask again for a fresh preview.', action: a }
    }
    if (o.planHash !== a.canonicalPlanHash) return { ok: false, code: 'hash_mismatch', message: 'The plan changed after it was shown, so this approval does not apply. Review the new preview.', action: a }
    if (o.token !== undefined && sha256Hex(o.token) !== a.approvalTokenHash) return { ok: false, code: 'token_mismatch', message: 'This approval link is not valid for that action.', action: a }
    const op = operationById(a.operationId)
    if (!op) return { ok: false, code: 'unknown_operation', message: 'That operation is no longer available.' }
    if (!permitted(op, o.permissions)) return { ok: false, code: 'permission_denied', message: 'Your role does not allow this action.', action: a }
    const won = await this.store.transition(this.owner, id, ['awaiting_approval'], 'approved', { updatedAt: this.now() })
    if (!won) return { ok: false, code: 'already_decided', message: 'That action was already decided.', action: a }
    approvalTokens.delete(id)
    await this.store.recordApproval({ actionId: id, ...this.owner, decision: 'approved', planHash: a.canonicalPlanHash, via: o.via ?? 'button', at: this.now() })
    return { ok: true, value: won }
  }

  async reject(id: string, via: 'button' | 'chat' = 'button'): Promise<EngineResult<PendingAction>> {
    const a = await this.store.get(this.owner, id)
    if (!a) return { ok: false, code: 'not_found', message: 'That action does not exist.' }
    const won = await this.store.transition(this.owner, id, ['awaiting_approval', 'approved'], 'rejected', { updatedAt: this.now() })
    if (!won) return { ok: false, code: 'already_decided', message: `That action is already ${a.status.replace('_', ' ')}.`, action: a }
    approvalTokens.delete(id)
    await this.store.recordApproval({ actionId: id, ...this.owner, decision: 'rejected', planHash: a.canonicalPlanHash, via, at: this.now() })
    return { ok: true, value: won }
  }

  /** An amendment invalidates the old approval and creates a NEW pending action with its own hash. */
  async amend(id: string, next: Omit<ProposeInput, 'supersedes'>): Promise<EngineResult<{ old: PendingAction; next: PendingAction }>> {
    const old = await this.store.get(this.owner, id)
    if (!old) return { ok: false, code: 'not_found', message: 'That action does not exist.' }
    const superseded = await this.store.transition(this.owner, id, ['awaiting_approval', 'draft'], 'superseded', { updatedAt: this.now() })
    if (!superseded) return { ok: false, code: 'already_decided', message: `That action is already ${old.status.replace('_', ' ')}.`, action: old }
    approvalTokens.delete(id)
    await this.store.recordApproval({ actionId: id, ...this.owner, decision: 'superseded', planHash: old.canonicalPlanHash, via: 'chat', at: this.now() })
    const made = await this.propose({ ...next, supersedes: id })
    if (!made.ok) return made
    return { ok: true, value: { old: superseded, next: made.value } }
  }

  /** Execute an APPROVED action once: permission and preconditions again, apply, read back, compare, journal, invalidate. */
  async execute(id: string, ex: Executor, o: { permissions?: PermissionMap } = {}): Promise<EngineResult<ExecutionReport>> {
    const a = await this.store.get(this.owner, id)
    if (!a) return { ok: false, code: 'not_found', message: 'That action does not exist.' }
    if (a.status !== 'approved') {
      if (a.result) return { ok: true, value: a.result }
      return { ok: false, code: 'not_pending', message: a.status === 'awaiting_approval' ? 'That action has not been approved yet.' : `That action is already ${a.status.replace('_', ' ')}.`, action: a }
    }
    const op = operationById(a.operationId)
    if (!op) return { ok: false, code: 'unknown_operation', message: 'That operation is no longer available.' }
    if (!permitted(op, o.permissions)) {
      await this.store.transition(this.owner, id, ['approved'], 'cancelled', { updatedAt: this.now() })
      return { ok: false, code: 'permission_denied', message: 'Your role no longer allows this action, so nothing was changed.', action: a }
    }
    if (ex.checkPreconditions) {
      const pre = await ex.checkPreconditions(a)
      if (!pre.ok) {
        await this.store.transition(this.owner, id, ['approved'], 'cancelled', { updatedAt: this.now() })
        return { ok: false, code: 'data_changed', message: `The data changed after you approved it (${pre.changed.slice(0, 5).join(', ')}), so nothing was changed. Ask again for a fresh preview.`, action: a }
      }
    }
    const claimed = await this.store.transition(this.owner, id, ['approved'], 'executing', { updatedAt: this.now() })
    if (!claimed) {
      const now = await this.store.get(this.owner, id)
      if (now?.result) return { ok: true, value: now.result }
      return { ok: false, code: 'already_decided', message: 'That action is already running or finished.', action: now ?? a }
    }
    let units: UnitResult[] = []
    try {
      units = await ex.apply(claimed)
    } catch (e) {
      units = [{ targetId: claimed.targetIds[0] ?? '-', ok: false, error: e instanceof Error ? e.message.slice(0, 300) : 'failed' }]
    }
    const applied = units.filter((u) => u.ok)
    let checks: { targetId: string; verified: boolean; actual?: unknown }[] = []
    try {
      checks = applied.length ? await ex.readBack(claimed, applied) : []
    } catch {
      checks = applied.map((u) => ({ targetId: u.targetId, verified: false }))
    }
    const ok = new Set(checks.filter((c) => c.verified).map((c) => c.targetId))
    const report = summarise(claimed, units.map((u) => ({ ...u, verified: u.ok && ok.has(u.targetId), after: checks.find((c) => c.targetId === u.targetId)?.actual ?? u.after })))
    const final: ActionStatus = report.status
    await this.store.transition(this.owner, id, ['executing'], final, { result: report, updatedAt: this.now() })
    await this.store.recordExecution({ actionId: id, ...this.owner, idempotencyKey: claimed.idempotencyKey, status: final, report, at: this.now() })
    const journal = report.units.filter((u) => u.ok).map((u) => ({ actionId: id, ...this.owner, operationId: claimed.operationId, targetId: u.targetId, before: u.before ?? null, after: u.after ?? null, at: this.now() }))
    if (journal.length) await this.store.journal(journal)
    if (report.applied > 0) await ex.invalidate?.(claimed)
    return { ok: true, value: report }
  }
}

/** one-time approval tokens of this isolate; losing them on restart only means the preview is approved with its hash */
const approvalTokens = new Map<string, string>()

function summarise(a: PendingAction, units: (UnitResult & { verified: boolean })[]): ExecutionReport {
  const total = Math.max(units.length, a.targetIds.length || units.length)
  const applied = units.filter((u) => u.ok).length
  const verified = units.filter((u) => u.verified).length
  const failed = total - applied
  const status: ExecutionReport['status'] = verified === total && total > 0 ? 'verified' : applied === 0 ? 'failed' : 'partially_applied'
  const message =
    status === 'verified'
      ? `Done: ${a.summary}. I read ${total === 1 ? 'it' : `all ${total}`} back and ${total === 1 ? 'it matches' : 'they match'}.`
      : status === 'failed'
        ? `Nothing was changed: ${units.find((u) => u.error)?.error ?? 'the change did not go through'}.`
        : `Only part of it worked: ${applied} of ${total} applied, ${verified} confirmed by reading back${failed ? `, ${failed} not applied` : ''}. ${units.filter((u) => !u.verified).slice(0, 3).map((u) => `${u.targetId}: ${u.error ?? 'did not read back as approved'}`).join('; ')}`
  return { status, applied, verified, failed, total, units, message }
}

// ---- stores --------------------------------------------------------------------------------------------------------------

/** In-memory store with the same compare-and-set semantics as the database (tests and the browser fallback). */
export class MemoryActionStore implements ActionStore {
  rows = new Map<string, PendingAction>()
  approvals: ApprovalRecord[] = []
  executions: { actionId: string; idempotencyKey: string; status: ActionStatus; report: ExecutionReport | null }[] = []
  journalRows: JournalEntry[] = []

  private mine(o: Owner, a: PendingAction | undefined) {
    return a && a.tenantId === o.tenantId && a.userId === o.userId ? a : null
  }
  async insert(a: PendingAction) {
    if ([...this.rows.values()].some((r) => r.tenantId === a.tenantId && r.idempotencyKey === a.idempotencyKey)) throw new Error('duplicate idempotency key')
    this.rows.set(a.id, structuredClone(a))
    return structuredClone(a)
  }
  async get(o: Owner, id: string) {
    const a = this.mine(o, this.rows.get(id))
    return a ? structuredClone(a) : null
  }
  async findByIdempotencyKey(o: Owner, key: string) {
    const a = [...this.rows.values()].find((r) => r.idempotencyKey === key && r.tenantId === o.tenantId && r.userId === o.userId)
    return a ? structuredClone(a) : null
  }
  async listOpen(o: Owner, conversationId: string) {
    return [...this.rows.values()].filter((r) => this.mine(o, r) && r.conversationId === conversationId && (r.status === 'awaiting_approval' || r.status === 'approved')).sort((a, b) => a.createdAt.localeCompare(b.createdAt)).map((r) => structuredClone(r))
  }
  async transition(o: Owner, id: string, from: ActionStatus[], to: ActionStatus, patch: Partial<PendingAction> = {}) {
    const a = this.mine(o, this.rows.get(id))
    if (!a || !from.includes(a.status) || !canTransition(a.status, to)) return null
    Object.assign(a, patch, { status: to })
    return structuredClone(a)
  }
  async recordApproval(r: ApprovalRecord) {
    this.approvals.push(r)
  }
  async recordExecution(e: { actionId: string; idempotencyKey: string; status: ActionStatus; report: ExecutionReport | null }) {
    if (this.executions.some((x) => x.idempotencyKey === e.idempotencyKey)) throw new Error('duplicate execution')
    this.executions.push(e)
  }
  async journal(entries: JournalEntry[]) {
    this.journalRows.push(...entries)
  }
}

/** The subset of the Supabase query builder the store uses (ctx.admin in production; the test fake implements it too). */
interface Db {
  from(table: string): any
}

const toRow = (a: PendingAction) => ({
  id: a.id,
  tenant_id: a.tenantId,
  user_id: a.userId,
  conversation_id: a.conversationId,
  operation_id: a.operationId,
  target_ids: a.targetIds,
  validated_params: a.validatedParams,
  canonical_plan_hash: a.canonicalPlanHash,
  preconditions: a.preconditions,
  risk: a.risk,
  status: a.status,
  expires_at: a.expiresAt,
  idempotency_key: a.idempotencyKey,
  source_message_ids: a.sourceMessageIds,
  summary: a.summary,
  approval_token_hash: a.approvalTokenHash,
  supersedes: a.supersedes ?? null,
  result: a.result ?? null,
  created_at: a.createdAt,
  updated_at: a.updatedAt,
})
const fromRow = (r: Record<string, any>): PendingAction => ({
  id: r.id,
  tenantId: r.tenant_id,
  userId: r.user_id,
  conversationId: r.conversation_id,
  operationId: r.operation_id,
  targetIds: r.target_ids ?? [],
  validatedParams: r.validated_params,
  canonicalPlanHash: r.canonical_plan_hash,
  preconditions: r.preconditions ?? {},
  risk: r.risk,
  status: r.status,
  expiresAt: r.expires_at,
  idempotencyKey: r.idempotency_key,
  sourceMessageIds: r.source_message_ids ?? [],
  summary: r.summary ?? '',
  approvalTokenHash: r.approval_token_hash ?? '',
  supersedes: r.supersedes ?? null,
  result: r.result ?? null,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
})

/**
 * Postgres store (tables from 0350_genius_action_engine.sql) through the service-role client. Every query is scoped to the
 * verified tenant and user; transitions are conditional updates (`... where id = ? and status in (...)`), which Postgres
 * applies atomically per row, and a trigger rejects any transition the state machine does not allow.
 */
export class SupabaseActionStore implements ActionStore {
  constructor(private db: Db) {}

  private q(o: Owner) {
    return this.db.from('genius_pending_actions').select('*').eq('tenant_id', o.tenantId).eq('user_id', o.userId)
  }
  async insert(a: PendingAction) {
    const { data, error } = await this.db.from('genius_pending_actions').insert(toRow(a)).select('*').single()
    if (error) throw new Error(`pending action not saved: ${error.message}`)
    return fromRow(data)
  }
  async get(o: Owner, id: string) {
    const { data } = await this.q(o).eq('id', id).maybeSingle()
    return data ? fromRow(data) : null
  }
  async findByIdempotencyKey(o: Owner, key: string) {
    const { data } = await this.q(o).eq('idempotency_key', key).maybeSingle()
    return data ? fromRow(data) : null
  }
  async listOpen(o: Owner, conversationId: string) {
    const { data } = await this.q(o).eq('conversation_id', conversationId).in('status', ['awaiting_approval', 'approved']).order('created_at', { ascending: true }).limit(20)
    return ((data ?? []) as Record<string, any>[]).map(fromRow)
  }
  async transition(o: Owner, id: string, from: ActionStatus[], to: ActionStatus, patch: Partial<PendingAction> = {}) {
    const row: Record<string, unknown> = { status: to, updated_at: patch.updatedAt ?? new Date().toISOString() }
    if (patch.result !== undefined) row.result = patch.result
    const { data, error } = await this.db.from('genius_pending_actions').update(row).eq('id', id).eq('tenant_id', o.tenantId).eq('user_id', o.userId).in('status', from).select('*')
    if (error || !data?.length) return null
    return fromRow(data[0])
  }
  async recordApproval(r: ApprovalRecord) {
    await this.db.from('genius_action_approvals').insert({ action_id: r.actionId, tenant_id: r.tenantId, user_id: r.userId, decision: r.decision, plan_hash: r.planHash, via: r.via, created_at: r.at })
  }
  async recordExecution(e: { actionId: string; tenantId: string; userId: string; idempotencyKey: string; status: ActionStatus; report: ExecutionReport | null; at: string }) {
    const { error } = await this.db.from('genius_action_executions').insert({ action_id: e.actionId, tenant_id: e.tenantId, user_id: e.userId, idempotency_key: e.idempotencyKey, status: e.status, report: e.report, created_at: e.at })
    if (error && error.code === '23505') throw new Error('duplicate execution')
  }
  async journal(entries: JournalEntry[]) {
    for (const j of entries) await this.db.from('genius_change_journal').insert({ action_id: j.actionId, tenant_id: j.tenantId, user_id: j.userId, operation_id: j.operationId, target_id: j.targetId, before_value: j.before, after_value: j.after, created_at: j.at })
  }
}
