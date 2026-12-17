import type { CrmModuleRow, CrmObjectKind, CrmObjectRow, CrmRecordRow, CrmWorkspaceRow } from '#/lib/crm/types'
import type { CrmRecord, Module, Workspace } from '#/types'

/**
 * Pure part of the sync engine: how app objects map to database rows, how a local copy, the last synced copy (the "base") and
 * the server copy are merged, and which writes a local change needs. No I/O here, so every rule is unit tested.
 *
 * Merge rules (three-way, per entity):
 *  - server unchanged since the base  -> keep the local copy (a local edit is pushed with the base version);
 *  - server changed, local unchanged  -> take the server copy;
 *  - both changed                     -> a conflict for the person to resolve (nothing is overwritten);
 *  - no base yet (first sync)         -> the newer `updatedAt` wins; ties go to the server.
 */
export type EntityType = 'workspace' | 'module' | 'record' | 'object'
/** object kinds that live in the app's collection stores and are kept in sync */
export const SYNCED_OBJECT_KINDS = ['view', 'form', 'dashboard', 'workflow', 'dataflow'] as const satisfies readonly CrmObjectKind[]
export type SyncedObjectKind = (typeof SYNCED_OBJECT_KINDS)[number]

export interface ObjectItem {
  id: string
  workspaceId: string
  moduleId?: string
  name?: string
  order?: number
  createdAt?: string
  updatedAt?: string
  [k: string]: unknown
}

export type EntityValue = Workspace | Module | CrmRecord | ObjectItem

export interface EntityRef {
  type: EntityType
  workspaceId: string
  id: string
  kind?: SyncedObjectKind
}

/** The last copy both sides agreed on. Only version + fingerprint are persisted; the value is refilled from the server on load. */
export interface Base {
  version: number
  fp: string
  value?: EntityValue
}

export const baseOf = (version: number, value: EntityValue): Base => ({ version, fp: fingerprint(value), value })

export const entityKey = (r: EntityRef) => (r.type === 'workspace' ? `workspace:${r.id}` : r.type === 'object' ? `object:${r.kind}:${r.workspaceId}:${r.id}` : `${r.type}:${r.workspaceId}:${r.id}`)

export function parseKey(key: string): EntityRef | null {
  const p = key.split(':')
  if (p[0] === 'workspace' && p.length === 2) return { type: 'workspace', workspaceId: p[1], id: p[1] }
  if ((p[0] === 'module' || p[0] === 'record') && p.length === 3) return { type: p[0], workspaceId: p[1], id: p[2] }
  if (p[0] === 'object' && p.length === 4 && (SYNCED_OBJECT_KINDS as readonly string[]).includes(p[1])) return { type: 'object', kind: p[1] as SyncedObjectKind, workspaceId: p[2], id: p[3] }
  return null
}

// ------------------------------------------------------------------------------------------------ stable comparison
const VOLATILE = new Set(['updatedAt', 'createdAt', 'version', 'navRev', 'blank'])

function stable(v: unknown, top = true): unknown {
  if (Array.isArray(v)) return v.map((x) => stable(x, false))
  if (v && typeof v === 'object') {
    const out: Record<string, unknown> = {}
    for (const k of Object.keys(v as object).sort()) {
      const x = (v as Record<string, unknown>)[k]
      if (x === undefined || (top && VOLATILE.has(k))) continue
      out[k] = stable(x, false)
    }
    return out
  }
  return v
}

/** content fingerprint: key order, `undefined` and bookkeeping timestamps do not count as a change */
export const fingerprint = (v: unknown): string => JSON.stringify(stable(v ?? null))
export const sameContent = (a: unknown, b: unknown) => fingerprint(a) === fingerprint(b)

// ------------------------------------------------------------------------------------------------ rows -> app shapes
const RECORD_META = ['source', 'origin', 'attachments', 'stageEnteredAt'] as const

export function recordFromRow(r: CrmRecordRow): CrmRecord {
  const meta = r.meta ?? {}
  const out: CrmRecord = { id: r.id, workspaceId: r.workspaceId, moduleId: r.moduleId, data: r.data ?? {}, createdAt: r.createdAt, updatedAt: r.updatedAt }
  if (r.createdBy) out.createdBy = r.createdBy
  if (r.archived) out.archived = true
  if (r.deletedAt) out.deletedAt = r.deletedAt
  for (const k of RECORD_META) if (meta[k] !== undefined && meta[k] !== null) (out as unknown as Record<string, unknown>)[k] = meta[k]
  return out
}

export function moduleFromRow(m: CrmModuleRow): Module {
  const { version: _v, deletedAt: _d, ...rest } = m
  return rest as unknown as Module
}

