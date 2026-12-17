import { beforeEach, describe, expect, it } from 'vitest'
import { approvalOf, resetWorld, TENANT, WS } from './helpers'
import { projectIdFor } from '#/genius/compiler/ids'
import { submitProposal } from '#/genius/service/builder'
import { acceptProposal } from '#/genius/service/builder'
import { useGeniusStore } from '#/genius/state/geniusStore'
import { verifyChanges } from '#/genius/service/verify'
import { readConfig } from '#/genius/config/storePort'
import { mergeBest } from '#/genius/service/enrich'
import { parseExpression } from '#/genius/formula/parser'
import { schoolBlueprint } from './fixtures/school'

type Bp = Record<string, any>

describe('every kind of change is read back after a publish (no more "could not be confirmed")', () => {
  beforeEach(() => { resetWorld() })

  it('relationships, calculations and pipelines are verified against the saved configuration', () => {
    const bp = schoolBlueprint(projectIdFor(TENANT, WS), 'rev_none')
    const { proposal } = submitProposal(WS, { kind: 'build', raw: bp, request: 'school', intent: 'new_build' })
    const res = acceptProposal(proposal.id, approvalOf(proposal.id))
    expect(res.ok).toBe(true)
    const p = useGeniusStore.getState().proposals.find((x) => x.id === proposal.id)!
    const kinds = new Set(p.changes.map((c) => c.kind))
    expect(kinds.has('relationship') && kinds.has('formula') && kinds.has('pipeline')).toBe(true)
    expect(p.verification?.unverifiable.map((u) => u.change.kind + ':' + u.change.op)).toEqual([])
    expect(p.verification?.status).toBe('SUCCESS')
    expect(p.verification?.verified).toBe(p.verification?.checked)
  })

  it('a relationship, calculation or pipeline that is NOT in the saved configuration is reported missing', () => {
    const bp = schoolBlueprint(projectIdFor(TENANT, WS), 'rev_none')
    const { proposal } = submitProposal(WS, { kind: 'build', raw: bp, request: 'school', intent: 'new_build' })
    acceptProposal(proposal.id, approvalOf(proposal.id))
    const p = useGeniusStore.getState().proposals.find((x) => x.id === proposal.id)!
    const cfg = structuredClone(readConfig(WS))
    for (const m of cfg.modules) m.fields = m.fields.filter((f) => f.type !== 'relationship' && f.type !== 'formula' && !f.pipeline)
    const v = verifyChanges(p.changes, cfg)
    expect(v.failed.map((f) => f.change.kind).sort()).toEqual(expect.arrayContaining(['relationship', 'formula', 'pipeline']))
  })
})

describe('formula module arguments', () => {
  it('a quoted id means the same as a bare one', () => {
    const a = parseExpression('SUM_REL("fee_charges", "student", "amount")') as Bp
    const b = parseExpression('SUM_REL(fee_charges, student, amount)') as Bp
    expect({ ...a, where: undefined }).toEqual({ ...b, where: undefined })
    expect(() => parseExpression('SUM_REL("QA - Deals", "company", "value")')).toThrow(/plain id/)
  })
})

describe('mergeBest: the data model is the floor', () => {
  const validate = (r: unknown) => ({ report: { ok: !JSON.stringify(r).includes('BAD') } })
  const prepare = (r: unknown) => r
  const base = { modules: ['m'], formulas: [], workflows: [], dataFlows: [] }
  const baseOutcome = { report: { ok: true } }

  it('all layers together when they pass', () => {
    const r = mergeBest(base, baseOutcome, { formulas: [{ id: 'f', moduleId: 'm' }], dataFlows: [{ id: 'd' }] }, { validate, prepare, salvage: () => null })
    expect(r.skipped).toEqual([])
    expect(r.added).toMatchObject({ formulas: 1, dataFlows: 1 })
  })

  it('when the whole cannot be fixed, layers go in one at a time and only the layer that cannot pass is skipped', () => {
    const r = mergeBest(base, baseOutcome, { formulas: [{ id: 'f', moduleId: 'm' }], workflows: [{ id: 'w' }], dataFlows: [{ id: 'BAD' }] }, { validate, prepare, salvage: () => null })
    expect(r.skipped).toEqual(['dataFlows'])
    expect(r.added).toMatchObject({ formulas: 1, workflows: 1, dataFlows: 0 })
    expect((r.raw as Bp).dataFlows).toEqual([])
    expect(r.outcome.report.ok).toBe(true)
  })

  it('when nothing can pass, the data model alone stands', () => {
    const r = mergeBest(base, baseOutcome, { formulas: [{ id: 'BAD1', moduleId: 'm' }], dataFlows: [{ id: 'BAD2' }] }, { validate, prepare, salvage: () => null })
    expect(r.skipped.sort()).toEqual(['dataFlows', 'formulas'])
    expect(r.raw).toEqual(base)
  })

  it('uses salvage first, so a good item next to a bad one is kept', () => {
    const salvage = (r: unknown) => { const c = structuredClone(r) as Bp; c.dataFlows = c.dataFlows.filter((x: Bp) => x.id !== 'BAD'); return { raw: c, omitted: [{ kind: 'data flow', id: 'BAD', reason: 'x' }] } }
    const r = mergeBest(base, baseOutcome, { dataFlows: [{ id: 'good' }, { id: 'BAD' }] }, { validate, prepare, salvage })
    expect((r.raw as Bp).dataFlows.map((x: Bp) => x.id)).toEqual(['good'])
    expect(r.omitted.map((o) => o.id)).toEqual(['BAD'])
  })
})
