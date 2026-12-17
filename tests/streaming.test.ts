import { describe, expect, it } from 'vitest'
import { readGeminiResponse } from '#/genius/ai/gemini'
import { keepAliveJson } from '#/server/http'

const sse = (...chunks: unknown[]) => new Response(chunks.map((c) => `data: ${JSON.stringify(c)}\r\n\r\n`).join(''), { headers: { 'content-type': 'text/event-stream' } })

describe('Gemini streamed answers', () => {
  it('merges SSE chunks into one response: text joined, function calls kept, last finish reason and usage win', async () => {
    const r = await readGeminiResponse(sse(
      { candidates: [{ content: { parts: [{ text: '{"a":' }] } }] },
      { candidates: [{ content: { parts: [{ text: '1}' }] } }] },
      { candidates: [{ content: { parts: [{ functionCall: { name: 'x', args: { k: 1 } } }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 7 } },
    ))
    const parts = r.candidates![0].content!.parts!
    expect(parts[0].text).toBe('{"a":1}')
    expect(parts[1]).toMatchObject({ functionCall: { name: 'x' } })
    expect(r.candidates![0].finishReason).toBe('STOP')
    expect(r.usageMetadata?.candidatesTokenCount).toBe(7)
  })
  it('keeps thought text apart from answer text and reports MAX_TOKENS', async () => {
    const r = await readGeminiResponse(sse(
      { candidates: [{ content: { parts: [{ text: 'thinking', thought: true }] } }] },
      { candidates: [{ content: { parts: [{ text: 'ans' }] } }] },
      { candidates: [{ content: { parts: [{ text: 'wer' }] }, finishReason: 'MAX_TOKENS' }] },
    ))
    const parts = r.candidates![0].content!.parts!
    expect(parts.filter((p) => !p.thought).map((p) => p.text).join('')).toBe('answer')
    expect(r.candidates![0].finishReason).toBe('MAX_TOKENS')
  })
  it('a plain JSON body still works, and a chunk split mid-event is reassembled', async () => {
    expect((await readGeminiResponse(Response.json({ candidates: [{ finishReason: 'STOP' }] }))).candidates![0].finishReason).toBe('STOP')
    const enc = new TextEncoder()
    const body = new ReadableStream({ start(c) { const t = `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: 'hello' }] }, finishReason: 'STOP' }] })}\n\n`; c.enqueue(enc.encode(t.slice(0, 20))); c.enqueue(enc.encode(t.slice(20))); c.close() } })
    const r = await readGeminiResponse(new Response(body, { headers: { 'content-type': 'text/event-stream' } }))
    expect(r.candidates![0].content!.parts![0].text).toBe('hello')
  })
})

describe('keep-alive JSON (no idle connection during a long model call)', () => {
  it('sends whitespace while working, then JSON that res.json() reads unchanged', async () => {
    const res = keepAliveJson(() => new Promise((r) => setTimeout(() => r({ ok: true, v: 1 }), 120)), 20)
    const reader = res.body!.getReader()
    const first = new TextDecoder().decode((await reader.read()).value)
    expect(first.trim()).toBe('')
    const res2 = keepAliveJson(() => new Promise((r) => setTimeout(() => r({ ok: true, v: 2 }), 120)), 20)
    expect(await res2.json()).toEqual({ ok: true, v: 2 })
  })
  it('turns a failure inside the step into { ok: false, code, message }', async () => {
    const { ApiError } = await import('#/server/http')
    const res = keepAliveJson(async () => { throw new ApiError(504, 'ai_timeout', 'too slow') }, 20)
    expect(await res.json()).toMatchObject({ ok: false, code: 'ai_timeout', message: 'too slow' })
  })
})
