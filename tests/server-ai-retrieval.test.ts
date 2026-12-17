import { beforeEach, describe, expect, it, vi } from 'vitest'
import { resetAiCaches, setWorkingMemory } from '#/server/ai/cache'
import { compressPassages } from '#/server/ai/compress'
import { cosine, embedText, EMBEDDING_DIM, makeEmbedder, normalizeVector, toPgVector } from '#/server/ai/embeddings'
import { MemoryRepo, principalFromVerifiedUser, resetMemoryHealth } from '#/server/ai/memoryRepo'
import { LocalReranker, type Candidate, type Reranker } from '#/server/ai/reranker'
import { retrieve, rrfMerge } from '#/server/ai/retrieval'
import { bm25Scores, estimateTokens, normalizeText, sentences, termOverlap, tokenize } from '#/server/ai/text'
import { fakePostgrest, hashEmbed, SB_URL, TENANT_A } from './fakePostgrest'

beforeEach(() => {
  resetMemoryHealth()
  resetAiCaches()
})

describe('text helpers', () => {
  it('tokenises English, Roman Urdu and Urdu, dropping stop words', () => {
    expect(tokenize('Show me the Leads, please!')).toEqual(['show', 'leads'])
    expect(tokenize('meri leads dikhao')).toEqual(['leads', 'dikhao'])
    expect(tokenize('میری لیڈز دکھاؤ')).toContain('لیڈز')
    expect(normalizeText('  What is   a Lead?? ')).toBe('what is a lead')
  })
  it('scores BM25 and term overlap sensibly', () => {
    const s = bm25Scores('zoom meetings', ['We use Zoom for all meetings', 'Invoices are due monthly', 'zoom'])
    expect(s[0]).toBeGreaterThan(s[1])
    expect(s[1]).toBe(0)
    expect(termOverlap('zoom meetings', 'zoom calls')).toBe(0.5)
    expect(sentences('One. Two! Three؟ Four')).toHaveLength(4)
    expect(estimateTokens('abcd'.repeat(10))).toBe(10)
  })
})

describe('gemini embeddings', () => {
  const okFetch = (values: number[]) => vi.fn(async () => new Response(JSON.stringify({ embedding: { values } }), { status: 200 })) as unknown as typeof fetch

  it('calls gemini-embedding-001 with 768 dimensions, key in the header only, and normalises the vector', async () => {
    const f = okFetch(new Array(EMBEDDING_DIM).fill(2))
    const v = await embedText('hello world', { apiKey: 'SECRET_KEY', fetch: f, task: 'RETRIEVAL_DOCUMENT' })
    expect(v).toHaveLength(768)
    expect(Math.hypot(...v!)).toBeCloseTo(1, 6)
    const [url, init] = (f as unknown as { mock: { calls: [string, RequestInit][] } }).mock.calls[0]
    expect(url).toMatch(/\/v1beta\/models\/gemini-embedding-001:embedContent$/)
    expect((init.headers as Record<string, string>)['x-goog-api-key']).toBe('SECRET_KEY')
    const body = JSON.parse(String(init.body))
    expect(body).toMatchObject({ model: 'models/gemini-embedding-001', outputDimensionality: 768, taskType: 'RETRIEVAL_DOCUMENT' })
    expect(String(init.body) + url).not.toContain('SECRET_KEY')
  })

  it('any failure returns null (so the funnel keeps the lexical half)', async () => {
    expect(await embedText('x', { apiKey: '' })).toBeNull()
    expect(await embedText('x', { apiKey: 'k', fetch: (async () => new Response('{}', { status: 500 })) as never })).toBeNull()
    expect(await embedText('x', { apiKey: 'k', fetch: okFetch([1, 2, 3]) })).toBeNull()
    expect(await embedText('x', { apiKey: 'k', fetch: (async () => { throw new Error('down') }) as never })).toBeNull()
    const slow = ((_: unknown, init: RequestInit) => new Promise((_r, rej) => init.signal?.addEventListener('abort', () => rej(new DOMException('aborted', 'AbortError'))))) as unknown as typeof fetch
    expect(await embedText('x', { apiKey: 'k', fetch: slow, timeoutMs: 20 })).toBeNull()
    expect(makeEmbedder({ apiKey: '' })).toBeNull()
  })

  it('vector helpers', () => {
    expect(cosine([1, 0], [1, 0])).toBe(1)
    expect(cosine([1, 0], [0, 1])).toBe(0)
    expect(normalizeVector([3, 4])).toEqual([0.6, 0.8])
    expect(toPgVector([0.1, 0.2])).toBe('[0.1,0.2]')
  })
})

