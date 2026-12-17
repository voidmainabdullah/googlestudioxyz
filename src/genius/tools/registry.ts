import { z } from 'zod'
import type { WorkspacePermission } from '#/lib/crm/permissions'

/**
 * Genius's data tools. Genius can only ever do what is listed here, and every entry runs on the server against the database,
 * scoped to one workspace and executed as the signed-in user (src/server/genius/dataTools.ts): no raw SQL, no other tenant's
 * data, the same permission and field-access checks as the app. The model proposes calls; this registry decides what exists,
 * validates the arguments and says which calls need the user's explicit confirmation. A write is reported as done only after
 * the database has been read back.
 */
export type ToolKind = 'read' | 'write'

export interface GeniusTool<S extends z.ZodTypeAny = z.ZodTypeAny> {
  name: string
  description: string
  kind: ToolKind
  /** needs the user's explicit confirmation before it runs (deletions, irreversible or sensitive changes) */
  destructive: boolean
  /** the workspace permission the caller must hold (checked here and again by the database) */
  permission: WorkspacePermission
  schema: S
  /** JSON-schema `parameters` object sent to the model */
  parameters: Record<string, unknown>
  /** a short human sentence describing one call, shown on the confirmation card and in the step list */
  describe: (args: z.infer<S>) => string
}

const moduleRef = z.string().trim().min(1).max(120)
const recordRef = z.string().trim().min(1).max(160)
const scalar = z.union([z.string().max(2000), z.number(), z.boolean(), z.null(), z.array(z.string().max(200)).max(50)])
const values = z.record(z.string().max(120), scalar).refine((v) => Object.keys(v).length > 0 && Object.keys(v).length <= 40, 'between 1 and 40 fields')
const condition = z.object({ field: z.string().max(120), op: z.enum(['equals', 'not_equals', 'contains', 'not_contains', 'greater', 'less', 'empty', 'not_empty']), value: z.union([z.string().max(500), z.number(), z.boolean()]).optional() }).strict()
const valueSchema = { anyOf: [{ type: 'string' }, { type: 'number' }, { type: 'boolean' }, { type: 'array', items: { type: 'string' } }] }
const whereSchema = { type: 'array', description: 'Conditions that must all match', items: { type: 'object', properties: { field: { type: 'string' }, op: { type: 'string', enum: ['equals', 'not_equals', 'contains', 'not_contains', 'greater', 'less', 'empty', 'not_empty'] }, value: { anyOf: [{ type: 'string' }, { type: 'number' }, { type: 'boolean' }] } }, required: ['field', 'op'] } }

const def = <S extends z.ZodTypeAny>(t: GeniusTool<S>): GeniusTool<S> => t

