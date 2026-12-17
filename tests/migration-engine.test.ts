import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { itemsFrom, makeBatches, runMigration, sha256Hex, type BatchResult, type Item } from '#/crm/migration/engine'
import { adoptLegacyData, findAmbiguousData, KEYS, LEGACY_CLAIM, LOCAL_NAMESPACE } from '#/services/storage/storageService'
import type { CrmRecord, Module, Workspace } from '#/types'

function memoryStorage() {
  const m = new Map<string, string>()
  return {
    get length() { return m.size },
    key: (i: number) => [...m.keys()][i] ?? null,
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, String(v)),
    removeItem: (k: string) => void m.delete(k),
    clear: () => m.clear(),
    _map: m,
  }
}
let ls: ReturnType<typeof memoryStorage>
beforeEach(() => {
  ls = memoryStorage()
  vi.stubGlobal('window', { localStorage: ls })
  vi.stubGlobal('localStorage', ls)
})
afterEach(() => vi.unstubAllGlobals())

const source = (records = 3) => ({
  workspaces: [{ id: 'w1', name: 'Home', kind: 'home', icon: 'Home', color: '#000' } as Workspace],
  modules: [{ id: 'm1', workspaceId: 'w1', name: 'Leads', fields: [] } as unknown as Module],
  records: Array.from({ length: records }, (_, i) => ({ id: `r${i}`, workspaceId: 'w1', moduleId: 'm1', data: { n: i } }) as unknown as CrmRecord),
  objects: { view: [{ id: 'v1', workspaceId: 'w1', name: 'All', order: 1 }] },
})

/** an in-memory stand-in for /api/crm-migrate that records what it was sent */
function fakeServer(o: { failBatchOnce?: number; missing?: string[] } = {}) {
  const applied = new Map<string, BatchResult>()
  const sent: { kind: string; batchNo: number }[] = []
  let failed = false
  const call = vi.fn(async (body: Record<string, any>): Promise<any> => {
    switch (body.op) {
      case 'start':
        return { runId: 'run1', batches: [...applied.entries()].map(([k, result]) => { const [kind, batchNo, checksum] = k.split(':'); return { kind, batchNo: Number(batchNo), checksum, status: 'applied', result } }) }
      case 'batch': {
        if (body.checksum !== (await sha256Hex(body.items))) throw new Error('checksum mismatch')
        if (o.failBatchOnce !== undefined && sent.length === o.failBatchOnce && !failed) {
          failed = true
          throw new Error('network dropped')
        }
        sent.push({ kind: body.kind, batchNo: body.batchNo })
        const n = JSON.parse(body.items).length
        const result: BatchResult = { kind: body.kind, batchNo: body.batchNo, items: n, applied: n, alreadyPresent: 0, newerInDatabase: 0, conflicts: [], orphans: [], errors: [], warnings: [] }
        applied.set(`${body.kind}:${body.batchNo}:${body.checksum}`, result)
        return { result }
      }
      case 'finish':
        return { recordsWithDanglingLinks: 0 }
      case 'verify': {
        const missing = body.items.filter((i: { id: string }) => o.missing?.includes(i.id))
        return { checked: body.items.length, present: body.items.length - missing.length, missing }
      }
    }
    throw new Error(`unexpected op ${body.op}`)
  })
  return { call, sent }
}

describe('migration batches', () => {
  it('orders by kind and is deterministic', async () => {
    const items = itemsFrom(source())
    const a = await makeBatches(items)
    const b = await makeBatches([...items].reverse())
    expect(a.map((x) => x.kind)).toEqual(['workspace', 'module', 'record', 'object'])
    expect(a.map((x) => x.checksum)).toEqual(b.map((x) => x.checksum))
  })

  it('caps batches at 500 items', async () => {
    const batches = await makeBatches(itemsFrom(source(1200)))
    expect(batches.filter((b) => b.kind === 'record').map((b) => b.count)).toEqual([500, 500, 200])
  })

  it('keeps only the chosen workspaces', () => {
    const src = source()
    src.records.push({ id: 'x', workspaceId: 'w9', moduleId: 'm9', data: {} } as unknown as CrmRecord)
    expect(itemsFrom(src, new Set(['w1'])).some((i: Item) => i.id === 'x')).toBe(false)
  })
})

