import type { Field, Module } from '#/types'
import type { DataFlowInput } from '#/engine/dataflow/definition'
import type { ConditionSpec, DataFlowDefinition, DataFlowRun, PathStep, ValueSpec } from '#/engine/dataflow/types'
import { conditionExpr } from '#/engine/dataflow/validate'
import type { FieldMapping, FieldRef, MappingCondition, MappingConfig, MappingRun, MappingVersion } from './types'
import { typeGroup } from './validate'

/**
 * Translation between a canvas FieldMapping and the server engine's DataFlowDefinition (`src/engine/dataflow`).
 *
 * The engine definition is what runs. Canvas-only settings the engine cannot express exactly (condition ids, "any" mode, the
 * transform picked from the list, the four conflict policies) are kept in the definition's `description` behind CANVAS_TAG, so
 * they come back unchanged from the stored versions. Flows written elsewhere (Genius, API) have no tag: their settings are read
 * from the definition, and parts the canvas cannot show (expression conditions, expression values, paths) are kept as they are
 * unless the person changes that part in the inspector.
 */

export const CANVAS_TAG = 'zedue-canvas:v1 '
const TAG_MAX = 1900

/** what `crm_dataflow_json` returns: the definition plus bookkeeping columns */
export type StoredFlow = DataFlowDefinition & { createdAt?: string; updatedAt?: string; activatedAt?: string | null; deletedAt?: string | null }

export interface FlowVersionRow {
  version: number
  name: string
  def: Record<string, unknown>
  op: 'create' | 'update' | 'restore'
  restoredFrom: number | null
  at: string
}

export class MappingTranslationError extends Error {}

type CanvasConfig = Omit<MappingConfig, 'enabled'>

const fieldOf = (modules: Module[], r: FieldRef): Field | undefined => modules.find((m) => m.id === r.moduleId)?.fields.find((f) => f.id === r.fieldId)
const label = (modules: Module[], r: FieldRef) => `${modules.find((m) => m.id === r.moduleId)?.name ?? r.moduleId}.${fieldOf(modules, r)?.label ?? r.fieldId}`
const moduleName = (modules: Module[], id: string) => modules.find((m) => m.id === id)?.name ?? id

/**
 * The relationship the engine follows from a source record to its target record(s): none on the same module, otherwise a
 * relationship field on the source (forward) or on the target that points back (reverse). `null` when the modules are not linked.
 */
export function pathBetween(modules: Module[], source: FieldRef, target: FieldRef): PathStep[] | null {
  if (source.moduleId === target.moduleId) return []
  const links = (from: string, to: string) => modules.find((m) => m.id === from)?.fields.find((f) => f.type === 'relationship' && f.relation?.moduleId === to)
  const fwd = links(source.moduleId, target.moduleId)
  if (fwd) return [{ fieldId: fwd.id, objectId: target.moduleId, direction: 'forward' }]
  const rev = links(target.moduleId, source.moduleId)
  if (rev) return [{ fieldId: rev.id, objectId: target.moduleId, direction: 'reverse' }]
  return null
}

// ---------------------------------------------------------------- canvas -> engine

const optionId = (f: Field | undefined, v: string) => f?.options?.find((o) => o.id === v || o.label.toLowerCase() === v.trim().toLowerCase())?.id ?? v
const asNumber = (v: string) => (v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : v)

function typedValue(f: Field | undefined, raw: string): string | number | boolean {
  const g = f ? typeGroup(f.type) : 'text'
  if (g === 'number') return asNumber(raw)
  if (g === 'bool') return /^(true|yes|y|1)$/i.test(raw.trim())
  if (g === 'choice' || g === 'multi') return optionId(f, raw)
  return raw
}

function conditionSpec(c: MappingCondition, f: Field | undefined): ConditionSpec {
  const v = c.value ?? ''
  const ref = `{${c.fieldId}}`
  switch (c.op) {
    case 'empty': case 'not_empty': return { fieldId: c.fieldId, op: c.op }
    case 'equals': case 'not_equals': return { fieldId: c.fieldId, op: c.op, value: typedValue(f, v) }
    case 'greater': case 'less': return { fieldId: c.fieldId, op: c.op, value: asNumber(v) }
    case 'contains': return { expr: `CONTAINS(${ref}, ${JSON.stringify(String(typedValue(f, v)))})` }
    case 'not_contains': return { expr: `NOT(CONTAINS(${ref}, ${JSON.stringify(String(typedValue(f, v)))}))` }
    default: return { fieldId: c.fieldId, op: 'not_empty' }
  }
}

