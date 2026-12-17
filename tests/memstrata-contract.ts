import { describe, expect, it } from 'vitest'
import type { LedgerPort } from '#/genius/memory/memstrata'

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** One behavioural contract for every ledger implementation (in memory and Postgres). */
export function ledgerContract(name: string, make: () => Promise<{ ledger: LedgerPort; ws: string; other: string }>) {
  describe(`MemStrata ledger contract: ${name}`, () => {
    it('records a fact with its provenance and returns it as current truth', async () => {
      const { ledger, ws } = await make()
      const f = await ledger.assert(ws, { subject: 'module:deals', predicate: 'requirement:currency', value: 'USD', kind: 'requirement', source: 'user', sourceRef: 'msg_1', actor: 'u1', confidence: 0.9 })
      expect(f).toMatchObject({ subject: 'module:deals', value: 'USD', kind: 'requirement', source: 'user', sourceRef: 'msg_1', actor: 'u1', recordedTo: null, validTo: null })
      const now = await ledger.query(ws, { subject: 'module:deals' })
      expect(now.map((x) => x.value)).toEqual(['USD'])
      expect(Number(now[0].confidence)).toBeCloseTo(0.9)
    })

    it('a change supersedes the old truth but never deletes it: history, valid-time and transaction-time travel all work', async () => {
      const { ledger, ws } = await make()
      const k = { subject: 'module:accounts', predicate: 'stage_labels' }
      await ledger.assert(ws, { ...k, value: ['open', 'won'], validFrom: '2026-01-01T00:00:00.000Z' })
      await wait(15)
      const believedBefore = new Date().toISOString()
      await wait(15)
      await ledger.assert(ws, { ...k, value: ['open', 'won', 'lost'], validFrom: '2026-03-01T00:00:00.000Z' })
      // now
      expect((await ledger.query(ws, k))[0].value).toEqual(['open', 'won', 'lost'])
      // valid time: February was still the two-stage version
      expect((await ledger.query(ws, { ...k, validAt: '2026-02-01T00:00:00.000Z' }))[0].value).toEqual(['open', 'won'])
      // transaction time: before the second write, the ledger believed the two-stage version for ALL later dates
      expect((await ledger.query(ws, { ...k, validAt: '2026-04-01T00:00:00.000Z', knownAt: believedBefore }))[0].value).toEqual(['open', 'won'])
      const h = await ledger.history(ws, k.subject, k.predicate)
      expect(h.length).toBeGreaterThanOrEqual(3) // original, its truncated copy, the new fact
      expect(h.filter((x) => x.recordedTo === null).length).toBe(2) // truncated copy + new fact are the current belief
      const current = h.find((x) => x.recordedTo === null && x.validTo === null)!
      expect(current.supersedes).toBeTruthy()
    })

    it('asserting what is already true changes nothing (safe to repeat)', async () => {
      const { ledger, ws } = await make()
      const a = await ledger.assert(ws, { subject: 'workspace', predicate: 'domain', value: { name: 'CRM', n: 1 } })
      const b = await ledger.assert(ws, { subject: 'workspace', predicate: 'domain', value: { n: 1, name: 'CRM' } })
      expect(b.id).toBe(a.id)
      expect((await ledger.history(ws, 'workspace', 'domain')).length).toBe(1)
    })

    it('retract ends the truth from a date on and keeps the history', async () => {
      const { ledger, ws } = await make()
      await ledger.assert(ws, { subject: 'module:deals', predicate: 'field:notes', value: { type: 'longText' }, validFrom: '2026-01-01T00:00:00.000Z' })
      const r = await ledger.retract(ws, { subject: 'module:deals', predicate: 'field:notes', validFrom: '2026-02-01T00:00:00.000Z' })
      expect(r.retracted).toBe(1)
      expect(await ledger.query(ws, { subject: 'module:deals', predicate: 'field:notes' })).toEqual([])
      expect((await ledger.query(ws, { subject: 'module:deals', predicate: 'field:notes', validAt: '2026-01-15T00:00:00.000Z' })).length).toBe(1)
      expect((await ledger.history(ws, 'module:deals', 'field:notes')).length).toBeGreaterThanOrEqual(2)
    })

    it('never mixes workspaces', async () => {
      const { ledger, ws, other } = await make()
      await ledger.assert(ws, { subject: 'workspace', predicate: 'domain', value: 'sales' })
      await ledger.assert(other, { subject: 'workspace', predicate: 'domain', value: 'school' })
      expect((await ledger.query(ws, { subject: 'workspace' }))[0].value).toBe('sales')
      expect((await ledger.query(other, { subject: 'workspace' }))[0].value).toBe('school')
    })
  })
}
