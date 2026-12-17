import { getWorkingMemory } from './cache'
import { compressPassages, type Compressed } from './compress'
import type { Embedder } from './embeddings'
import { wrapData } from './injection'
import type { MemoryRepo, Principal, SearchHit } from './memoryRepo'
import { timed } from './metrics'
import { LocalReranker, type Candidate, type Reranker } from './reranker'
import { normalizeText } from './text'

/**
 * The retrieval funnel:
 *   1. in parallel: embed the query (Gemini, short timeout) and run the lexical search (ai_hybrid_search with no vector)
 *   2. with a vector: one hybrid call (dense HNSW + full text, RRF inside Postgres); without one: lexical only
 *   3. RRF-merge the lists (+ the isolate's warm working memory), keep the top ~30
 *   4. rerank (Reranker interface; local BM25/recency/source cross score by default), keep the top 3-5
 *   5. compress each passage to its most relevant sentences under a hard token cap, then wrap it all in a DATA block
 * Every stage degrades: no repo -> working memory only; no embedding -> lexical only; nothing found -> empty block.
 */
export interface RetrievalDeps {
  repo: MemoryRepo | null
  embed: Embedder | null
  reranker?: Reranker
}

export interface RetrievalOptions {
  mode?: 'facts' | 'full'
  /** candidates kept after fusion */
  k?: number
  /** passages kept after reranking */
  topN?: number
  maxTokens?: number
}

export interface RetrievalResult {
  passages: Compressed[]
  ids: string[]
  /** injection patterns neutralised in retrieved text (for the audit log) */
  flags: string[]
  embedding: number[] | null
  semantic: boolean
  stageMs: Record<string, number>
  /** ready-to-append DATA block ('' when nothing was retrieved) */
  block: string
}

const RRF_K = 60

/** Reciprocal Rank Fusion of several ranked lists; duplicates (same id or same text) merge their scores. */
export function rrfMerge(lists: Candidate[][], keep = 30): Candidate[] {
  const byKey = new Map<string, Candidate & { score: number }>()
  for (const list of lists) {
    list.forEach((c, rank) => {
      const key = normalizeText(c.content).slice(0, 240) || c.id
      const cur = byKey.get(key)
      const add = 1 / (RRF_K + rank + 1)
      if (cur) cur.score += add
      else byKey.set(key, { ...c, score: add })
    })
  }
  return [...byKey.values()].sort((a, b) => b.score - a.score).slice(0, keep)
}

const fromHits = (hits: SearchHit[]): Candidate[] => hits.map((h) => ({ id: h.id, source: h.source, content: h.content, createdAt: h.created_at, score: h.score }))

function workingCandidates(p: Principal): Candidate[] {
  const w = getWorkingMemory(p)
  if (!w) return []
  return [...w.facts.map((f) => ({ id: f.id, source: 'fact' as const, content: f.text, createdAt: f.at })), ...w.summaries.map((s) => ({ id: s.id, source: 'summary' as const, content: s.text, createdAt: s.at }))]
}

const EMPTY = (stageMs: Record<string, number>, embedding: number[] | null = null): RetrievalResult => ({ passages: [], ids: [], flags: [], embedding, semantic: !!embedding, stageMs, block: '' })

export async function retrieve(deps: RetrievalDeps, p: Principal, query: string, o: RetrievalOptions = {}): Promise<RetrievalResult> {
  const stageMs: Record<string, number> = {}
  const reranker = deps.reranker ?? new LocalReranker()
  const topN = Math.min(5, Math.max(1, o.topN ?? 5))
  const repo = deps.repo?.enabled ? deps.repo : null
  let embedding: number[] | null = null
  let candidates: Candidate[]

  try {
    if (o.mode === 'facts') {
      const warm = workingCandidates(p).filter((c) => c.source === 'fact')
      const facts = warm.length ? warm : repo ? (await timed('facts', () => repo.listFacts(30), stageMs)).map((f) => ({ id: f.id, source: 'fact' as const, content: f.text, createdAt: f.updated_at })) : []
      candidates = facts
    } else {
      const [emb, lexical] = await Promise.all([
        deps.embed ? timed('embed', () => deps.embed!(query, 'RETRIEVAL_QUERY'), stageMs) : Promise.resolve(null),
        repo ? timed('lexical', () => repo.hybridSearch(query, null, o.k ?? 30), stageMs) : Promise.resolve([] as SearchHit[]),
      ])
      embedding = emb
      const hybrid = emb && repo ? await timed('hybrid', () => repo.hybridSearch(query, emb, o.k ?? 30), stageMs) : []
      candidates = rrfMerge([fromHits(hybrid), fromHits(lexical), workingCandidates(p)], o.k ?? 30)
    }
    if (!candidates.length) return EMPTY(stageMs, embedding)
    const ranked = await timed('rerank', () => reranker.rerank(query, candidates, topN), stageMs)
    const passages = compressPassages(query, ranked, { maxTokens: o.maxTokens ?? 600 })
    const wrapped = wrapData(o.mode === 'facts' ? 'user_preferences' : 'memory', passages.map((x) => `(${x.source}) ${x.text}`))
    return { passages, ids: passages.map((x) => x.id), flags: wrapped.flags, embedding, semantic: !!embedding, stageMs, block: wrapped.block }
  } catch (e) {
    console.warn('[ai-retrieval] skipped:', e instanceof Error ? e.message : e)
    return EMPTY(stageMs, embedding)
  }
}
