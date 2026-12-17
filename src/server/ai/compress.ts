import type { Ranked } from './reranker'
import { estimateTokens, sentences, termOverlap } from './text'

/**
 * Context compression: each passage keeps only its sentences most relevant to the query (in their original order), and the
 * whole set obeys a hard token cap. The strongest passage is compressed first, so a tight budget drops the weakest ones.
 */
export interface CompressOptions {
  /** hard cap for all passages together */
  maxTokens?: number
  maxSentencesPerPassage?: number
}

export interface Compressed {
  id: string
  source: Ranked['source']
  text: string
}

export function compressPassages(query: string, passages: Ranked[], o: CompressOptions = {}): Compressed[] {
  const cap = o.maxTokens ?? 600
  const perPassage = o.maxSentencesPerPassage ?? 3
  const out: Compressed[] = []
  let used = 0
  for (const p of passages) {
    const ss = sentences(p.content)
    const keep = ss
      .map((s, i) => ({ s, i, r: termOverlap(query, s) }))
      .sort((a, b) => b.r - a.r || a.i - b.i)
      .slice(0, perPassage)
      .sort((a, b) => a.i - b.i)
      .map((x) => x.s)
    let text = keep.join(' ')
    const left = cap - used
    if (left <= 8) break
    if (estimateTokens(text) > left) text = text.slice(0, left * 4 - 1).trimEnd() + '…'
    used += estimateTokens(text)
    out.push({ id: p.id, source: p.source, text })
  }
  return out
}
