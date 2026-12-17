import type { PermissionKey } from '#/types'

/**
 * Workspace roles and permissions, mirrored from supabase/migrations/0450_workspaces.sql (the database is the authority and
 * re-checks every call; this copy lets the UI hide what a role cannot do). tests/crm-permissions.test.ts fails if the two drift.
 */
export const WORKSPACE_ROLES = ['owner', 'admin', 'manager', 'member', 'viewer'] as const
export type WorkspaceRole = (typeof WORKSPACE_ROLES)[number]

export const WORKSPACE_PERMISSIONS = [
  'workspace.read', 'workspace.update', 'workspace.delete', 'members.read', 'members.manage', 'schema.read', 'schema.manage',
  'records.read', 'records.create', 'records.update', 'records.delete', 'records.restore', 'records.purge', 'views.manage',
  'dashboards.manage', 'workflows.manage', 'workflows.run', 'data.import', 'data.export', 'audit.read', 'settings.manage',
  'chat.read', 'chat.write',
] as const
export type WorkspacePermission = (typeof WORKSPACE_PERMISSIONS)[number]

const ALL = [...WORKSPACE_PERMISSIONS]
export const ROLE_PERMISSIONS: Record<WorkspaceRole, readonly WorkspacePermission[]> = {
  owner: ALL,
  admin: ALL.filter((p) => p !== 'workspace.delete'),
  manager: [
    'workspace.read', 'members.read', 'schema.read', 'schema.manage', 'records.read', 'records.create', 'records.update', 'records.delete',
    'records.restore', 'views.manage', 'dashboards.manage', 'workflows.manage', 'workflows.run', 'data.import', 'data.export', 'audit.read',
    'chat.read', 'chat.write',
  ],
  member: ['workspace.read', 'members.read', 'schema.read', 'records.read', 'records.create', 'records.update', 'records.delete', 'records.restore', 'views.manage', 'workflows.run', 'chat.read', 'chat.write'],
  viewer: ['workspace.read', 'members.read', 'schema.read', 'records.read', 'chat.read'],
}

export interface MemberGrants {
  grant?: string[]
  deny?: string[]
}

/** Same order as crm_has_permission: owner > explicit deny > explicit grant > workspace override > role default. */
export function hasPermission(role: WorkspaceRole | null | undefined, permission: string, grants: MemberGrants = {}, overrides: Partial<Record<string, boolean>> = {}): boolean {
  if (!role || !(WORKSPACE_PERMISSIONS as readonly string[]).includes(permission)) return false
  if (role === 'owner') return true
  if (grants.deny?.includes(permission)) return false
  if (grants.grant?.includes(permission)) return true
  if (permission in overrides) return overrides[permission] === true
  return (ROLE_PERMISSIONS[role] as readonly string[]).includes(permission)
}

/** The app's older per-role switches (Roles page), expressed as workspace permissions. */
export const APP_PERMISSION_MAP: Record<PermissionKey, WorkspacePermission> = {
  viewModules: 'records.read',
  createRecords: 'records.create',
  editRecords: 'records.update',
  deleteRecords: 'records.delete',
  exportData: 'data.export',
  manageFields: 'schema.manage',
  manageForms: 'schema.manage',
  manageWorkflows: 'workflows.manage',
  manageDashboards: 'dashboards.manage',
  accessSettings: 'settings.manage',
}

/** Field-level access for one member in one module: fields that are not listed are fully editable. */
export type FieldAccess = Record<string, 'edit' | 'view' | 'hidden'>