export function objectFromRow(o: CrmObjectRow): ObjectItem {
  return { ...(o.doc as ObjectItem), id: o.id, workspaceId: o.workspaceId }
}

export function workspaceFromRow(w: CrmWorkspaceRow, local?: Workspace): Workspace {
  return {
    ...(local ?? {}),
    id: w.id,
    name: w.name,
    description: w.description ?? undefined,
    icon: w.icon,
    color: w.color,
    kind: w.isPersonal || w.kind === 'home' ? 'home' : 'project',
    createdAt: w.createdAt,
    updatedAt: w.updatedAt,
  }
}

// ------------------------------------------------------------------------------------------------ app shapes -> writes
export type WriteItem =
  | { type: 'record'; op: 'create' | 'update' | 'delete' | 'restore' | 'archive' | 'unarchive'; id: string; moduleId?: string; data?: Record<string, unknown>; meta?: Record<string, unknown>; expectedVersion?: number | null; mutationId?: string }
  | { type: 'module.upsert'; module: Record<string, unknown>; expectedVersion: number | null }
  | { type: 'module.delete'; id: string; expectedVersion: number | null }
  | { type: 'object.upsert'; kind: SyncedObjectKind; id: string; doc: Record<string, unknown>; expectedVersion: number | null; moduleId?: string | null; name?: string | null; position?: number | null }
  | { type: 'object.delete'; kind: SyncedObjectKind; id: string; expectedVersion: number | null }

export type WorkspaceOp =
  | { op: 'workspaces.create'; id: string; name: string; kind: 'project'; description?: string | null; icon?: string | null; color?: string | null }
  | { op: 'workspaces.update'; workspaceId: string; patch: { name?: string; description?: string | null; icon?: string; color?: string }; expectedVersion: number }
  | { op: 'workspaces.delete'; workspaceId: string; expectedVersion: number }

const json = <T>(v: T): T => JSON.parse(JSON.stringify(v ?? null)) as T
const pushedMeta = (r: CrmRecord) => {
  const m: Record<string, unknown> = {}
  if (r.source !== undefined) m.source = r.source
  if (r.origin !== undefined) m.origin = r.origin
  if (r.attachments !== undefined) m.attachments = r.attachments
  return m
}

/**
 * The next write one local change needs (at most one per entity per round, so the expected version is always the one the
 * server last confirmed), plus the base the entity will have once that write succeeds. `null` = nothing to push.
 * `formulaFields` are computed by the app and never stored, so they are not a reason to write.
 */
export function nextWrite(ref: EntityRef, local: EntityValue | undefined, base: Base | undefined, formulaFields: ReadonlySet<string> = new Set()): { item: WriteItem | WorkspaceOp; after: EntityValue | null } | null {
  if (ref.type === 'workspace') return nextWorkspaceWrite(ref, local as Workspace | undefined, base)
  if (!local) {
    if (!base) return null
    const v = base.version
    if (ref.type === 'record') return (base.value as CrmRecord | undefined)?.deletedAt ? null : { item: { type: 'record', op: 'delete', id: ref.id, expectedVersion: v }, after: null }
    if (ref.type === 'module') return { item: { type: 'module.delete', id: ref.id, expectedVersion: v }, after: null }
    return { item: { type: 'object.delete', kind: ref.kind!, id: ref.id, expectedVersion: v }, after: null }
  }
  if (base && fingerprint(local) === base.fp) return null
  if (ref.type === 'module') {
    const m = json(local as Module) as unknown as Record<string, unknown>
    return { item: { type: 'module.upsert', module: m, expectedVersion: base?.version ?? null }, after: local }
  }
  if (ref.type === 'object') {
    const o = local as ObjectItem
    return {
      item: { type: 'object.upsert', kind: ref.kind!, id: ref.id, doc: json(o), expectedVersion: base?.version ?? null, moduleId: typeof o.moduleId === 'string' ? o.moduleId : null, name: typeof o.name === 'string' ? o.name.slice(0, 300) : null, position: typeof o.order === 'number' ? Math.trunc(o.order) : null },
      after: local,
    }
  }
  const r = local as CrmRecord
  const stripFormulas = (d: Record<string, unknown>) => Object.fromEntries(Object.entries(json(d)).filter(([k]) => !formulaFields.has(k)))
  if (!base) {
    if (r.deletedAt) return null
    return { item: { type: 'record', op: 'create', id: r.id, moduleId: r.moduleId, data: stripFormulas(r.data), meta: pushedMeta(r), mutationId: `sync:${r.id}` }, after: { ...r, archived: false } }
  }
  const v = base.version
  // without the base value (only possible before the first pull) every field is sent; the server keeps what is unchanged
  const b = (base.value as CrmRecord | undefined) ?? { ...r, data: {}, archived: r.archived, deletedAt: r.deletedAt, source: undefined, origin: undefined, attachments: undefined }
  if (r.deletedAt && !b.deletedAt) return { item: { type: 'record', op: 'delete', id: r.id, expectedVersion: v }, after: { ...b, deletedAt: r.deletedAt } }
  if (!r.deletedAt && b.deletedAt) return { item: { type: 'record', op: 'restore', id: r.id, expectedVersion: v }, after: { ...b, deletedAt: undefined } }
  if (r.deletedAt) return null
  if (!!r.archived !== !!b.archived) return { item: { type: 'record', op: r.archived ? 'archive' : 'unarchive', id: r.id, expectedVersion: v }, after: { ...b, archived: !!r.archived } }
  const now = stripFormulas(r.data)
  const was = stripFormulas(b.data)
  const patch: Record<string, unknown> = {}
  for (const k of new Set([...Object.keys(now), ...Object.keys(was)])) if (!sameContent(now[k], was[k])) patch[k] = k in now ? now[k] : null
  const metaChanged = !sameContent(pushedMeta(r), pushedMeta(b))
  if (!Object.keys(patch).length && !metaChanged) return null
  return { item: { type: 'record', op: 'update', id: r.id, data: patch, meta: pushedMeta(r), expectedVersion: v }, after: r }
}

