import type { CatalogField, CatalogObject, Cardinality, DataFlowDefinition, FieldRef } from './types'
import { parse, refsOf, type ExprType, type RollupRef, type TypeScope } from './expr'

/**
 * The schema catalogue: objects (CRM modules), their fields by stable id with types and options, the relationships between
 * them, and the workspace documents that depend on fields (flows, forms, views, formulas, automations, dashboards).
 * Built from what the database returns to the signed-in member, so it never shows more than they may read.
 */
export interface ModuleLike {
  id: string
  name: string
  fields: Record<string, unknown>[]
}

export interface ObjectDocLike {
  kind: string
  id: string
  name?: string
  moduleId?: string | null
  doc: Record<string, unknown>
  deletedAt?: string | null
}

const NUMBER_TYPES = new Set(['number', 'currency', 'percentage', 'rating', 'autoId'])
const TEXT_TYPES = new Set(['shortText', 'longText', 'email', 'phone', 'website', 'address', 'user', 'color', 'time', 'password', 'file', 'image', 'document', 'signature'])
export const OPTION_TYPES = new Set(['dropdown', 'radio'])
export const MULTI_OPTION_TYPES = new Set(['multiSelect', 'checkboxes', 'tags'])
/** values the database computes or refuses to store: a flow may read them but never write them */
export const UNWRITABLE_TYPES = new Set(['formula', 'autoId'])

export const isToMany = (c?: Cardinality) => c === 'one-to-many' || c === 'many-to-many'

/** the expression type of a stored field value */
export function valueTypeOf(f: Pick<CatalogField, 'type'>): ExprType {
  if (NUMBER_TYPES.has(f.type)) return 'number'
  if (f.type === 'date' || f.type === 'datetime') return 'date'
  if (f.type === 'yesNo') return 'boolean'
  if (OPTION_TYPES.has(f.type)) return 'text'
  if (MULTI_OPTION_TYPES.has(f.type)) return 'text[]'
  if (f.type === 'formula') return 'any'
  if (f.type === 'relationship') return 'text'
  if (TEXT_TYPES.has(f.type)) return 'text'
  return 'any'
}

const asCardinality = (v: unknown): Cardinality => (v === 'one-to-one' || v === 'one-to-many' || v === 'many-to-many' ? v : 'many-to-one')

export function catalogField(objectId: string, raw: Record<string, unknown>): CatalogField {
  const rel = raw.relation as { moduleId?: string; cardinality?: string } | undefined
  const opts = Array.isArray(raw.options) ? (raw.options as { id?: unknown; label?: unknown }[]).filter((o) => o && typeof o.id === 'string').map((o) => ({ id: String(o.id), label: String(o.label ?? o.id) })) : undefined
  return {
    id: String(raw.id),
    objectId,
    label: String(raw.label ?? raw.id),
    type: String(raw.type ?? 'shortText'),
    ...(opts?.length ? { options: opts } : {}),
    ...(raw.type === 'relationship' && rel?.moduleId ? { relation: { objectId: rel.moduleId, cardinality: asCardinality(rel.cardinality) } } : {}),
    ...(typeof raw.formula === 'string' ? { formula: raw.formula } : {}),
    ...(raw.required ? { required: true } : {}),
    ...(raw.readOnly || raw.calculated ? { readOnly: true } : {}),
  }
}

export class SchemaCatalog {
  readonly objects: CatalogObject[]
  private byId: Map<string, CatalogObject>

  constructor(modules: ModuleLike[], readonly docs: ObjectDocLike[] = [], readonly flows: DataFlowDefinition[] = []) {
    this.objects = modules.map((m) => ({ id: m.id, name: m.name, fields: (m.fields ?? []).filter((f) => f && typeof f.id === 'string').map((f) => catalogField(m.id, f)) }))
    this.byId = new Map(this.objects.map((o) => [o.id, o]))
  }

  object(id: string): CatalogObject | undefined {
    return this.byId.get(id)
  }

  field(ref: FieldRef): CatalogField | undefined {
    return this.byId.get(ref.objectId)?.fields.find((f) => f.id === ref.fieldId)
  }

  /** every link field, as an edge in both directions */
  relationships(): { from: FieldRef; to: string; cardinality: Cardinality }[] {
    return this.objects.flatMap((o) => o.fields.filter((f) => f.relation).map((f) => ({ from: { objectId: o.id, fieldId: f.id }, to: f.relation!.objectId, cardinality: f.relation!.cardinality })))
  }

  /** expression type scope for a flow whose source is `objectId` and whose target object is `targetObjectId` */
  typeScope(objectId: string, targetObjectId?: string): TypeScope {
    return {
      source: (path) => {
        const f = this.field({ objectId, fieldId: path[0] })
        if (!f) return undefined
        if (path.length === 1) return valueTypeOf(f)
        if (!f.relation) return undefined
        const g = this.field({ objectId: f.relation.objectId, fieldId: path[1] })
        if (!g) return undefined
        const t = valueTypeOf(g)
        return isToMany(f.relation.cardinality) ? (t.endsWith('[]') ? t : (`${t === 'null' ? 'any' : t}[]` as ExprType)) : t
      },
      target: (fieldId) => {
        if (!targetObjectId) return undefined
        const f = this.field({ objectId: targetObjectId, fieldId })
        return f ? valueTypeOf(f) : undefined
      },
      rollup: (r: RollupRef) => {
        const link = this.field({ objectId: r.objectId, fieldId: r.linkFieldId })
        if (!link?.relation || (targetObjectId && link.relation.objectId !== targetObjectId)) return undefined
        if (r.filter && !this.field({ objectId: r.objectId, fieldId: r.filter.fieldId })) return undefined
        const f = this.field({ objectId: r.objectId, fieldId: r.fieldId })
        return f ? valueTypeOf(f) : undefined
      },
    }
  }

