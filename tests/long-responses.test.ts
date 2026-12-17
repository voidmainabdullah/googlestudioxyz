import { describe, expect, it, vi } from 'vitest'
import { GeminiProvider } from '#/genius/ai/gemini'
import { isCompleteJsonObject, joinContinuation, repairJson } from '#/genius/ai/json-utils'
import { resolveModels, TOTAL_BUDGET_MS } from '#/genius/ai/models'
import { QuotaTracker } from '#/genius/ai/quota'
import { LLMError, type GenerateRequest, type LLMProvider } from '#/genius/ai/provider'
import { runGenerate } from '#/genius/ai/generate'
import { applyFragments } from '#/genius/service/fragment-repair'
import { readResultStream, streamTransport } from '#/genius/service/transport'
import type { GenerateWire } from '#/genius/ai/wire'
import { callModel, compactContext, HISTORY_MESSAGES, pastTurns } from '#/server/ai/gemini'

const models = resolveModels({})
const req = (over: Partial<GenerateRequest> = {}): GenerateRequest => ({ operation: 'new_build', model: models.strong.id, system: 'STATIC', user: 'VARIABLE', schemaName: 'x', jsonSchema: { type: 'object', properties: {}, required: [], additionalProperties: false }, maxTokens: 1000, correlationId: 'cor_long', ...over })
const gem = (text: string, finish = 'STOP', usage: Record<string, number> = { promptTokenCount: 100, candidatesTokenCount: 50 }) => new Response(JSON.stringify({ candidates: [{ finishReason: finish, content: { parts: [{ text }] } }], usageMetadata: usage }), { status: 200 })
const status = (s: number, headers: Record<string, string> = {}) => new Response(JSON.stringify({ error: { code: s, message: 'x', status: s === 429 ? 'RESOURCE_EXHAUSTED' : 'INTERNAL' } }), { status: s, headers })

function provider(responses: (Response | Error)[], over: Partial<ConstructorParameters<typeof GeminiProvider>[0]> = {}) {
  const bodies: Record<string, any>[] = []
  let i = 0
  const fetchMock = vi.fn(async (_u: string, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)))
    const next = responses[Math.min(i++, responses.length - 1)]
    if (next instanceof Error) throw next
    return next.clone()
  })
  const p = new GeminiProvider({ apiKey: 'k', models, fetch: fetchMock as unknown as typeof fetch, sleep: async () => {}, random: () => 0, maxRetries: 2, quota: new QuotaTracker({ rpm: 1000, tpm: 1e9, rpd: 1e6 }), ...over })
  return { p, bodies, fetchMock }
}

describe('JSON repair is safe and says what it did', () => {
  it('fixes trailing commas, comments, raw newlines and chatter around the object, and lists each repair', () => {
    const r = repairJson('Here you go:\n{"a": [1, 2,], // note\n "b": "line one\nline two",}\nHope that helps')!
    expect(r.value).toEqual({ a: [1, 2], b: 'line one\nline two' })
    expect(r.notes.join(' ')).toMatch(/trailing comma/)
    expect(r.notes.join(' ')).toMatch(/comments/)
    expect(r.notes.join(' ')).toMatch(/line breaks/)
  })
  it('never closes a cut-off object unless asked: {"status":"ok","patch":{ must not become an ok answer', () => {
    expect(repairJson('{"status":"ok","patch":{')).toBeUndefined()
    expect(repairJson('{"status":"ok","patch":{', { closeOpen: true })?.value).toEqual({ status: 'ok', patch: {} })
    expect(repairJson('{"a":[1,2,{"b":"cut', { closeOpen: true })?.value).toEqual({ a: [1, 2, { b: 'cut' }] })
    expect(repairJson('{"a":1,"dangling":', { closeOpen: true })?.value).toEqual({ a: 1 })
    expect(repairJson('{"a":1,"ke', { closeOpen: true })?.value).toEqual({ a: 1 })
  })
  it('keeps commas and braces that live inside strings', () => {
    expect(repairJson('{"a":"x,}","b":"// not a comment"}')?.value).toEqual({ a: 'x,}', b: '// not a comment' })
  })
  it('joins continuation segments without duplicating an overlap, and knows when a document is complete', () => {
    expect(joinContinuation('{"a":"hello wor', 'ld","b":1}')).toBe('{"a":"hello world","b":1}')
    expect(joinContinuation('{"items":[{"id":"alpha"},{"id":"be', '{"id":"beta"},{"id":"gamma"}]}')).toBe('{"items":[{"id":"alpha"},{"id":"beta"},{"id":"gamma"}]}')
    expect(joinContinuation('{"a":', '```json\n1}')).toBe('{"a":1}')
    expect(isCompleteJsonObject('{"a":1}')).toBe(true)
    expect(isCompleteJsonObject('{"a":')).toBe(false)
  })
  it('fragment repair accepts a nearly valid object fragment and still rejects a changed id', () => {
    const requested = [{ path: 'modules.0', value: { id: 'm1', name: 'x' }, errors: [] }]
    const ok = applyFragments({ modules: [{ id: 'm1', name: 'x' }] }, requested, [{ path: 'modules.0', valueJson: '{"id":"m1","name":"y",}' }])
    expect(ok.applied).toEqual(['modules.0'])
    expect((ok.next as { modules: { name: string }[] }).modules[0].name).toBe('y')
    const bad = applyFragments({ modules: [{ id: 'm1', name: 'x' }] }, requested, [{ path: 'modules.0', valueJson: '{"id":"other"}' }])
    expect(bad.rejected[0].why).toMatch(/id/)
  })
})

