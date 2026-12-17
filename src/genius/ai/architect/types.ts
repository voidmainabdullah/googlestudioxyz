import type { FIELD_TYPES_AI } from '../../blueprint/schema'
import type { SelectionWorkspace } from '../../selection'

/**
 * Shared shapes of the "intelligent architect" pipeline (see docs/genius-ai/architect.md).
 * Everything in src/genius/ai/architect is pure: no store, no fetch, no browser or Worker API, so each stage can run on
 * the client (where the workspace lives), on the server, and in unit tests with the same result.
 */
export type FieldTypeName = (typeof FIELD_TYPES_AI)[number]
/** create = a new CRM / a new standalone area; update = change what exists; expand = grow what exists with more of the same; remove = delete or archive; analyze = read-only question */
export type RequestType = 'create' | 'update' | 'expand' | 'remove' | 'analyze'
export type Provenance = 'explicit' | 'inferred' | 'recommended'
export type Category = 'module' | 'field' | 'form' | 'relationship' | 'workflow' | 'dashboard' | 'automation' | 'role'
export type Impact = 'low' | 'medium' | 'high'

/** The slice of the existing workspace the architect reads. The real `ConfigModel` satisfies it structurally. */
export interface WorkspaceView extends SelectionWorkspace {
  modules: (SelectionWorkspace['modules'][number] & { system?: string; fields: { id: string; name?: string; label: string; type: string; required?: boolean; relation?: { moduleId: string } }[] })[]
  forms?: { id: string; moduleId: string; name: string }[]
  workflows?: { id: string; name: string; moduleId?: string }[]
  dashboards?: { id: string; name: string }[]
}

/** One thing the person wants (or that the architect infers or recommends), with the reason it is there. */
export interface SpecItem {
  category: Category
  name: string
  /** the module (by name) that owns a field, form, workflow or dashboard */
  module?: string
  /** a relationship's parent module, or the module a workflow acts on */
  target?: string
  fieldType?: FieldTypeName
  required?: boolean
  /** the person said they do NOT want this */
  negated?: boolean
  source: Provenance
  reason: string
  unsupported?: { feature: string; alternative: string }
  /** resolved to something that already exists in the workspace */
  existing?: { id: string; kind: 'module' | 'form' | 'field' }
}

export interface MissingInfo {
  id: string
  question: string
  why: string
  options: string[]
  safeDefault?: string
  /** a wrong guess would be costly (money, who can see what, destructive scope, contradictory instructions) */
  material: boolean
  impact: Impact
  /** how likely the safe default is what the person wants, 0..1 */
  confidence: number
}

export interface Conflict {
  id: string
  /** the two statements (verbatim fragments) that cannot both hold */
  statements: string[]
  description: string
  options: string[]
  /** how it was settled without asking: the LATEST instruction wins ("Required", "left out"). Absent = it must be asked (destructive conflicts). */
  resolution?: string
}

export interface Unsupported {
  feature: string
  requested: string
  reason: string
  alternative: string
}

export interface ResolvedReference {
  /** the words the person used ("the existing tenant form", "the same for modules") */
  phrase: string
  kind: 'module' | 'form' | 'field' | 'previous'
  id?: string
  name?: string
  moduleId?: string
  /** 0..1 name similarity */
  score: number
  /** other candidates of equal strength: the reference is ambiguous */
  ambiguous?: string[]
  /** kind 'previous' ("the same for modules"): what the previous request did, taken from workspace memory */
  previous?: LastAction
}

/** What the previous request in this workspace did, remembered so "the same for X" can be resolved. */
export interface LastAction {
  requestType: RequestType
  subjectKind?: Category
  subject?: string
  fieldType?: FieldTypeName
  required?: boolean
  /** the module the previous change targeted, by display name */
  module?: string
}

export interface IndustryMatch {
  id: string
  label: string
  /** 0..1 */
  confidence: number
  subcategory?: { id: string; label: string }
  matchedKeywords: string[]
}

export interface RequirementSpec {
  version: 1
  /** the request exactly as typed. Never altered. */
  original: string
  /** typo-corrected working copy */
  normalized: string
  corrections: { from: string; to: string }[]
  requestType: RequestType
  /** the request removes, archives or deletes something */
  destructive: boolean
  /** overall confidence that the structured reading matches what the person meant, 0..1 */
  confidence: number
  industry?: IndustryMatch
  entities: string[]
  modules: SpecItem[]
  fields: SpecItem[]
  forms: SpecItem[]
  relationships: SpecItem[]
  workflows: SpecItem[]
  dashboards: SpecItem[]
  automations: SpecItem[]
  roles: SpecItem[]
  references: ResolvedReference[]
  assumptions: string[]
  missing: MissingInfo[]
  conflicts: Conflict[]
  unsupported: Unsupported[]
}

export const SPEC_CATEGORIES = ['modules', 'fields', 'forms', 'relationships', 'workflows', 'dashboards', 'automations', 'roles'] as const

export const allItems = (s: RequirementSpec): SpecItem[] => SPEC_CATEGORIES.flatMap((c) => s[c])

/** The spec's items split by where they came from. */
export function bySource(s: RequirementSpec): { explicit: SpecItem[]; inferred: SpecItem[]; recommendations: SpecItem[] } {
  const items = allItems(s)
  return { explicit: items.filter((i) => i.source === 'explicit'), inferred: items.filter((i) => i.source === 'inferred'), recommendations: items.filter((i) => i.source === 'recommended') }
}

export type Decision = 'proceed' | 'recommend' | 'ask' | 'approve'

export interface DecisionRecord {
  id: string
  subject: string
  decision: Decision
  /** 0..1 */
  confidence: number
  impact: Impact
  reversible: boolean
  /** why this decision was taken (shown to the user and stored in workspace memory) */
  justification: string
  /** the question that goes with an `ask`, the confirmation that goes with an `approve` */
  prompt?: string
}
