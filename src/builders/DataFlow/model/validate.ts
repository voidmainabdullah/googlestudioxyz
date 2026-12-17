import type { Field, FieldType, Module } from '#/types'
import type { ConnectionCheck, FieldMapping, FieldRef } from './types'

type Group = 'text' | 'number' | 'date' | 'time' | 'bool' | 'choice' | 'multi' | 'user' | 'relationship' | 'file' | 'color' | 'secret'

const GROUP: Record<FieldType, Group> = {
  shortText: 'text', longText: 'text', email: 'text', phone: 'text', website: 'text', address: 'text', autoId: 'text',
  number: 'number', currency: 'number', percentage: 'number', rating: 'number', formula: 'number',
  date: 'date', datetime: 'date', time: 'time', yesNo: 'bool',
  dropdown: 'choice', radio: 'choice', multiSelect: 'multi', checkboxes: 'multi', tags: 'multi',
  user: 'user', relationship: 'relationship', file: 'file', image: 'file', document: 'file', signature: 'file',
  color: 'color', password: 'secret',
}

export const typeGroup = (t: FieldType): Group => GROUP[t] ?? 'text'

/** Pairs that work after a conversion: allowed, with a warning that names it. */
const COERCIBLE: Partial<Record<Group, Group[]>> = {
  text: ['number', 'date', 'choice', 'bool', 'color', 'multi'],
  number: ['text', 'choice'],
  date: ['text'],
  time: ['text'],
  bool: ['text', 'choice'],
  choice: ['text', 'multi', 'bool'],
  multi: ['text'],
  user: ['text'],
  relationship: ['text'],
  color: ['text'],
}

export type Compat = 'same' | 'coerce' | 'mismatch'

export function compatibility(source: FieldType, target: FieldType): Compat {
  const s = typeGroup(source)
  const t = typeGroup(target)
  if (s === 'secret' || t === 'secret') return 'mismatch'
  if (s === t) return 'same'
  return COERCIBLE[s]?.includes(t) ? 'coerce' : 'mismatch'
}

/** Fields the canvas will never write into: computed, generated or binary. */
export function writable(f: Field): boolean {
  if (f.type === 'formula' || f.type === 'autoId' || f.type === 'signature' || f.type === 'password') return false
  return !f.calculated && !f.formulaSpec
}

export const refKey = (r: FieldRef) => `${r.moduleId}.${r.fieldId}`

/**
 * Would adding `from → to` close a loop? `deps` are existing directed field edges (mappings and calculation inputs → outputs).
 * Returns the loop as field keys (to … from, to) or null.
 */
export function findCycle(from: string, to: string, deps: [string, string][]): string[] | null {
  if (from === to) return [from, to]
  const next = new Map<string, string[]>()
  for (const [a, b] of deps) next.set(a, [...(next.get(a) ?? []), b])
  const prev = new Map<string, string>()
  const seen = new Set<string>([to])
  const queue = [to]
  while (queue.length) {
    const cur = queue.shift()!
    for (const n of next.get(cur) ?? []) {
      if (seen.has(n)) continue
      seen.add(n)
      prev.set(n, cur)
      if (n === from) {
        const path = [from]
        let p = from
        while (prev.has(p)) { p = prev.get(p)!; path.unshift(p) }
        return [...path, to]
      }
      queue.push(n)
    }
  }
  return null
}

export interface CheckContext {
  modules: Module[]
  mappings: FieldMapping[]
  /** calculation dependencies as [readKey, writeKey] */
  calcDeps: [string, string][]
  /** a mapping being edited is ignored when looking for duplicates and loops */
  ignoreId?: string
}

const fieldOf = (modules: Module[], r: FieldRef) => modules.find((m) => m.id === r.moduleId)?.fields.find((f) => f.id === r.fieldId)

/** Everything that decides whether a source field may be connected to a target field. */
export function checkConnection(source: FieldRef, target: FieldRef, ctx: CheckContext): ConnectionCheck {
  const errors: string[] = []
  const warnings: string[] = []
  const s = fieldOf(ctx.modules, source)
  const t = fieldOf(ctx.modules, target)
  if (!s) errors.push('The source field no longer exists.')
  if (!t) errors.push('The target field no longer exists.')
  if (!s || !t) return { ok: false, errors, warnings }

  if (refKey(source) === refKey(target)) errors.push('A field cannot be mapped onto itself.')
  if (!writable(t)) errors.push(`“${t.label}” is calculated or generated, so nothing can write into it.`)
  const c = compatibility(s.type, t.type)
  if (c === 'mismatch') errors.push(`Type mismatch: ${s.label} (${s.type}) cannot be written into ${t.label} (${t.type}).`)
  else if (c === 'coerce') warnings.push(`${s.label} (${s.type}) is converted to ${t.type}; values that cannot be converted are skipped.`)

  const others = ctx.mappings.filter((m) => m.id !== ctx.ignoreId)
  if (others.some((m) => refKey(m.source) === refKey(source) && refKey(m.target) === refKey(target))) errors.push('These two fields are already connected.')
  else if (others.some((m) => refKey(m.target) === refKey(target))) warnings.push(`${t.label} already receives another mapping; the conflict policy decides which value wins.`)

  if (refKey(source) !== refKey(target)) {
    const deps: [string, string][] = [...others.map((m): [string, string] => [refKey(m.source), refKey(m.target)]), ...ctx.calcDeps]
    const loop = findCycle(refKey(source), refKey(target), deps)
    if (loop) {
      const name = (k: string) => {
        const [mId, fId] = k.split('.')
        const m = ctx.modules.find((x) => x.id === mId)
        return `${m?.name ?? '?'}.${m?.fields.find((f) => f.id === fId)?.label ?? fId}`
      }
      errors.push(`Circular flow: ${loop.map(name).join(' → ')}.`)
    }
  }
  return { ok: errors.length === 0, errors, warnings }
}

/** Problems with a saved mapping (for example a field was deleted or changed type since). */
export function mappingProblems(m: FieldMapping, ctx: CheckContext): string[] {
  const res = checkConnection(m.source, m.target, { ...ctx, ignoreId: m.id })
  const src = ctx.modules.find((x) => x.id === m.source.moduleId)
  const errs = [...res.errors]
  m.conditions.forEach((c, i) => { if (!src?.fields.some((f) => f.id === c.fieldId)) errs.push(`Condition ${i + 1}: choose a field.`) })
  if (m.nullHandling === 'default' && !m.defaultValue?.trim()) errs.push('Set the default value used when the source is empty.')
  if (m.transform === 'template' && !m.template?.includes('{{value}}')) errs.push('The template needs a {{value}} placeholder.')
  return errs
}