describe('Gemini: an answer that hits the output limit is continued, not thrown away', () => {
  const whole = { status: 'ok', blueprint: { modules: Array.from({ length: 6 }, (_, i) => ({ id: `m${i}`, name: `Module ${i}` })) } }
  const text = JSON.stringify(whole)

  it('continues from the partial text, joins the segments, sums usage and parses once', async () => {
    const cut1 = text.slice(0, 60)
    const cut2 = text.slice(60, 120)
    const rest = text.slice(120)
    const { p, bodies } = provider([gem(cut1, 'MAX_TOKENS', { promptTokenCount: 100, candidatesTokenCount: 40 }), gem(cut2, 'MAX_TOKENS', { promptTokenCount: 150, candidatesTokenCount: 40 }), gem(rest, 'STOP', { promptTokenCount: 200, candidatesTokenCount: 30 })])
    const r = await p.generate(req())
    expect(r.json).toEqual(whole)
    expect(r.continuations).toBe(2)
    expect(r.usage).toMatchObject({ inputTokens: 450, outputTokens: 110 })
    expect(bodies).toHaveLength(3)
    // the first request is schema/JSON constrained; continuations are plain text carrying the partial output as a model turn
    expect(bodies[0].generationConfig.responseMimeType).toBe('application/json')
    expect(bodies[1].generationConfig.responseMimeType).toBeUndefined()
    expect(bodies[1].generationConfig.responseJsonSchema).toBeUndefined()
    expect(bodies[1].contents.map((c: { role: string }) => c.role)).toEqual(['user', 'model', 'user'])
    expect(bodies[1].contents[1].parts[0].text).toBe(cut1)
    expect(bodies[2].contents[1].parts[0].text).toBe(cut1 + cut2)
    expect(bodies[1].contents[0].parts[0].text).toBe('VARIABLE') // the original request is still the first turn
  })

  it('tolerates a model that repeats the end of what it already wrote', async () => {
    const { p } = provider([gem(text.slice(0, 70), 'MAX_TOKENS'), gem(text.slice(40), 'STOP')])
    expect((await p.generate(req())).json).toEqual(whole)
  })

  it('a transient failure of a continuation is retried in place, keeping the text already received', async () => {
    const { p, fetchMock } = provider([gem(text.slice(0, 50), 'MAX_TOKENS'), status(503), gem(text.slice(50), 'STOP')])
    expect((await p.generate(req())).json).toEqual(whole)
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('reports `truncated` only after the continuations are used up, never parsing a partial design', async () => {
    const { p, fetchMock } = provider([gem(text.slice(0, 30), 'MAX_TOKENS'), gem(text.slice(30, 40), 'MAX_TOKENS')], { maxContinuations: 2 })
    const e = (await p.generate(req()).catch((x) => x)) as LLMError
    expect(e.code).toBe('truncated')
    expect(e.userMessage).toMatch(/smaller parts/)
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('a stop at the limit with no visible text (thinking used the budget) is `truncated` so the caller can enlarge the budget', async () => {
    const { p } = provider([gem('', 'MAX_TOKENS')])
    expect(((await p.generate(req()).catch((x) => x)) as LLMError).code).toBe('truncated')
  })

  it('a stop exactly at the limit on a complete document is accepted', async () => {
    const { p, fetchMock } = provider([gem(text, 'MAX_TOKENS')])
    expect((await p.generate(req())).json).toEqual(whole)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('repairs only cosmetic damage on a normal stop and reports it; a cut-off object is malformed_json, not an empty "ok"', async () => {
    const { p } = provider([gem('{"status":"ok","list":[1,2,],}')])
    const r = await p.generate(req())
    expect(r.json).toEqual({ status: 'ok', list: [1, 2] })
    expect(r.repairs?.join(' ')).toMatch(/trailing comma/)
    const cut = provider([gem('{"status":"ok","patch":{')])
    expect(((await cut.p.generate(req()).catch((x) => x)) as LLMError).code).toBe('malformed_json')
  })
})

describe('Gemini: time budget, retries and specific errors', () => {
  it('does not start a request after the step deadline, and says why', async () => {
    const { p, fetchMock } = provider([gem('{"a":1}')])
    const e = (await p.generate(req({ deadlineAt: Date.now() - 1 })).catch((x) => x)) as LLMError
    expect(e.code).toBe('timeout')
    expect(e.retryable).toBe(false)
    expect(e.userMessage).toMatch(/in the time available/)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('clips one attempt to the remaining budget and stops retrying when the next wait would pass the deadline', async () => {
    const hang = (async (_u: string, init: RequestInit) => new Promise<Response>((_r, rej) => init.signal?.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' }))))) as unknown as typeof fetch
    const f = vi.fn(hang)
    const p = new GeminiProvider({ apiKey: 'k', models, fetch: f, sleep: async () => {}, random: () => 0, maxRetries: 5, baseDelayMs: 100, quota: new QuotaTracker({ rpm: 1000, tpm: 1e9, rpd: 1e6 }) })
    const e = (await p.generate(req({ timeoutMs: 60_000, deadlineAt: Date.now() + 2300 })).catch((x) => x)) as LLMError
    expect(e.code).toBe('timeout')
    expect(e.userMessage).toMatch(/smaller parts|time available/)
    expect(f.mock.calls.length).toBeLessThan(3)
  }, 10_000)

  it('retries 429/5xx with growing waits (honouring Retry-After) and then succeeds', async () => {
    const sleeps: number[] = []
    const { p, fetchMock } = provider([status(500), status(429, { 'retry-after': '7' }), gem('{"ok":true}')], { sleep: async (ms) => void sleeps.push(ms), maxRetries: 3, baseDelayMs: 500 })
    expect((await p.generate(req())).json).toEqual({ ok: true })
    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(sleeps[0]).toBe(500)
    expect(sleeps[1]).toBeGreaterThanOrEqual(7000)
  })
})

describe('runGenerate: one shared budget and honest reporting', () => {
  const base = { tenantId: 't', workspaceId: 'w', correlationId: 'cor_1', operation: 'new_build' as const, kind: 'answer' as const, mode: 'generate' as const, tier: 'strong' as const, variable: { request: 'x' } }
  it('hands every call the same deadline and lists repairs next to the other normalisations', async () => {
    const seen: (number | undefined)[] = []
    const prov: LLMProvider = {
      name: 'mock',
      async generate(r) {
        seen.push(r.deadlineAt)
        return { json: { status: 'ok', answer: 'fine' }, usage: { inputTokens: 1, outputTokens: 1, cachedTokens: 0 }, model: r.model, latencyMs: 1, attempts: 1, finishReason: 'stop', structuredMode: 'json_object', repairs: ['a trailing comma was removed'], continuations: 2 }
      },
    }
    const t0 = Date.now()
    const out = await runGenerate({ provider: prov, models }, base)
    expect(out.ok).toBe(true)
    if (out.ok) {
      expect(out.envelope.normalizations?.join(' ')).toMatch(/needed a repair: a trailing comma/)
      expect(out.continuations).toBe(2)
    }
    expect(seen[0]! - t0).toBeGreaterThan(TOTAL_BUDGET_MS.new_build - 1000)
    expect(seen[0]! - t0).toBeLessThanOrEqual(TOTAL_BUDGET_MS.new_build + 1000)
  })
  it('gives up with a specific timeout once the budget is spent instead of starting another long call', async () => {
    let n = 0
    const prov: LLMProvider = {
      name: 'mock',
      async generate() {
        n += 1
        throw new LLMError('empty', 'nothing', { retryable: true })
      },
    }
    const out = await runGenerate({ provider: prov, models, timeoutScale: 0.0001 }, base)
    expect(out.ok).toBe(false)
    if (!out.ok) expect(out.code).toBe('timeout')
    expect(n).toBeLessThanOrEqual(2)
  })
})

describe('browser transport: specific messages, no duplicate runs', () => {
  const wire = { variable: { request: 'build me a CRM' } } as unknown as GenerateWire
  const stream = (lines: string[], opts: { error?: boolean } = {}) =>
    new Response(new ReadableStream({ start(c) { for (const l of lines) c.enqueue(new TextEncoder().encode(l)); if (opts.error) c.error(new Error('reset')); else c.close() } }), { status: 200, headers: { 'content-type': 'application/x-ndjson' } })
  const result = { ok: true, provider: 'gemini', envelope: { status: 'ok' } }

  it('reads the result line even without a trailing newline', async () => {
    expect(await readResultStream(stream(['{"hb":1}\n', `{"result":${JSON.stringify(result)}}`]))).toMatchObject({ ok: true })
  })
  it('a request that fails before the server answered is retried once, then succeeds', async () => {
    const f = vi.fn().mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValueOnce(stream([`{"result":${JSON.stringify(result)}}\n`]))
    expect(await streamTransport(wire, {}, false, f as unknown as typeof fetch, '', { retryDelayMs: 0 })).toMatchObject({ ok: true })
    expect(f).toHaveBeenCalledTimes(2)
  })
  it('offline for good: a clear message with a Retry, preserving the request', async () => {
    const f = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'))
    const out = await streamTransport(wire, {}, false, f as unknown as typeof fetch, '', { retryDelayMs: 0 })
    expect(out).toMatchObject({ ok: false, retryable: true, preservedRequest: 'build me a CRM' })
    expect((out as { message: string }).message).toMatch(/internet connection/)
    expect(f).toHaveBeenCalledTimes(2)
  })
  it('a stream cut after the server started is NEVER re-sent (it could run the model twice) and says what happened', async () => {
    const f = vi.fn().mockResolvedValue(stream(['{"hb":1}\n', '{"hb":1}\n'], { error: true }))
    const out = await streamTransport(wire, {}, false, f as unknown as typeof fetch, '', { retryDelayMs: 0 })
    expect(f).toHaveBeenCalledTimes(1)
    expect((out as { message: string }).message).toMatch(/dropped while the AI was still working/)
  })
  it('a platform timeout page is explained, not shown as "could not reach the server"', async () => {
    const f = vi.fn().mockResolvedValue(new Response('<html>Gateway Time-out</html>', { status: 504, headers: { 'content-type': 'text/html' } }))
    const out = (await streamTransport(wire, {}, false, f as unknown as typeof fetch)) as { message: string; retryable: boolean }
    expect(out.message).toMatch(/time limit on the connection/)
    expect(out.retryable).toBe(true)
    const big = vi.fn().mockResolvedValue(new Response('', { status: 413, headers: { 'content-type': 'text/plain' } }))
    expect(((await streamTransport(wire, {}, false, big as unknown as typeof fetch)) as { code: string }).code).toBe('too_large')
  })
})

describe('Genius model calls: long replies, retries and an honest conversation', () => {
  const ai = { apiKey: 'secret', model: 'gemini-test' }
  const fast = { sleep: async () => {}, baseDelayMs: 1 }
  const msgs = [{ role: 'user' as const, content: 'hi' }]
  const seq = (...rs: (Response | Error)[]) => {
    const bodies: Record<string, any>[] = []
    let i = 0
    const f = vi.fn(async (_u: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)))
      const r = rs[Math.min(i++, rs.length - 1)]
      if (r instanceof Error) throw r
      return r.clone()
    })
    return { f: f as unknown as typeof fetch, bodies, spy: f }
  }

  it('asks for a larger output budget than before and keeps room for thinking', async () => {
    const { f, bodies } = seq(gem('ok'))
    await callModel(ai, msgs, f, fast)
    expect(bodies[0].generationConfig.maxOutputTokens).toBeGreaterThanOrEqual(8192)
  })
  it('continues a reply that hit the output limit and joins it', async () => {
    const { f, bodies } = seq(gem('First half of a long answer, and then', 'MAX_TOKENS'), gem(' the second half.', 'STOP'))
    const out = await callModel(ai, msgs, f, fast)
    expect(out.content).toBe('First half of a long answer, and then the second half.')
    expect(bodies[1].contents.map((c: { role: string }) => c.role)).toEqual(['user', 'model', 'user'])
  })
  it('doubles the budget once when a thinking model used all of it before writing anything', async () => {
    const { f, bodies } = seq(gem('', 'MAX_TOKENS'), gem('answer'))
    expect((await callModel(ai, msgs, f, fast)).content).toBe('answer')
    expect(bodies[1].generationConfig.maxOutputTokens).toBe(bodies[0].generationConfig.maxOutputTokens * 2)
  })
  it('function calls that arrive with a MAX_TOKENS stop are kept', async () => {
    const r = new Response(JSON.stringify({ candidates: [{ finishReason: 'MAX_TOKENS', content: { parts: [{ functionCall: { name: 'list_modules', args: {} } }] } }] }))
    expect((await callModel(ai, msgs, seq(r).f, fast)).toolCalls).toEqual([{ name: 'list_modules', arguments: '{}' }])
  })
  it('retries a busy or failing service with backoff, then answers', async () => {
    const { f, spy } = seq(status(429), status(500), gem('there you are'))
    expect((await callModel(ai, msgs, f, fast)).content).toBe('there you are')
    expect(spy).toHaveBeenCalledTimes(3)
  })
  it('an empty answer is retried instead of becoming an empty chat bubble', async () => {
    const empty = new Response(JSON.stringify({ candidates: [{ finishReason: 'STOP', content: { parts: [] } }] }))
    const { f, spy } = seq(empty, gem('now it says something'))
    expect((await callModel(ai, msgs, f, fast)).content).toBe('now it says something')
    expect(spy).toHaveBeenCalledTimes(2)
  })
  it('gives specific, key-free messages for timeout, busy, outage and daily quota', async () => {
    const hang = vi.fn(async (_u: string, init: RequestInit) => new Promise<Response>((_r, rej) => init.signal?.addEventListener('abort', () => rej(Object.assign(new Error('x'), { name: 'AbortError' }))))) as unknown as typeof fetch
    const t = await callModel(ai, msgs, hang, { ...fast, attemptTimeoutMs: 20, maxAttempts: 2 }).catch((e) => e)
    expect(t).toMatchObject({ code: 'ai_timeout' })
    expect(t.message).toMatch(/took too long/)
    expect(await callModel(ai, msgs, seq(status(429)).f, fast).catch((e) => e)).toMatchObject({ code: 'ai_busy' })
    const out = await callModel(ai, msgs, seq(status(503)).f, fast).catch((e) => e)
    expect(out).toMatchObject({ code: 'ai_unavailable' })
    expect(out.message).toMatch(/HTTP 503/)
    const daily = new Response(JSON.stringify({ error: { message: 'Quota exceeded for metric ... PerDay' } }), { status: 429 })
    expect((await callModel(ai, msgs, seq(daily).f, fast).catch((e) => e)).message).toMatch(/daily Gemini quota/)
    for (const e of [t, out]) expect(String(e.message)).not.toContain('secret')
  }, 10_000)
  it('keeps the newest turn and the recent history within a size budget; never cuts the context mid-JSON', () => {
    const many = Array.from({ length: HISTORY_MESSAGES }, (_, i) => ({ role: (i % 2 ? 'assistant' : 'user') as 'user' | 'assistant', content: `turn ${HISTORY_MESSAGES - i} ${'x'.repeat(2500)}` }))
    const kept = pastTurns(many)
    expect(kept.at(-1)?.content.startsWith(`turn ${HISTORY_MESSAGES} `)).toBe(true) // the newest turn is always kept, and ends up last
    expect(kept.reduce((n, m) => n + m.content.length, 0)).toBeLessThanOrEqual(16_000 + 3_500)
    expect(pastTurns([{ role: 'user', content: 'y'.repeat(9000) }])[0].content.length).toBeLessThan(3600)
    const ctx = { workspaceName: 'W', modules: Array.from({ length: 40 }, (_, i) => ({ id: `m${i}`, name: `Module ${i}`, recordCount: 3, fields: Array.from({ length: 40 }, (_, j) => ({ name: `f${j}`, label: `Field ${j}`, type: 'shortText' })) })) }
    const s = compactContext(ctx)
    expect(s.length).toBeLessThanOrEqual(6000)
    expect(() => JSON.parse(s)).not.toThrow()
    expect(s).toContain('Module 39')
  })
})
