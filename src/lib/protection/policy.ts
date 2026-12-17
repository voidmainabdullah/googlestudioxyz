import type { Module, PermissionKey, Role } from '#/types'
import { can, canModule } from '#/genius/permissions/policy'

/**
 * Which actions are sensitive, and what a role needs to run them. Pure: no stores, so the UI, tests and other modules all
 * get the same answer. Routine actions (one record to the trash, an edit, a small export) are never sensitive: they run
 * at once and offer Undo instead of a question.
 */
export type ProtectedAction =
  | 'delete'
  | 'permanent_delete'
  | 'bulk_edit'
  | 'modify_paid_invoice'
  | 'message'
  | 'financial_change'
  | 'permission_change'
  | 'export'
  | 'disconnect_integration'

export type Severity = 'info' | 'notice' | 'warning' | 'critical'

export interface ActionInput {
  action: ProtectedAction
  /** how many records / recipients / rows it touches */
  count?: number
  /** the module the records belong to (module-level permission overrides apply) */
  module?: Module
}

export interface Classification {
  sensitive: boolean
  /** cannot be undone: a typed confirmation is asked as well */
  permanent: boolean
  severity: Severity
  /** short reason shown in the dialog ("Deletes 12 records at once") */
  reason?: string
  /** written to the audit log even when it is routine */
  audit: boolean
  /** owners / admins hear about it */
  notifyAdmins: boolean
}

/** Counts at or above which an action stops being routine. */
export const THRESHOLDS = {
  bulkDelete: 2,
  bulkEdit: 25,
  bulkMessage: 10,
  largeExport: 500,
} as const

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

export function classifyAction({ action, count = 1 }: ActionInput): Classification {
  const routine: Classification = { sensitive: false, permanent: false, severity: 'info', audit: false, notifyAdmins: false }
  switch (action) {
    case 'delete':
      return count >= THRESHOLDS.bulkDelete
        ? { sensitive: true, permanent: false, severity: 'warning', reason: `Moves ${plural(count, 'record')} to the trash at once`, audit: true, notifyAdmins: count >= 25 }
        : { ...routine, audit: false }
    case 'permanent_delete':
      return { sensitive: true, permanent: true, severity: 'critical', reason: `Permanently deletes ${plural(count, 'record')}. This cannot be undone`, audit: true, notifyAdmins: true }
    case 'bulk_edit':
      return count >= THRESHOLDS.bulkEdit
        ? { sensitive: true, permanent: false, severity: 'notice', reason: `Changes ${plural(count, 'record')} at once`, audit: true, notifyAdmins: false }
        : { ...routine, audit: count > 1 }
    case 'modify_paid_invoice':
      return { sensitive: true, permanent: false, severity: 'warning', reason: 'Changes an invoice that is already paid', audit: true, notifyAdmins: true }
    case 'message':
      return count >= THRESHOLDS.bulkMessage
        ? { sensitive: true, permanent: true, severity: 'warning', reason: `Sends a message to ${plural(count, 'recipient')}. Sent messages cannot be recalled`, audit: true, notifyAdmins: count >= 100 }
        : routine
    case 'financial_change':
      return { sensitive: true, permanent: false, severity: 'warning', reason: 'Changes financial data', audit: true, notifyAdmins: false }
    case 'permission_change':
      return { sensitive: true, permanent: false, severity: 'warning', reason: 'Changes who can see or do what', audit: true, notifyAdmins: true }
    case 'export':
      return count >= THRESHOLDS.largeExport
        ? { sensitive: true, permanent: false, severity: 'notice', reason: `Exports ${plural(count, 'record')} out of the CRM`, audit: true, notifyAdmins: count >= 5000 }
        : routine
    case 'disconnect_integration':
      return { sensitive: true, permanent: false, severity: 'warning', reason: 'Stops syncing with a connected service. Existing CRM data is kept', audit: true, notifyAdmins: true }
  }
}

/** The role permission each action needs (module overrides still apply for record actions). */
export const ACTION_PERMISSION: Record<ProtectedAction, { key: PermissionKey; module?: 'view' | 'create' | 'edit' | 'delete' }> = {
  delete: { key: 'deleteRecords', module: 'delete' },
  permanent_delete: { key: 'deleteRecords', module: 'delete' },
  bulk_edit: { key: 'editRecords', module: 'edit' },
  modify_paid_invoice: { key: 'editRecords', module: 'edit' },
  message: { key: 'editRecords' },
  financial_change: { key: 'editRecords', module: 'edit' },
  permission_change: { key: 'accessSettings' },
  export: { key: 'exportData' },
  disconnect_integration: { key: 'accessSettings' },
}

export interface PermissionCheck {
  allowed: boolean
  reason?: string
}

const ACTION_LABEL: Record<ProtectedAction, string> = {
  delete: 'delete records',
  permanent_delete: 'permanently delete records',
  bulk_edit: 'edit records',
  modify_paid_invoice: 'change paid invoices',
  message: 'send messages',
  financial_change: 'change financial data',
  permission_change: 'change permissions',
  export: 'export data',
  disconnect_integration: 'disconnect integrations',
}

/** The shared permission check: one answer for every module that runs a protected action. */
export function checkPermission(role: Role | undefined, action: ProtectedAction, module?: Module): PermissionCheck {
  if (!role) return { allowed: false, reason: 'You are not signed in to this workspace.' }
  const need = ACTION_PERMISSION[action]
  const ok = need.module && module ? canModule(role, module, need.module) : can(role, need.key)
  return ok ? { allowed: true } : { allowed: false, reason: `Your role (${role.name}) may not ${ACTION_LABEL[action]}${module ? ` in ${module.name}` : ''}.` }
}
