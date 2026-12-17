import { describe, expect, it } from 'vitest'
import { decompose, normalizeClause } from '#/genius/core/decompose'

const agents = (r: string) => decompose(r).map((t) => t.agent)

describe('decomposition understands Roman Urdu, Urdu and Hinglish before it splits a request', () => {
  it('leaves English alone', () => {
    expect(normalizeClause('Create a Deals module')).toBe('Create a Deals module')
    expect(agents('Create Accounts and Deals modules. Then verify the flows.')).toEqual(['schema', 'verification'])
  })
  it('Roman Urdu: verb-final clauses reach the same agents as English', () => {
    expect(agents('Accounts aur Deals module bana do')).toEqual(['schema'])
    expect(agents('Account status ko deal stage ke sath sync mein rakho')).toContain('dataflow')
    expect(agents('accounts mein ye records add kar do: Acme, Globex')).toContain('data')
  })
  it('splits Roman Urdu steps and keeps their order and dependencies', () => {
    const t = decompose('Accounts aur Deals module bana do. Uske baad status field ko sync mein rakho. Phir flows verify kar do')
    expect(t.map((x) => x.agent)).toEqual(['schema', 'dataflow', 'verification'])
    expect(t[1].dependsOn).toEqual(['task_schema'])
    expect(t[2].dependsOn).toEqual(['task_dataflow'])
  })
  it('keeps the person\u2019s own words as each agent\u2019s instruction', () => {
    const t = decompose('Deals module bana do. Phir reminder workflow bana do')
    expect(t[0].instruction).toBe('Deals module bana do.')
    expect(t.find((x) => x.agent === 'automation')?.instruction).toContain('reminder workflow bana do')
  })
  it('Urdu script', () => {
    expect(agents('ڈیش بورڈ بناؤ')).toContain('schema')
  })
})
