/**
 * Operation log and the destructive-change gate (pure core; the thin wiring lives in service/actions.ts and the store).
 *
 * Every applied operation set is logged with a reference to the version the existing history stored for it (the
 * compiler already snapshots the touched components before each commit and `undoVersion` restores them), so rollback is
 * "undo that version", never a second copy of the data. Anything that removes, deletes or archives needs an explicit
 * confirmation: it is reported as `requiresConfirmation` and the apply is blocked until the caller passes `confirmed`.
 */
export interface LoggedOp {
  op: string
  target: string
  moduleId?: string
  destructive: boolean
}

export interface ConfirmationItem {
  op: string
  target: string
  moduleId?: string
  reason: string
  /** records that exist in the affected module / field, when known */
  dataAtRisk?: number
  severity: 'medium' | 'high'
}

export interface OpLogEntry {
  id: string
  workspaceId: string
  at: string
  actor: string
  request: string
  kind: 'build' | 'patch'
  ops: LoggedOp[]
  status: 'applied' | 'blocked' | 'rolled_back' | 'failed'
  confirmed: boolean
  requiresConfirmation: ConfirmationItem[]
  /** the entry in the existing version history that can undo this (GeniusVersion.id) */
  versionId?: string
  revisionBefore?: string
  revisionAfter?: string
  decisionIds: string[]
  correlationId?: string
  rolledBackAt?: string
}

export const MAX_OPLOG = 100
const MAX_OPS_PER_ENTRY = 120

type PatchOpLike = { op: string; id?: string; moduleId?: string; mode?: string; changes?: { archive?: boolean }; module?: { id?: string }; field?: { id?: string }; relationship?: { id?: string }; form?: { id?: string }; view?: { id?: string }; workflow?: { id?: string }; dashboard?: { id?: string }; role?: { id?: string }; formula?: { id?: string }; pipeline?: { id?: string }; rule?: { moduleId?: string } }

const targetOf = (o: PatchOpLike): string => o.id ?? o.module?.id ?? o.field?.id ?? o.relationship?.id ?? o.form?.id ?? o.view?.id ?? o.workflow?.id ?? o.dashboard?.id ?? o.role?.id ?? o.formula?.id ?? o.pipeline?.id ?? o.rule?.moduleId ?? '?'

export interface ImpactProbe {
  /** number of records in a module, when the caller can tell */
  recordCount?: (moduleId: string) => number
  /** does any record hold a value for this field? */
  fieldHasData?: (moduleId: string, fieldId: string) => boolean
}

/**
 * Which operations of a patch are destructive and need the person's explicit yes. Pure: pass an `ImpactProbe` to attach
 * how much data is at stake. A remove with no information about data is treated as "may have data" and asks.
 */
export function confirmationsFor(ops: readonly PatchOpLike[], probe: ImpactProbe = {}): ConfirmationItem[] {
  const out: ConfirmationItem[] = []
  for (const o of ops) {
    const target = targetOf(o)
    if (o.op === 'remove_module') {
      const n = probe.recordCount?.(o.id ?? '')
      out.push({ op: o.op, target, reason: o.mode === 'delete' ? `Deletes module "${target}" and its configuration${n ? `; ${n} record(s) are kept in the trash` : ''}` : `Archives module "${target}"${n ? ` (${n} record(s) stay stored but disappear from the app)` : ''}`, dataAtRisk: n, severity: o.mode === 'delete' || (n ?? 0) > 0 ? 'high' : 'medium' })
    } else if (o.op === 'update_module' && o.changes?.archive === true) {
      const n = probe.recordCount?.(o.id ?? '')
      out.push({ op: o.op, target, reason: `Archives module "${target}"`, dataAtRisk: n, severity: (n ?? 0) > 0 ? 'high' : 'medium' })
    } else if (o.op === 'remove_field') {
      const has = probe.fieldHasData ? probe.fieldHasData(o.moduleId ?? '', o.id ?? '') : undefined
      if (has === false) continue
      out.push({ op: o.op, target: `${o.moduleId ?? '?'}.${target}`, moduleId: o.moduleId, reason: has ? `Removes field "${target}" that holds data in existing records` : `Removes field "${target}" (existing values may be lost)`, severity: has ? 'high' : 'medium' })
    } else if (o.op.startsWith('remove_')) {
      out.push({ op: o.op, target, moduleId: o.moduleId, reason: `Removes ${o.op.slice(7)} "${target}"`, severity: 'medium' })
    }
  }
  return out
}

