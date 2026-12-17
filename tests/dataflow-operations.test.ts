import { describe, expect, it } from 'vitest'
import { MemoryRecordPort, SchemaCatalog, convertValue, createLinked, linkByMatch, catalogField } from '#/engine/dataflow'

/** The shared create-linked and link-by-match operations on the engine's in-memory port (the browser and the database use the same code). */
const f = (id: string, type: string, extra: Record<string, unknown> = {}) => catalogField('o', { id, label: id, type, ...extra })
const rel = (id: string, to: string, cardinality: string) => f(id, 'relationship', { relation: { moduleId: to, cardinality } })
const world = () => new MemoryRecordPort([
  { id: 'c1', objectId: 'companies', version: 1, data: { name: 'Acme' } },
  { id: 'c2', objectId: 'companies', version: 1, data: { name: 'acme ' } },
  { id: 'p1', objectId: 'contacts', version: 1, data: { name: 'Ada', company: null } },
])
void SchemaCatalog

describe('convertValue', () => {
  it('nothing to write for an empty source, same-type values copied as they are, others coerced', () => {
    expect(convertValue(f('a', 'shortText'), f('b', 'shortText'), '')).toBeUndefined()
    expect(convertValue(f('a', 'address'), f('b', 'address'), { city: 'X' })).toEqual({ city: 'X' })
    expect(convertValue(f('a', 'shortText'), f('b', 'number'), '12')).toBe(12)
    expect(() => convertValue(f('a', 'shortText'), f('b', 'number'), 'abc')).toThrow(/not a number/)
  })
})

describe('createLinked', () => {
  it('creates once, then updates the record it created instead of making another', async () => {
    const port = world()
    const src = (await port.get('w', 'p1'))!
    const a = await createLinked(port, 'w', { flowId: 'fl', source: src, targetObjectId: 'invoices', data: { total: 10 }, sourceLink: { field: rel('invoice', 'invoices', 'one-to-many') } })
    expect(a.action).toBe('created')
    expect((await port.get('w', 'p1'))!.data.invoice).toEqual([a.record.id])
    const b = await createLinked(port, 'w', { flowId: 'fl', source: (await port.get('w', 'p1'))!, targetObjectId: 'invoices', data: { total: 25 } })
    expect(b).toMatchObject({ action: 'updated' })
    expect(b.record.id).toBe(a.record.id)
    expect((await port.list('w', 'invoices'))).toHaveLength(1)
    expect((await port.get('w', a.record.id))!.data.total).toBe(25)
  })
})

describe('linkByMatch', () => {
  const text = (r: { data: Record<string, unknown> }) => String(r.data.name ?? '').trim().toLowerCase()
  it('links every match on the source side (many) or the first (single), and is a no-op the second time', async () => {
    const port = world()
    const src = (await port.get('w', 'p1'))!
    const many = await linkByMatch(port, 'w', { flowId: 'fl', source: src, targetObjectId: 'companies', wanted: 'acme', textOf: text, link: { side: 'source', field: rel('company', 'companies', 'many-to-many') } })
    expect(many).toEqual({ matched: 2, changed: 1 })
    expect((await port.get('w', 'p1'))!.data.company).toEqual(['c1', 'c2'])
    expect((await linkByMatch(port, 'w', { flowId: 'fl', source: (await port.get('w', 'p1'))!, targetObjectId: 'companies', wanted: 'acme', textOf: text, link: { side: 'source', field: rel('company', 'companies', 'many-to-many') } })).changed).toBe(0)
    const single = world()
    await linkByMatch(single, 'w', { flowId: 'fl', source: (await single.get('w', 'p1'))!, targetObjectId: 'companies', wanted: 'acme', textOf: text, link: { side: 'source', field: rel('company', 'companies', 'many-to-one') } })
    expect((await single.get('w', 'p1'))!.data.company).toBe('c1')
  })
  it('links on the target side, adding to each match without duplicates', async () => {
    const port = world()
    const r = await linkByMatch(port, 'w', { flowId: 'fl', source: (await port.get('w', 'p1'))!, targetObjectId: 'companies', wanted: 'acme', textOf: text, link: { side: 'target', field: rel('contacts', 'contacts', 'one-to-many') } })
    expect(r).toEqual({ matched: 2, changed: 2 })
    expect((await port.get('w', 'c1'))!.data.contacts).toEqual(['p1'])
    expect((await linkByMatch(port, 'w', { flowId: 'fl', source: (await port.get('w', 'p1'))!, targetObjectId: 'companies', wanted: 'acme', textOf: text, link: { side: 'target', field: rel('contacts', 'contacts', 'one-to-many') } })).changed).toBe(0)
  })
  it('reports no match without writing', async () => {
    const port = world()
    expect(await linkByMatch(port, 'w', { flowId: 'fl', source: (await port.get('w', 'p1'))!, targetObjectId: 'companies', wanted: 'nobody', textOf: text, link: { side: 'source', field: rel('company', 'companies', 'many-to-one') } })).toEqual({ matched: 0, changed: 0 })
    expect(port.writes).toHaveLength(0)
  })
})
