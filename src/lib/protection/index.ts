/**
 * Smart protection, shared by every module.
 *
 *   protect(request, run)      permission check -> confirmation for sensitive actions only -> run -> audit + admin notice
 *   checkPermission / useProtection   the one permission answer for protected actions
 *   classifyAction             is it sensitive / permanent, and how severe
 *   confirmSensitive / ConfirmSensitiveAction / ProtectionHost   the impact-summary dialog
 *   softDeleteRecords / restoreRecords / purgeRecords / bulkEditRecords / guardExport   record helpers with undo
 *   undoToast                  a toast with an Undo button
 *   writeAudit                 audit log (activity history + crm_audit_events)
 *   notifyAdmins / onAdminNotification   admin notification hook
 *   activityTracker            unusual-activity warnings
 */
export { classifyAction, checkPermission, THRESHOLDS, ACTION_PERMISSION, type ProtectedAction, type Severity, type Classification, type PermissionCheck, type ActionInput } from './policy'
export { createActivityTracker, activityTracker, UNUSUAL_RULES, type ActivityTracker, type UnusualRule } from './unusual'
export { writeAudit, useAuditStore, AUDIT_MIGRATION, type AuditEvent, type AuditEntry } from './audit'
export { notifyAdmins, onAdminNotification, useAdminNotices, type AdminNotice, type AdminNoticeHandler } from './adminNotify'
export { confirmSensitive, useSensitiveConfirm, type ImpactLine, type SensitiveConfirmOptions } from './confirmStore'
export { ConfirmSensitiveAction, ProtectionHost } from './ConfirmSensitiveAction'
export { protect, undoToast, currentRole, type ProtectRequest, type ProtectOutcome } from './guard'
export { softDeleteRecords, restoreRecords, purgeRecords, bulkEditRecords, guardExport, recordImpact } from './records'
export { useProtection } from './useProtection'
