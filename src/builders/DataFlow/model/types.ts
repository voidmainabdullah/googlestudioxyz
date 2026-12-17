import type { FieldType, FilterOp, ID } from '#/types'

/**
 * Field-level data flow model used by the Data Flow canvas.
 *
 * A FieldMapping copies one source field into one target field, with its own conditions, value map, transformation,
 * null handling and conflict policy. Module-level automations stay `DataFlowLink`s (see `src/types`), relationships come
 * from relationship fields, and calculation dependencies from the calculation engine; the canvas draws all four.
 */

export interface FieldRef {
  moduleId: ID
  fieldId: string
}

export type MappingStatus = 'draft' | 'active' | 'paused' | 'error'

export type MappingTransform = 'none' | 'trim' | 'uppercase' | 'lowercase' | 'to_number' | 'to_text' | 'round' | 'date_only' | 'template'
export type NullHandling = 'skip' | 'clear' | 'default'
export type ConflictPolicy = 'overwrite' | 'keep_existing' | 'only_if_empty' | 'newest_wins'

export interface MappingCondition {
  id: ID
  /** a field of the source module */
  fieldId: string
  op: FilterOp
  value?: string
}

export interface ValueMapEntry {
  id: ID
  from: string
  to: string
}

/** Everything the inspector edits. Kept separate so versions can snapshot exactly this. */
export interface MappingConfig {
  enabled: boolean
  conditionMode: 'all' | 'any'
  conditions: MappingCondition[]
  valueMap: ValueMapEntry[]
  transform: MappingTransform
  /** `template` transform: text with a {{value}} placeholder */
  template?: string
  nullHandling: NullHandling
  defaultValue?: string
  conflictPolicy: ConflictPolicy
}

export interface MappingVersion {
  version: number
  savedAt: string
  note?: string
  config: MappingConfig
}

export interface FieldMapping extends MappingConfig {
  id: ID
  workspaceId: ID
  source: FieldRef
  target: FieldRef
  status: MappingStatus
  /** 0 until the first save */
  version: number
  history: MappingVersion[]
  createdAt: string
  updatedAt: string
}

/** `run`: an execution recorded by the server engine (applied, skipped, retried, dead-lettered) */
export type MappingRunKind = 'created' | 'saved' | 'activated' | 'paused' | 'restored' | 'preview' | 'error' | 'run'

export interface MappingRun {
  id: ID
  mappingId: ID
  workspaceId: ID
  at: string
  kind: MappingRunKind
  status: 'success' | 'skipped' | 'error'
  message: string
}

// ---- canvas graph -------------------------------------------------------------------------------------------------

export type EdgeKind = 'relationship' | 'mapping' | 'calculation' | 'automation'

/** Rolled-up state of everything that touches a module. */
export type FlowStatus = 'active' | 'paused' | 'error' | 'idle'

export interface CanvasField {
  id: string
  label: string
  type: FieldType
  /** formula field or a field written by the calculation engine */
  computed: boolean
  /** target of a relationship field (module id) */
  relationTo?: ID
  incoming: number
  outgoing: number
  /** this field is mapped from or to another field */
  mapped: boolean
}

export interface CanvasNode {
  id: ID
  name: string
  icon: string
  color: string
  records: number
  fields: CanvasField[]
  /** relationship fields on this module + relationship fields elsewhere that point here */
  relOut: number
  relIn: number
  status: FlowStatus
}

export interface CanvasEdge {
  id: string
  kind: EdgeKind
  from: FieldRef | { moduleId: ID; fieldId?: undefined }
  to: FieldRef | { moduleId: ID; fieldId?: undefined }
  label: string
  /** paused / disabled edges are drawn faded */
  enabled: boolean
  error?: boolean
  /** id of the backing entity: mapping id, flow id, relationship id or calculation id */
  refId: string
}

export interface CanvasGraph {
  nodes: CanvasNode[]
  edges: CanvasEdge[]
}

export interface ConnectionCheck {
  ok: boolean
  /** blocking problems (type mismatch, cycle, read-only target, …) */
  errors: string[]
  /** allowed, but the person should know (coercion, an existing mapping into the same target, …) */
  warnings: string[]
}
