import { DataFlowDef, FormulaDef, WorkflowDef, type Blueprint } from '../blueprint/schema'
import type { z } from 'zod'

/**
 * Step two of a new build. The first model answer is the data model only (it has to fit one response). Calculations, data flows and
 * automations are then designed by one specialist agent each, from that validated data model, and merged in. Each agent's answer is
 * checked item by item, and the merged design goes through the same validation as everything else (a part that fails is set aside and
 * reported, never kept and never guessed).
 */
export type LayerId = 'formulas' | 'dataFlows' | 'workflows'
export interface Layer { id: LayerId; agent: string; label: string; noun: string; instruction: string; schema: z.ZodType }

export const LAYERS: readonly Layer[] = [
  {
    id: 'formulas', agent: 'Calculations agent', label: 'Adding calculations', noun: 'calculation', schema: FormulaDef,
    instruction: 'LAYER: calculations. Add the formulas this business needs on top of the data model (totals, balances, weighted values, counts and sums over related records, days overdue). Put them in "formulas"; return "dataFlows" and "workflows" as [].',
  },
  {
    id: 'dataFlows', agent: 'Data Flow agent', label: 'Connecting fields with data flows', noun: 'data flow', schema: DataFlowDef,
    instruction: 'LAYER: data flows. Add field-to-field syncs between LINKED modules where one field should keep another current (for example a deal stage into its account status). Put them in "dataFlows"; return "formulas" and "workflows" as [].',
  },
  {
    id: 'workflows', agent: 'Automation agent', label: 'Designing automations', noun: 'automation', schema: WorkflowDef,
    instruction: 'LAYER: automations. Add the in-app automations this business needs (follow-up tasks, reminders, stage changes). Put them in "workflows"; return "formulas" and "dataFlows" as [].',
  },
]

/** the validated data model as compact text for an agent: ids, labels, types and option ids, nothing else */
export function designDigest(bp: Pick<Blueprint, 'meta' | 'modules' | 'relationships' | 'pipelines' | 'formulas' | 'dataFlows'>): string {
  const mods = bp.modules.map((m) => ({
    id: m.id, name: m.plural ?? m.singular ?? m.id, kind: m.kind,
    fields: m.fields.map((f) => ({ id: f.id, label: f.label, type: f.type, ...(f.options?.length ? { options: f.options.map((o) => o.id) } : {}), ...(f.currency ? { currency: f.currency } : {}) })),
  }))
  const rels = bp.relationships.map((r) => ({ id: r.id, from: r.sourceModuleId, to: r.targetModuleId, cardinality: r.cardinality }))
  return JSON.stringify({ currency: bp.meta.currency, modules: mods, relationships: rels, pipelines: bp.pipelines.map((p) => ({ moduleId: p.moduleId, stages: p.stages.map((s) => s.id) })), existingFormulas: (bp.formulas ?? []).map((f) => `${f.moduleId}.${f.id}`), existingDataFlows: (bp.dataFlows ?? []).map((f) => f.id) })
}

export interface Taken<T> { items: T[]; dropped: number }
/** the items of an agent's list that are well formed (a malformed one is dropped and counted, it never spoils the others) */
export function takeValid<T>(list: unknown, schema: z.ZodType): Taken<T> {
  if (!Array.isArray(list)) return { items: [], dropped: 0 }
  const items: T[] = []
  let dropped = 0
  for (const x of list) {
    const r = schema.safeParse(x)
    if (r.success) items.push(r.data as T)
    else dropped++
  }
  return { items, dropped }
}

/** add the agents' items to a design; an id that already exists is kept as it was */
export function mergeLayers(raw: unknown, added: Partial<Record<LayerId, unknown[]>>): { raw: unknown; added: Record<LayerId, number> } {
  const out = structuredClone(raw) as Record<string, any>
  const count: Record<LayerId, number> = { formulas: 0, dataFlows: 0, workflows: 0 }
  for (const id of ['formulas', 'dataFlows', 'workflows'] as const) {
    const cur = (Array.isArray(out[id]) ? out[id] : []) as { id: string; moduleId?: string }[]
    const key = (x: { id: string; moduleId?: string }) => (id === 'formulas' ? `${x.moduleId}.${x.id}` : x.id)
    const seen = new Set(cur.map(key))
    for (const x of (added[id] ?? []) as { id: string; moduleId?: string }[]) {
      if (seen.has(key(x))) continue
      seen.add(key(x))
      cur.push(x)
      count[id]++
    }
    out[id] = cur
  }
  return { raw: out, added: count }
}

export interface MergeOutcome<O> { raw: unknown; outcome: O; omitted: { kind: string; id: string; where?: string; reason: string }[]; skipped: LayerId[]; added: Record<LayerId, number> }

/**
 * Put the agents' layers onto the validated data model, keeping as much as is correct and never less than the data model itself.
 *  1. all three layers together; if that passes, done.
 *  2. otherwise set aside only the parts that fail (salvage) and keep the rest.
 *  3. if even that cannot be made to pass, add the layers ONE AT A TIME (each with its own salvage); a layer that cannot be made to
 *     pass is skipped and said so. The data model that already passed is the floor: this never returns something that does not validate.
 */
export function mergeBest<O extends { report: { ok: boolean } }>(
  base: unknown, baseOutcome: O, picked: Partial<Record<LayerId, unknown[]>>,
  tools: { validate: (r: unknown) => O; salvage: (r: unknown) => { raw: unknown; omitted: MergeOutcome<O>['omitted'] } | null; prepare: (r: unknown) => unknown },
): MergeOutcome<O> {
  const none: Record<LayerId, number> = { formulas: 0, dataFlows: 0, workflows: 0 }
  const all = mergeLayers(base, picked)
  const full = tools.prepare(all.raw)
  const o1 = tools.validate(full)
  if (o1.report.ok) return { raw: full, outcome: o1, omitted: [], skipped: [], added: all.added }
  const s1 = tools.salvage(full)
  if (s1) {
    const raw = tools.prepare(s1.raw)
    const o = tools.validate(raw)
    if (o.report.ok) return { raw, outcome: o, omitted: s1.omitted, skipped: [], added: all.added }
  }
  // one layer at a time, on top of what has been accepted so far
  let raw = base, outcome = baseOutcome
  const omitted: MergeOutcome<O>['omitted'] = []
  const skipped: LayerId[] = []
  const added = { ...none }
  for (const id of ['formulas', 'workflows', 'dataFlows'] as const) {
    const items = picked[id] ?? []
    if (!items.length) continue
    const m = mergeLayers(raw, { [id]: items })
    const cand = tools.prepare(m.raw)
    const oc = tools.validate(cand)
    if (oc.report.ok) { raw = cand; outcome = oc; added[id] = m.added[id]; continue }
    const sv = tools.salvage(cand)
    const rr = sv ? tools.prepare(sv.raw) : undefined
    const or = rr === undefined ? undefined : tools.validate(rr)
    if (sv && rr !== undefined && or?.report.ok) { raw = rr; outcome = or; omitted.push(...sv.omitted); added[id] = Math.max(0, m.added[id] - sv.omitted.filter((x) => x.kind !== 'field').length); continue }
    skipped.push(id)
  }
  return { raw, outcome, omitted, skipped, added }
}
