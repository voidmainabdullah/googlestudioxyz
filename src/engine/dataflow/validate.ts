import type { CatalogField, ConditionSpec, DataFlowDefinition, FieldRef } from './types'
import { MULTI_OPTION_TYPES, OPTION_TYPES, UNWRITABLE_TYPES, type SchemaCatalog } from './catalog'
import { CoerceError, coerceToField, copyIncompatibility, typeIncompatibility } from './coerce'
import { compile, ExprError, parse, refsOf, type ExprRefs, type Node } from './expr'

export interface CompiledFlow {
  flow: DataFlowDefinition
  sourceField: CatalogField
  targetField: CatalogField
  conditions: Node[]
  value?: Node
  /** source fields whose change can change the result (the trigger set) */
  watched: string[]
  refs: ExprRefs
}

export interface FlowValidation {
  ok: boolean
  errors: string[]
  warnings: string[]
  compiled?: CompiledFlow
}

const key = (r: FieldRef) => `${r.objectId}.${r.fieldId}`
const lit = (v: unknown) => (typeof v === 'number' || typeof v === 'boolean' ? String(v) : v === null || v === undefined ? 'NULL' : JSON.stringify(String(v)))

/** a structured condition as an expression over the source record */
export function conditionExpr(c: ConditionSpec): string {
  if ('expr' in c) return c.expr
  const f = `{${c.fieldId}}`
  switch (c.op) {
    case 'equals': return `${f} = ${lit(c.value)}`
    case 'not_equals': return `${f} != ${lit(c.value)}`
    case 'greater': return `${f} > ${lit(c.value)}`
    case 'less': return `${f} < ${lit(c.value)}`
    case 'empty': return `ISBLANK(${f})`
    case 'not_empty': return `NOT(ISBLANK(${f}))`
    case 'in': return `OR(${(Array.isArray(c.value) ? c.value : [c.value]).map((v) => `${f} = ${lit(v)}`).join(', ') || 'FALSE'})`
  }
}

