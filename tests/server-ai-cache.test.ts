import { beforeEach, describe, expect, it } from 'vitest'
import { forgetCache, getWorkingMemory, invalidateTenant, LruTtl, NO_ANSWER_CACHE, resetAiCaches, SemanticCache, setWorkingMemory, toolCacheGet, toolCacheSet } from '#/server/ai/cache'
import { MemoryRepo, principalFromVerifiedUser, resetMemoryHealth } from '#/server/ai/memoryRepo'
import { metricsSnapshot, resetMetrics } from '#/server/ai/metrics'
import { fakePostgrest, hashEmbed, SB_URL, TENANT_A, TENANT_B } from './fakePostgrest'

const A = principalFromVerifiedUser({ userId: TENANT_A })
const B = principalFromVerifiedUser({ userId: TENANT_B })

beforeEach(() => {
  resetAiCaches()
  resetMemoryHealth()
  resetMetrics()
})

describe('LRU with TTL (the in-isolate fast layer)', () => {
  it('expires, evicts the least recently used and deletes by prefix', () => {
    let now = 0
    const lru = new LruTtl<number>(2, 1000, () => now)
    lru.set('a', 1)
    lru.set('b', 2)
    lru.get('a')
    lru.set('c', 3)
    expect(lru.get('b')).toBeUndefined()
    expect(lru.get('a')).toBe(1)
    now = 2000
    expect(lru.get('a')).toBeUndefined()
    lru.set('x:1', 1)
    lru.set('x:2', 2)
    expect(lru.deletePrefix('x:')).toBe(2)
  })
})

describe('semantic answer cache', () => {
  it('never caches CRM lookups, actions or smalltalk', async () => {
    const cache = new SemanticCache(null)
    for (const route of ['crm_lookup', 'crm_action', 'smalltalk'] as const) {
      expect(cache.storeLocal(A, route, 'show my leads', 'Ada, Bob', null)).toBe(false)
      expect(await cache.lookup(A, route, 'show my leads', null)).toBeNull()
    }
  })

  it('serves exact normalised hits, then cosine >= 0.92 hits, per tenant only', async () => {
    const cache = new SemanticCache(null)
    cache.storeLocal(A, 'general_qa', 'What is a lead?', 'A potential customer.', hashEmbed('what is a lead'))
    expect(await cache.lookup(A, 'general_qa', '  what is a LEAD ', null)).toMatchObject({ layer: 'lru_exact', answer: 'A potential customer.' })
    expect(await cache.lookup(A, 'general_qa', 'lead what is', hashEmbed('lead what is'))).toMatchObject({ layer: 'lru_semantic' })
    expect(await cache.lookup(A, 'general_qa', 'what is an invoice', hashEmbed('what is an invoice'))).toBeNull()
    expect(await cache.lookup(B, 'general_qa', 'What is a lead?', hashEmbed('what is a lead'))).toBeNull()
  })

  it('falls back to the durable cache (exact, then vector) and re-warms the LRU', async () => {
    const pg = fakePostgrest()
    const repo = new MemoryRepo({ url: SB_URL, serviceKey: 'k', fetch: pg.fetch }, A)
    const cache = new SemanticCache(repo)
    expect(await cache.storeDurable('general_qa', 'What is churn?', 'Customers who leave.', hashEmbed('what is churn'))).toBe(true)
    expect(await cache.storeDurable('crm_lookup', 'show leads', 'x', null)).toBe(false)
    expect(await cache.lookup(A, 'general_qa', 'what is churn', null)).toMatchObject({ layer: 'db_exact' })
    resetAiCaches()
    expect(await cache.lookup(A, 'general_qa', 'churn what is', hashEmbed('churn what is'))).toMatchObject({ layer: 'db_semantic' })
    expect(metricsSnapshot().cache.find((c) => c.layer === 'answer')?.hits).toBe(2)
  })

  it('the Studio cache is a no-op', async () => {
    expect(NO_ANSWER_CACHE.storeLocal(A, 'general_qa', 'q', 'a', null)).toBe(false)
    expect(await NO_ANSWER_CACHE.lookup(A, 'general_qa', 'q', null)).toBeNull()
  })
})

describe('tool cache, working memory and invalidation', () => {
  it('caches read-only tool results per tenant and drops them on a write', () => {
    toolCacheSet(TENANT_A, 'get_credit_balance', {}, { available: 5 })
    expect(toolCacheGet(TENANT_A, 'get_credit_balance', {})).toEqual({ available: 5 })
    expect(toolCacheGet(TENANT_B, 'get_credit_balance', {})).toBeUndefined()
    invalidateTenant(A)
    expect(toolCacheGet(TENANT_A, 'get_credit_balance', {})).toBeUndefined()
  })

  it('forgetCache clears every layer for that tenant, and the durable cache', async () => {
    const pg = fakePostgrest()
    const repo = new MemoryRepo({ url: SB_URL, serviceKey: 'k', fetch: pg.fetch }, A)
    const cache = new SemanticCache(repo)
    cache.storeLocal(A, 'general_qa', 'q', 'a', null)
    cache.storeLocal(B, 'general_qa', 'q', 'b', null)
    await cache.storeDurable('general_qa', 'q', 'a', null)
    setWorkingMemory(A, { facts: [], summaries: [], warmedAt: '' })
    toolCacheSet(TENANT_A, 'list_files', {}, [])
    await forgetCache(A, repo)
    expect(await cache.lookup(A, 'general_qa', 'q', null)).toBeNull()
    expect(getWorkingMemory(A)).toBeUndefined()
    expect(toolCacheGet(TENANT_A, 'list_files', {})).toBeUndefined()
    expect(pg.rows('ai_qa_cache')).toHaveLength(0)
    // the other tenant is untouched
    expect(await new SemanticCache(null).lookup(B, 'general_qa', 'q', null)).toMatchObject({ answer: 'b' })
  })
})