function nextWorkspaceWrite(ref: EntityRef, local: Workspace | undefined, base: Base | undefined): { item: WorkspaceOp; after: Workspace | null } | null {
  if (!local) return base ? { item: { op: 'workspaces.delete', workspaceId: ref.id, expectedVersion: base.version }, after: null } : null
  if (!base) return { item: { op: 'workspaces.create', id: local.id, name: local.name.slice(0, 120) || 'Workspace', kind: 'project', description: local.description ?? null, icon: local.icon ?? null, color: local.color ?? null }, after: local }
  if (fingerprint(local) === base.fp) return null
  const b = (base.value as Workspace | undefined) ?? { ...local, name: '', description: undefined, icon: '', color: '' }
  const patch: { name?: string; description?: string | null; icon?: string; color?: string } = {}
  if (local.name !== b.name) patch.name = local.name.slice(0, 120)
  if ((local.description ?? null) !== (b.description ?? null)) patch.description = local.description ?? null
  if (local.icon !== b.icon) patch.icon = local.icon
  if (local.color !== b.color) patch.color = local.color
  if (!Object.keys(patch).length) return null
  return { item: { op: 'workspaces.update', workspaceId: ref.id, patch, expectedVersion: base.version }, after: { ...b, ...patch, description: patch.description === undefined ? b.description : (patch.description ?? undefined) } }
}

// ------------------------------------------------------------------------------------------------ three-way merge on load
export interface ServerEntity {
  version: number
  value: EntityValue
  updatedAt?: string
}

export type MergeDecision =
  /** put the server copy in the app and remember it as the base */
  | { kind: 'take_server' }
  /** keep the local copy; remember the server copy as the base (a push follows if they differ) */
  | { kind: 'keep_local' }
  /** the server no longer has it and the local copy was not edited: remove it from the app */
  | { kind: 'remove_local' }
  /** both sides changed: ask the person */
  | { kind: 'conflict' }
  | { kind: 'none' }

const time = (s: string | undefined) => (s ? Date.parse(s) || 0 : 0)

export function decide(local: EntityValue | undefined, base: Base | undefined, server: ServerEntity | undefined): MergeDecision {
  if (server && !base) {
    if (!local) return { kind: 'take_server' }
    if (sameContent(local, server.value)) return { kind: 'take_server' }
    return time((local as { updatedAt?: string }).updatedAt) > time(server.updatedAt ?? (server.value as { updatedAt?: string }).updatedAt) ? { kind: 'keep_local' } : { kind: 'take_server' }
  }
  if (server && base) {
    if (server.version === base.version) return { kind: 'keep_local' }
    const localEdited = local ? fingerprint(local) !== base.fp : true
    if (!localEdited || (local && sameContent(local, server.value))) return { kind: 'take_server' }
    return { kind: 'conflict' }
  }
  if (!server && base) {
    const localEdited = local ? fingerprint(local) !== base.fp : false
    return localEdited ? { kind: 'conflict' } : local ? { kind: 'remove_local' } : { kind: 'none' }
  }
  return { kind: 'none' }
}
