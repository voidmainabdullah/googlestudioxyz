import { bm25Scores, termOverlap } from './text'

/**
 * Second-stage reranking. `Reranker` is the swap point: a hosted cross-encoder (Cohere Rerank, a BGE reranker behind an HTTP
 * endpoint) implements the same interface. The in-repo `LocalReranker` is a cheap "cross score" that reads query and passage
 * together: BM25 over the candidate set + term overlap + recency + a per-source weight + the first-stage fused score.
 */
export type PassageSource = 'fact' | 'summary' | 'knowledge' | 'conversation' | 'working'

export interface Candidate {
  id: string
  source: PassageSource
  content: string
  createdAt?: string
  /** first-stage (RRF) score, if any */
  score?: number
}

export interface Ranked extends Candidate {
  rerankScore: number
}

export interface Reranker {
  readonly name: string
  rerank(query: string, candidates: Candidate[], topN: number): Promise<Ranked[]>
}

export const SOURCE_WEIGHT: Record<PassageSource, number> = { fact: 1.2, working: 1.15, summary: 1.05, knowledge: 1, conversation: 0.85 }

export interface LocalRerankerOptions {
  /** days for a passage's recency boost to halve */
  halfLifeDays?: number
  now?: () => number
  /** passages scoring below this are dropped (nothing relevant beats something irrelevant) */
  minScore?: number
}

export class LocalReranker implements Reranker {
  readonly name = 'local-bm25-v1'
  constructor(private o: LocalRerankerOptions = {}) {}

  async rerank(query: string, candidates: Candidate[], topN: number): Promise<Ranked[]> {
    if (!candidates.length) return []
    const bm = bm25Scores(query, candidates.map((c) => c.content))
    const maxBm = Math.max(...bm, 1e-9)
    const maxFused = Math.max(...candidates.map((c) => c.score ?? 0), 1e-9)
    const now = this.o.now?.() ?? Date.now()
    const half = (this.o.halfLifeDays ?? 30) * 86_400_000
    const min = this.o.minScore ?? 0.05
    return candidates
      .map((c, i) => {
        const t = c.createdAt ? Date.parse(c.createdAt) : NaN
        const recency = Number.isFinite(t) ? Math.pow(0.5, Math.max(0, now - t) / half) : 0.5
        const lexical = 0.55 * (bm[i] / maxBm) + 0.45 * termOverlap(query, c.content)
        const fused = (c.score ?? 0) / maxFused
        const relevance = 0.6 * lexical + 0.25 * fused
        // recency only breaks ties between relevant passages: it never lifts an unrelated one
        const s = relevance > 0 ? (relevance + 0.15 * recency) * SOURCE_WEIGHT[c.source] : 0
        return { ...c, rerankScore: Number(s.toFixed(6)) }
      })
      .filter((r) => r.rerankScore >= min)
      .sort((a, b) => b.rerankScore - a.rerankScore)
      .slice(0, Math.max(0, topN))
  }
}
