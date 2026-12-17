import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { GenerateResponse, GenerateWire } from '#/genius/ai/wire'

const net = vi.hoisted(() => ({ seen: [] as unknown[], respond: null as null | ((req: unknown) => unknown) }))
vi.mock('#/genius/service/transport', async (orig) => ({ ...(await orig<typeof import('#/genius/service/transport')>()), httpTransport: async (req: unknown) => { net.seen.push(structuredClone(req)); return net.respond!(req) } }))

import { fromBlueprint } from '#/components/studio/previewModel'
import { projectIdFor } from '#/genius/compiler/ids'
import { classifyTurn } from '#/genius/intelligence/conversationGate'
import { DESTINATION_CURRENT, DESTINATION_QUESTION } from '#/genius/service/projectDestination'
import { useGeniusStore } from '#/genius/state/geniusStore'
import { createWorkspace } from '#/services/workspaceService'
import { answerAsked, sendToStudio, setDiscussOnly, useStudioStore } from '#/stores/studioStore'
import { useModuleStore } from '#/stores/moduleStore'
import { useRecordStore } from '#/stores/recordStore'
import { feesModule } from './engine-fixtures'
import { schoolBlueprint } from './fixtures/school'
import { applyApproved, resetWorld, TENANT, WS } from './helpers'

/**
 * The exact requests that were answered as conversation. Discuss Only is OFF, the workspace already has a module (so the app is not
 * "empty"), and the chat already holds a conversation. Each must enter the Build workflow, reach the Studio preview as a real
 * design, wait for approval, and only then change the ACTIVE workspace (and nothing else).
 */
const REQUESTS = ['Build a complete, professional B2B Sales CRM from scratch.', 'Build professional B2B Sales CRM.']
const at = '2026-01-01T00:00:00.000Z'
const session = () => useStudioStore.getState().sessions[WS]
const texts = () => session().chat.filter((c) => c.kind === 'assistant').map((c) => (c as { text: string }).text)
const inWs = (id: string) => useModuleStore.getState().modules.filter((m) => m.workspaceId === id)

const designReply = (): GenerateResponse =>
  ({ ok: true, envelope: { status: 'ok', summary: 'B2B Sales CRM designed', assumptions: ['Amounts use GBP.'], questions: [], blueprint: schoolBlueprint(projectIdFor(TENANT, WS), 'rev_x') } as never, calls: 1, attempts: 1, latencyMs: 5, usage: { inputTokens: 100, outputTokens: 50, cachedTokens: 0 }, models: ['mock/strong'], escalated: false, provider: 'mock' }) as GenerateResponse

