import type { Module, Role } from '#/types'
import { useSettingsStore } from '#/stores/settingsStore'
import { useUserStore } from '#/stores/userStore'
import { toast } from '#/utils/toast'
import { useUiStore } from '#/stores/uiStore'
import { checkPermission, classifyAction, type ProtectedAction } from './policy'
import { activityTracker } from './unusual'
import { writeAudit, type AuditEvent } from './audit'
import { notifyAdmins } from './adminNotify'
import { confirmSensitive, type ImpactLine } from './confirmStore'

/** The role of the person using the app right now (outside React). */
export function currentRole(): Role | undefined {
  const users = useUserStore.getState()
  const id = useSettingsStore.getState().settings.currentUserId
  const user = users.users.find((u) => u.id === id) ?? users.users[0]
  return users.roles.find((r) => r.id === user?.roleId)
}

export interface ProtectRequest {
  action: ProtectedAction
  /** records / recipients / rows */
  count?: number
  module?: Module
  /** dialog title, e.g. "Delete 12 deals?" */
  title: string
  confirmLabel?: string
  impact?: ImpactLine[]
  /** what the audit entry says; defaults to the title */
  summary?: string
  audit?: Partial<AuditEvent>
  /** force a confirmation even when the count is routine (e.g. a paid invoice) */
  forceConfirm?: boolean
  /** pass a role to check against; defaults to the current user's */
  role?: Role
}

export type ProtectOutcome<T> = { ok: true; result: T } | { ok: false; reason: 'denied' | 'cancelled' | 'failed'; message?: string }

/**
 * The one gate for protected actions: permission check -> (sensitive only) confirmation with impact summary and any
 * unusual-activity warning -> run -> audit log + admin notification. Routine actions run straight away with no dialog.
 */
export async function protect<T>(req: ProtectRequest, run: () => T | Promise<T>): Promise<ProtectOutcome<T>> {
  const role = req.role ?? currentRole()
  const perm = checkPermission(role, req.action, req.module)
  const count = req.count ?? 1
  if (!perm.allowed) {
    toast.warning('Not allowed', perm.reason)
    writeAudit({ action: `${req.action}.denied`, entity: req.audit?.entity ?? 'record', moduleId: req.module?.id, severity: 'notice', summary: `Blocked: ${req.summary ?? req.title} (${perm.reason})`, details: { count } })
    return { ok: false, reason: 'denied', message: perm.reason }
  }
  const cls = classifyAction({ action: req.action, count, module: req.module })
  const sensitive = cls.sensitive || !!req.forceConfirm
  const warning = sensitive ? activityTracker.check(req.action, count) : undefined
  if (sensitive) {
    const ok = await confirmSensitive({ title: req.title, reason: cls.reason, impact: req.impact, warning, permanent: cls.permanent, confirmLabel: req.confirmLabel, severity: cls.severity })
    if (!ok) return { ok: false, reason: 'cancelled' }
  }
  let result: T
  try {
    result = await run()
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e)
    toast.error('That did not work', message)
    return { ok: false, reason: 'failed', message }
  }
  activityTracker.record(req.action, count)
  if (cls.audit || warning || req.audit) {
    const entry = writeAudit({
      action: req.action,
      entity: 'record',
      moduleId: req.module?.id,
      severity: warning ? 'critical' : cls.severity,
      summary: req.summary ?? req.title.replace(/\?$/, ''),
      notifyAdmins: cls.notifyAdmins || !!warning,
      ...req.audit,
      details: { count, ...(warning ? { unusual: warning } : {}), ...(req.impact ? { impact: req.impact } : {}), ...req.audit?.details },
    })
    if (cls.notifyAdmins || warning) {
      const users = useUserStore.getState().users
      const actor = useSettingsStore.getState().settings.currentUserId
      notifyAdmins({
        title: warning ? 'Unusual activity' : req.summary ?? req.title.replace(/\?$/, ''),
        message: `${users.find((u) => u.id === actor)?.name ?? 'Someone'}: ${warning ?? cls.reason ?? req.title}`,
        severity: warning ? 'critical' : cls.severity,
        action: req.action,
        workspaceId: entry.workspaceId,
        actorId: actor,
        auditId: entry.id,
      })
    }
  }
  return { ok: true, result }
}

/** A toast with an Undo button. Returns the toast id. */
export function undoToast(title: string, undo: () => void, message?: string, durationMs = 8000): string {
  return useUiStore.getState().pushToast({ kind: 'success', title, message, duration: durationMs, action: { label: 'Undo', onClick: undo } })
}