  /** what depends on one field: shown before a field is deleted, and used to disable dependent flows */
  impactOfFieldDeletion(ref: FieldRef): FieldImpact {
    const out: FieldImpact = { field: ref, flows: [], forms: [], views: [], formulas: [], automations: [], dashboards: [], other: [] }
    for (const flow of this.flows) {
      const where = flowReferences(flow, this).filter((r) => r.objectId === ref.objectId && r.fieldId === ref.fieldId).map((r) => r.via)
      if (where.length) out.flows.push({ id: flow.id, name: flow.name, enabled: flow.enabled, via: [...new Set(where)] })
    }
    for (const o of this.objects) {
      for (const f of o.fields) {
        if (!f.formula || (o.id === ref.objectId && f.id === ref.fieldId)) continue
        try {
          const refs = refsOf(parse(f.formula))
          const hit = (o.id === ref.objectId && refs.source.includes(ref.fieldId)) || refs.sourceLinks.some(([link, g]) => g === ref.fieldId && o.fields.find((x) => x.id === link)?.relation?.objectId === ref.objectId)
          if (hit) out.formulas.push({ id: `${o.id}.${f.id}`, name: `${o.name} · ${f.label}` })
        } catch {
          // a formula in another syntax: fall back to a literal search for the field id
          if (o.id === ref.objectId && new RegExp(`\\{\\s*${ref.fieldId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\}`).test(f.formula)) out.formulas.push({ id: `${o.id}.${f.id}`, name: `${o.name} · ${f.label}` })
        }
      }
    }
    for (const d of this.docs) {
      if (d.deletedAt) continue
      const paths = docMentions(d, ref)
      if (!paths.length) continue
      const entry = { id: d.id, name: d.name || d.id, paths: paths.slice(0, 10) }
      if (d.kind === 'form') out.forms.push(entry)
      else if (d.kind === 'view') out.views.push(entry)
      else if (d.kind === 'workflow') out.automations.push(entry)
      else if (d.kind === 'dashboard' || d.kind === 'widget') out.dashboards.push(entry)
      else out.other.push({ ...entry, kind: d.kind })
    }
    return out
  }
}

export interface FieldImpact {
  field: FieldRef
  flows: { id: string; name: string; enabled: boolean; via: string[] }[]
  forms: { id: string; name: string; paths: string[] }[]
  views: { id: string; name: string; paths: string[] }[]
  formulas: { id: string; name: string }[]
  automations: { id: string; name: string; paths: string[] }[]
  dashboards: { id: string; name: string; paths: string[] }[]
  other: { id: string; name: string; kind: string; paths: string[] }[]
}

export const impactCount = (i: FieldImpact) => i.flows.length + i.forms.length + i.views.length + i.formulas.length + i.automations.length + i.dashboards.length + i.other.length

/**
 * Where a document mentions a field: any string equal to the field id, inside a document that belongs to (or mentions) the
 * field's object. Generic on purpose: forms, views, widgets and automations each store field ids in their own keys.
 */
function docMentions(d: ObjectDocLike, ref: FieldRef): string[] {
  const docText = JSON.stringify(d.doc)
  const belongs = d.moduleId === ref.objectId || docText.includes(`"${ref.objectId}"`)
  if (!belongs) return []
  const found: string[] = []
  const walk = (v: unknown, path: string, depth: number) => {
    if (depth > 12 || found.length > 20) return
    if (typeof v === 'string') {
      if (v === ref.fieldId || new RegExp(`\\{\\s*${ref.fieldId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\}`).test(v)) found.push(path || '(root)')
      return
    }
    if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${path}[${i}]`, depth + 1))
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, path ? `${path}.${k}` : k, depth + 1)
  }
  walk(d.doc, '', 0)
  return found
}

/** every field a flow touches, with how: source, target, trigger, condition, value, path */
export function flowReferences(flow: DataFlowDefinition, catalog?: SchemaCatalog): (FieldRef & { via: string })[] {
  const out: (FieldRef & { via: string })[] = [
    { ...flow.source, via: 'source' },
    { ...flow.target, via: 'target' },
    ...(flow.trigger.fields ?? []).map((fieldId) => ({ objectId: flow.source.objectId, fieldId, via: 'trigger' })),
  ]
  let cur = flow.source.objectId
  for (const s of flow.path) {
    out.push({ objectId: s.direction === 'forward' ? cur : s.objectId, fieldId: s.fieldId, via: 'path' })
    cur = s.objectId
  }
  const exprs: [string, string][] = []
  for (const c of flow.conditions) if ('expr' in c) exprs.push([c.expr, 'condition'])
    else out.push({ objectId: flow.source.objectId, fieldId: c.fieldId, via: 'condition' })
  if (flow.value.kind === 'expression') exprs.push([flow.value.expr, 'value'])
  for (const [src, via] of exprs) {
    try {
      const r = refsOf(parse(src))
      for (const f of r.source) out.push({ objectId: flow.source.objectId, fieldId: f, via })
      for (const f of r.target) out.push({ objectId: flow.target.objectId, fieldId: f, via })
      for (const ro of r.rollups) {
        out.push({ objectId: ro.objectId, fieldId: ro.linkFieldId, via })
        out.push({ objectId: ro.objectId, fieldId: ro.fieldId, via })
        if (ro.filter) out.push({ objectId: ro.objectId, fieldId: ro.filter.fieldId, via })
      }
      for (const [link, f] of r.sourceLinks) {
        const to = catalog?.field({ objectId: flow.source.objectId, fieldId: link })?.relation?.objectId
        if (to) out.push({ objectId: to, fieldId: f, via })
      }
    } catch {
      // invalid expressions are reported by validateFlow
    }
  }
  return out
}
