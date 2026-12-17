import type { DataFlowLink, ID, Module } from '#/types'
import type { Calculation } from '#/engine/schema'
import { calcPaths } from '#/engine/dependencies'
import type { RelationEdge } from '#/utils/dataflow'
import type { CanvasEdge, CanvasField, CanvasGraph, CanvasNode, FieldMapping, FlowStatus } from './types'
import { mappingProblems, refKey, type CheckContext } from './validate'

const FORMULA_FUNCS = new Set(['IF', 'ROUND', 'ABS', 'MIN', 'MAX', 'SUM', 'AVG', 'CONCAT', 'UPPER', 'LOWER', 'LEN', 'TODAY', 'NOW', 'DAYS_BETWEEN', 'AND', 'OR', 'NOT', 'FLOOR', 'CEIL', 'TRIM', 'ISEMPTY'])

/** Fields a formula field reads: `{name}` references and bare identifiers that name a field of the same module. */
export function formulaRefs(m: Module, formula: string): string[] {
  const out = new Set<string>()
  const byName = (n: string) => m.fields.find((f) => f.name === n || f.id === n || f.label === n)
  for (const hit of formula.matchAll(/\{([^}]+)\}/g)) { const f = byName(hit[1].trim()); if (f) out.add(f.id) }
  const bare = formula.replace(/\{[^}]*\}/g, ' ').replace(/"[^"]*"|'[^']*'/g, ' ')
  for (const hit of bare.matchAll(/[A-Za-z_][A-Za-z0-9_]*/g)) {
    if (FORMULA_FUNCS.has(hit[0].toUpperCase())) continue
    const f = byName(hit[0])
    if (f) out.add(f.id)
  }
  return [...out]
}

export interface CalcDep { id: string; label: string; from: string; to: string }

/** Field-to-field dependencies from formula fields and record-level calculations, as `moduleId.fieldId` keys. */
export function calculationDeps(modules: Module[], calcs: Calculation[]): CalcDep[] {
  const out: CalcDep[] = []
  for (const m of modules) {
    for (const f of m.fields) {
      if (f.type !== 'formula' || !f.formula) continue
      for (const r of formulaRefs(m, f.formula)) if (r !== f.id) out.push({ id: `fx:${m.id}:${f.id}:${r}`, label: `ƒ ${f.label}`, from: `${m.id}.${r}`, to: `${m.id}.${f.id}` })
    }
  }
  for (const c of calcs) {
    if (c.enabled === false) continue
    let paths: ReturnType<typeof calcPaths>
    try { paths = calcPaths(c, modules) } catch { continue }
    for (const w of paths.writes) {
      if (w.includes('.~')) continue
      for (const r of paths.reads) if (!r.includes('.~') && r !== w) out.push({ id: `calc:${c.id}:${r}:${w}`, label: `ƒ ${c.name}`, from: r, to: w })
    }
  }
  return out
}

const split = (k: string) => { const i = k.indexOf('.'); return { moduleId: k.slice(0, i), fieldId: k.slice(i + 1) } }

export interface GraphInput {
  modules: Module[]
  recordCounts: Record<ID, number>
  flows: DataFlowLink[]
  rels: RelationEdge[]
  mappings: FieldMapping[]
  calcDeps: CalcDep[]
}

