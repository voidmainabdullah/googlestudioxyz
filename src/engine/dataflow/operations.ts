import type { CatalogField, RecordSnapshot } from './types'
import { CoerceError, coerceToField, isBlank, sameValue } from './coerce'
import type { RecordPort } from './executor'

/**
 * The record-level operations of a module data flow that are not "copy a field along a link": creating a linked record and
 * linking records by matching values. They live here, next to the field flows, so ONE engine decides how a value is converted,
 * when a write is a no-op, and how a link is added, whether the records are in the browser or in the database. The caller
 * supplies the storage through `OperationPort` and the display text of values through plain callbacks.
 */
export interface OperationPort extends RecordPort {
  /** active (not deleted, not archived) records of one object */
  list(workspaceId: string, objectId: string): Promise<RecordSnapshot[]>
  /** the record an earlier run of `flowId` created from `sourceRecordId`, if any */
  findCreated(workspaceId: string, objectId: string, flowId: string, sourceRecordId: string): Promise<RecordSnapshot | null>
  create(workspaceId: string, objectId: string, data: Record<string, unknown>, origin: { flowId: string; recordId: string }): Promise<RecordSnapshot>
}

const CHOICE_OR_LINK = new Set(['dropdown', 'radio', 'multiSelect', 'checkboxes', 'tags', 'relationship'])

/**
 * A source value in the shape of the target field: `undefined` means "nothing to write" (an empty source, or a link to another
 * kind of record). Same-type structured values (address, file, ...) are copied as they are; everything else is coerced by the
 * shared rules and throws a CoerceError (as an Error with the same message) when it cannot be stored.
 */
export function convertValue(src: CatalogField | undefined, tgt: CatalogField, raw: unknown, text?: (raw: unknown) => string): unknown {
  if (isBlank(raw)) return undefined
  if (src && src.type === tgt.type && !CHOICE_OR_LINK.has(tgt.type)) return raw
  if (src?.type === 'relationship' && tgt.type === 'relationship' && src.relation?.objectId !== tgt.relation?.objectId) return undefined
  const value = text && raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? text(raw) : raw
  try {
    const out = coerceToField(value, tgt, src)
    return out === null ? undefined : out
  } catch (e) {
    if (e instanceof CoerceError) throw new Error(e.message)
    throw e
  }
}

const ids = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : isBlank(v) ? [] : [String(v)])

/** the value of a link field after adding one record to it */
export function withLinkAdded(field: Pick<CatalogField, 'relation'>, current: unknown, id: string): unknown {
  const many = field.relation?.cardinality === 'one-to-many' || field.relation?.cardinality === 'many-to-many'
  if (!many) return id
  const cur = ids(current)
  return cur.includes(id) ? cur : [...cur, id]
}

export const isManyLink = (field: Pick<CatalogField, 'relation'>) => field.relation?.cardinality === 'one-to-many' || field.relation?.cardinality === 'many-to-many'

export interface CreateLinkedInput {
  flowId: string
  source: RecordSnapshot
  targetObjectId: string
  /** the target record's values (defaults and converted mappings, and the link back to the source when the link field is on the target) */
  data: Record<string, unknown>
  /** the link field is on the SOURCE record: it gets the new record added after it is created */
  sourceLink?: { field: CatalogField }
}
export interface CreateLinkedResult {
  action: 'created' | 'updated'
  record: RecordSnapshot
}

/** Creates the linked record once per source record; running again updates the record the flow created before instead of making another. */
export async function createLinked(port: OperationPort, ws: string, i: CreateLinkedInput): Promise<CreateLinkedResult> {
  const existing = await port.findCreated(ws, i.targetObjectId, i.flowId, i.source.id)
  if (existing) return { action: 'updated', record: await port.write(ws, existing, i.data, `${i.flowId}:update`) }
  const record = await port.create(ws, i.targetObjectId, i.data, { flowId: i.flowId, recordId: i.source.id })
  if (i.sourceLink) {
    const fresh = (await port.get(ws, i.source.id)) ?? i.source
    await port.write(ws, fresh, { [i.sourceLink.field.id]: withLinkAdded(i.sourceLink.field, fresh.data[i.sourceLink.field.id], record.id) }, `${i.flowId}:link`)
  }
  return { action: 'created', record }
}

export interface LinkByMatchInput {
  flowId: string
  source: RecordSnapshot
  targetObjectId: string
  /** the text of the source's match value, normalised by the caller's display rules */
  wanted: string
  /** the same normalised text for a candidate target record */
  textOf: (target: RecordSnapshot) => string
  link: { side: 'source' | 'target'; field: CatalogField }
}
export interface LinkByMatchResult {
  matched: number
  /** records written: the source (side source) or the matching targets (side target) */
  changed: number
}

/** Finds the target records whose match value equals the source's and links them, writing only what is not already linked. */
export async function linkByMatch(port: OperationPort, ws: string, i: LinkByMatchInput): Promise<LinkByMatchResult> {
  const matches = (await port.list(ws, i.targetObjectId)).filter((r) => i.textOf(r) === i.wanted)
  if (!matches.length) return { matched: 0, changed: 0 }
  if (i.link.side === 'source') {
    const fresh = (await port.get(ws, i.source.id)) ?? i.source
    const f = i.link.field
    const next = isManyLink(f) ? [...new Set([...ids(fresh.data[f.id]), ...matches.map((m) => m.id)])] : matches[0].id
    if (sameValue(fresh.data[f.id], next)) return { matched: matches.length, changed: 0 }
    await port.write(ws, fresh, { [f.id]: next }, `${i.flowId}:link`)
    return { matched: matches.length, changed: 1 }
  }
  let changed = 0
  for (const m of matches) {
    const next = withLinkAdded(i.link.field, m.data[i.link.field.id], i.source.id)
    if (sameValue(m.data[i.link.field.id], next)) continue
    await port.write(ws, m, { [i.link.field.id]: next }, `${i.flowId}:link`)
    changed++
  }
  return { matched: matches.length, changed }
}