function conditionSpecs(cfg: CanvasConfig, src: Module | undefined): ConditionSpec[] {
  const specs = cfg.conditions.map((c) => conditionSpec(c, src?.fields.find((f) => f.id === c.fieldId)))
  if (cfg.conditionMode === 'any' && specs.length > 1) return [{ expr: `OR(${specs.map(conditionExpr).join(', ')})` }]
  return specs
}

function valueSpec(cfg: CanvasConfig, sourceFieldId: string): ValueSpec {
  const entries = cfg.valueMap.filter((e) => e.from.trim() !== '')
  if (cfg.transform === 'none') return entries.length ? { kind: 'map', map: entries.map((e) => ({ from: e.from, to: e.to })) } : { kind: 'copy' }
  if (entries.length) throw new MappingTranslationError('The engine applies either a value mapping or a transformation, not both. Remove the value mapping rows or set the transformation to “No transformation”.')
  const ref = `{${sourceFieldId}}`
  const inner = (() => {
    switch (cfg.transform) {
      case 'trim': return `TRIM(TEXT(${ref}))`
      case 'uppercase': return `UPPER(TEXT(${ref}))`
      case 'lowercase': return `LOWER(TEXT(${ref}))`
      case 'to_text': return `TEXT(${ref})`
      case 'to_number': return `NUMBER(${ref})`
      case 'round': return `ROUND(NUMBER(${ref}))`
      case 'date_only': return `DATE_ADD(${ref}, 0, "days")`
      case 'template': {
        const parts = (cfg.template ?? '{{value}}').split('{{value}}')
        const args = parts.flatMap((p, i) => [...(p ? [JSON.stringify(p)] : []), ...(i < parts.length - 1 ? [`TEXT(${ref})`] : [])])
        if (args.length > 20) throw new MappingTranslationError('The template is too long for the engine: use {{value}} at most 9 times.')
        return args.length ? `CONCAT(${args.join(', ')})` : '""'
      }
    }
  })()
  // the canvas leaves an empty source to null handling instead of transforming it
  return { kind: 'expression', expr: `IF(ISBLANK(${ref}), NULL, ${inner})` }
}

const sameConditions = (a: CanvasConfig, b: CanvasConfig) => JSON.stringify([a.conditionMode, a.conditions]) === JSON.stringify([b.conditionMode, b.conditions])
const sameValue = (a: CanvasConfig, b: CanvasConfig) => JSON.stringify([a.valueMap, a.transform, a.transform === 'template' ? a.template : null]) === JSON.stringify([b.valueMap, b.transform, b.transform === 'template' ? b.template : null])
const untranslatable = (c: ConditionSpec) => 'expr' in c || c.op === 'in'

const canvasPart = (c: MappingConfig): CanvasConfig => ({
  conditionMode: c.conditionMode,
  conditions: c.conditions,
  valueMap: c.valueMap,
  transform: c.transform,
  ...(c.template !== undefined ? { template: c.template } : {}),
  nullHandling: c.nullHandling,
  ...(c.defaultValue !== undefined ? { defaultValue: c.defaultValue } : {}),
  conflictPolicy: c.conflictPolicy,
})

/**
 * The engine input for a canvas mapping. `base` is the stored definition being edited: its path, trigger, name and target
 * policies are kept, and so are its conditions / value when the person did not change them in the canvas.
 */