/** validates one flow against the catalogue; on success also returns its compiled form */
export function validateFlow(flow: DataFlowDefinition, catalog: SchemaCatalog): FlowValidation {
  const errors: string[] = []
  const warnings: string[] = []
  const srcObj = catalog.object(flow.source.objectId)
  const tgtObj = catalog.object(flow.target.objectId)
  if (!srcObj) errors.push(`Source object ${flow.source.objectId} does not exist`)
  if (!tgtObj) errors.push(`Target object ${flow.target.objectId} does not exist`)
  const sourceField = catalog.field(flow.source)
  const targetField = catalog.field(flow.target)
  if (srcObj && !sourceField) errors.push(`Source field ${key(flow.source)} does not exist`)
  if (tgtObj && !targetField) errors.push(`Target field ${key(flow.target)} does not exist`)
  if (!sourceField || !targetField) return { ok: false, errors, warnings }
  if (UNWRITABLE_TYPES.has(targetField.type)) errors.push(`${targetField.label} is computed (${targetField.type}) and cannot be a target`)
  if (flow.path.length === 0 && key(flow.source) === key(flow.target) && flow.value.kind !== 'constant') errors.push('A flow cannot write the field it reads on the same record')

  // relationship path: source object -> ... -> target object
  let cur = flow.source.objectId
  for (const [i, s] of flow.path.entries()) {
    if (s.direction === 'forward') {
      const f = catalog.field({ objectId: cur, fieldId: s.fieldId })
      if (!f?.relation) { errors.push(`Path step ${i + 1}: ${cur}.${s.fieldId} is not a link field`); break }
      if (f.relation.objectId !== s.objectId) { errors.push(`Path step ${i + 1}: ${cur}.${s.fieldId} links to ${f.relation.objectId}, not ${s.objectId}`); break }
    } else {
      const f = catalog.field({ objectId: s.objectId, fieldId: s.fieldId })
      if (!f?.relation) { errors.push(`Path step ${i + 1}: ${s.objectId}.${s.fieldId} is not a link field`); break }
      if (f.relation.objectId !== cur) { errors.push(`Path step ${i + 1}: ${s.objectId}.${s.fieldId} does not link to ${cur}`); break }
    }
    cur = s.objectId
  }
  if (!errors.some((e) => e.startsWith('Path step')) && cur !== flow.target.objectId) errors.push(`The path ends at ${cur}, but the target field is on ${flow.target.objectId}`)

  for (const f of flow.trigger.fields ?? []) if (!catalog.field({ objectId: flow.source.objectId, fieldId: f })) errors.push(`Trigger field ${flow.source.objectId}.${f} does not exist`)

  const scope = catalog.typeScope(flow.source.objectId, flow.target.objectId)
  const refs: ExprRefs = { source: [flow.source.fieldId], sourceLinks: [], target: [], rollups: [] }
  const merge = (r: ExprRefs) => {
    for (const f of r.source) if (!refs.source.includes(f)) refs.source.push(f)
    refs.sourceLinks.push(...r.sourceLinks)
    for (const f of r.target) if (!refs.target.includes(f)) refs.target.push(f)
    refs.rollups.push(...r.rollups)
  }
  const conditions: Node[] = []
  for (const [i, c] of flow.conditions.entries()) {
    try {
      const x = compile(conditionExpr(c), scope)
      if (x.refs.target.length || x.refs.rollups.length) errors.push(`Condition ${i + 1} may only read the source record`)
      if (x.type !== 'boolean' && x.type !== 'any') errors.push(`Condition ${i + 1} must be true/false, got ${x.type}`)
      conditions.push(x.ast)
      merge(x.refs)
    } catch (e) {
      errors.push(`Condition ${i + 1}: ${e instanceof Error ? e.message : String(e)}`)
    }
  }

  let value: Node | undefined
  const v = flow.value
  if (v.kind === 'copy') {
    const why = copyIncompatibility(sourceField, targetField)
    if (why) errors.push(`Type incompatibility: ${why}`)
  } else if (v.kind === 'constant') {
    try { coerceToField(v.value, targetField) } catch (e) { errors.push(`Constant: ${(e as Error).message}`) }
  } else if (v.kind === 'map') {
    const srcOpts = sourceField.options ?? []
    const isChoice = OPTION_TYPES.has(sourceField.type) || MULTI_OPTION_TYPES.has(sourceField.type)
    for (const m of v.map) {
      if (isChoice && !srcOpts.some((o) => o.id === String(m.from) || o.label.toLowerCase() === String(m.from).toLowerCase())) errors.push(`Mapping from "${String(m.from)}": not an option of ${sourceField.label}`)
      try { coerceToField(m.to, targetField) } catch (e) { errors.push(`Mapping to ${JSON.stringify(m.to)}: ${(e as CoerceError).message}`) }
    }
    if (v.default) try { coerceToField(v.default.to, targetField) } catch (e) { errors.push(`Default mapping: ${(e as Error).message}`) }
    if (isChoice && !v.default) {
      const unmapped = srcOpts.filter((o) => !v.map.some((m) => String(m.from) === o.id || String(m.from).toLowerCase() === o.label.toLowerCase()))
      if (unmapped.length) warnings.push(`No mapping for ${unmapped.map((o) => o.label).join(', ')}: those values are skipped`)
    }
  } else {
    try {
      const x = compile(v.expr, scope)
      const why = typeIncompatibility(x.type, targetField)
      if (why) errors.push(`Type incompatibility: ${why}`)
      value = x.ast
      merge(x.refs)
    } catch (e) {
      errors.push(`Value expression: ${e instanceof Error ? e.message : String(e)}`)
    }
  }
  if (flow.nullHandling.mode === 'default') {
    try { coerceToField(flow.nullHandling.default, targetField) } catch (e) { errors.push(`Null default: ${(e as Error).message}`) }
  }

  // a change to the link the path starts from moves the flow to another target; a change to a rolled-up row changes the total
  const rolled = refs.rollups.filter((r) => r.objectId === flow.source.objectId).flatMap((r) => [r.linkFieldId, r.fieldId, ...(r.filter ? [r.filter.fieldId] : [])])
  const pathLink = flow.path[0]?.direction === 'forward' ? [flow.path[0].fieldId] : []
  const watched = flow.trigger.fields?.length ? [...flow.trigger.fields] : [...new Set([...refs.source, ...rolled, ...pathLink])]
  return errors.length ? { ok: false, errors, warnings } : { ok: true, errors, warnings, compiled: { flow, sourceField, targetField, conditions, value, watched, refs } }
}

// ---------------------------------------------------------------- dependency graph, cycles
/** field -> fields it feeds, from flows (read -> target) and computed formulas (dependency -> formula field) */
export function dependencyGraph(flows: DataFlowDefinition[], catalog: SchemaCatalog): Map<string, { to: string; via: string }[]> {
  const g = new Map<string, { to: string; via: string }[]>()
  const edge = (from: string, to: string, via: string) => {
    if (!g.has(from)) g.set(from, [])
    if (!g.get(from)!.some((e) => e.to === to && e.via === via)) g.get(from)!.push({ to, via })
  }
  for (const f of flows) {
    const t = key(f.target)
    for (const r of readsOf(f, catalog)) edge(key(r), t, `flow:${f.id}`)
  }
  for (const o of catalog.objects) {
    for (const f of o.fields) {
      if (!f.formula) continue
      try {
        const r = refsOf(parse(f.formula))
        for (const d of r.source) edge(`${o.id}.${d}`, `${o.id}.${f.id}`, `formula:${o.id}.${f.id}`)
        for (const [link, d] of r.sourceLinks) {
          const to = o.fields.find((x) => x.id === link)?.relation?.objectId
          if (to) edge(`${to}.${d}`, `${o.id}.${f.id}`, `formula:${o.id}.${f.id}`)
        }
      } catch {
        // formulas in another syntax are not part of the graph
      }
    }
  }
  return g
}

