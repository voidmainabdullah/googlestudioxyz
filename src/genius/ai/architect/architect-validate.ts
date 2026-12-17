import { Blueprint, FIELD_TYPES_AI, Patch, PatchOp } from '../../blueprint/schema'
import { applyFragments, planFragments, type FragmentRequest } from '../../service/fragment-repair'
import type { Issue } from '../../validation/issues'
import { detectUnsupported } from './normalize'
import { clip, nameKey, singularWord } from './text-utils'
import type { Category, RequirementSpec, SpecItem, WorkspaceView } from './types'

/**
 * Stage 6: the architect's validator and self-correction loop. It checks a generated design against the *requirements* (the
 * existing 6-stage validator checks it against the *schema and the engine*; this runs on top of it):
 *
 *   - schema valid (zod)                          - no unsupported operation, nothing that looks like code or SQL
 *   - every explicit requirement preserved        - nothing the person excluded
 *   - every relationship target exists            - every field type is supported
 *   - no duplicates, against the workspace or inside the design
 *
 * Each problem becomes a targeted fix instruction. The loop re-asks the model only for the affected parts (a fragment when the
 * problem sits inside one module/field/relationship, otherwise one full repair), re-validates, and stops after MAX_ATTEMPTS
 * (3) with whatever is still unresolved reported honestly. Everything here is pure data in, data out: model output is only ever
 * inspected as JSON, never executed.
 */
export const MAX_ARCHITECT_ATTEMPTS = 3

export type ArchitectIssueCode =
  | 'SCHEMA_INVALID'
  | 'FIELD_TYPE_UNSUPPORTED'
  | 'RELATION_TARGET_MISSING'
  | 'REQUIREMENT_MISSING'
  | 'EXCLUDED_PRESENT'
  | 'REMOVAL_MISSING'
  | 'UNSUPPORTED_OP'
  | 'UNSUPPORTED_FEATURE'
  | 'EXECUTABLE_CONTENT'
  | 'DUPLICATE'
  | 'FIELD_TYPE_DIFFERS'
  | 'REQUIRED_NOT_SET'
  | 'REQUIREMENT_NOT_VISIBLE'

export interface ArchitectIssue {
  code: ArchitectIssueCode
  severity: 'error' | 'warning'
  message: string
  /** the targeted instruction for the model: what to change, exactly where, and that nothing else may change */
  fix: string
  /** JSON path in the candidate where the problem is, when there is one */
  path?: string
  /** which part of the design is affected (used to re-run only that part) */
  part: Category | 'schema' | 'ops'
  /** stable key of the affected thing, e.g. `field:tenants.phone` */
  affected: string
}

export interface CheckInput {
  kind: 'blueprint' | 'patch'
  raw: unknown
  spec: RequirementSpec
  workspace?: WorkspaceView
}

// ---- reading the candidate as plain JSON -------------------------------------------------------------------------------------------

type J = Record<string, unknown>
const obj = (v: unknown): J | undefined => (v && typeof v === 'object' && !Array.isArray(v) ? (v as J) : undefined)
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])
const str = (v: unknown): string => (typeof v === 'string' ? v : '')

interface DField {
  id: string
  label: string
  type: string
  required?: boolean
  path: string
}
interface DModule {
  id: string
  singular: string
  plural: string
  fields: DField[]
  path: string
  /** true when this entry only collects ops against a module that already exists in the workspace */
  ref: boolean
}
interface DRel {
  id: string
  source: string
  target: string
  path: string
}
interface DForm {
  id: string
  moduleId: string
  name: string
  path: string
}
interface Design {
  modules: DModule[]
  relationships: DRel[]
  forms: DForm[]
  workflows: { name: string; text: string; path: string }[]
  dashboards: { name: string; path: string }[]
  roles: { name: string; path: string }[]
  removals: { op: string; id: string; moduleId?: string; path: string }[]
  ops: { op: string; path: string }[]
}

