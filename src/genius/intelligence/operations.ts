import { z } from 'zod'
import type { Capability } from './speechAct'

/**
 * The central operation registry. Every tool and every action maps to one entry here, and ONLY the server-side entry decides
 * effect, risk, permission, approval, idempotency, undo and timeout. A model can name an operation; it can never set or lower
 * any of these. An operation that is not registered is rejected, never executed through a generic tool.
 */
export type Effect = 'none' | 'read' | 'write' | 'destructive' | 'external'
export type Risk = 'R0' | 'R1' | 'R2' | 'R3' | 'R4'
export type ApprovalPolicy = 'none' | 'existing' | 'preview_and_approve' | 'exact_preview_and_approve' | 'dedicated_approval'
export type IdempotencyPolicy = 'not_needed' | 'per_action' | 'per_event' | 'provider_reference'

export interface OperationDefinition {
  operationId: string
  capability: Capability
  effect: Effect
  risk: Risk
  inputSchema: z.ZodTypeAny
  /** a PermissionKey of the role system, or null when any signed-in member may run it */
  requiredPermission: string | null
  approvalPolicy: ApprovalPolicy
  idempotencyPolicy: IdempotencyPolicy
  supportsUndo: boolean
  /** how long one attempt may take, and whether a timeout may be retried blindly */
  timeoutPolicy: { ms: number; retry: 'safe' | 'reconcile_first' | 'never' }
}

const APPROVAL: Record<Risk, ApprovalPolicy> = { R0: 'none', R1: 'existing', R2: 'preview_and_approve', R3: 'exact_preview_and_approve', R4: 'dedicated_approval' }

const str = (max = 200) => z.string().trim().min(1).max(max)
const values = z.record(z.string().max(120), z.union([z.string().max(2000), z.number(), z.boolean(), z.null()]))
const recordRef = z.object({ module: str(120), recordId: str(80) })

function op(o: Omit<OperationDefinition, 'approvalPolicy'> & { approvalPolicy?: ApprovalPolicy }): OperationDefinition {
  return { ...o, approvalPolicy: o.approvalPolicy ?? APPROVAL[o.risk] }
}

const read = (operationId: string, capability: Capability, inputSchema: z.ZodTypeAny, requiredPermission: string | null = 'viewModules') =>
  op({ operationId, capability, effect: 'read', risk: 'R0', inputSchema, requiredPermission, idempotencyPolicy: 'not_needed', supportsUndo: false, timeoutPolicy: { ms: 10_000, retry: 'safe' } })