/** every field a flow reads, resolved to objects */
export function readsOf(f: DataFlowDefinition, catalog: SchemaCatalog): FieldRef[] {
  const out: FieldRef[] = [f.source, ...(f.trigger.fields ?? []).map((fieldId) => ({ objectId: f.source.objectId, fieldId }))]
  const exprs = f.conditions.map(conditionExpr)
  if (f.value.kind === 'expression') exprs.push(f.value.expr)
  for (const e of exprs) {
    try {
      const r = refsOf(parse(e))
      out.push(...r.source.map((fieldId) => ({ objectId: f.source.objectId, fieldId })))
      out.push(...r.target.map((fieldId) => ({ objectId: f.target.objectId, fieldId })))
      for (const [link, d] of r.sourceLinks) {
        const to = catalog.field({ objectId: f.source.objectId, fieldId: link })?.relation?.objectId
        if (to) out.push({ objectId: to, fieldId: d })
      }
      for (const ro of r.rollups) out.push({ objectId: ro.objectId, fieldId: ro.fieldId }, { objectId: ro.objectId, fieldId: ro.linkFieldId })
    } catch {
      // reported by validateFlow
    }
  }
  return out
}

/** cycles in the field graph, each as the list of edges' `via` (flow:<id> / formula:<field>) around the loop */
export function findCycles(flows: DataFlowDefinition[], catalog: SchemaCatalog): { fields: string[]; via: string[] }[] {
  const g = dependencyGraph(flows, catalog)
  const state = new Map<string, 0 | 1 | 2>()
  const stack: { node: string; via: string }[] = []
  const cycles: { fields: string[]; via: string[] }[] = []
  const seen = new Set<string>()
  const visit = (n: string) => {
    state.set(n, 1)
    for (const e of g.get(n) ?? []) {
      // a flow whose target is also one of its own reads on a DIFFERENT record (via a path) is not a cycle in the field graph
      // unless the field nodes repeat; self-edges are reported as cycles
      if (state.get(e.to) === 1) {
        const i = stack.findIndex((s) => s.node === e.to)
        const loop = [...stack.slice(i + 1).map((s) => s.via), e.via]
        const fields = [e.to, ...stack.slice(i + 1).map((s) => s.node)]
        const sig = [...loop].sort().join('|')
        if (!seen.has(sig)) { seen.add(sig); cycles.push({ fields, via: loop }) }
      } else if (!state.get(e.to)) {
        stack.push({ node: e.to, via: e.via })
        visit(e.to)
        stack.pop()
      }
    }
    state.set(n, 2)
  }
  for (const n of g.keys()) if (!state.get(n)) { stack.length = 0; stack.push({ node: n, via: '' }); visit(n) }
  return cycles
}

/** validates a flow AND checks that adding it to the existing flows does not create a cycle */
export function validateWithGraph(flow: DataFlowDefinition, others: DataFlowDefinition[], catalog: SchemaCatalog): FlowValidation {
  const v = validateFlow(flow, catalog)
  const all = [...others.filter((o) => o.id !== flow.id), flow]
  const cycles = findCycles(all, catalog).filter((c) => c.via.includes(`flow:${flow.id}`))
  if (cycles.length) {
    const errors = [...v.errors, ...cycles.map((c) => `Cycle: ${c.fields.join(' -> ')} -> ${c.fields[0]} (through ${c.via.join(', ')})`)]
    return { ok: false, errors, warnings: v.warnings }
  }
  return v
}

/** the flows that read a field, and everything downstream of it (for impact previews and change detection) */
export function downstreamOf(ref: FieldRef, flows: DataFlowDefinition[], catalog: SchemaCatalog): { flows: string[]; fields: string[] } {
  const g = dependencyGraph(flows, catalog)
  const fields = new Set<string>()
  const fl = new Set<string>()
  const q = [key(ref)]
  while (q.length) {
    const n = q.shift()!
    for (const e of g.get(n) ?? []) {
      if (e.via.startsWith('flow:')) fl.add(e.via.slice(5))
      if (!fields.has(e.to)) { fields.add(e.to); q.push(e.to) }
    }
  }
  return { flows: [...fl], fields: [...fields] }
}

export { ExprError }