const fieldOf = (f: unknown, path: string): DField => {
  const o = obj(f) ?? {}
  return { id: str(o.id), label: str(o.label) || str(o.id), type: str(o.type), required: o.required === true ? true : undefined, path }
}
const relOf = (r: unknown, path: string): DRel => {
  const o = obj(r) ?? {}
  return { id: str(o.id), source: str(o.sourceModuleId), target: str(o.targetModuleId), path }
}
const formOf = (f: unknown, path: string): DForm => {
  const o = obj(f) ?? {}
  return { id: str(o.id), moduleId: str(o.moduleId), name: str(o.name), path }
}
const wfText = (w: unknown): string => {
  const out: string[] = []
  const walk = (v: unknown, depth: number) => {
    if (out.join(' ').length > 4000 || depth > 6) return
    if (typeof v === 'string') out.push(v)
    else if (Array.isArray(v)) for (const x of v.slice(0, 40)) walk(x, depth + 1)
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v).slice(0, 40)) {
      if (k === 'type' || k === 'name' || k === 'description' || k === 'label' || k === 'actions' || k === 'steps' || k === 'config' || k === 'then' || k === 'else' || k === 'message' || k === 'channel') walk(x, depth + 1)
    }
  }
  walk(w, 0)
  return out.join(' ')
}

/** The parts of a blueprint or patch that the checks care about, tolerant of anything the model may have written. */
export function designOf(kind: 'blueprint' | 'patch', raw: unknown): Design {
  const d: Design = { modules: [], relationships: [], forms: [], workflows: [], dashboards: [], roles: [], removals: [], ops: [] }
  const root = obj(raw)
  if (!root) return d
  const addModule = (m: unknown, path: string) => {
    const o = obj(m) ?? {}
    d.modules.push({ id: str(o.id), singular: str(o.singular), plural: str(o.plural), fields: arr(o.fields).map((f, j) => fieldOf(f, `${path}.fields.${j}`)), path, ref: false })
  }
  if (kind === 'blueprint') {
    arr(root.modules).forEach((m, i) => addModule(m, `modules.${i}`))
    arr(root.relationships).forEach((r, i) => d.relationships.push(relOf(r, `relationships.${i}`)))
    arr(root.forms).forEach((f, i) => d.forms.push(formOf(f, `forms.${i}`)))
    arr(root.workflows).forEach((w, i) => d.workflows.push({ name: str(obj(w)?.name), text: wfText(w), path: `workflows.${i}` }))
    arr(root.dashboards).forEach((x, i) => d.dashboards.push({ name: str(obj(x)?.name), path: `dashboards.${i}` }))
    arr(root.roles).forEach((x, i) => d.roles.push({ name: str(obj(x)?.name), path: `roles.${i}` }))
    return d
  }
  const refModule = (id: string, path: string) => {
    let m = d.modules.find((x) => x.id === id)
    if (!m) {
      m = { id, singular: '', plural: '', fields: [], path, ref: true }
      d.modules.push(m)
    }
    return m
  }
  arr(root.ops).forEach((raw0, i) => {
    const op = obj(raw0) ?? {}
    const name = str(op.op)
    const path = `ops.${i}`
    d.ops.push({ op: name, path })
    switch (name) {
      case 'add_module':
        addModule(op.module, `${path}.module`)
        break
      case 'add_field':
        refModule(str(op.moduleId), path).fields.push(fieldOf(op.field, `${path}.field`))
        break
      case 'add_relationship':
        d.relationships.push(relOf(op.relationship, `${path}.relationship`))
        break
      case 'add_form':
        d.forms.push(formOf(op.form, `${path}.form`))
        break
      case 'add_workflow':
        d.workflows.push({ name: str(obj(op.workflow)?.name), text: wfText(op.workflow), path: `${path}.workflow` })
        break
      case 'add_dashboard':
        d.dashboards.push({ name: str(obj(op.dashboard)?.name), path: `${path}.dashboard` })
        break
      case 'add_role':
        d.roles.push({ name: str(obj(op.role)?.name), path: `${path}.role` })
        break
      default:
        if (name.startsWith('remove_')) d.removals.push({ op: name, id: str(op.id), moduleId: str(op.moduleId) || undefined, path })
        if (name === 'update_module' && obj(op.changes)?.archive === true) d.removals.push({ op: 'remove_module', id: str(op.id), path })
    }
  })
  return d
}

// ---- helpers --------------------------------------------------------------------------------------------------------------------