describe('runMigration', () => {
  it('uploads, verifies and reports a verified workspace', async () => {
    const s = fakeServer()
    const r = await runMigration({ source: 'namespaced', sourceKey: 'u:me', items: itemsFrom(source()), call: s.call as never })
    expect(r.status).toBe('completed')
    expect(r.totals.record.applied).toBe(3)
    expect(r.verify).toMatchObject({ checked: 6, present: 6 })
    expect(r.verifiedWorkspaces).toEqual(['w1'])
  })

  it('does not count a workspace as verified when an item is missing', async () => {
    const r = await runMigration({ source: 'namespaced', sourceKey: 'u:me', items: itemsFrom(source()), call: fakeServer({ missing: ['r1'] }).call as never })
    expect(r.status).toBe('completed_with_issues')
    expect(r.verifiedWorkspaces).toEqual([])
  })

  it('stops on failure without deleting anything, then resumes without resending applied batches', async () => {
    const items = itemsFrom(source())
    ls.setItem('crm:records', '["keep me"]')
    const s = fakeServer({ failBatchOnce: 2 })
    const first = await runMigration({ source: 'namespaced', sourceKey: 'u:me', items, call: s.call as never })
    expect(first.status).toBe('failed')
    expect(first.failure).toContain('network dropped')
    expect(ls.getItem('crm:records')).toBe('["keep me"]')
    const second = await runMigration({ source: 'namespaced', sourceKey: 'u:me', items, call: s.call as never })
    expect(second.status).toBe('completed')
    expect(second.batches.resumed).toBe(2)
    expect(s.sent.map((b) => b.kind)).toEqual(['workspace', 'module', 'record', 'object'])
  })
})

describe('legacy browser data is never given to an account automatically', () => {
  it('does not copy plain crm:* keys into a signed-in account, and reports them instead', () => {
    ls.setItem(KEYS.records, '[{"id":"a"},{"id":"b"}]')
    expect(adoptLegacyData('user-1')).toBe(false)
    expect([...ls._map.keys()].some((k) => k.startsWith('crm:u:user-1:'))).toBe(false)
    const found = findAmbiguousData('user-1')
    expect(found).toHaveLength(1)
    expect(found[0]).toMatchObject({ source: 'legacy_unnamespaced', counts: { records: 2 } })
    expect(findAmbiguousData('user-2')).toHaveLength(1)
  })

  it('copies it into account-less local mode only', () => {
    ls.setItem(KEYS.records, '[]')
    expect(adoptLegacyData(LOCAL_NAMESPACE)).toBe(true)
    expect(ls.getItem(`crm:u:${LOCAL_NAMESPACE}:records`)).toBe('[]')
  })

  it('skips data an older version already gave to an account', () => {
    ls.setItem(KEYS.records, '[]')
    ls.setItem(LEGACY_CLAIM, 'user-1')
    expect(findAmbiguousData('user-2')).toEqual([])
  })

  it('reports local-mode data separately', () => {
    ls.setItem(`crm:u:${LOCAL_NAMESPACE}:workspaces`, '[{"id":"w"}]')
    ls.setItem(`crm:u:${LOCAL_NAMESPACE}:sync:v1`, '{}')
    const found = findAmbiguousData('user-1')
    expect(found).toHaveLength(1)
    expect(found[0]).toMatchObject({ source: 'other_namespace', counts: { workspaces: 1 } })
    expect(Object.keys(found[0].keys)).toEqual([KEYS.workspaces])
  })
})