export const OPERATIONS: readonly OperationDefinition[] = [
  op({ operationId: 'conversation.reply', capability: 'conversation', effect: 'none', risk: 'R0', inputSchema: z.object({}).passthrough(), requiredPermission: null, idempotencyPolicy: 'not_needed', supportsUndo: false, timeoutPolicy: { ms: 60_000, retry: 'safe' } }),
  read('crm.list_modules', 'intelligence', z.object({})),
  read('crm.list_records', 'intelligence', z.object({ module: str(120), limit: z.number().int().min(1).max(20).optional() })),
  read('crm.find_records', 'intelligence', z.object({ query: z.string().max(200), module: str(120).optional() })),
  read('crm.get_record', 'intelligence', recordRef),
  read('crm.aggregate', 'intelligence', z.object({ module: str(120), groupBy: str(120).optional(), metric: z.enum(['count', 'sum', 'avg', 'min', 'max']).optional(), field: str(120).optional() })),
  read('memory.recall', 'memory', z.object({ query: z.string().max(500) }), null),
  read('knowledge.search', 'knowledge', z.object({ query: z.string().max(500) }), null),
  read('account.credit_balance', 'intelligence', z.object({}), null),
  read('account.storage_usage', 'intelligence', z.object({}), null),
  read('account.list_files', 'intelligence', z.object({}), null),
  read('integration.check_availability', 'integration', z.object({ from: str(40), to: str(40), timezone: str(60).optional() }), null),
  read('automation.dry_run', 'automation', z.object({ workflowId: str(80), recordId: str(80).optional() }), 'manageWorkflows'),
  op({ operationId: 'integration.draft_email', capability: 'integration', effect: 'none', risk: 'R0', inputSchema: z.object({ to: str(200).optional(), subject: str(300).optional(), body: z.string().max(20_000).optional() }), requiredPermission: null, idempotencyPolicy: 'not_needed', supportsUndo: false, timeoutPolicy: { ms: 30_000, retry: 'safe' } }),

  op({ operationId: 'record.create', capability: 'operations', effect: 'write', risk: 'R1', inputSchema: z.object({ module: str(120), values }), requiredPermission: 'createRecords', idempotencyPolicy: 'per_action', supportsUndo: true, timeoutPolicy: { ms: 10_000, retry: 'reconcile_first' } }),
  op({ operationId: 'record.update', capability: 'operations', effect: 'write', risk: 'R1', inputSchema: recordRef.extend({ values }), requiredPermission: 'editRecords', idempotencyPolicy: 'per_action', supportsUndo: true, timeoutPolicy: { ms: 10_000, retry: 'safe' } }),
  op({ operationId: 'record.delete', capability: 'operations', effect: 'destructive', risk: 'R3', inputSchema: recordRef, requiredPermission: 'deleteRecords', idempotencyPolicy: 'per_action', supportsUndo: true, timeoutPolicy: { ms: 10_000, retry: 'safe' } }),
  op({ operationId: 'record.bulk_update', capability: 'operations', effect: 'write', risk: 'R3', inputSchema: z.object({ module: str(120), recordIds: z.array(str(80)).min(1).max(500), values }), requiredPermission: 'editRecords', idempotencyPolicy: 'per_action', supportsUndo: true, timeoutPolicy: { ms: 60_000, retry: 'safe' } }),
  op({ operationId: 'record.bulk_delete', capability: 'operations', effect: 'destructive', risk: 'R4', inputSchema: z.object({ module: str(120), recordIds: z.array(str(80)).min(1).max(500) }), requiredPermission: 'deleteRecords', idempotencyPolicy: 'per_action', supportsUndo: true, timeoutPolicy: { ms: 60_000, retry: 'safe' } }),
  op({ operationId: 'record.import', capability: 'operations', effect: 'write', risk: 'R2', inputSchema: z.object({ module: str(120) }).passthrough(), requiredPermission: 'createRecords', idempotencyPolicy: 'per_action', supportsUndo: true, timeoutPolicy: { ms: 60_000, retry: 'reconcile_first' } }),

  op({ operationId: 'builder.build_crm', capability: 'builder', effect: 'write', risk: 'R2', inputSchema: z.object({ request: str(40_000) }), requiredPermission: 'manageFields', idempotencyPolicy: 'per_action', supportsUndo: true, timeoutPolicy: { ms: 120_000, retry: 'safe' } }),
  op({ operationId: 'builder.modify_schema', capability: 'builder', effect: 'write', risk: 'R2', inputSchema: z.object({ request: str(40_000) }).passthrough(), requiredPermission: 'manageFields', idempotencyPolicy: 'per_action', supportsUndo: true, timeoutPolicy: { ms: 120_000, retry: 'safe' } }),
  op({ operationId: 'builder.remove_component', capability: 'builder', effect: 'destructive', risk: 'R3', inputSchema: z.object({ request: str(40_000) }).passthrough(), requiredPermission: 'manageFields', idempotencyPolicy: 'per_action', supportsUndo: true, timeoutPolicy: { ms: 120_000, retry: 'safe' } }),
  op({ operationId: 'builder.configure', capability: 'builder', effect: 'write', risk: 'R2', inputSchema: z.object({ kind: z.enum(['calculations', 'conditional_rules', 'dashboards']) }).passthrough(), requiredPermission: 'manageFields', idempotencyPolicy: 'per_action', supportsUndo: true, timeoutPolicy: { ms: 60_000, retry: 'safe' } }),

  op({ operationId: 'automation.create_workflow', capability: 'automation', effect: 'write', risk: 'R2', inputSchema: z.object({ name: str(120) }).passthrough(), requiredPermission: 'manageWorkflows', idempotencyPolicy: 'per_action', supportsUndo: true, timeoutPolicy: { ms: 30_000, retry: 'safe' } }),
  op({ operationId: 'automation.activate_workflow', capability: 'automation', effect: 'external', risk: 'R3', inputSchema: z.object({ workflowId: str(80) }), requiredPermission: 'manageWorkflows', idempotencyPolicy: 'per_action', supportsUndo: true, timeoutPolicy: { ms: 30_000, retry: 'safe' } }),
  op({ operationId: 'integration.send_email', capability: 'integration', effect: 'external', risk: 'R3', inputSchema: z.object({ to: z.string().email().max(200), subject: str(300), body: z.string().min(1).max(20_000) }), requiredPermission: null, idempotencyPolicy: 'provider_reference', supportsUndo: false, timeoutPolicy: { ms: 20_000, retry: 'reconcile_first' } }),
  op({ operationId: 'integration.schedule_meeting', capability: 'integration', effect: 'external', risk: 'R3', inputSchema: z.object({ title: str(200), startIso: str(40), durationMinutes: z.number().int().min(5).max(1440), attendees: z.array(z.string().email()).min(1).max(50), timezone: str(60) }), requiredPermission: null, idempotencyPolicy: 'provider_reference', supportsUndo: false, timeoutPolicy: { ms: 20_000, retry: 'reconcile_first' } }),
]