const SUPPORTED_TYPES = new Set<string>(FIELD_TYPES_AI)
const SUPPORTED_TYPES_LC = new Map([...SUPPORTED_TYPES].map((t) => [t.toLowerCase().replace(/[^a-z]/g, ''), t]))
const TYPE_SYNONYMS: Record<string, string> = {
  string: 'shortText', text: 'shortText', varchar: 'shortText', textarea: 'longText', paragraph: 'longText', richtext: 'longText', int: 'number', integer: 'number', float: 'number', decimal: 'number', double: 'number', numeric: 'number', bool: 'yesNo', boolean: 'yesNo', checkbox: 'yesNo', datetime: 'dateTime', timestamp: 'dateTime', select: 'dropdown', enum: 'dropdown', money: 'currency', price: 'currency', telephone: 'phone', mobile: 'phone', tel: 'phone', mail: 'email', link: 'url', website: 'url', file: 'shortText', attachment: 'shortText', image: 'shortText',
}

/** The supported type closest to what the model wrote. */
export function closestFieldType(type: string): string {
  const k = type.toLowerCase().replace(/[^a-z]/g, '')
  return SUPPORTED_TYPES_LC.get(k) ?? (TYPE_SYNONYMS[k] && SUPPORTED_TYPES.has(TYPE_SYNONYMS[k]) ? TYPE_SYNONYMS[k] : 'shortText')
}

/** Does `name` refer to this module? (id, singular or plural, any spelling of the same words) */
const isModule = (name: string, m: { id?: string; singular?: string; plural?: string; name?: string; singularName?: string }) => {
  const k = nameKey(name)
  return !!k && [m.id, m.singular, m.plural, m.name, m.singularName].some((x) => !!x && nameKey(x) === k)
}

const PATCH_OP_NAMES = new Set<string>(PatchOp.options.map((o) => String((o.shape.op as unknown as { value: string }).value)))

