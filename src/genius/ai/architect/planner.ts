import { nameKey } from './text-utils'
import type { Provenance, RequirementSpec, SpecItem, WorkspaceView } from './types'

/**
 * Stage 5: execution plan. Turns the spec into dependency-ordered steps:
 *   modules -> fields -> relationships -> forms -> workflows -> dashboards -> roles
 * A step never comes before something it needs (a field needs its module, a relationship both modules, a child module its parent
 * module, a form its fields, ...). Circular needs are detected, reported and broken deterministically instead of looping.
 * Pure: the plan describes the work for the model and for the validator; it never executes anything.
 */
export type StepKind = 'module' | 'field' | 'relationship' | 'form' | 'workflow' | 'dashboard' | 'role'
export type StepAction = 'create' | 'modify' | 'remove' | 'keep'

export interface PlanStep {
  id: string
  kind: StepKind
  name: string
  module?: string
  action: StepAction
  deps: string[]
  source: Provenance
  reason: string
}

export interface Plan {
  steps: PlanStep[]
  /** the same steps, ids in execution order (also the order of `steps`) */
  order: string[]
  /** each entry is the ids of one dependency cycle that was found (and broken) */
  cycles: string[][]
  warnings: string[]
  /** things the person said they do NOT want: the design must leave them out */
  excluded: string[]
}

export const STAGE_RANK: Record<StepKind, number> = { module: 0, field: 1, relationship: 2, form: 3, workflow: 4, dashboard: 5, role: 6 }

export interface SortNode {
  id: string
  deps: string[]
  rank: number
}

/**
 * Stable topological sort (Kahn). Ties go to the lower stage rank, then to the original position. When only cyclic nodes are left,
 * the cycle is found, recorded and its closing edge dropped so the sort always finishes.
 */
export function topoSort<T extends SortNode>(nodes: T[]): { order: T[]; cycles: string[][] } {
  const byId = new Map(nodes.map((n, i) => [n.id, { n, i }]))
  const deps = new Map<string, Set<string>>(nodes.map((n) => [n.id, new Set(n.deps.filter((d) => d !== n.id && byId.has(d)))]))
  const done = new Set<string>()
  const order: T[] = []
  const cycles: string[][] = []
  const pick = () => {
    let best: { n: T; i: number } | undefined
    for (const [id, set] of deps) {
      if (done.has(id) || [...set].some((d) => !done.has(d))) continue
      const c = byId.get(id)!
      if (!best || c.n.rank < best.n.rank || (c.n.rank === best.n.rank && c.i < best.i)) best = c
    }
    return best
  }
  while (order.length < nodes.length) {
    const next = pick()
    if (next) {
      done.add(next.n.id)
      order.push(next.n)
      continue
    }
    // only cycles are left: walk dependencies from the first remaining node until one repeats
    const remaining = nodes.filter((n) => !done.has(n.id))
    const path: string[] = []
    let cur = remaining[0].id
    while (!path.includes(cur)) {
      path.push(cur)
      cur = [...deps.get(cur)!].find((d) => !done.has(d))!
    }
    const cycle = path.slice(path.indexOf(cur))
    cycles.push(cycle)
    deps.get(cycle[cycle.length - 1])!.delete(cycle[0])
  }
  return { order, cycles }
}

const modId = (name: string) => `module:${nameKey(name)}`

