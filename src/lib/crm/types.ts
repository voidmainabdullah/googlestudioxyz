import type { WorkspacePermission, WorkspaceRole } from './permissions'

/** Shapes returned by the CRM database functions (supabase/migrations/0450, 0500, 0550). Shared by the server and the browser. */
export interface CrmWorkspaceRow {
  id: string
  name: string
  description: string | null
  icon: string
  color: string
  kind: 'home' | 'project' | 'team'
  isPersonal: boolean
  ownerId: string
  settings: Record<string, unknown>
  version: number
  createdAt: string
  updatedAt: string
  role: WorkspaceRole | null
  permissions: WorkspacePermission[]
}

export interface CrmRecordRow {
  id: string
  workspaceId: string
  moduleId: string
  data: Record<string, unknown>
  meta: Record<string, unknown>
  archived: boolean
  version: number
  createdBy: string | null
  updatedBy: string | null
  createdAt: string
  updatedAt: string
  deletedAt: string | null
}

/** A module exactly as the app stores it (Module), plus version and audit columns. */
export interface CrmModuleRow extends Record<string, unknown> {
  id: string
  workspaceId: string
  name: string
  kind: string
  order: number
  fields: Record<string, unknown>[]
  version: number
  createdAt: string
  updatedAt: string
  deletedAt: string | null
}

export const OBJECT_KINDS = ['view', 'form', 'dashboard', 'widget', 'workflow', 'dataflow', 'template', 'engine', 'studio', 'settings', 'profile', 'role', 'activity', 'workflow_run'] as const
export type CrmObjectKind = (typeof OBJECT_KINDS)[number]

export interface CrmObjectRow {
  kind: CrmObjectKind
  id: string
  workspaceId: string
  moduleId: string | null
  parentId: string | null
  name: string
  position: number
  doc: Record<string, unknown>
  version: number
  createdBy: string | null
  updatedBy: string | null
  createdAt: string
  updatedAt: string
  deletedAt: string | null
}

export interface CrmSnapshot {
  workspace: CrmWorkspaceRow
  /** null on follow-up pages (only records are paged) */
  modules: CrmModuleRow[] | null
  objects: CrmObjectRow[] | null
  records: CrmRecordRow[]
  nextCursor: string | null
  feedCursor: number
  at: string
}

export interface CrmChange {
  id: number
  entity: 'record' | 'module' | 'object' | 'workspace'
  kind: string | null
  entityId: string
  moduleId: string | null
  version: number
  op: string
  actorId: string | null
  at: string
}

export type RecordOp = 'create' | 'update' | 'delete' | 'restore' | 'archive' | 'unarchive' | 'purge'

export interface CrmMember {
  userId: string
  email: string | null
  name: string | null
  role: WorkspaceRole
  status: string
  permissions: { grant?: string[]; deny?: string[] }
  fieldAccess: Record<string, Record<string, 'edit' | 'view' | 'hidden'>>
  joinedAt: string
}

/** The error body every CRM endpoint returns on failure. */
export interface CrmErrorBody {
  ok: false
  code: string
  message: string
  details: Record<string, unknown>
}