describe('an explicit request to build a CRM enters the Build workflow', () => {
  let other = ''
  beforeEach(() => {
    resetWorld()
    useStudioStore.getState().reset?.(WS)
    net.seen = []
    net.respond = (req) => ((req as { kind?: string }).kind === 'extend' ? ({ ok: true, envelope: { status: 'ok', summary: 'nothing to add', assumptions: [], questions: [], extension: { formulas: [], dataFlows: [], workflows: [] } }, calls: 1, attempts: 1, latencyMs: 1, usage: { inputTokens: 1, outputTokens: 1, cachedTokens: 0 }, models: ['mock/strong'], escalated: false, provider: 'mock' } as GenerateResponse) : designReply())
    useModuleStore.getState().setAll([{ ...feesModule(), workspaceId: WS }])
    other = createWorkspace({ name: 'Another project', kind: 'project', switchTo: false }).id
    setDiscussOnly(WS, false)
  })

  for (const request of REQUESTS) {
    it(`"${request}" with Discuss Only OFF: destination question, then a real design in the preview, then approval applies it to the active workspace only`, async () => {
      const modulesBefore = inWs(WS).length
      const otherBefore = inWs(other).length
      const recordsBefore = useRecordStore.getState().records.length

      // an earlier conversation in the same chat must not decide this message
      await sendToStudio(WS, 'baat sun')
      expect(texts()[0]).toMatch(/Sun raha hoon/)
      expect(classifyTurn(request, { hasModules: true, history: ['user: baat sun', `assistant: ${texts()[0]}`] })).toMatchObject({ route: 'write', mutating: true })
      expect(session().discussOnly).toBeFalsy()

      await sendToStudio(WS, request)
      // the Build workflow asks where to save it, before any model call; nothing is claimed
      expect(session().asking?.map((q) => q.question)).toEqual([DESTINATION_QUESTION])
      expect(net.seen).toHaveLength(0)
      expect(texts().join('\n')).not.toMatch(/created|ready|designed/i)

      answerAsked(WS, [{ questionId: 'destination', question: DESTINATION_QUESTION, answer: DESTINATION_CURRENT, at }])
      await vi.waitFor(() => expect(session().proposalId).toBeTruthy(), { timeout: 5000 })
      await vi.waitFor(() => expect(session().running).toBe(false))

      // the model was asked to DESIGN a new system (blueprint / new_build), not to discuss, and Discuss Only did not reach it
      // one design of the data model, then one specialist agent each for calculations, data flows and automations
      expect((net.seen as { kind: string }[]).map((r) => r.kind)).toEqual(['blueprint', 'extend', 'extend', 'extend'])
      expect(net.seen[0] as GenerateWire).toMatchObject({ kind: 'blueprint', operation: 'new_build', workspaceId: WS })
      expect((net.seen[0] as { discussOnly?: boolean }).discussOnly).toBeUndefined()

      // a real, validated proposal for THIS workspace, shown by the real preview model
      const proposal = useGeniusStore.getState().proposals.find((p) => p.id === session().proposalId)!
      expect(proposal).toMatchObject({ kind: 'build', state: 'validated', workspaceId: WS, destination: { mode: 'current' } })
      const app = fromBlueprint(proposal.blueprint!)
      expect(app.error).toBeUndefined()
      expect(app.world?.config.modules.filter((m) => !m.system).length).toBeGreaterThan(3)
      expect(session().chat.some((c) => c.kind === 'assistant' && /Press Publish/.test((c as { text: string }).text))).toBe(true)

      // nothing has been saved yet: no modules, no records, nowhere
      expect(inWs(WS)).toHaveLength(modulesBefore)
      expect(inWs(other)).toHaveLength(otherBefore)
      expect(useRecordStore.getState().records).toHaveLength(recordsBefore)

      // approval applies it, to the active workspace and to no other
      const r = applyApproved(proposal.id) as { ok: boolean; workspaceId?: string }
      expect(r.ok).toBe(true)
      expect(r.workspaceId).toBe(WS)
      expect(inWs(WS).length).toBeGreaterThan(modulesBefore + 3)
      expect(inWs(other)).toHaveLength(otherBefore)
      expect(useModuleStore.getState().modules.every((m) => m.workspaceId === WS || m.workspaceId === other)).toBe(true)
    })
  }

  it('if the AI answers in words instead of designing, the result is a clear failure, never a claim that something was built', async () => {
    net.respond = () => ({ ...designReply(), envelope: { status: 'ok', summary: 'x', assumptions: [], questions: [], answer: 'I designed a complete B2B CRM with Leads, Deals and Accounts. Everything is ready!' } })
    await sendToStudio(WS, REQUESTS[1], { echo: false })
    answerAsked(WS, [{ questionId: 'destination', question: DESTINATION_QUESTION, answer: DESTINATION_CURRENT, at }])
    await vi.waitFor(() => expect(session().running).toBe(false))
    await vi.waitFor(() => expect(texts().length).toBeGreaterThan(0))
    expect(session().proposalId).toBeUndefined()
    expect(texts().join('\n')).not.toMatch(/Everything is ready/)
    expect(inWs(WS)).toHaveLength(1)
  })

  it('Discuss Only ON still only explains (the switch works, it is just not what happened here)', async () => {
    setDiscussOnly(WS, true)
    await sendToStudio(WS, REQUESTS[0])
    expect(session().asking).toBeFalsy()
    expect(session().proposalId).toBeUndefined()
    expect(inWs(WS)).toHaveLength(1)
  })

  it('a design with roll-up formulas (e.g. total deal value per account) previews and publishes in any workspace after it was validated in this one', async () => {
    const { submitProposal } = await import('#/genius/service/builder')
    const { tryBuildPreviewWorld } = await import('#/genius/preview/world')
    const { parseExpression } = await import('#/genius/formula/parser')
    const first = submitProposal(WS, { kind: 'build', raw: schoolBlueprint(projectIdFor(TENANT, WS), 'rev_a'), request: 'x', intent: 'new_build' })
    expect(first.outcome.report.errors).toEqual([])
    // the preview compiles the same formulas in another workspace right after: they must not have been changed by the first compile
    const preview = tryBuildPreviewWorld(first.proposal.blueprint!)
    expect(preview.error).toBeUndefined()
    expect(preview.world?.config.modules.some((m) => !m.system)).toBe(true)
    // and so can a third workspace (a new project is created for it)
    const again = submitProposal(other, { kind: 'build', raw: schoolBlueprint(projectIdFor(TENANT, other), 'rev_b'), request: 'x', intent: 'new_build' })
    expect(again.outcome.report.errors).toEqual([])
    const r = applyApproved(again.proposal.id) as { ok: boolean; workspaceId?: string }
    expect(r.ok).toBe(true)
    expect(inWs(r.workspaceId!).length).toBeGreaterThan(3)
    // cached syntax trees are shared by every caller, so they are read-only
    const tree = parseExpression('SUM_REL(fee_charges, student, amount)') as unknown as { module?: string }
    expect(() => { tree.module = 'x' }).toThrow(TypeError)
  })
})