const EXECUTABLE = /<\s*script\b|javascript\s*:|\bdrop\s+(table|database)\b|\bdelete\s+from\b|\binsert\s+into\b|\bunion\s+select\b|\beval\s*\(|\bexec\s*\(|\brequire\s*\(|\bprocess\.env\b|\bchild_process\b|\bnew\s+Function\b/i

function* strings(v: unknown, path: string, depth = 0): Generator<{ path: string; s: string }> {
  if (depth > 10) return
  if (typeof v === 'string') yield { path, s: v }
  else if (Array.isArray(v)) for (let i = 0; i < Math.min(v.length, 500); i++) yield* strings(v[i], path ? `${path}.${i}` : String(i), depth + 1)
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v).slice(0, 200)) yield* strings(x, path ? `${path}.${k}` : k, depth + 1)
}

/** only an UNRESOLVED conflict exempts an item: a resolved one ("latest instruction wins") is checked like any other requirement */
const inConflict = (spec: RequirementSpec, name: string) => spec.conflicts.some((c) => !c.resolution && c.id.endsWith(`_${nameKey(name)}`))

// ---- the checks -----------------------------------------------------------------------------------------------------------------

export function checkDesign(i: CheckInput): ArchitectIssue[] {
  const issues: ArchitectIssue[] = []
  const { kind, raw, spec } = i
  const ws = i.workspace
  const push = (x: ArchitectIssue) => {
    if (!issues.some((y) => y.code === x.code && y.affected === x.affected && y.path === x.path)) issues.push(x)
  }
  const wsMods = (ws?.modules ?? []).filter((m) => !m.archived)

  // 1. the schema
  const parsed = (kind === 'blueprint' ? Blueprint : Patch).safeParse(raw)
  if (!parsed.success) {
    for (const z of parsed.error.issues.slice(0, 8)) {
      const path = z.path.join('.')
      push({ code: 'SCHEMA_INVALID', severity: 'error', message: `${path || '(root)'}: ${z.message}`, fix: `Fix ${path || 'the top level'}: ${clip(z.message, 160)}. Change nothing else.`, path: path || undefined, part: 'schema', affected: `schema:${path}` })
    }
  }

  const d = designOf(kind, raw)

  // 2. operations: only the registered ones, and nothing that is code
  for (const o of d.ops) if (!PATCH_OP_NAMES.has(o.op)) push({ code: 'UNSUPPORTED_OP', severity: 'error', message: `operation "${clip(o.op, 40)}" does not exist`, fix: `Remove the operation at ${o.path} ("${clip(o.op, 40)}" is not a supported operation) or replace it with a supported one. Change nothing else.`, path: o.path, part: 'ops', affected: `op:${o.path}` })
  for (const { path, s } of strings(raw, '')) {
    if (EXECUTABLE.test(s)) push({ code: 'EXECUTABLE_CONTENT', severity: 'error', message: `${path} contains something that looks like code or SQL`, fix: `Replace the text at ${path} with plain descriptive text. Designs never contain code, scripts or SQL.`, path, part: 'schema', affected: `exec:${path}` })
  }

  // 3. features the generator cannot do must not sneak in through a workflow
  for (const w of d.workflows) {
    const hit = detectUnsupported(w.text.toLowerCase())[0]
    // a warning, not an error: the existing validator already reports such a workflow as "not implementable" and the compiler leaves it
    // switched off, so the design is still safe to apply; it is surfaced so the person is told, never silently dropped
    if (hit) push({ code: 'UNSUPPORTED_FEATURE', severity: 'warning', message: `workflow "${clip(w.name, 60)}" relies on an unsupported feature (${hit.feature})`, fix: `Remove or rewrite workflow "${clip(w.name, 60)}" (${w.path}): ${hit.reason} ${hit.alternative}`, path: w.path, part: 'workflow', affected: `workflow:${nameKey(w.name)}` })
  }

  // 4. field types
  for (const m of d.modules) for (const f of m.fields) {
    if (f.type && !SUPPORTED_TYPES.has(f.type)) {
      const to = closestFieldType(f.type)
      push({ code: 'FIELD_TYPE_UNSUPPORTED', severity: 'error', message: `field "${f.label}" has unsupported type "${clip(f.type, 30)}"`, fix: `Change the type of field "${f.label}" (id ${f.id}) in ${m.id || 'this module'} from "${clip(f.type, 30)}" to a supported type, probably "${to}". Allowed: ${FIELD_TYPES_AI.join(', ')}. Change nothing else.`, path: f.path, part: 'field', affected: `field:${nameKey(m.id || m.plural)}.${nameKey(f.label)}` })
    }
  }

  // 5. relationship targets exist (in the design, or in the workspace)
  const known = (name: string) => d.modules.some((m) => !m.ref && isModule(name, m)) || wsMods.some((m) => isModule(name, m))
  // "fees" / "school fees" are satisfied by a module called "Fee charges": the requested name's head noun (its last word) is a
  // word of some module's name. Loose on purpose: a wrong "missing" costs a model call, a missed near-duplicate is harmless.
  const wordsOf = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean).map(singularWord)
  const covered = (name: string) => {
    const head = wordsOf(name).pop()
    return !!head && [...d.modules.filter((m) => !m.ref).map((m) => m.plural || m.singular || m.id), ...wsMods.map((m) => m.name)].some((n) => wordsOf(n).includes(head))
  }
  for (const r of d.relationships) {
    for (const [side, ref] of [['source', r.source], ['target', r.target]] as const) {
      if (ref && known(ref)) continue
      push({ code: 'RELATION_TARGET_MISSING', severity: 'error', message: `relationship "${r.id}" ${side} module "${clip(ref || '(none)', 50)}" does not exist`, fix: `Relationship ${r.id} (${r.path}) points ${side === 'target' ? 'at' : 'from'} "${clip(ref || '(none)', 50)}", which is neither in the workspace nor in this output. Use the id of an existing module, or add that module. Change nothing else.`, path: r.path, part: 'relationship', affected: `relationship:${nameKey(r.id)}` })
    }
  }

  // 6. duplicates, inside the design and against the workspace
  const seenMod = new Map<string, DModule>()
  for (const m of d.modules.filter((x) => !x.ref)) {
    const k = nameKey(m.plural || m.id)
    const twin = seenMod.get(k)
    if (twin) push({ code: 'DUPLICATE', severity: 'error', message: `module "${m.plural || m.id}" appears twice`, fix: `Remove the second "${m.plural || m.id}" module (${m.path}); keep one.`, path: m.path, part: 'module', affected: `module:${k}` })
    seenMod.set(k, m)
    const existing = wsMods.find((w) => isModule(m.plural || m.id, w) || isModule(m.id, w))
    if (existing) push({ code: 'DUPLICATE', severity: 'error', message: `module "${m.plural || m.id}" already exists in the workspace as "${existing.name}"`, fix: `Do not add module "${m.plural || m.id}" (${m.path}): it already exists as "${existing.name}" (id ${existing.id}). Reuse that id; add only what is missing to it.`, path: m.path, part: 'module', affected: `module:${k}` })
  }
  for (const m of d.modules) {
    const wsMod = wsMods.find((w) => w.id === m.id || isModule(m.id, w))
    const seen = new Set<string>()
    for (const f of m.fields) {
      const k = nameKey(f.label)
      const id = nameKey(f.id)
      const dupInside = seen.has(k) || seen.has(`id:${id}`)
      const dupWs = m.ref || kind === 'patch' ? wsMod?.fields.find((x) => nameKey(x.label) === k || nameKey(x.id) === id || nameKey(x.name ?? '') === k) : undefined
      if (dupInside || dupWs) push({ code: 'DUPLICATE', severity: 'error', message: `field "${f.label}" ${dupWs ? `already exists in "${wsMod?.name}"` : `appears twice in "${m.plural || m.id}"`}`, fix: `${dupWs ? `Do not add field "${f.label}" (${f.path}): module "${wsMod?.name}" already has it (id ${dupWs.id}). Update the existing field instead, or drop this one.` : `Remove the duplicated field "${f.label}" (${f.path}); keep one.`}`, path: f.path, part: 'field', affected: `field:${nameKey(m.id || m.plural)}.${k}` })
      seen.add(k)
      seen.add(`id:${id}`)
    }
  }
  const seenRel = new Set<string>()
  for (const r of d.relationships) {
    const k = `${nameKey(r.source)}>${nameKey(r.target)}>${nameKey(r.id)}`
    const pair = `${nameKey(r.source)}>${nameKey(r.target)}`
    if (seenRel.has(k) || seenRel.has(pair)) push({ code: 'DUPLICATE', severity: 'error', message: `relationship ${r.source} -> ${r.target} appears twice`, fix: `Remove the duplicate relationship ${r.id} (${r.path}).`, path: r.path, part: 'relationship', affected: `relationship:${nameKey(r.id)}` })
    seenRel.add(k)
    seenRel.add(pair)
  }
  for (const f of d.forms) {
    const owner = wsMods.find((m) => m.id === f.moduleId)
    const dup = (ws?.forms ?? []).find((x) => x.moduleId === f.moduleId && nameKey(x.name) === nameKey(f.name))
    if (dup && owner) push({ code: 'DUPLICATE', severity: 'error', message: `form "${f.name}" already exists for "${owner.name}"`, fix: `Do not add form "${f.name}" (${f.path}): it exists (id ${dup.id}). Use update_form on it instead.`, path: f.path, part: 'form', affected: `form:${nameKey(f.moduleId)}.${nameKey(f.name)}` })
  }

  // 7. the requirements themselves
  const designFieldsOf = (modName: string | undefined): { label: string; id: string; type: string; required?: boolean }[] => {
    const out: { label: string; id: string; type: string; required?: boolean }[] = []
    if (!modName) {
      for (const m of d.modules) out.push(...m.fields)
      for (const m of wsMods) out.push(...m.fields.map((f) => ({ label: f.label, id: f.id, type: f.type, required: f.required })))
      return out
    }
    for (const m of d.modules) if (isModule(modName, m) || (m.ref && wsMods.some((w) => w.id === m.id && isModule(modName, w)))) out.push(...m.fields)
    for (const m of wsMods) if (isModule(modName, m)) out.push(...m.fields.map((f) => ({ label: f.label, id: f.id, type: f.type, required: f.required })))
    return out
  }
  const designModuleFor = (name: string) => d.modules.find((m) => isModule(name, m))
  const explicit = (list: SpecItem[]) => list.filter((x) => x.source === 'explicit' && !x.unsupported && !inConflict(spec, x.name))
  const remove = spec.requestType === 'remove'

  for (const mod of explicit(spec.modules)) {
    if (mod.negated) {
      if (!remove && known(mod.name)) push({ code: 'EXCLUDED_PRESENT', severity: 'error', message: `module "${mod.name}" was excluded but is present`, fix: `Remove module "${mod.name}": the person said they do not want it.`, part: 'module', affected: `module:${nameKey(mod.name)}`, path: designModuleFor(mod.name)?.path })
      continue
    }
    if (!known(mod.name) && !covered(mod.name)) push({ code: 'REQUIREMENT_MISSING', severity: 'error', message: `requested module "${mod.name}" is missing`, fix: `Add the module "${mod.name}" that the person asked for. Keep every other part unchanged.`, part: 'module', affected: `module:${nameKey(mod.name)}` })
  }
  for (const f of explicit(spec.fields)) {
    const fields = designFieldsOf(f.module)
    const hit = fields.find((x) => nameKey(x.label) === nameKey(f.name) || nameKey(x.id) === nameKey(f.name))
    const owner = f.module ? designModuleFor(f.module) : undefined
    if (f.negated) {
      if (remove) {
        if (f.module && !d.removals.some((r) => r.op === 'remove_field' && nameKey(r.id) === nameKey(f.name))) push({ code: 'REMOVAL_MISSING', severity: 'error', message: `field "${f.name}" should be removed but no remove_field operation exists`, fix: `Add a remove_field operation for "${f.name}"${f.module ? ` in module "${f.module}"` : ''}. Use the real field id from the workspace.`, part: 'field', affected: `field:${nameKey(f.module ?? '')}.${nameKey(f.name)}` })
      } else {
        // the person excluded it: it must not be part of what the design ADDS (fields already in the workspace are not touched)
        const df = d.modules.filter((m) => !f.module || isModule(f.module, m)).flatMap((m) => m.fields).find((x) => nameKey(x.label) === nameKey(f.name) || nameKey(x.id) === nameKey(f.name))
        if (df) push({ code: 'EXCLUDED_PRESENT', severity: 'error', message: `field "${f.name}" was excluded but is present`, fix: `Remove the field "${f.name}"${df ? ` (${df.path})` : ''}: the person said they do not want it.`, path: df?.path, part: 'field', affected: `field:${nameKey(f.module ?? '')}.${nameKey(f.name)}` })
      }
      continue
    }
    if (!hit) {
      // blueprints must contain the module; patches may only touch existing ones
      push({ code: 'REQUIREMENT_MISSING', severity: 'error', message: `requested field "${f.name}"${f.module ? ` in "${f.module}"` : ''} is missing`, fix: `Add the field "${f.name}"${f.fieldType ? ` (type ${f.fieldType})` : ''}${f.required ? ', required' : ''} to ${f.module ? `module "${f.module}"` : 'its module'}. Keep every other part unchanged.`, path: owner && !owner.ref ? owner.path : undefined, part: 'field', affected: `field:${nameKey(f.module ?? '')}.${nameKey(f.name)}` })
      continue
    }
    if (f.fieldType && hit.type && f.fieldType !== hit.type && SUPPORTED_TYPES.has(hit.type) && f.source === 'explicit') push({ code: 'FIELD_TYPE_DIFFERS', severity: 'warning', message: `field "${f.name}" is "${hit.type}" but "${f.fieldType}" fits the request better`, fix: `Consider type "${f.fieldType}" for field "${f.name}".`, part: 'field', affected: `field:${nameKey(f.module ?? '')}.${nameKey(f.name)}` })
    if (f.required && hit.required !== true) push({ code: 'REQUIRED_NOT_SET', severity: 'warning', message: `field "${f.name}" should be required`, fix: `Mark field "${f.name}" as required: the person asked for that.`, part: 'field', affected: `field:${nameKey(f.module ?? '')}.${nameKey(f.name)}` })
  }
  for (const rel of explicit(spec.relationships)) {
    if (rel.negated || !rel.module || !rel.target) continue
    const has = d.relationships.some((r) => (modOf(r.source, d, wsMods, rel.module!) && modOf(r.target, d, wsMods, rel.target!)) || (modOf(r.source, d, wsMods, rel.target!) && modOf(r.target, d, wsMods, rel.module!)))
    if (!has) push({ code: 'REQUIREMENT_MISSING', severity: 'error', message: `relationship ${rel.module} -> ${rel.target} is missing`, fix: `Add a many-to-one relationship from "${rel.module}" (child) to "${rel.target}" (parent). Both modules must exist.`, part: 'relationship', affected: `relationship:${nameKey(rel.module)}>${nameKey(rel.target)}` })
  }
  for (const fm of explicit(spec.forms)) {
    if (fm.negated || fm.existing || !fm.module) continue
    const mod = designModuleFor(fm.module)
    const mid = mod?.id ?? wsMods.find((m) => isModule(fm.module!, m))?.id
    const has = d.forms.some((f) => f.moduleId === mid || nameKey(f.name) === nameKey(fm.name)) || (ws?.forms ?? []).some((f) => f.moduleId === mid)
    // the compiler builds a default form for every module of a new build, so only an explicitly named form in a patch is checked
    if (!has && kind === 'patch') push({ code: 'REQUIREMENT_MISSING', severity: 'error', message: `requested form "${fm.name}" is missing`, fix: `Add a form "${fm.name}" for module "${fm.module}".`, part: 'form', affected: `form:${nameKey(fm.module)}.${nameKey(fm.name)}` })
  }
  // workflows, dashboards and roles are optional in a new build (the app adds defaults), so for those a missing item is only a warning
  for (const w of explicit(spec.workflows)) {
    if (kind === 'patch' && !w.negated && !d.workflows.length && !(ws?.workflows ?? []).length) push({ code: 'REQUIREMENT_NOT_VISIBLE', severity: 'warning', message: `requested workflow "${w.name}" is not in the output`, fix: `Add a workflow for: ${clip(w.name, 120)}, using only supported triggers and actions.`, part: 'workflow', affected: `workflow:${nameKey(w.name)}` })
  }
  return issues
}

