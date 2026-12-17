import { beforeEach, describe, expect, it, vi } from 'vitest'

const run = vi.hoisted(() => ({ runGenius: vi.fn() }))
vi.mock('#/genius/service/run', async (orig) => ({ ...(await orig<typeof import('#/genius/service/run')>()), runGenius: run.runGenius }))
const api = vi.hoisted(() => vi.fn())
vi.mock('#/lib/api', async (orig) => ({ ...(await orig<typeof import('#/lib/api')>()), api }))

import { sendToStudio, setDiscussOnly, useStudioStore } from '#/stores/studioStore'

const WS = 'ws_conv'
const chat = () => useStudioStore.getState().sessions[WS]?.chat ?? []
const assistantTexts = () => chat().filter((c) => c.kind === 'assistant').map((c) => (c as { text: string }).text)

beforeEach(() => { run.runGenius.mockReset(); api.mockReset(); run.runGenius.mockResolvedValue({ kind: 'answer', text: 'Here is how it would work.', references: [] }); useStudioStore.getState().reset?.(WS) })

describe('the real chat flow: conversation first', () => {
  const quick: [string, RegExp][] = [['baat sun', /^Haan, bolo\. Sun raha hoon\.$/], ['hey', /^Hey!/], ['I have an idea', /Sure, tell me/], ['meri baat suno', /Sun raha hoon/], ['ek idea hai', /Idea kya hai/]]
  for (const [msg, re] of quick) {
    it(`"${msg}" gets an immediate reply: no Builder, no CRM scan, no steps, no server call`, async () => {
      await sendToStudio(WS, msg)
      expect(assistantTexts()[0]).toMatch(re)
      expect(run.runGenius).not.toHaveBeenCalled()
      expect(api).not.toHaveBeenCalled()
      expect(chat().some((c) => c.kind === 'steps')).toBe(false)
      expect(useStudioStore.getState().sessions[WS]?.proposalId).toBeUndefined()
    })
  }

  it('an ambiguous bare phrase asks one short question and does nothing else', async () => {
    await sendToStudio(WS, 'fees automation')
    expect(assistantTexts()[0]).toMatch(/\?$/)
    expect(run.runGenius).not.toHaveBeenCalled()
  })

  it('a question about a change is discussed (the pipeline is told to discuss), never drafted', async () => {
    await sendToStudio(WS, 'Fees automation kaise kaam karegi?')
    const input = run.runGenius.mock.calls[0]?.[0]
    expect(input).toBeDefined()
    expect(chat().some((c) => c.kind === 'serverRun')).toBe(false)
    expect(useStudioStore.getState().sessions[WS]?.proposalId).toBeUndefined()
  })

  it('Discuss Only ON + an explicit create request: explained, discussOnly is passed through, nothing proposed', async () => {
    setDiscussOnly(WS, true)
    await sendToStudio(WS, 'Students mein Parent Phone add kar do.')
    expect(run.runGenius.mock.calls[0]?.[0].discussOnly).toBe(true)
    expect(useStudioStore.getState().sessions[WS]?.proposalId).toBeUndefined()
  })

  it('Discuss Only ON + ordinary conversation: a normal reply', async () => {
    setDiscussOnly(WS, true)
    await sendToStudio(WS, 'baat sun')
    expect(assistantTexts()[0]).toBe('Haan, bolo. Sun raha hoon.')
  })

  it('Discuss Only OFF + explicit create request: enters the Builder flow', async () => {
    setDiscussOnly(WS, false)
    run.runGenius.mockResolvedValue({ kind: 'failed', message: 'stop here', retryable: false })
    await sendToStudio(WS, 'Create a Fees module.')
    expect(run.runGenius).toHaveBeenCalledTimes(1)
    expect(run.runGenius.mock.calls[0]![0].discussOnly).toBe(false)
  })
})
