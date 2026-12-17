import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => vi.fn())
vi.mock('#/lib/api', async (orig) => ({ ...(await orig<typeof import('#/lib/api')>()), api }))

import { ServerRunCard } from '#/components/studio/ServerRunCard'
import { ApiFailure } from '#/lib/api'
import { approveServerRun, forceSemanticRouting, sendToStudio, useStudioStore } from '#/stores/studioStore'

const WS = 'ws_ui'
const store = new Map<string, string>()
vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) })
const PLAN = { route: 'write', lifecycle: 'awaiting_approval', ok: true, response: 'Plan ready with 2 actions. Nothing has been changed. Approve to apply.', planHash: 'a'.repeat(64), ops: [{ id: 'm' }, { id: 'f' }], actions: [{ id: 'm', type: 'module.create', dependsOn: [], status: 'planned' }, { id: 'f', type: 'field.add', dependsOn: ['m'], status: 'planned' }] }
const chat = () => useStudioStore.getState().sessions[WS]?.chat ?? []

describe('Genius UI -> server execution', () => {
  // these tests are about the server path behind the keyword rules; the router has its own tests (studio-semantic-routing)
  beforeEach(() => { api.mockReset(); store.clear(); forceSemanticRouting(false); useStudioStore.getState().reset?.(WS) })

  it("with the path switched on, a command shows the server plan (nothing is executed by proposing)", async () => {
    store.set('genius.serverExecution', '1')
    api.mockResolvedValueOnce(PLAN)
    await sendToStudio(WS, 'create a students module with a parent phone field')
    const card = chat().find((c) => c.kind === 'serverRun') as Extract<ReturnType<typeof chat>[number], { kind: 'serverRun' }>
    expect(card.lifecycle).toBe('awaiting_approval')
    expect(card.planHash).toBe('a'.repeat(64))
    expect(api).toHaveBeenCalledWith('/api/genius-execute', expect.objectContaining({ method: 'POST', body: expect.objectContaining({ workspaceId: WS, writeOnly: true }) }))
    expect(api).toHaveBeenCalledTimes(1) // nothing executed by proposing
  })

  it('approving sends the exact reviewed ops and hash, then shows the server-verified statuses', async () => {
    store.set('genius.serverExecution', '1')
    api.mockResolvedValueOnce(PLAN)
    await sendToStudio(WS, 'create a students module with a parent phone field')
    const id = chat().find((c) => c.kind === 'serverRun')!.id
    api.mockResolvedValueOnce({ ...PLAN, lifecycle: 'applied', ok: true, runId: 'run_1', response: 'Applied 2 changes and confirmed each by reading it back. Nothing is published or sent.', actions: PLAN.actions.map((a) => ({ ...a, status: 'done' })) })
    await approveServerRun(WS, id)
    const [path, opts] = api.mock.calls[1]!
    expect(path).toBe('/api/genius-execute')
    expect(opts.body).toMatchObject({ approved: true, planHash: 'a'.repeat(64), ops: PLAN.ops })
    const done = chat().find((c) => c.id === id) as any
    expect(done.lifecycle).toBe('applied')
    expect(done.actions.every((a: any) => a.status === 'done')).toBe(true)
    expect(done.runId).toBe('run_1')
    await approveServerRun(WS, id) // an applied card cannot be approved again
    expect(api).toHaveBeenCalledTimes(2)
  })

  it('a server proposal error is shown and nothing is queued; an unavailable server path falls back silently', async () => {
    store.set('genius.serverExecution', '1')
    api.mockRejectedValueOnce(new ApiFailure(422, 'proposal_invalid', "The assistant's plan was incomplete. Nothing was changed."))
    await sendToStudio(WS, 'create a students module')
    expect(chat().some((c) => c.kind === 'serverRun')).toBe(false)
    expect(chat().some((c) => c.kind === 'assistant' && /Nothing was changed/.test(c.text))).toBe(true)
  })

  it('switched off (default): the server is never called', async () => {
    api.mockResolvedValue({})
    await sendToStudio(WS, 'what is a CRM?').catch(() => undefined)
    expect(api.mock.calls.filter((c) => c[0] === '/api/genius-execute')).toHaveLength(0)
  })

  it('server data answers arrive as a typed report in the chat; conversation falls back to the existing path', async () => {
    store.set('genius.serverExecution', '1')
    const report = { type: 'report', title: 'Fees report', generatedAt: '2026-12-12T10:00:00Z', summary: 'Fees overview', kpis: [{ label: 'sum of Amount in Fees', value: '1,250' }] }
    api.mockResolvedValueOnce({ route: 'read', lifecycle: 'applied', ok: true, response: 'Fees overview', presentation: report, actions: [] })
    await sendToStudio(WS, 'Analyze my Fees data. Do not modify anything.')
    const a = chat().find((c) => c.kind === 'assistant' && (c as any).presentation) as any
    expect(a.presentation.type).toBe('report')
    expect(chat().some((c) => c.kind === 'serverRun')).toBe(false)
  })

  it('the card renders every action with its status and dependencies; approve only while awaiting approval', () => {
    const item = { id: 'c', kind: 'serverRun' as const, request: 'x', ops: [], planHash: 'a'.repeat(64), lifecycle: 'failed', response: 'Partly applied (1 of 3 done). Nothing is published.', actions: [{ id: 'a', type: 'module.create', dependsOn: [], status: 'done' }, { id: 'b', type: 'field.add', dependsOn: ['x'], status: 'failed', error: 'That module does not exist.' }, { id: 'c', type: 'workflow.create', dependsOn: ['b'], status: 'blocked' }] }
    const html = renderToStaticMarkup(<ServerRunCard item={item} onApprove={() => {}} onCancel={() => {}} />)
    expect(html).toContain('data-status="done"')
    expect(html).toContain('data-status="failed"')
    expect(html).toContain('data-status="blocked"')
    expect(html).toContain('That module does not exist.')
    expect(html).not.toContain('server-run-approve')
    expect(renderToStaticMarkup(<ServerRunCard item={{ ...item, lifecycle: 'awaiting_approval' }} onApprove={() => {}} onCancel={() => {}} />)).toContain('server-run-approve')
  })
})