function modOf(ref: string, d: Design, wsMods: NonNullable<WorkspaceView>['modules'], want: string): boolean {
  const dm = d.modules.find((m) => m.id === ref || isModule(ref, m))
  if (dm && isModule(want, dm)) return true
  const wm = wsMods.find((m) => m.id === ref || isModule(ref, m))
  return !!wm && isModule(want, wm)
}

export const errorsOf = (issues: ArchitectIssue[]) => issues.filter((i) => i.severity === 'error')
export const fixInstructions = (issues: ArchitectIssue[]) => errorsOf(issues).map((i) => i.fix)

// ---- targeted re-run of only the affected parts ---------------------------------------------------------------------------------------

/**
 * Split problems into those a fragment repair can fix (they sit inside one module/field/relationship item of the candidate) and
 * those that need the whole design again (a missing module, a missing requirement with no home yet, schema problems at the root).
 */
export function splitFixable(raw: unknown, issues: ArchitectIssue[]): { fragment: ArchitectIssue[]; full: ArchitectIssue[] } {
  const fragment: ArchitectIssue[] = []
  const full: ArchitectIssue[] = []
  for (const i of errorsOf(issues)) {
    const asIssue = toIssue(i)
    const ok = i.path ? planFragments(raw, [asIssue]).ok : false
    ;(ok ? fragment : full).push(i)
  }
  return { fragment, full }
}

