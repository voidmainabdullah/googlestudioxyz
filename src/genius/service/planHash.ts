import type { Proposal } from '../state/types'
import { useSettingsStore } from '#/stores/settingsStore'
import { canonicalJson, sha256Hex } from './sha256'

export { canonicalJson, sha256Hex }

/** The signed-in user an approval belongs to. It is part of every hash, so one person's approval cannot be replayed by another. */
const approver = (): string => useSettingsStore.getState().settings.currentUserId ?? ''

/**
 * Plan-hash binding for Review & Apply. The hash covers everything that decides what an apply will do: the kind, the
 * revision it was designed against, the design/operations themselves and the destination. The application computes it;
 * the model never supplies it. A user's approval carries the hash they reviewed, and apply refuses any other plan.
 */

type Hashable = Pick<Proposal, 'kind' | 'baseRevision' | 'blueprint' | 'patch' | 'changes' | 'destination' | 'workspaceId'>

/** The hash of exactly what applying this proposal would do. */
export function computePlanHash(p: Hashable): string {
  return sha256Hex(canonicalJson({ v: 1, user: approver(), kind: p.kind, workspace: p.workspaceId, base: p.baseRevision, blueprint: p.blueprint ?? null, patch: p.patch ?? null, changes: p.changes ?? [], destination: p.destination ?? null }))
}

export type ApprovalCheck = { ok: true } | { ok: false; error: string }

/** An approval is valid only for the exact plan that was reviewed. Any edit to the plan changes the hash and voids it. */
export function checkApproval(p: Hashable, approvedPlanHash: string | undefined): ApprovalCheck {
  if (typeof approvedPlanHash !== 'string' || !/^[0-9a-f]{64}$/.test(approvedPlanHash)) {
    return { ok: false, error: 'This change needs your approval of the exact plan. Review it and apply it again. Nothing was changed.' }
  }
  if (approvedPlanHash === computePlanHash(p)) return { ok: true }
  return { ok: false, error: 'The plan changed after you reviewed it, so your approval no longer applies. Review the updated plan and apply it again. Nothing was changed.' }
}

type ConfigPlan = { workspaceId: string; kind: string; body: unknown; entity?: string }

/** Hash of a calculation, rule or dashboard draft: what exactly confirming it would save. */
export function configPlanHash(d: ConfigPlan): string {
  return sha256Hex(canonicalJson({ v: 1, user: approver(), workspace: d.workspaceId, kind: d.kind, entity: d.entity ?? null, body: d.body }))
}

/** The approval must be the hash stamped at draft time, and the draft must still hash to it (a body edited after review is refused). */
export function checkConfigApproval(d: ConfigPlan & { planHash?: string }, approvedPlanHash: string | undefined): ApprovalCheck {
  if (typeof approvedPlanHash !== 'string' || !/^[0-9a-f]{64}$/.test(approvedPlanHash)) {
    return { ok: false, error: 'This change needs your approval of the exact plan. Review it and confirm again. Nothing was saved.' }
  }
  if (approvedPlanHash !== d.planHash || approvedPlanHash !== configPlanHash(d)) {
    return { ok: false, error: 'The plan changed after you reviewed it, so your approval no longer applies. Review the updated plan and confirm again. Nothing was saved.' }
  }
  return { ok: true }
}