export function buildPlan(spec: RequirementSpec, workspace?: WorkspaceView): Plan {
  const warnings: string[] = []
  const excluded: string[] = []
  const wsModules = new Map((workspace?.modules ?? []).filter((m) => !m.system && !m.archived).map((m) => [nameKey(m.name), m]))
  const remove = spec.requestType === 'remove'
  const steps = new Map<string, PlanStep>()
  const add = (s: PlanStep) => {
    if (!steps.has(s.id)) steps.set(s.id, s)
  }
  const wanted = (i: SpecItem) => i.source !== 'recommended'

  const take = (items: SpecItem[]) => {
    const out: SpecItem[] = []
    for (const i of items) {
      if (!wanted(i)) continue
      if (i.negated && !remove) {
        excluded.push(`${i.category} "${i.name}"${i.module ? ` (in ${i.module})` : ''}`)
        continue
      }
      out.push(i)
    }
    return out
  }
  const actionOf = (i: SpecItem, existing: boolean): StepAction => (i.negated && remove ? 'remove' : existing ? 'modify' : 'create')

  // modules first, always including the ones the other items hang on (so every dependency has a step to point at)
  const mods = take(spec.modules)
  for (const m of mods) {
    const exists = wsModules.has(nameKey(m.name))
    add({ id: modId(m.name), kind: 'module', name: m.name, action: m.negated && remove ? 'remove' : exists ? 'keep' : 'create', deps: [], source: m.source, reason: m.reason })
  }
  const anchor = (name: string | undefined, source: Provenance): string | undefined => {
    if (!name) return undefined
    const id = modId(name)
    if (!steps.has(id)) {
      const exists = wsModules.has(nameKey(name))
      if (!exists && !mods.some((m) => nameKey(m.name) === nameKey(name))) warnings.push(`"${name}" is used but is neither in the workspace nor in the plan; it will be created.`)
      add({ id, kind: 'module', name: exists ? wsModules.get(nameKey(name))!.name : name, action: exists ? 'keep' : 'create', deps: [], source, reason: exists ? 'already in the workspace' : 'needed by other steps' })
    }
    return id
  }

  const fieldSteps = new Map<string, PlanStep[]>()
  for (const f of take(spec.fields)) {
    const m = anchor(f.module, f.source)
    if (!m) warnings.push(`Field "${f.name}" does not say which module it belongs to.`)
    const wsMod = f.module ? wsModules.get(nameKey(f.module)) : undefined
    const existsField = !!wsMod?.fields.some((x) => nameKey(x.label) === nameKey(f.name) || nameKey(x.name ?? '') === nameKey(f.name))
    const step: PlanStep = { id: `field:${nameKey(f.module ?? '')}.${nameKey(f.name)}`, kind: 'field', name: f.name, module: f.module, action: existsField && !remove ? 'keep' : actionOf(f, false), deps: m ? [m] : [], source: f.source, reason: f.reason }
    add(step)
    const k = nameKey(f.module ?? '')
    fieldSteps.set(k, [...(fieldSteps.get(k) ?? []), step])
  }

  for (const r of take(spec.relationships)) {
    const child = anchor(r.module, r.source)
    const parent = anchor(r.target, r.source)
    if (!child || !parent) {
      warnings.push(`Relationship "${r.name}" is missing one of its two modules.`)
      continue
    }
    const id = `relationship:${nameKey(r.module!)}>${nameKey(r.target!)}`
    add({ id, kind: 'relationship', name: r.name, module: r.module, action: actionOf(r, false), deps: [child, parent], source: r.source, reason: r.reason })
    // the parent module is settled before the child that points to it (child -> parent, many-to-one)
    const childStep = steps.get(child)!
    if (child !== parent && !childStep.deps.includes(parent)) childStep.deps.push(parent)
  }

  for (const fm of take(spec.forms)) {
    const m = anchor(fm.module, fm.source)
    const exists = !!fm.existing
    const fields = (fieldSteps.get(nameKey(fm.module ?? '')) ?? []).map((s) => s.id)
    add({ id: `form:${nameKey(fm.module ?? '')}.${nameKey(fm.name)}`, kind: 'form', name: fm.name, module: fm.module, action: actionOf(fm, exists), deps: [...(m ? [m] : []), ...fields], source: fm.source, reason: fm.reason })
  }

  for (const w of take([...spec.workflows, ...spec.automations])) {
    if (w.unsupported) {
      warnings.push(`"${w.name}" cannot be generated (${w.unsupported.feature}); ${w.unsupported.alternative}`)
      continue
    }
    const m = anchor(w.module, w.source)
    const fields = (fieldSteps.get(nameKey(w.module ?? '')) ?? []).map((s) => s.id)
    add({ id: `workflow:${nameKey(w.module ?? '')}.${nameKey(w.name)}`, kind: 'workflow', name: w.name, module: w.module, action: actionOf(w, false), deps: [...(m ? [m] : []), ...fields], source: w.source, reason: w.reason })
  }

  const moduleIds = [...steps.values()].filter((s) => s.kind === 'module' && s.action !== 'remove').map((s) => s.id)
  for (const d of take(spec.dashboards)) add({ id: `dashboard:${nameKey(d.name)}`, kind: 'dashboard', name: d.name, module: d.module, action: actionOf(d, false), deps: d.module ? [anchor(d.module, d.source)!] : moduleIds, source: d.source, reason: d.reason })
  for (const r of take(spec.roles)) add({ id: `role:${nameKey(r.name)}`, kind: 'role', name: r.name, action: actionOf(r, false), deps: moduleIds, source: r.source, reason: r.reason })

  const all = [...steps.values()]
  const { order, cycles } = topoSort(all.map((s) => ({ ...s, rank: STAGE_RANK[s.kind] })))
  for (const c of cycles) warnings.push(`Circular dependency: ${[...c, c[0]].map((id) => id.split(':')[1]).join(' -> ')}. Model one side as a plain lookup instead of requiring both to exist first.`)
  const ordered = order.map(({ rank: _rank, ...s }) => s as PlanStep)
  return { steps: ordered, order: ordered.map((s) => s.id), cycles, warnings, excluded }
}

/** One line per step, for the prompt's "execution plan" section. */
export function renderPlan(plan: Plan): string[] {
  const lines = plan.steps.map((s, i) => `${i + 1}. [${s.kind}] ${s.action} ${s.name}${s.module && s.kind !== 'module' ? ` (in ${s.module})` : ''}${s.source === 'explicit' ? '' : ` - ${s.source}`}`)
  for (const e of plan.excluded) lines.push(`- do NOT include: ${e}`)
  for (const w of plan.warnings) lines.push(`- note: ${w}`)
  return lines
}
