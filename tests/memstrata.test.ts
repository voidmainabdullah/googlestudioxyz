import { describe, expect, it } from 'vitest'
import { InMemoryLedger, currentTruthFor, currentValue, factLine } from '#/genius/memory/memstrata'
import { ledgerContract } from './memstrata-contract'

ledgerContract('in memory', async () => ({ ledger: new InMemoryLedger(), ws: 'w1', other: 'w2' }))

describe('MemStrata helpers', () => {
  it('currentTruthFor returns only what is true now, most certain first, with a provenance line', async () => {
    const l = new InMemoryLedger()
    await l.assert('w', { subject: 'module:a', predicate: 'x', value: 1, confidence: 0.4 })
    await l.assert('w', { subject: 'module:a', predicate: 'y', value: 2, confidence: 0.9, source: 'user', sourceRef: 'm1' })
    await l.assert('w', { subject: 'module:b', predicate: 'z', value: 3 })
    await l.retract('w', { subject: 'module:b', predicate: 'z' })
    const f = await currentTruthFor(l, 'w', ['module:a', 'module:b'])
    expect(f.map((x) => x.predicate)).toEqual(['y', 'x'])
    expect(factLine(f[0])).toContain('by user m1')
    expect(await currentValue(l, 'w', 'module:a', 'y')).toBe(2)
    expect(await currentValue(l, 'w', 'module:b', 'z')).toBeUndefined()
  })
})