describe('RRF, reranker and compression', () => {
  const c = (id: string, content: string, extra: Partial<Candidate> = {}): Candidate => ({ id, source: 'knowledge', content, ...extra })

  it('RRF rewards items that several lists agree on and merges duplicates', () => {
    const merged = rrfMerge([[c('a', 'alpha'), c('b', 'beta')], [c('b2', 'Beta'), c('c', 'gamma')]], 10)
    expect(merged[0].content.toLowerCase()).toBe('beta')
    expect(merged).toHaveLength(3)
  })

  it('the local reranker prefers relevant, recent, high-trust passages and drops irrelevant ones', async () => {
    const now = Date.parse('2026-12-01T00:00:00Z')
    const r = new LocalReranker({ now: () => now })
    const out = await r.rerank('zoom meeting provider', [
      c('old', 'We use Zoom as meeting provider', { createdAt: '2025-01-01T00:00:00Z', source: 'conversation' }),
      c('fact', 'Default meeting provider: Zoom', { createdAt: '2026-11-30T00:00:00Z', source: 'fact' }),
      c('noise', 'Invoices go out on the first of the month', { createdAt: '2026-11-30T00:00:00Z' }),
    ], 5)
    expect(out[0].id).toBe('fact')
    expect(out.map((x) => x.id)).not.toContain('noise')
  })

  it('compression keeps the most relevant sentences under a hard token cap', () => {
    const long = 'Intro sentence about nothing. Pricing was agreed at 40 dollars per seat. Weather was nice. The pricing applies from January.'
    const out = compressPassages('pricing seat', [{ id: '1', source: 'summary', content: long, rerankScore: 1 }], { maxSentencesPerPassage: 2 })
    expect(out[0].text).toBe('Pricing was agreed at 40 dollars per seat. The pricing applies from January.')
    const capped = compressPassages('x', Array.from({ length: 10 }, (_, i) => ({ id: String(i), source: 'fact' as const, content: 'word '.repeat(200), rerankScore: 1 })), { maxTokens: 120 })
    expect(capped.reduce((n, p) => n + estimateTokens(p.text), 0)).toBeLessThanOrEqual(130)
  })
})

describe('retrieval funnel', () => {
  const seed = async (repo: MemoryRepo) => {
    for (const [kind, key, text] of [['meeting', 'provider', 'Default meeting provider: Zoom'], ['tone', 'email tone', 'Email tone: friendly'], ['fact', 'pricing', 'We decided the Acme price is 40 dollars per seat']] as const) {
      const r = await repo.upsertFact({ kind, key, text })
      await repo.setEmbedding('ai_facts', r!.id, hashEmbed(text))
    }
  }

  it('runs embedding and lexical search in parallel, fuses, reranks to at most 5 and wraps a DATA block', async () => {
    const pg = fakePostgrest()
    const repo = new MemoryRepo({ url: SB_URL, serviceKey: 'k', fetch: pg.fetch }, principalFromVerifiedUser({ userId: TENANT_A }))
    await seed(repo)
    const order: string[] = []
    const embed = vi.fn(async (t: string) => (order.push('embed:start'), await new Promise((r) => setTimeout(r, 10)), order.push('embed:end'), hashEmbed(t)))
    const before = pg.calls.length
    const r = await retrieve({ repo, embed }, repo.principal, 'what did we decide about the acme price?')
    const rpcCalls = pg.calls.slice(before).filter((c) => c.path === 'rpc/ai_hybrid_search')
    expect(rpcCalls).toHaveLength(2)
    // the lexical call went out before the embedding finished (parallel), the hybrid call after
    expect(rpcCalls[0].body.p_embedding).toBeNull()
    expect(typeof rpcCalls[1].body.p_embedding).toBe('string')
    expect(order).toEqual(['embed:start', 'embed:end'])
    expect(r.semantic).toBe(true)
    expect(r.passages.length).toBeGreaterThan(0)
    expect(r.passages.length).toBeLessThanOrEqual(5)
    expect(r.passages[0].text).toContain('Acme price')
    expect(r.block).toMatch(/^<<<DATA name="memory" trust="untrusted">>>/)
    expect(r.stageMs).toHaveProperty('embed')
    expect(r.stageMs).toHaveProperty('rerank')
  })

  it('an embedding failure skips only the semantic part', async () => {
    const pg = fakePostgrest()
    const repo = new MemoryRepo({ url: SB_URL, serviceKey: 'k', fetch: pg.fetch }, principalFromVerifiedUser({ userId: TENANT_A }))
    await seed(repo)
    const r = await retrieve({ repo, embed: async () => null }, repo.principal, 'acme price')
    expect(r.semantic).toBe(false)
    expect(r.passages[0].text).toContain('Acme')
    expect(pg.calls.filter((c) => c.path === 'rpc/ai_hybrid_search' && c.body.p_embedding)).toHaveLength(0)
  })

  it('facts mode reads warm working memory first and never embeds', async () => {
    const p = principalFromVerifiedUser({ userId: TENANT_A })
    setWorkingMemory(p, { facts: [{ id: 'f1', text: 'Email tone: formal', at: new Date().toISOString() }], summaries: [], warmedAt: new Date().toISOString() })
    const embed = vi.fn()
    const r = await retrieve({ repo: null, embed }, p, 'send an email to Ali in my usual tone', { mode: 'facts' })
    expect(embed).not.toHaveBeenCalled()
    expect(r.block).toContain('Email tone: formal')
    expect(r.block).toContain('name="user_preferences"')
  })

  it('accepts any Reranker implementation (the Cohere/BGE swap point) and survives a failing one', async () => {
    const p = principalFromVerifiedUser({ userId: TENANT_A })
    setWorkingMemory(p, { facts: [{ id: 'f1', text: 'alpha fact', at: '' }, { id: 'f2', text: 'beta fact', at: '' }], summaries: [], warmedAt: '' })
    const reverse: Reranker = { name: 'test', rerank: async (_q, cs, n) => [...cs].reverse().slice(0, n).map((x) => ({ ...x, rerankScore: 1 })) }
    const r = await retrieve({ repo: null, embed: null, reranker: reverse }, p, 'fact', { mode: 'facts' })
    expect(r.ids).toEqual(['f2', 'f1'])
    const broken: Reranker = { name: 'broken', rerank: async () => { throw new Error('reranker down') } }
    await expect(retrieve({ repo: null, embed: null, reranker: broken }, p, 'fact', { mode: 'facts' })).resolves.toMatchObject({ block: '' })
  })
})