export function toFlowInput(m: Pick<FieldMapping, 'id' | 'source' | 'target'> & MappingConfig, modules: Module[], base?: DataFlowDefinition): DataFlowInput {
  const cfg = canvasPart(m)
  const src = modules.find((x) => x.id === m.source.moduleId)
  const sameEnds = !!base && base.source.objectId === m.source.moduleId && base.target.objectId === m.target.moduleId
  const path = sameEnds ? base!.path : pathBetween(modules, m.source, m.target)
  if (!path) {
    throw new MappingTranslationError(`${moduleName(modules, m.source.moduleId)} and ${moduleName(modules, m.target.moduleId)} are not linked by a relationship field, so the engine cannot tell which ${moduleName(modules, m.target.moduleId)} record to write. Add a relationship field between them first.`)
  }
  const derived = sameEnds ? canvasPart(fromDefinition(base!)) : undefined
  const tagged = !!base?.description?.startsWith(CANVAS_TAG)
  let conditions = derived && sameConditions(cfg, derived) ? base!.conditions : conditionSpecs(cfg, src)
  if (derived && !tagged && conditions !== base!.conditions && cfg.conditionMode === 'all') conditions = [...conditions, ...base!.conditions.filter(untranslatable)]
  const value = derived && sameValue(cfg, derived) ? base!.value : valueSpec(cfg, m.source.fieldId)
  const tag = CANVAS_TAG + JSON.stringify(cfg)
  const description = base?.description && !tagged ? base.description : tag.length <= TAG_MAX ? tag : undefined
  return {
    id: m.id,
    name: (base?.name ?? `${label(modules, m.source)} → ${label(modules, m.target)}`).slice(0, 200),
    ...(description ? { description } : {}),
    source: { objectId: m.source.moduleId, fieldId: m.source.fieldId },
    target: { objectId: m.target.moduleId, fieldId: m.target.fieldId },
    path,
    trigger: base?.trigger ?? { type: 'record.created_or_updated' },
    // stored definitions passed the same input schema when they were saved
    conditions: conditions as DataFlowInput['conditions'],
    value: value as DataFlowInput['value'],
    nullHandling: cfg.nullHandling === 'default' ? { mode: 'default', default: cfg.defaultValue ?? '' } : { mode: cfg.nullHandling },
    conflictPolicy: cfg.conflictPolicy === 'keep_existing' || cfg.conflictPolicy === 'only_if_empty' ? 'keep_existing' : 'overwrite',
    onMissingTarget: base?.onMissingTarget ?? 'skip',
    onMultipleTargets: base?.onMultipleTargets ?? 'all',
    ...(base?.maxDepth ? { maxDepth: base.maxDepth } : {}),
    ...(base?.maxAttempts ? { maxAttempts: base.maxAttempts } : {}),
  }
}

// ---------------------------------------------------------------- engine -> canvas

function parseTag(description: unknown): CanvasConfig | null {
  if (typeof description !== 'string' || !description.startsWith(CANVAS_TAG)) return null
  try {
    const c = JSON.parse(description.slice(CANVAS_TAG.length)) as CanvasConfig
    if (!Array.isArray(c.conditions) || !Array.isArray(c.valueMap) || typeof c.transform !== 'string' || typeof c.nullHandling !== 'string' || typeof c.conflictPolicy !== 'string') return null
    return { ...c, conditionMode: c.conditionMode === 'any' ? 'any' : 'all' }
  } catch {
    return null
  }
}

const str = (v: unknown) => (v === null || v === undefined ? undefined : Array.isArray(v) ? v.join(', ') : String(v))

/** The inspector settings of a stored definition (or of one stored version's definition). */
export function fromDefinition(def: Partial<DataFlowDefinition> & { id?: string }): MappingConfig {
  const enabled = def.enabled === true
  const tagged = parseTag(def.description)
  if (tagged) return { ...tagged, enabled }
  const conditions: MappingCondition[] = (def.conditions ?? []).flatMap((c, i) => (untranslatable(c) || 'expr' in c ? [] : [{ id: `${def.id ?? 'flow'}_c${i}`, fieldId: c.fieldId, op: c.op as MappingCondition['op'], value: str(c.value) }]))
  const v = def.value
  const nh = def.nullHandling
  return {
    enabled,
    conditionMode: 'all',
    conditions,
    valueMap: v?.kind === 'map' ? v.map.map((e, i) => ({ id: `${def.id ?? 'flow'}_v${i}`, from: String(e.from), to: str(e.to) ?? '' })) : [],
    transform: 'none',
    nullHandling: nh?.mode ?? 'skip',
    defaultValue: nh?.mode === 'default' ? str(nh.default) : undefined,
    conflictPolicy: def.conflictPolicy ?? 'overwrite',
  }
}

