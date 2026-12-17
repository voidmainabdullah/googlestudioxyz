/**
 * Universal field-level Data Flow engine: shared types. Everything is keyed by stable ids (object id = CRM module id, field id =
 * CRM field id), never by labels, so renaming a field or an option never breaks a flow.
 */

export interface FieldRef {
  objectId: string
  fieldId: string
}

export interface CatalogOption {
  id: string
  label: string
}

export type Cardinality = 'one-to-one' | 'many-to-one' | 'one-to-many' | 'many-to-many'

export interface CatalogField {
  id: string
  objectId: string
  label: string
  /** the CRM field type (shortText, number, dropdown, relationship, ...) */
  type: string
  options?: CatalogOption[]
  relation?: { objectId: string; cardinality: Cardinality }
  /** text formula of a computed field (`{field}` references), if any */
  formula?: string
  required?: boolean
  readOnly?: boolean
}

export interface CatalogObject {
  id: string
  name: string
  fields: CatalogField[]
}

/** One hop from the current object to the next. forward: the current record's link field; reverse: records of `objectId` whose `fieldId` links back. */
export interface PathStep {
  fieldId: string
  objectId: string
  direction: 'forward' | 'reverse'
}

export type TriggerType = 'record.created' | 'record.updated' | 'record.created_or_updated' | 'field.changed'

export type ConditionSpec = { expr: string } | { fieldId: string; op: 'equals' | 'not_equals' | 'in' | 'empty' | 'not_empty' | 'greater' | 'less'; value?: unknown }

export type ValueSpec =
  | { kind: 'copy' }
  | { kind: 'map'; map: { from: string | number | boolean; to: unknown }[]; default?: { to: unknown } }
  | { kind: 'constant'; value: unknown }
  | { kind: 'expression'; expr: string }

export interface NullHandling {
  mode: 'skip' | 'clear' | 'default'
  default?: unknown
}

export type ConflictPolicy = 'overwrite' | 'keep_existing'

export interface DataFlowDefinition {
  id: string
  workspaceId: string
  name: string
  description?: string
  version: number
  /** flows are created disabled and only run after someone explicitly activates them */
  enabled: boolean
  source: FieldRef
  target: FieldRef
  /** source object -> target object; empty means the target field is on the same record */
  path: PathStep[]
  trigger: { type: TriggerType; fields?: string[] }
  conditions: ConditionSpec[]
  value: ValueSpec
  nullHandling: NullHandling
  conflictPolicy: ConflictPolicy
  onMissingTarget: 'skip' | 'fail'
  onMultipleTargets: 'all' | 'first' | 'fail'
  maxDepth?: number
  maxAttempts?: number
  /** the member whose authority the flow runs with (set on activation); their CURRENT permissions are re-checked on every run */
  activatedBy?: string | null
}

export interface RecordSnapshot {
  id: string
  objectId: string
  version: number
  data: Record<string, unknown>
  deletedAt?: string | null
}

/** Event payload versions the engine understands. Anything else is dead-lettered instead of guessed at. */
export const SUPPORTED_EVENT_VERSIONS = [1] as const

export interface ChangeEvent {
  eventId: string
  /** payload schema version (event versioning) */
  schemaVersion?: number
  workspaceId: string
  type: string
  objectId: string
  recordId: string
  /** record version after the change: used for ordering and duplicate protection */
  version: number
  changedFields: string[]
  /** the values the changed fields had BEFORE this change (record.updated); lets the engine recompute a record a link moved away from */
  previous?: Record<string, unknown> | null
  actorId?: string | null
  /** set when the change was written by a flow: carries the cascade depth and the flows already in the chain */
  correlation?: string | null
  occurredAt?: string
}

/** retry = failed, will run again; retried = a later attempt replaced it; dead_letter = gave up (or can never succeed) */
export type RunStatus = 'applied' | 'noop' | 'skipped' | 'retry' | 'retried' | 'dead_letter' | 'dry_run'

export interface PlannedChange {
  objectId: string
  recordId: string
  fieldId: string
  before: unknown
  after: unknown
}

export interface DataFlowRun {
  id: string
  workspaceId: string
  flowId: string
  flowVersion: number
  eventId: string
  idempotencyKey: string
  sourceRecordId: string
  sourceVersion: number
  status: RunStatus
  reason?: string
  error?: string
  depth: number
  attempts: number
  nextAttemptAt?: string | null
  dryRun: boolean
  /** the earlier run this attempt retries */
  retryOf?: string | null
  changes: PlannedChange[]
  startedAt: string
  finishedAt: string
}
