import type { CrmRecord, Field, Module } from '#/types'
import { toIds } from '#/utils/records'
import { isSingleRel } from '#/utils/fieldTypes'
import type { Association, Ref } from '../types'

/**
 * The relationship engine (pure part). A record is linked to another record by
 *  - one of its own relationship fields (`field`),
 *  - a relationship field of the other record (`incoming`), or
 *  - an association (`association`): a many-to-many link kept beside the records, used when no field connects the two modules.
 * Reading merges all three; writing reuses a field when one fits, so existing views, filters and formulas see the link.
 */
export interface LinkedRecord {
  record: CrmRecord
  module: Module
  via: 'field' | 'incoming' | 'association'
  fieldId?: string
  associationId?: string
}

export const sameRef = (x: Ref, y: Ref) => x.kind === y.kind && x.id === y.id
export const recordRef = (id: string): Ref => ({ kind: 'record', id })

/** The other end of an association seen from `from`, or undefined when `from` is not part of it. */
export function otherEnd(a: Association, from: Ref): Ref | undefined {
  if (sameRef(a.a, from)) return a.b
  if (sameRef(a.b, from)) return a.a
  return undefined
}

export function linkedRefs(associations: Association[], from: Ref, kind?: string): { ref: Ref; association: Association }[] {
  const out: { ref: Ref; association: Association }[] = []
  for (const a of associations) {
    const o = otherEnd(a, from)
    if (o && (!kind || o.kind === kind)) out.push({ ref: o, association: a })
  }
  return out
}

export function linkedRecords(record: CrmRecord, modules: Module[], records: Map<string, CrmRecord>, associations: Association[]): LinkedRecord[] {
  const byId = new Map(modules.map((m) => [m.id, m]))
  const own = byId.get(record.moduleId)
  const seen = new Set<string>([record.id])
  const out: LinkedRecord[] = []
  const push = (r: CrmRecord | undefined, l: Omit<LinkedRecord, 'record' | 'module'>) => {
    if (!r || r.deletedAt || seen.has(r.id)) return
    const m = byId.get(r.moduleId)
    if (!m) return
    seen.add(r.id)
    out.push({ record: r, module: m, ...l })
  }
  for (const f of own?.fields ?? []) {
    if (f.type !== 'relationship') continue
    for (const id of toIds(record.data[f.id])) push(records.get(id), { via: 'field', fieldId: f.id })
  }
  const incomingFields: { m: Module; f: Field }[] = []
  for (const m of modules) for (const f of m.fields) if (f.type === 'relationship' && f.relation?.moduleId === record.moduleId) incomingFields.push({ m, f })
  if (incomingFields.length) {
    for (const r of records.values()) {
      if (r.deletedAt) continue
      for (const { m, f } of incomingFields) if (r.moduleId === m.id && toIds(r.data[f.id]).includes(record.id)) push(r, { via: 'incoming', fieldId: f.id })
    }
  }
  for (const { ref, association } of linkedRefs(associations, recordRef(record.id), 'record')) push(records.get(ref.id), { via: 'association', associationId: association.id })
  return out
}

export type LinkPlan =
  | { type: 'noop' }
  | { type: 'field'; recordId: string; fieldId: string; value: string | string[] }
  | { type: 'association' }

/** Can `owner`'s relationship field `f` take `targetId`? Returns the new field value, or null when it cannot. */
function fieldValueWith(owner: CrmRecord, f: Field, targetId: string, all: Iterable<CrmRecord>): string | string[] | null | 'already' {
  const ids = toIds(owner.data[f.id])
  if (ids.includes(targetId)) return 'already'
  if (isSingleRel(f)) return ids.length === 0 ? targetId : null
  if (f.relation?.cardinality === 'one-to-many') {
    // a target can belong to one source record only
    for (const r of all) if (r.id !== owner.id && r.moduleId === owner.moduleId && !r.deletedAt && toIds(r.data[f.id]).includes(targetId)) return null
  }
  return [...ids, targetId]
}

/** Decide how to link `source` to `target`: reuse a relationship field when one fits, else an association. Pure. */
export function planLink(source: CrmRecord, target: CrmRecord, modules: Module[], records: Map<string, CrmRecord>, associations: Association[]): LinkPlan {
  if (source.id === target.id) return { type: 'noop' }
  const existing = linkedRecords(source, modules, records, associations)
  if (existing.some((l) => l.record.id === target.id)) return { type: 'noop' }
  const sm = modules.find((m) => m.id === source.moduleId)
  const tm = modules.find((m) => m.id === target.moduleId)
  const tryFields = (owner: CrmRecord, ownerModule: Module | undefined, other: CrmRecord): LinkPlan | null => {
    for (const f of ownerModule?.fields ?? []) {
      if (f.type !== 'relationship' || f.relation?.moduleId !== other.moduleId || f.readOnly) continue
      const v = fieldValueWith(owner, f, other.id, records.values())
      if (v === 'already') return { type: 'noop' }
      if (v !== null) return { type: 'field', recordId: owner.id, fieldId: f.id, value: v }
    }
    return null
  }
  return tryFields(source, sm, target) ?? tryFields(target, tm, source) ?? { type: 'association' }
}

export type UnlinkPlan = { type: 'field'; recordId: string; fieldId: string; value: string | string[] } | { type: 'association'; id: string } | { type: 'noop' }

/** How to undo the link between `source` and `target` (whichever way it was made). Pure. */
export function planUnlink(source: CrmRecord, target: CrmRecord, modules: Module[], records: Map<string, CrmRecord>, associations: Association[]): UnlinkPlan {
  const l = linkedRecords(source, modules, records, associations).find((x) => x.record.id === target.id)
  if (!l) return { type: 'noop' }
  if (l.via === 'association') return { type: 'association', id: l.associationId! }
  const owner = l.via === 'field' ? source : target
  const other = l.via === 'field' ? target : source
  const m = modules.find((x) => x.id === owner.moduleId)
  const f = m?.fields.find((x) => x.id === l.fieldId)
  if (!f) return { type: 'noop' }
  const left = toIds(owner.data[f.id]).filter((id) => id !== other.id)
  return { type: 'field', recordId: owner.id, fieldId: f.id, value: isSingleRel(f) ? (left[0] ?? '') : left }
}