/** Merge the op-level confirmations with the compiler's own `destructive` change flags (what will really be removed or replaced). */
export function mergeConfirmations(fromOps: ConfirmationItem[], changes: readonly { destructive?: boolean; kind: string; op: string; id: string; label: string; moduleId?: string }[] = []): ConfirmationItem[] {
  const out = [...fromOps]
  for (const c of changes) {
    if (!c.destructive) continue
    if (out.some((x) => x.target.endsWith(c.id) || x.reason.includes(c.id) || x.reason.includes(c.label))) continue
    out.push({ op: `${c.op}_${c.kind}`, target: c.id, moduleId: c.moduleId, reason: c.label, severity: 'medium' })
  }
  return out
}

export type GateResult = { ok: true } | { ok: false; code: 'confirmation_required'; requiresConfirmation: ConfirmationItem[]; message: string }

/** Block the apply unless every destructive item was explicitly confirmed. */
export function gateApply(items: ConfirmationItem[], confirmed: boolean): GateResult {
  if (!items.length || confirmed) return { ok: true }
  const head = items.slice(0, 3).map((i) => i.reason).join('; ')
  return { ok: false, code: 'confirmation_required', requiresConfirmation: items, message: `This change removes or archives things (${head}${items.length > 3 ? `; and ${items.length - 3} more` : ''}). Confirm explicitly to apply it. Nothing was changed.` }
}

/** The operations of a model payload as log lines: a patch lists its ops, a blueprint lists what it adds. */
export function opsOf(kind: 'build' | 'patch', raw: unknown): LoggedOp[] {
  const o = raw as Record<string, unknown> | null | undefined
  if (!o || typeof o !== 'object') return []
  if (kind === 'patch') {
    const ops = Array.isArray(o.ops) ? (o.ops as PatchOpLike[]) : []
    return ops.slice(0, MAX_OPS_PER_ENTRY).map((p) => ({ op: String(p.op), target: targetOf(p), moduleId: p.moduleId, destructive: String(p.op).startsWith('remove_') || (p.op === 'update_module' && p.changes?.archive === true) }))
  }
  const lines: LoggedOp[] = []
  const add = (op: string, list: unknown) => {
    for (const it of Array.isArray(list) ? (list as { id?: string }[]) : []) lines.push({ op, target: String(it?.id ?? '?'), destructive: false })
  }
  add('add_module', o.modules)
  add('add_relationship', o.relationships)
  add('add_form', o.forms)
  add('add_view', o.views)
  add('add_pipeline', o.pipelines)
  add('add_workflow', o.workflows)
  add('add_formula', o.formulas)
  add('add_dashboard', o.dashboards)
  add('add_role', o.roles)
  return lines.slice(0, MAX_OPS_PER_ENTRY)
}

export const appendEntry = (log: OpLogEntry[], e: OpLogEntry): OpLogEntry[] => [...log.filter((x) => x.id !== e.id), e].slice(-MAX_OPLOG)

export const markRolledBack = (log: OpLogEntry[], versionId: string, at: string): OpLogEntry[] => log.map((e) => (e.versionId === versionId && e.status === 'applied' ? { ...e, status: 'rolled_back' as const, rolledBackAt: at } : e))

/** Which existing version undoes a logged operation set. */
export function rollbackPlan(log: OpLogEntry[], entryId: string): { ok: true; versionId: string } | { ok: false; reason: string } {
  const e = log.find((x) => x.id === entryId)
  if (!e) return { ok: false, reason: 'No such operation in the log.' }
  if (e.status === 'rolled_back') return { ok: false, reason: 'Already rolled back.' }
  if (e.status !== 'applied' || !e.versionId) return { ok: false, reason: 'That operation was never applied, so there is nothing to undo.' }
  return { ok: true, versionId: e.versionId }
}
