import { describe, expect, it } from 'vitest'
import { baseOf, decide, entityKey, fingerprint, nextWrite, parseKey, type EntityRef, type ObjectItem } from '#/crm/sync/model'
import type { CrmRecord, Module, Workspace } from '#/types'

const rec = (over: Partial<CrmRecord> = {}): CrmRecord => ({ id: 'r1', workspaceId: 'w1', moduleId: 'm1', data: { name: 'Ada', stage: 'new' }, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', ...over }) as CrmRecord
const R: EntityRef = { type: 'record', id: 'r1', workspaceId: 'w1' }

describe('sync keys', () => {
  it('round-trips every entity key', () => {
    const refs: EntityRef[] = [{ type: 'workspace', id: 'w1', workspaceId: 'w1' }, { type: 'module', id: 'm1', workspaceId: 'w1' }, R, { type: 'object', kind: 'view', id: 'v1', workspaceId: 'w1' }]
    for (const r of refs) expect(parseKey(entityKey(r))).toMatchObject(r)
    expect(parseKey('nonsense')).toBeNull()
  })

  it('fingerprints ignore timestamps and key order', () => {
    expect(fingerprint({ a: 1, b: 2, updatedAt: 'x' })).toBe(fingerprint({ b: 2, a: 1, updatedAt: 'y' }))
    expect(fingerprint({ a: 1 })).not.toBe(fingerprint({ a: 2 }))
  })
})

describe('nextWrite', () => {
  it('creates a new record without the computed formula fields', () => {
    const w = nextWrite(R, rec({ data: { name: 'Ada', total: 5 } }), undefined, new Set(['total']))
    expect(w?.item).toMatchObject({ type: 'record', op: 'create', id: 'r1', moduleId: 'm1', data: { name: 'Ada' }, mutationId: 'sync:r1' })
  })

  it('sends only changed keys with the base version, and null for removed keys', () => {
    const base = baseOf(4, rec())
    const w = nextWrite(R, rec({ data: { name: 'Ada L' } }), base)
    expect(w?.item).toMatchObject({ type: 'record', op: 'update', expectedVersion: 4, data: { name: 'Ada L', stage: null } })
  })

  it('does nothing when the local copy equals the base', () => {
    expect(nextWrite(R, rec({ updatedAt: '2030-01-01T00:00:00Z' }), baseOf(2, rec()))).toBeNull()
  })

  it('soft-deletes a record removed locally, once', () => {
    expect(nextWrite(R, undefined, baseOf(3, rec()))?.item).toMatchObject({ op: 'delete', expectedVersion: 3 })
    expect(nextWrite(R, undefined, baseOf(3, rec({ deletedAt: '2026-02-01T00:00:00Z' })))).toBeNull()
  })

  it('sends trash and archive changes before field edits', () => {
    expect(nextWrite(R, rec({ deletedAt: '2026-02-01T00:00:00Z', data: { name: 'x' } }), baseOf(1, rec()))?.item).toMatchObject({ op: 'delete' })
    expect(nextWrite(R, rec({ data: { name: 'x' } }), baseOf(1, rec({ deletedAt: '2026-02-01T00:00:00Z' })))?.item).toMatchObject({ op: 'restore' })
    expect(nextWrite(R, rec({ archived: true, data: { name: 'x' } }), baseOf(1, rec()))?.item).toMatchObject({ op: 'archive' })
  })

  it('upserts modules and objects with their versions', () => {
    const m = { id: 'm1', workspaceId: 'w1', name: 'Leads', fields: [] } as unknown as Module
    expect(nextWrite({ type: 'module', id: 'm1', workspaceId: 'w1' }, m, undefined)?.item).toMatchObject({ type: 'module.upsert', expectedVersion: null })
    const v = { id: 'v1', workspaceId: 'w1', moduleId: 'm1', name: 'All', order: 2 } as ObjectItem
    const ref: EntityRef = { type: 'object', kind: 'view', id: 'v1', workspaceId: 'w1' }
    expect(nextWrite(ref, { ...v, name: 'Open' }, baseOf(7, v))?.item).toMatchObject({ type: 'object.upsert', kind: 'view', expectedVersion: 7, moduleId: 'm1', name: 'Open', position: 2 })
    expect(nextWrite(ref, undefined, baseOf(7, v))?.item).toMatchObject({ type: 'object.delete', expectedVersion: 7 })
  })

  it('creates local workspaces as projects and patches renamed ones', () => {
    const w = { id: 'w2', name: 'Sales', icon: 'Box', color: '#fff', kind: 'project' } as Workspace
    const ref: EntityRef = { type: 'workspace', id: 'w2', workspaceId: 'w2' }
    expect(nextWrite(ref, w, undefined)?.item).toMatchObject({ op: 'workspaces.create', id: 'w2', kind: 'project' })
    expect(nextWrite(ref, { ...w, name: 'Sales EU' }, baseOf(2, w))?.item).toEqual({ op: 'workspaces.update', workspaceId: 'w2', patch: { name: 'Sales EU' }, expectedVersion: 2 })
  })
})

describe('decide (three-way merge)', () => {
  const base = baseOf(3, rec())
  it('keeps local edits when the server did not move', () => {
    expect(decide(rec({ data: { name: 'Mine' } }), base, { version: 3, value: rec() })).toEqual({ kind: 'keep_local' })
  })
  it('takes the server copy when only the server changed', () => {
    expect(decide(rec(), base, { version: 4, value: rec({ data: { name: 'Theirs' } }) })).toEqual({ kind: 'take_server' })
  })
  it('flags a conflict when both changed differently, and not when they agree', () => {
    expect(decide(rec({ data: { name: 'Mine' } }), base, { version: 4, value: rec({ data: { name: 'Theirs' } }) })).toEqual({ kind: 'conflict' })
    expect(decide(rec({ data: { name: 'Same' } }), base, { version: 4, value: rec({ data: { name: 'Same' } }) })).toEqual({ kind: 'take_server' })
  })
  it('removes an unedited local copy the server deleted, but never an edited one', () => {
    expect(decide(rec(), base, undefined)).toEqual({ kind: 'remove_local' })
    expect(decide(rec({ data: { name: 'Mine' } }), base, undefined)).toEqual({ kind: 'conflict' })
  })
  it('on first sync the newer copy wins, ties go to the server', () => {
    const server = { version: 1, value: rec({ data: { name: 'S' }, updatedAt: '2026-01-02T00:00:00Z' }) }
    expect(decide(rec({ data: { name: 'L' }, updatedAt: '2026-01-03T00:00:00Z' }), undefined, server)).toEqual({ kind: 'keep_local' })
    expect(decide(rec({ data: { name: 'L' }, updatedAt: '2026-01-02T00:00:00Z' }), undefined, server)).toEqual({ kind: 'take_server' })
  })
})
