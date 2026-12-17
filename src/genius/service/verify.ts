import type { Change } from '../compiler/apply'
import type { ConfigModel } from '../config/model'

/**
 * Independent verification: after a commit, the configuration is read back from the stores (not from the handler's answer)
 * and every change the approved plan promised is checked against it.
 */
export type CheckResult = { change: Pick<Change, 'kind' | 'op' | 'id' | 'label'>; status: 'verified' | 'missing' | 'unexpected' | 'unverifiable'; evidence: string }
export interface Verification {
  status: 'SUCCESS' | 'PARTIAL_SUCCESS' | 'FAILURE'
  checked: number
  verified: number
  failed: CheckResult[]
  unverifiable: CheckResult[]
  results: CheckResult[]
  at: string
}

const byId = <T extends { id: string }>(xs: T[] | undefined, id: string) => (xs ?? []).find((x) => x.id === id)

function checkOne(c: Change, cfg: ConfigModel): CheckResult {
  const base = { kind: c.kind, op: c.op, id: c.id, label: c.label }
  const res = (status: CheckResult['status'], evidence: string): CheckResult => ({ change: base, status, evidence })
  let found: { id: string; archived?: boolean; enabled?: boolean } | undefined
  let known = true
  switch (c.kind) {
    case 'module': found = byId(cfg.modules, c.id); break
    case 'form': found = byId(cfg.forms as { id: string }[], c.id); break
    case 'view': found = byId(cfg.views as { id: string }[], c.id); break
    case 'workflow': found = byId(cfg.workflows as { id: string; enabled?: boolean }[], c.id); break
    case 'dashboard': found = byId(cfg.dashboards as { id: string }[], c.id); break
    case 'role': found = byId(cfg.roles as { id: string }[], c.id); break
    case 'field': {
      const m = c.moduleId ? byId(cfg.modules, c.moduleId) : undefined
      if (!m) return res(c.op === 'remove' || c.op === 'archive' ? 'verified' : 'missing', `module ${c.moduleId ?? '(none)'} is not in the saved configuration`)
      found = byId(m.fields as { id: string }[], c.id)
      break
    }
    // stored as fields of their module: a relationship is a field of type relationship, a calculation a field of type formula, a pipeline a stage field carrying its rules
    case 'relationship': case 'formula': case 'pipeline': {
      const m = c.moduleId ? byId(cfg.modules, c.moduleId) : undefined
      if (!m) return res(c.op === 'remove' ? 'verified' : 'missing', `module ${c.moduleId ?? '(none)'} is not in the saved configuration`)
      const f = (m.fields as { id: string; type?: string; pipeline?: unknown; relation?: unknown }[]).find((x) => x.id === c.id)
      const right = !f ? undefined : c.kind === 'relationship' ? (f.type === 'relationship' && !!f.relation ? f : undefined) : c.kind === 'formula' ? (f.type === 'formula' ? f : undefined) : (f.pipeline ? f : undefined)
      found = right ? { id: right.id } : undefined
      break
    }
    // a permission rule is stored on its module (module access, record scope, or a field's access) under the role's id
    case 'permission': {
      const m = c.moduleId ? (byId(cfg.modules, c.moduleId) as unknown as { permissions?: Record<string, unknown>; recordScope?: Record<string, unknown>; fields?: { permissions?: Record<string, unknown> }[] } | undefined) : undefined
      const roleId = c.id.split(':')[0]
      if (!m) return res(c.op === 'remove' ? 'verified' : 'missing', `module ${c.moduleId ?? '(none)'} is not in the saved configuration`)
      const stored = !!(m.permissions?.[roleId] || m.recordScope?.[roleId] || m.fields?.some((f) => f.permissions?.[roleId]))
      return stored ? res('verified', `the rule for ${roleId} is saved on its module`) : res('missing', `no rule for ${roleId} was found on its module`)
    }
    // data flows are stored by the Data Flow adapter, not in the configuration; the save reports its own result
    default: known = false
  }
  if (!known) return res('unverifiable', `no read-back check exists for ${c.kind} changes`)
  switch (c.op) {
    case 'add': case 'update': return found ? res('verified', `${c.kind} ${c.id} is saved`) : res('missing', `${c.kind} ${c.id} was not found after the change`)
    case 'remove': return found ? res('unexpected', `${c.kind} ${c.id} is still present`) : res('verified', `${c.kind} ${c.id} is gone`)
    case 'archive': return found?.archived ? res('verified', `${c.kind} ${c.id} is archived`) : res(found ? 'missing' : 'verified', found ? `${c.kind} ${c.id} is not archived` : `${c.kind} ${c.id} is gone`)
    case 'enable': case 'disable': {
      if (!found) return res('missing', `${c.kind} ${c.id} was not found`)
      const want = c.op === 'enable'
      return !!found.enabled === want ? res('verified', `${c.kind} ${c.id} is ${want ? 'on' : 'off'}`) : res('missing', `${c.kind} ${c.id} is ${found.enabled ? 'on' : 'off'}, expected ${want ? 'on' : 'off'}`)
    }
  }
}

export function verifyChanges(changes: Change[], cfg: ConfigModel, at = new Date().toISOString()): Verification {
  const results = changes.map((c) => checkOne(c, cfg))
  const checkable = results.filter((r) => r.status !== 'unverifiable')
  const failed = checkable.filter((r) => r.status !== 'verified')
  const verified = checkable.length - failed.length
  const status: Verification['status'] = failed.length === 0 ? 'SUCCESS' : verified === 0 ? 'FAILURE' : 'PARTIAL_SUCCESS'
  return { status, checked: checkable.length, verified, failed, unverifiable: results.filter((r) => r.status === 'unverifiable'), results, at }
}