/** An architect problem in the shape the existing fragment planner understands. The fix instruction travels in `repair`. */
export const toIssue = (i: ArchitectIssue): Issue => ({ stage: 'schema', code: `ARCHITECT_${i.code}`, path: i.path ?? '(root)', message: clip(i.message, 200), severity: 'error', repair: clip(i.fix, 160) })

export const planArchitectFragments = (raw: unknown, issues: ArchitectIssue[]) => planFragments(raw, issues.map(toIssue))

// ---- the self-correction loop -------------------------------------------------------------------------------------------------------------

export interface CorrectionAttempt {
  n: number
  mode: 'fragment' | 'full'
  issuesBefore: number
  issuesAfter: number
  fixed: string[]
  note?: string
}

export interface CorrectionDeps {
  /** the architect checks (usually `checkDesign` bound to the spec and workspace) */
  check: (raw: unknown) => ArchitectIssue[]
  /** the existing 6-stage validator: a correction that breaks it is thrown away */
  isValid: (raw: unknown) => boolean
  /** ask the model for corrected fragments; undefined = the call failed */
  fixFragments: (raw: unknown, fragments: FragmentRequest[]) => Promise<{ path: string; valueJson: string }[] | undefined>
  /** ask the model for one corrected whole design; undefined = the call failed or it asked a question instead */
  fixFull: (raw: unknown, issues: ArchitectIssue[]) => Promise<unknown | undefined>
  /** applied to every candidate (re-stamping ids, revision, provenance) */
  prepare?: (raw: unknown) => unknown
  max?: number
}

