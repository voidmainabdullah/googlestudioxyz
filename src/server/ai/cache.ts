import { cosine } from './embeddings'
import type { MemoryRepo, Principal } from './memoryRepo'
import { count } from './metrics'
import { CACHEABLE_ROUTES, type Route } from './router'
import { normalizeText } from './text'

/**
 * Caches, fastest first. All keys start with tenant + user, so nothing is ever shared across tenants.
 *  - `LruTtl`: the in-isolate fast layer (stands in for Redis).
 *  - working memory: the user's facts, workspace outline and recent summaries, warmed by /api/ai-prefetch.
 *  - `SemanticCache`: answers to general questions and memory recall only (never CRM data or action plans): exact normalised
 *    text in the LRU, then a cosine >= 0.92 match among this user's LRU entries, then ai_qa_cache (exact, then vector).
 *  - tool cache: 45 s cache of read-only tool results, dropped on any write by the tenant.
 */
export class LruTtl<V> {
  private map = new Map<string, { v: V; exp: number }>()
  constructor(
    private max: number,
    private ttlMs: number,
    private now: () => number = Date.now,
  ) {}

  get(k: string): V | undefined {
    const e = this.map.get(k)
    if (!e) return undefined
    if (e.exp <= this.now()) {
      this.map.delete(k)
      return undefined
    }
    // refresh recency
    this.map.delete(k)
    this.map.set(k, e)
    return e.v
  }

  set(k: string, v: V, ttlMs = this.ttlMs) {
    this.map.delete(k)
    this.map.set(k, { v, exp: this.now() + ttlMs })
    while (this.map.size > this.max) this.map.delete(this.map.keys().next().value as string)
  }

  delete(k: string) {
    this.map.delete(k)
  }

  deletePrefix(prefix: string): number {
    let n = 0
    for (const k of [...this.map.keys()]) if (k.startsWith(prefix)) (this.map.delete(k), n++)
    return n
  }

  entries(prefix: string): [string, V][] {
    const out: [string, V][] = []
    const now = this.now()
    for (const [k, e] of this.map) if (k.startsWith(prefix) && e.exp > now) out.push([k, e.v])
    return out
  }

  get size() {
    return this.map.size
  }

  clear() {
    this.map.clear()
  }
}

const SEP = '\u0000'
export const principalKey = (p: Principal) => `${p.tenantId}${SEP}${p.userId}${SEP}`

// ---- working memory -----------------------------------------------------------------------------------------------------------

export interface WorkingMemory {
  facts: { id: string; text: string; at: string }[]
  summaries: { id: string; text: string; at: string }[]
  workspace?: string
  warmedAt: string
}

export const WORKING_TTL_MS = 10 * 60_000
const working = new LruTtl<WorkingMemory>(2000, WORKING_TTL_MS)

export const getWorkingMemory = (p: Principal): WorkingMemory | undefined => {
  const w = working.get(principalKey(p))
  count(w ? 'cache.working.hit' : 'cache.working.miss')
  return w
}
export const setWorkingMemory = (p: Principal, w: WorkingMemory) => working.set(principalKey(p), w)
export const dropWorkingMemory = (p: Principal) => working.delete(principalKey(p))

// ---- semantic answer cache ----------------------------------------------------------------------------------------------------

interface AnswerEntry {
  question: string
  answer: string
  embedding: number[] | null
}

export const ANSWER_TTL_SECONDS: Record<'general_qa' | 'memory_recall', number> = { general_qa: 600, memory_recall: 300 }
const answers = new LruTtl<AnswerEntry>(5000, ANSWER_TTL_SECONDS.general_qa * 1000)

export interface CacheLookup {
  answer: string
  layer: 'lru_exact' | 'lru_semantic' | 'db_exact' | 'db_semantic'
  similarity: number
}

export class SemanticCache {
  constructor(
    private repo: MemoryRepo | null,
    private minSimilarity = 0.92,
  ) {}

  private key(p: Principal, q: string) {
    return `${principalKey(p)}${normalizeText(q)}`
  }