export function buildCanvasGraph(input: GraphInput): CanvasGraph & { problems: Map<string, string[]> } {
  const { modules, recordCounts, flows, rels, mappings, calcDeps } = input
  const ids = new Set(modules.map((m) => m.id))
  const ctx: CheckContext = { modules, mappings, calcDeps: calcDeps.map((d) => [d.from, d.to]) }
  const problems = new Map<string, string[]>()
  for (const m of mappings) { const p = mappingProblems(m, ctx); if (p.length) problems.set(m.id, p) }

  const inc = new Map<string, number>()
  const out = new Map<string, number>()
  const mapped = new Set<string>()
  const bump = (map: Map<string, number>, k: string) => map.set(k, (map.get(k) ?? 0) + 1)
  for (const m of mappings) { bump(out, refKey(m.source)); bump(inc, refKey(m.target)); mapped.add(refKey(m.source)); mapped.add(refKey(m.target)) }
  for (const f of flows) {
    for (const x of f.action.mappings) { bump(out, `${f.sourceModuleId}.${x.sourceFieldId}`); bump(inc, `${f.targetModuleId}.${x.targetFieldId}`); mapped.add(`${f.sourceModuleId}.${x.sourceFieldId}`); mapped.add(`${f.targetModuleId}.${x.targetFieldId}`) }
    for (const s of f.action.sets) { bump(inc, `${f.targetModuleId}.${s.targetFieldId}`); mapped.add(`${f.targetModuleId}.${s.targetFieldId}`); if (s.mode === 'copy' && s.sourceFieldId) bump(out, `${f.sourceModuleId}.${s.sourceFieldId}`) }
  }
  for (const d of calcDeps) { bump(out, d.from); bump(inc, d.to) }
  const computedKeys = new Set(calcDeps.map((d) => d.to))

  const relIn = new Map<ID, number>()
  for (const r of rels) relIn.set(r.toId, (relIn.get(r.toId) ?? 0) + 1)

  const nodes: CanvasNode[] = modules.map((m) => {
    const touching = mappings.filter((x) => x.source.moduleId === m.id || x.target.moduleId === m.id)
    const flowsHere = flows.filter((f) => f.sourceModuleId === m.id || f.targetModuleId === m.id)
    let status: FlowStatus = 'idle'
    if (touching.some((x) => problems.has(x.id))) status = 'error'
    else if (touching.some((x) => x.status === 'active' && x.enabled) || flowsHere.some((f) => f.enabled)) status = 'active'
    else if (touching.length || flowsHere.length) status = 'paused'
    const fields: CanvasField[] = [...m.fields].sort((a, b) => a.order - b.order).map((f) => {
      const k = `${m.id}.${f.id}`
      return {
        id: f.id, label: f.label, type: f.type,
        computed: f.type === 'formula' || !!f.calculated || !!f.formulaSpec || computedKeys.has(k),
        relationTo: f.type === 'relationship' ? f.relation?.moduleId : undefined,
        incoming: inc.get(k) ?? 0, outgoing: out.get(k) ?? 0, mapped: mapped.has(k),
      }
    })
    return { id: m.id, name: m.name, icon: m.icon, color: m.color, records: recordCounts[m.id] ?? 0, fields, relOut: rels.filter((r) => r.fromId === m.id).length, relIn: relIn.get(m.id) ?? 0, status }
  })

  const edges: CanvasEdge[] = []
  for (const r of rels) if (ids.has(r.fromId) && ids.has(r.toId)) edges.push({ id: r.id, kind: 'relationship', from: { moduleId: r.fromId, fieldId: r.fieldId }, to: { moduleId: r.toId }, label: r.label, enabled: true, refId: r.id })
  for (const f of flows) if (ids.has(f.sourceModuleId) && ids.has(f.targetModuleId)) edges.push({ id: `auto:${f.id}`, kind: 'automation', from: { moduleId: f.sourceModuleId }, to: { moduleId: f.targetModuleId }, label: f.name, enabled: f.enabled, refId: f.id })
  for (const d of calcDeps) {
    const a = split(d.from)
    const b = split(d.to)
    if (ids.has(a.moduleId) && ids.has(b.moduleId)) edges.push({ id: d.id, kind: 'calculation', from: a, to: b, label: d.label, enabled: true, refId: d.id })
  }
  for (const m of mappings) {
    if (!ids.has(m.source.moduleId) || !ids.has(m.target.moduleId)) continue
    const tf = modules.find((x) => x.id === m.target.moduleId)?.fields.find((f) => f.id === m.target.fieldId)
    const sf = modules.find((x) => x.id === m.source.moduleId)?.fields.find((f) => f.id === m.source.fieldId)
    edges.push({ id: `map:${m.id}`, kind: 'mapping', from: m.source, to: m.target, label: `${sf?.label ?? '?'} → ${tf?.label ?? '?'}`, enabled: m.enabled && m.status !== 'draft', error: problems.has(m.id), refId: m.id })
  }
  return { nodes, edges, problems }
}

export interface SearchHit { moduleId: ID; fieldId?: string; label: string; sub: string }

/** Objects and fields whose name contains the query (case and accent insensitive). */
export function searchGraph(nodes: CanvasNode[], q: string, limit = 30): SearchHit[] {
  const norm = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  const needle = norm(q.trim())
  if (!needle) return []
  const hits: SearchHit[] = []
  for (const n of nodes) {
    if (norm(n.name).includes(needle)) hits.push({ moduleId: n.id, label: n.name, sub: `Module · ${n.fields.length} fields` })
  }
  for (const n of nodes) {
    for (const f of n.fields) if (norm(f.label).includes(needle)) hits.push({ moduleId: n.id, fieldId: f.id, label: f.label, sub: `${n.name} · ${f.type}` })
  }
  return hits.slice(0, limit)
}
