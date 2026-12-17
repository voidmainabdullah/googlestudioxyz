import { describe, expect, it } from 'vitest'
import { asksForWholeSystem, parseIntent } from '#/genius/ai/intent-parser'
import { classifyTurn } from '#/genius/intelligence/conversationGate'

/** Building a whole system is decided by the shape of the request, so it is the same in an empty workspace and in one that has modules. */
describe('a request to build a whole system is a build, whatever the workspace holds', () => {
  const builds = ['Build a complete, professional B2B Sales CRM from scratch.', 'Build professional B2B Sales CRM.', 'make me a CRM for my agency', 'Create a CRM for my school academy: students, classes, attendance and fees in GBP', 'set up a system for tracking leads', 'Mujhe CRM banao', 'mujhe ek B2B sales CRM chahiye', 'ek sales CRM bana do']
  for (const hasModules of [false, true]) for (const m of builds) it(`${hasModules ? 'populated' : 'empty'}: ${m}`, () => {
    expect(parseIntent(m, { hasModules, knownNames: ['Leads', 'Deals'] }).intent).toBe('new_build')
    expect(classifyTurn(m, { hasModules })).toMatchObject({ route: 'write', mutating: true })
  })

  it('a part of an existing CRM, or the existing CRM itself, is not a new system', () => {
    for (const m of ['create a dashboard in the CRM', 'build a CRM dashboard', 'make the CRM faster', 'add a Phone field to the CRM', 'create a form in my crm for new leads', 'dashboard crm banao', 'build a report for the Leads module in the crm']) {
      expect(asksForWholeSystem(m.toLowerCase(), ['Leads']), m).toBe(false)
    }
  })

  it('Discuss Only turns the same request into an explanation, never into a build', () => {
    expect(classifyTurn('Build professional B2B Sales CRM.', { hasModules: true, discussOnly: true })).toMatchObject({ route: 'conversation', mutating: false, suppressed: true })
  })
})