export const GENIUS_TOOLS = [
  def({
    name: 'list_modules',
    description: 'List the modules (tables) in the current workspace with their fields and record counts.',
    kind: 'read', destructive: false, permission: 'schema.read',
    schema: z.object({}).strict(),
    parameters: { type: 'object', properties: {} },
    describe: () => 'List the modules in this workspace',
  }),
  def({
    name: 'describe_module',
    description: 'Describe one module: its fields (name, label, type, options), pipelines and stages.',
    kind: 'read', destructive: false, permission: 'schema.read',
    schema: z.object({ module: moduleRef }).strict(),
    parameters: { type: 'object', properties: { module: { type: 'string', description: 'Module name or id' } }, required: ['module'] },
    describe: (a) => `Describe “${a.module}”`,
  }),
  def({
    name: 'find_records',
    description: 'Find records by name, part of a name, email, phone, id or any field value, in one module or across all modules. Use this to look up a specific person, company or deal before changing it. If several records match, ask the user which one they mean.',
    kind: 'read', destructive: false, permission: 'records.read',
    schema: z.object({ query: z.string().trim().max(200).default(''), module: moduleRef.optional(), where: z.array(condition).max(10).optional(), limit: z.number().int().min(1).max(25).default(10) }).strict(),
    parameters: { type: 'object', properties: { query: { type: 'string', description: 'Name, partial name, email, phone, id or value to look for' }, module: { type: 'string', description: 'Module name or id (optional)' }, where: whereSchema, limit: { type: 'integer', minimum: 1, maximum: 25 } }, required: ['query'] },
    describe: (a) => `Find “${a.query}”${a.module ? ` in “${a.module}”` : ''}`,
  }),
  def({
    name: 'get_record',
    description: 'Read one record by id, with its linked records.',
    kind: 'read', destructive: false, permission: 'records.read',
    schema: z.object({ recordId: recordRef }).strict(),
    parameters: { type: 'object', properties: { recordId: { type: 'string' } }, required: ['recordId'] },
    describe: (a) => `Read record ${a.recordId}`,
  }),
  def({
    name: 'aggregate_records',
    description: 'Count records, or sum / average / min / max a number field, optionally grouped by another field (for example deals by stage) and filtered by conditions.',
    kind: 'read', destructive: false, permission: 'records.read',
    schema: z.object({ module: moduleRef, metric: z.enum(['count', 'sum', 'avg', 'min', 'max']), field: z.string().max(120).optional(), groupBy: z.string().max(120).optional(), where: z.array(condition).max(10).optional() }).strict(),
    parameters: { type: 'object', properties: { module: { type: 'string' }, metric: { type: 'string', enum: ['count', 'sum', 'avg', 'min', 'max'] }, field: { type: 'string', description: 'Number field (not needed for count)' }, groupBy: { type: 'string', description: 'Field to group by (optional)' }, where: whereSchema }, required: ['module', 'metric'] },
    describe: (a) => `${a.metric}${a.field ? ` of ${a.field}` : ''} in “${a.module}”${a.groupBy ? ` by ${a.groupBy}` : ''}`,
  }),
  def({
    name: 'summarize_module',
    description: 'Summarize a module: how many records, how they split across a stage or status field, totals of number fields, and the most recently changed records.',
    kind: 'read', destructive: false, permission: 'records.read',
    schema: z.object({ module: moduleRef }).strict(),
    parameters: { type: 'object', properties: { module: { type: 'string' } }, required: ['module'] },
    describe: (a) => `Summarize “${a.module}”`,
  }),
  def({
    name: 'create_record',
    description: 'Create one record in a module. Use field names or labels as keys. If a similar record already exists you get it back instead; only set allowDuplicate after the user said a second one is wanted.',
    kind: 'write', destructive: false, permission: 'records.create',
    schema: z.object({ module: moduleRef, values, allowDuplicate: z.boolean().optional() }).strict(),
    parameters: { type: 'object', properties: { module: { type: 'string', description: 'Module name or id' }, values: { type: 'object', description: 'Field name or label -> value', additionalProperties: valueSchema }, allowDuplicate: { type: 'boolean' } }, required: ['module', 'values'] },
    describe: (a) => `Create a record in “${a.module}” (${Object.keys(a.values).join(', ')})`,
  }),
  def({
    name: 'update_record',
    description: 'Change fields of one existing record (find it first; never guess an id).',
    kind: 'write', destructive: false, permission: 'records.update',
    schema: z.object({ recordId: recordRef, values }).strict(),
    parameters: { type: 'object', properties: { recordId: { type: 'string' }, values: { type: 'object', additionalProperties: valueSchema } }, required: ['recordId', 'values'] },
    describe: (a) => `Update record ${a.recordId} (${Object.keys(a.values).join(', ')})`,
  }),
  def({
    name: 'link_records',
    description: 'Link a record to another record through one of its relationship fields (for example a deal to its company).',
    kind: 'write', destructive: false, permission: 'records.update',
    schema: z.object({ recordId: recordRef, field: z.string().max(120), targetId: recordRef }).strict(),
    parameters: { type: 'object', properties: { recordId: { type: 'string' }, field: { type: 'string', description: 'Relationship field name or label' }, targetId: { type: 'string' } }, required: ['recordId', 'field', 'targetId'] },
    describe: (a) => `Link ${a.recordId} to ${a.targetId} (${a.field})`,
  }),
  def({
    name: 'move_stage',
    description: 'Move a record to another stage of its pipeline. The pipeline rules (allowed moves, fields required for a stage) are enforced.',
    kind: 'write', destructive: false, permission: 'records.update',
    schema: z.object({ recordId: recordRef, stage: z.string().max(120), field: z.string().max(120).optional() }).strict(),
    parameters: { type: 'object', properties: { recordId: { type: 'string' }, stage: { type: 'string', description: 'Stage label or id' }, field: { type: 'string', description: 'Stage field, when the module has more than one pipeline' } }, required: ['recordId', 'stage'] },
    describe: (a) => `Move ${a.recordId} to “${a.stage}”`,
  }),
  def({
    name: 'delete_record',
    description: 'Move one record to the trash (it can be restored). Requires the user to confirm.',
    kind: 'write', destructive: true, permission: 'records.delete',
    schema: z.object({ recordId: recordRef }).strict(),
    parameters: { type: 'object', properties: { recordId: { type: 'string' } }, required: ['recordId'] },
    describe: (a) => `Move record ${a.recordId} to the trash`,
  }),
  def({
    name: 'catalog_objects',
    description: 'Schema catalogue: list the objects (modules) with stable ids, field counts and their links to other objects.',
    kind: 'read', destructive: false, permission: 'schema.read',
    schema: z.object({}).strict(),
    parameters: { type: 'object', properties: {} },
    describe: () => 'Read the schema catalogue',
  }),
  def({
    name: 'catalog_fields',
    description: 'Schema catalogue: the fields of one object by stable field id, with type, options (id and label), link target and formula.',
    kind: 'read', destructive: false, permission: 'schema.read',
    schema: z.object({ object: moduleRef }).strict(),
    parameters: { type: 'object', properties: { object: { type: 'string', description: 'Object (module) id or name' } }, required: ['object'] },
    describe: (a) => `Read the fields of “${a.object}”`,
  }),
  def({
    name: 'catalog_relationships',
    description: 'Schema catalogue: every relationship (link field) between objects, with cardinality.',
    kind: 'read', destructive: false, permission: 'schema.read',
    schema: z.object({}).strict(),
    parameters: { type: 'object', properties: {} },
    describe: () => 'Read the relationships between objects',
  }),
  def({
    name: 'catalog_flows',
    description: 'Schema catalogue: the field-level data flows (source field -> target field), their version and whether each is active.',
    kind: 'read', destructive: false, permission: 'schema.read',
    schema: z.object({}).strict(),
    parameters: { type: 'object', properties: {} },
    describe: () => 'Read the data flows',
  }),
  def({
    name: 'field_impact',
    description: 'What depends on a field (data flows, forms, views, formulas, automations, dashboards), before it is changed or deleted. Read-only.',
    kind: 'read', destructive: false, permission: 'schema.read',
    schema: z.object({ object: moduleRef, fieldId: z.string().trim().min(1).max(160) }).strict(),
    parameters: { type: 'object', properties: { object: { type: 'string' }, fieldId: { type: 'string', description: 'Stable field id' } }, required: ['object', 'fieldId'] },
    describe: (a) => `Check what depends on ${a.object}.${a.fieldId}`,
  }),
  def({
    name: 'dataflow_runs',
    description: 'Recent data flow run logs: applied, no-op, skipped (and why), retrying or dead-lettered runs.',
    kind: 'read', destructive: false, permission: 'audit.read',
    schema: z.object({ flowId: z.string().max(160).optional(), limit: z.number().int().min(1).max(50).optional() }).strict(),
    parameters: { type: 'object', properties: { flowId: { type: 'string' }, limit: { type: 'integer', minimum: 1, maximum: 50 } } },
    describe: (a) => `Read data flow runs${a.flowId ? ` of ${a.flowId}` : ''}`,
  }),
  def({
    name: 'test_dataflow',
    description: 'Dry-run a data flow against one record: shows what it would change, writes nothing, sends nothing.',
    kind: 'read', destructive: false, permission: 'schema.read',
    schema: z.object({ flowId: z.string().max(160), recordId: recordRef, cascade: z.boolean().optional() }).strict(),
    parameters: { type: 'object', properties: { flowId: { type: 'string' }, recordId: { type: 'string', description: 'A record of the flow source object' }, cascade: { type: 'boolean' } }, required: ['flowId', 'recordId'] },
    describe: (a) => `Test data flow ${a.flowId} on ${a.recordId} (dry run)`,
  }),
  def({
    name: 'get_credit_balance',
    description: "Read the signed-in user's credit balance and upcoming expirations.",
    kind: 'read', destructive: false, permission: 'workspace.read',
    schema: z.object({}).strict(),
    parameters: { type: 'object', properties: {} },
    describe: () => 'Check your credit balance',
  }),
  def({
    name: 'get_storage_usage',
    description: 'Read how much cloud storage the signed-in user has used and has left.',
    kind: 'read', destructive: false, permission: 'workspace.read',
    schema: z.object({}).strict(),
    parameters: { type: 'object', properties: {} },
    describe: () => 'Check your storage usage',
  }),
  def({
    name: 'list_files',
    description: "List the signed-in user's uploaded cloud files (names and sizes).",
    kind: 'read', destructive: false, permission: 'workspace.read',
    schema: z.object({}).strict(),
    parameters: { type: 'object', properties: {} },
    describe: () => 'List your uploaded files',
  }),
] as const satisfies readonly GeniusTool[]