export interface CorrectionResult {
  raw: unknown
  attempts: CorrectionAttempt[]
  /** problems still present at the end (errors only) */
  unresolved: ArchitectIssue[]
  warnings: ArchitectIssue[]
  stoppedBecause?: string
}

const sig = (issues: ArchitectIssue[]) => errorsOf(issues).map((i) => `${i.code}@${i.affected}`).sort().join('|')

/**
 * Check, and while there are errors (at most `max` = 3 times) ask for a targeted fix of only the affected parts, apply it,
 * re-run the existing validator and the architect checks, and keep the result only if it did not make things worse.
 */
export async function selfCorrect(initial: unknown, deps: CorrectionDeps): Promise<CorrectionResult> {
  const max = deps.max ?? MAX_ARCHITECT_ATTEMPTS
  const prepare = deps.prepare ?? ((x: unknown) => x)
  let raw = initial
  let issues = deps.check(raw)
  const attempts: CorrectionAttempt[] = []
  const seen = new Set<string>()
  let stoppedBecause: string | undefined
  while (errorsOf(issues).length && attempts.length < max) {
    const s = sig(issues)
    if (seen.has(s)) {
      stoppedBecause = 'The same problems came back after a correction, so I stopped instead of looping.'
      break
    }
    seen.add(s)
    const before = errorsOf(issues)
    const { fragment, full } = splitFixable(raw, before)
    let candidate: unknown
    let mode: 'fragment' | 'full' = 'fragment'
    let note: string | undefined
    // targeted first: only the parts that are wrong are sent, and nothing else in the design can change
    if (fragment.length && !full.length) {
      const plan = planArchitectFragments(raw, fragment)
      if (plan.ok) {
        const returned = await deps.fixFragments(raw, plan.fragments)
        if (returned) {
          const applied = applyFragments(raw, plan.fragments, returned)
          if (applied.applied.length) candidate = prepare(applied.next)
          else note = applied.rejected.map((r) => `${r.path}: ${r.why}`).join('; ').slice(0, 240) || 'no fragment could be applied'
        } else note = 'the model could not be reached for the fix'
      }
    }
    if (candidate === undefined) {
      mode = 'full'
      const next = await deps.fixFull(raw, before)
      if (next !== undefined) candidate = prepare(next)
      else note = note ?? 'the model did not return a corrected design'
    }
    if (candidate === undefined) {
      attempts.push({ n: attempts.length + 1, mode, issuesBefore: before.length, issuesAfter: before.length, fixed: [], note })
      stoppedBecause = note ?? 'No correction could be obtained.'
      break
    }
    const next = deps.check(candidate)
    const better = deps.isValid(candidate) && errorsOf(next).length <= before.length
    const fixed = before.filter((b) => !errorsOf(next).some((n) => n.code === b.code && n.affected === b.affected)).map((b) => b.affected)
    attempts.push({ n: attempts.length + 1, mode, issuesBefore: before.length, issuesAfter: better ? errorsOf(next).length : before.length, fixed: better ? fixed : [], note: better ? note : 'the correction broke the design checks, so it was discarded' })
    if (better) {
      raw = candidate
      issues = next
    }
  }
  const unresolved = errorsOf(issues)
  if (unresolved.length && !stoppedBecause && attempts.length >= max) stoppedBecause = `Still ${unresolved.length} unmet requirement${unresolved.length === 1 ? '' : 's'} after ${attempts.length} corrections.`
  return { raw, attempts, unresolved, warnings: issues.filter((i) => i.severity === 'warning'), stoppedBecause }
}