export function historyOf(id: string, versions: FlowVersionRow[]): MappingVersion[] {
  return versions.map((v) => ({
    version: v.version,
    savedAt: v.at,
    note: v.op === 'restore' ? `Restored version ${v.restoredFrom}` : v.op === 'create' ? 'Created (disabled)' : undefined,
    config: fromDefinition({ ...(v.def as Partial<DataFlowDefinition>), id, enabled: false }),
  }))
}

/** Disabled flows are drafts: every save and restore on the server switches a flow off until it is activated again. */
export function toFieldMapping(f: StoredFlow, history: MappingVersion[], now: string): FieldMapping {
  return {
    ...fromDefinition(f),
    id: f.id,
    workspaceId: f.workspaceId,
    source: { moduleId: f.source.objectId, fieldId: f.source.fieldId },
    target: { moduleId: f.target.objectId, fieldId: f.target.fieldId },
    status: f.enabled ? 'active' : 'draft',
    version: f.version,
    history,
    createdAt: f.createdAt ?? now,
    updatedAt: f.updatedAt ?? now,
  }
}

const REASON: Record<string, string> = {
  condition_false: 'the conditions were not met',
  no_target: 'no linked target record',
  null_value: 'the source is empty',
  unmapped_value: 'the value has no value-mapping entry',
  kept_existing: 'the target already has a value',
  flow_disabled: 'the flow was switched off',
  flow_changed: 'the flow was edited since',
}
const why = (r: Pick<DataFlowRun, 'reason' | 'error'>) => r.error ?? (r.reason ? (REASON[r.reason] ?? r.reason.replace(/_/g, ' ')) : 'unknown reason')

/** One engine run as a canvas run-log row. */
export function toMappingRun(r: DataFlowRun): MappingRun {
  const n = r.changes?.length ?? 0
  const base = { id: r.id, mappingId: r.flowId, workspaceId: r.workspaceId, at: r.finishedAt ?? r.startedAt, kind: 'run' as const }
  const v = `v${r.flowVersion}`
  switch (r.status) {
    case 'applied': return { ...base, status: 'success', message: `${v} wrote ${n} value${n === 1 ? '' : 's'} (record ${r.sourceRecordId})` }
    case 'noop': return { ...base, status: 'skipped', message: `${v} no change needed (record ${r.sourceRecordId})` }
    case 'skipped': return { ...base, status: 'skipped', message: `${v} skipped: ${why(r)} (record ${r.sourceRecordId})` }
    case 'retry': return { ...base, status: 'error', message: `${v} failed, will retry (attempt ${r.attempts}): ${why(r)}` }
    case 'retried': return { ...base, status: 'skipped', message: `${v} failed attempt ${r.attempts}, retried later` }
    case 'dead_letter': return { ...base, status: 'error', message: `${v} gave up after ${r.attempts} attempt${r.attempts === 1 ? '' : 's'}: ${why(r)}` }
    default: return { ...base, status: 'success', message: `${v} dry run (record ${r.sourceRecordId})` }
  }
}

export interface DryRunRow {
  recordId: string
  outcome: 'write' | 'skip' | 'error'
  detail: string
}

/** A server dry run of one record, in words. */
export function dryRunRow(recordId: string, runs: DataFlowRun[], validationErrors: string[] = []): DryRunRow {
  if (validationErrors.length) return { recordId, outcome: 'error', detail: validationErrors.join('; ') }
  const r = runs[0]
  if (!r) return { recordId, outcome: 'skip', detail: 'the engine did not run this flow for the record' }
  if (r.status === 'dry_run' || r.status === 'applied') {
    const c = r.changes[0]
    return c ? { recordId, outcome: 'write', detail: `${JSON.stringify(c.before ?? null)} → ${JSON.stringify(c.after ?? null)}${r.changes.length > 1 ? ` (+${r.changes.length - 1} more)` : ''}` } : { recordId, outcome: 'skip', detail: 'no change needed' }
  }
  if (r.status === 'noop') return { recordId, outcome: 'skip', detail: 'no change needed' }
  if (r.status === 'skipped') return { recordId, outcome: 'skip', detail: why(r) }
  return { recordId, outcome: 'error', detail: why(r) }
}