/** tools that read the user's own account (credits, storage, files) rather than workspace data */
export const ACCOUNT_TOOL_NAMES: ReadonlySet<string> = new Set(['get_credit_balance', 'get_storage_usage', 'list_files'])

export type GeniusToolName = (typeof GENIUS_TOOLS)[number]['name']
export const toolByName = (name: string): GeniusTool | undefined => (GENIUS_TOOLS as readonly GeniusTool[]).find((t) => t.name === name)

export type StepStatus = 'planned' | 'awaiting_confirmation' | 'ready' | 'running' | 'succeeded' | 'failed' | 'skipped' | 'needs_clarification'

export interface GeniusStep {
  id: string
  tool: string
  args: Record<string, unknown>
  kind: ToolKind
  destructive: boolean
  summary: string
  status: StepStatus
  result?: unknown
  error?: string
  /** the database confirmed the change by reading it back */
  verified?: boolean
}

/** Plain-language outcome built ONLY from recorded step results, so the final message can never claim more than happened. */
export function summariseOutcome(steps: readonly GeniusStep[]): string {
  if (steps.length === 0) return ''
  const lines = steps.map((s) => {
    switch (s.status) {
      case 'succeeded':
        return `✓ ${s.summary}${s.kind === 'write' && s.verified ? ' (saved and checked)' : ''}`
      case 'failed':
        return `✗ ${s.summary}${s.error ? ` — ${s.error}` : ''}`
      case 'skipped':
        return `– ${s.summary} (not done: you did not confirm it)`
      case 'needs_clarification':
        return `? ${s.summary} (I need you to choose first)`
      default:
        return `… ${s.summary} (not finished)`
    }
  })
  const ok = steps.filter((s) => s.status === 'succeeded').length
  const head = ok === steps.length ? 'All done.' : ok === 0 ? 'Nothing was changed.' : `${ok} of ${steps.length} steps finished.`
  return `${head}\n${lines.join('\n')}`
}