const BY_ID = new Map(OPERATIONS.map((o) => [o.operationId, o]))

/** The registered definition, or undefined: an unknown operation is never executed. */
export const operationById = (id: string): OperationDefinition | undefined => BY_ID.get(id)

/** Existing tools and drafts mapped onto registered operations (Geni tools, Studio operate steps, Studio intents). */
export const TOOL_OPERATION: Record<string, string> = {
  list_modules: 'crm.list_modules',
  list_records: 'crm.list_records',
  find_records: 'crm.find_records',
  create_record: 'record.create',
  update_record: 'record.update',
  delete_record: 'record.delete',
  prepare_import: 'record.import',
  get_credit_balance: 'account.credit_balance',
  get_storage_usage: 'account.storage_usage',
  list_files: 'account.list_files',
  // Studio operate steps
  add: 'record.create',
  update: 'record.update',
  delete: 'record.delete',
  email: 'integration.send_email',
  meeting: 'integration.schedule_meeting',
  email_automation: 'automation.create_workflow',
  // Studio intents
  new_build: 'builder.build_crm',
  modify: 'builder.modify_schema',
  repair: 'builder.modify_schema',
  delete_or_deactivate: 'builder.remove_component',
  configure: 'builder.configure',
}

export const operationForTool = (name: string): OperationDefinition | undefined => {
  const id = TOOL_OPERATION[name]
  return id ? operationById(id) : undefined
}

export const isMutation = (o: OperationDefinition) => o.effect === 'write' || o.effect === 'destructive' || o.effect === 'external'

/** A bulk change of many targets is riskier than the single-target entry: risk only ever goes UP from the registry value. */
export function effectiveRisk(o: OperationDefinition, targetCount: number): Risk {
  const order: Risk[] = ['R0', 'R1', 'R2', 'R3', 'R4']
  let r = order.indexOf(o.risk)
  if (targetCount > 1 && o.effect === 'write') r = Math.max(r, 3)
  if (targetCount > 1 && o.effect === 'destructive') r = 4
  return order[r]
}

export type PermissionMap = Partial<Record<string, boolean>> | undefined

/** undefined permissions = no role system (the workspace owner): everything registered is allowed. */
export function permitted(o: OperationDefinition, permissions: PermissionMap): boolean {
  if (!o.requiredPermission || !permissions) return true
  return permissions[o.requiredPermission] === true
}