  async lookup(p: Principal, route: Route, question: string, embedding: number[] | null): Promise<CacheLookup | null> {
    if (!CACHEABLE_ROUTES.has(route)) return null
    const exact = answers.get(this.key(p, question))
    if (exact) {
      count('cache.answer.hit')
      return { answer: exact.answer, layer: 'lru_exact', similarity: 1 }
    }
    if (embedding) {
      let best: { e: AnswerEntry; s: number } | undefined
      for (const [, e] of answers.entries(principalKey(p)).slice(-200)) {
        if (!e.embedding) continue
        const s = cosine(embedding, e.embedding)
        if (s >= this.minSimilarity && (!best || s > best.s)) best = { e, s }
      }
      if (best) {
        count('cache.answer.hit')
        return { answer: best.e.answer, layer: 'lru_semantic', similarity: best.s }
      }
    }
    if (this.repo?.enabled) {
      const exactDb = await this.repo.cacheExact(normalizeText(question))
      const db = exactDb ?? (embedding ? await this.repo.cacheLookup(embedding, this.minSimilarity) : null)
      if (db) {
        answers.set(this.key(p, question), { question, answer: db.answer, embedding })
        count('cache.answer.hit')
        return { answer: db.answer, layer: exactDb ? 'db_exact' : 'db_semantic', similarity: db.similarity }
      }
    }
    count('cache.answer.miss')
    return null
  }

  /** Store an answer. Refused (false) for any route that is not cacheable. The durable write is the caller's background task. */
  storeLocal(p: Principal, route: Route, question: string, answer: string, embedding: number[] | null): boolean {
    if (!CACHEABLE_ROUTES.has(route) || !answer.trim()) return false
    const ttl = ANSWER_TTL_SECONDS[route as 'general_qa' | 'memory_recall'] * 1000
    answers.set(this.key(p, question), { question, answer, embedding }, ttl)
    return true
  }

  async storeDurable(route: Route, question: string, answer: string, embedding: number[] | null): Promise<boolean> {
    if (!CACHEABLE_ROUTES.has(route) || !this.repo?.enabled) return false
    return this.repo.cacheStore({ route: route as 'general_qa' | 'memory_recall', question, questionNorm: normalizeText(question), embedding, answer, ttlSeconds: ANSWER_TTL_SECONDS[route as 'general_qa' | 'memory_recall'] })
  }
}

export type AnswerCache = Pick<SemanticCache, 'lookup' | 'storeLocal' | 'storeDurable'>

/** for surfaces whose answers must never be cached or served from cache (Studio builds) */
export const NO_ANSWER_CACHE: AnswerCache = { lookup: async () => null, storeLocal: () => false, storeDurable: async () => false }

// ---- tool cache -------------------------------------------------------------------------------------------------------------

export const TOOL_TTL_MS = 45_000
const tools = new LruTtl<unknown>(5000, TOOL_TTL_MS)
const toolKey = (tenantId: string, tool: string, args: unknown) => `${tenantId}${SEP}${tool}${SEP}${JSON.stringify(args ?? {})}`

export function toolCacheGet(tenantId: string, tool: string, args: unknown): unknown | undefined {
  const v = tools.get(toolKey(tenantId, tool, args))
  count(v === undefined ? 'cache.tool.miss' : 'cache.tool.hit')
  return v
}
export const toolCacheSet = (tenantId: string, tool: string, args: unknown, value: unknown) => tools.set(toolKey(tenantId, tool, args), value)

// ---- invalidation -----------------------------------------------------------------------------------------------------------

/** A record or fact of this tenant changed: cached answers and tool results may be stale. */
export function invalidateTenant(p: Principal): void {
  answers.deletePrefix(principalKey(p))
  tools.deletePrefix(`${p.tenantId}${SEP}`)
  dropWorkingMemory(p)
}

/** Right to forget (isolate side): every cache layer of this tenant/user, plus the durable answer cache. */
export async function forgetCache(p: Principal, repo?: MemoryRepo | null): Promise<void> {
  invalidateTenant(p)
  if (repo?.enabled) await repo.cacheInvalidate()
}

/** tests only */
export function resetAiCaches() {
  working.clear()
  answers.clear()
  tools.clear()
}
