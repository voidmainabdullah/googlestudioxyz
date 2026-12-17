import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useRecordStore } from '#/stores/recordStore'
import { sendToStudio, setDiscussOnly, useStudioStore } from '#/stores/studioStore'
import { field, mod, putModules } from './engine-fixtures'
import { resetWorld, WS } from './helpers'

const employees = () => mod('mod_emp', 'Employees', [field('full_name', 'shortText', { required: true }), field('email', 'email')], { titleFieldId: 'full_name' })
const count = () => useRecordStore.getState().records.filter((r) => r.moduleId === 'mod_emp').length
const session = () => useStudioStore.getState().sessions[WS]
const lastReply = () => session().chat.at(-1)

let fetchSpy: ReturnType<typeof vi.fn>
beforeEach(() => {
  resetWorld()
  putModules(employees())
  useRecordStore.getState().setAll([])
  useStudioStore.getState().reset(WS)
  fetchSpy = vi.fn(async () => { throw new Error('no network in tests') })
  vi.stubGlobal('fetch', fetchSpy)
})
afterEach(() => vi.unstubAllGlobals())

describe('the Studio turn gate', () => {
  it('"haan" confirms the one waiting draft without a model call', async () => {
    await sendToStudio(WS, 'add employee Abdullah')
    expect(session().recordDraft?.status).toBe('draft')
    await sendToStudio(WS, 'haan')
    expect(count()).toBe(1)
    expect(fetchSpy).not.toHaveBeenCalled()
  })
  it('a second "yes" after saving confirms nothing and says so', async () => {
    await sendToStudio(WS, 'add employee Abdullah')
    await sendToStudio(WS, 'yes')
    await sendToStudio(WS, 'yes')
    expect(count()).toBe(1)
    expect(lastReply()).toMatchObject({ kind: 'assistant', text: expect.stringMatching(/nothing (is )?waiting/i) })
    expect(fetchSpy).not.toHaveBeenCalled()
  })
  it('"nahi" cancels the draft and writes nothing', async () => {
    await sendToStudio(WS, 'add employee Abdullah')
    await sendToStudio(WS, 'nahi')
    expect(session().recordDraft).toBeNull()
    expect(count()).toBe(0)
  })
  it('"yes but …" never saves the old draft; it is replaced', async () => {
    await sendToStudio(WS, 'add employee Abdullah')
    const old = session().recordDraft!
    await sendToStudio(WS, 'yes but email abdullah@example.com')
    expect(count()).toBe(0)
    expect(session().recordDraft?.planHash).not.toBe(old.planHash)
  })
  it('an expired draft is not confirmed', async () => {
    await sendToStudio(WS, 'add employee Abdullah')
    useStudioStore.getState().patch(WS, (s) => ({ recordDraft: { ...s.recordDraft!, createdAt: new Date(Date.now() - 31 * 60_000).toISOString() } }))
    await sendToStudio(WS, 'yes')
    expect(count()).toBe(0)
    expect(lastReply()).toMatchObject({ kind: 'assistant', text: expect.stringMatching(/expired/) })
  })
})

describe('discussion and Discuss-only never draft changes', () => {
  it('a question about adding a record is not drafted', async () => {
    await sendToStudio(WS, 'Should I add employee Abdullah?')
    expect(session().recordDraft ?? null).toBeNull()
    expect(count()).toBe(0)
  })
  it('with Discuss-only on, an instruction is answered, never drafted', async () => {
    setDiscussOnly(WS, true)
    expect(session().discussOnly).toBe(true)
    await sendToStudio(WS, 'add employee Abdullah')
    expect(session().recordDraft ?? null).toBeNull()
    expect(count()).toBe(0)
    setDiscussOnly(WS, false)
    await sendToStudio(WS, 'add employee Abdullah')
    expect(session().recordDraft?.status).toBe('draft')
  })
})
