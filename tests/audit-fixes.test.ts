import { describe, expect, it, vi } from 'vitest'
import { validateValue } from '#/server/config/registry'
import { summarizeAudit } from '#/server/ai/api'
import { NO_ANSWER_CACHE, type AnswerCache } from '#/server/ai/cache'
import { flushBackground } from '#/server/ai/background'
import { principalFromVerifiedUser } from '#/server/ai/memoryRepo'
import type { AiDeps } from '#/server/ai/pipeline'
import { ask } from '#/server/genius/assistant'
import type { CrmRepository } from '#/server/crm/repository'

describe('audit: GEMINI_API_KEY validation', () => {
  const body = 'A'.repeat(30)
  it('accepts keys that contain a period (some issuance paths produce them)', () => {
    expect(validateValue('GEMINI_API_KEY', `${body}.${'b'.repeat(22)}`)).toMatchObject({ ok: true })
    expect(validateValue('GEMINI_API_KEY', `AIza${body}`)).toMatchObject({ ok: true })
  })
  it('still refuses spaces, line breaks and other characters', () => {
    expect(validateValue('GEMINI_API_KEY', `${body} ${body}`).ok).toBe(false)
    expect(validateValue('GEMINI_API_KEY', `${body}/${body}`).ok).toBe(false)
    expect(validateValue('GEMINI_API_KEY', `${body}\n${body}`).ok).toBe(false)
  })
})

describe('audit: usage comes from the durable log, not an isolate', () => {
  it('summarizeAudit totals calls and tokens per model across rows, ignoring cache hits', () => {
    const base = { route: 'general_qa', latency_ms: 10, cache_hit: false, outcome: 'ok', stage_ms: {}, flags: [] }
    const s = summarizeAudit([
      { ...base, model: 'gemini-flash', tokens_in: 100, tokens_out: 20 },
      { ...base, model: 'gemini-flash', tokens_in: 50, tokens_out: 5 },
      { ...base, model: 'cache', cache_hit: true },
      { ...base, model: 'gemini-pro', tokens_in: 7, tokens_out: 1 },
    ])
    expect(s.usage.byModel).toEqual({ 'gemini-flash': { requests: 2, tokensIn: 150, tokensOut: 25 }, 'gemini-pro': { requests: 1, tokensIn: 7, tokensOut: 1 } })
  })
})

/** A memory repo whose every method works and returns nothing, except the ones a test cares about. */
const fakeRepo = (over: Record<string, unknown> = {}) =>
  new Proxy({ enabled: true, configured: true, ...over } as Record<string, unknown>, { get: (t, k: string) => (k in t ? t[k] : async () => (k.startsWith('recent') || k.startsWith('list') ? [] : null)) }) as never

const WS = 'ws1'
const crm = { listWorkspaces: async () => [{ id: WS, permissions: ['records.read'] }] } as unknown as CrmRepository
const principal = principalFromVerifiedUser({ userId: '11111111-1111-4111-8111-111111111111' })
const baseDeps = (repo: unknown, cache: AnswerCache = NO_ANSWER_CACHE): { deps: AiDeps; principal: typeof principal } => ({ deps: { repo: repo as never, embed: null, cache }, principal })

describe('audit: Geni goes through the shared memory pipeline', () => {
  it('reads recent turns from the database when the browser sent no history, and uses them in the model call', async () => {
    const recentTurns = vi.fn(async () => [{ role: 'assistant', content: 'Sure, Acme it is.', created_at: '2026-01-02' }, { role: 'user', content: 'Show me Acme', created_at: '2026-01-01' }])
    const seen: string[] = []
    const model = async (messages: { role: string; content: string }[]) => { seen.push(messages.map((m) => `${m.role}:${m.content}`).join('|')); return { content: 'Here is what I know.', toolCalls: [] } }
    const res = await ask({ repo: crm, userId: 'u1', ai: {} as never, model: model as never, memory: baseDeps(fakeRepo({ recentTurns })) }, { op: 'ask', workspaceId: WS, message: 'and its owner?' })
    expect(recentTurns).toHaveBeenCalledWith(`geni:${WS}:main`, 12)
    expect(seen[0]).toMatch(/user:Show me Acme\|assistant:Sure, Acme it is\.\|user:and its owner\?$/)
    expect(res.answer).toBe('Here is what I know.')
    await flushBackground()
  })

  it('saves the turn through the pipeline after answering (conversation scoped to the workspace)', async () => {
    const appendTurn = vi.fn(async () => 'id1')
    const audit = vi.fn(async () => true)
    await ask({ repo: crm, userId: 'u1', ai: {} as never, model: (async () => ({ content: 'Done.', toolCalls: [] })) as never, memory: baseDeps(fakeRepo({ appendTurn, audit })) }, { op: 'ask', workspaceId: WS, message: 'what is our refund policy?', conversationId: 'abc' })
    await flushBackground()
    expect(appendTurn).toHaveBeenCalledWith('user', 'what is our refund policy?', expect.objectContaining({ conversationRef: `geni:${WS}:abc` }))
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({ surface: 'geni' }))
  })

  it('answers from the answer cache without calling the model', async () => {
    const cache: AnswerCache = { lookup: async () => ({ answer: 'Cached answer.', layer: 'lru_exact', similarity: 1 }), storeLocal: () => undefined, storeDurable: async () => undefined } as never
    const model = vi.fn()
    const res = await ask({ repo: crm, userId: 'u1', ai: {} as never, model: model as never, memory: baseDeps(fakeRepo(), cache) }, { op: 'ask', workspaceId: WS, message: 'what is a pipeline?' })
    expect(res.answer).toBe('Cached answer.')
    expect(model).not.toHaveBeenCalled()
    await flushBackground()
  })

  it('without a memory database it behaves as before (browser history only)', async () => {
    const seen: number[] = []
    const model = async (m: unknown[]) => { seen.push(m.length); return { content: 'ok', toolCalls: [] } }
    const res = await ask({ repo: crm, userId: 'u1', ai: {} as never, model: model as never }, { op: 'ask', workspaceId: WS, message: 'hello', history: [{ role: 'user', content: 'hi' }, { role: 'assistant', content: 'hello' }] })
    expect(seen).toEqual([4])
    expect(res.answer).toBe('ok')
  })
})
