import { GEMINI_BASE } from '#/genius/ai/gemini'

/**
 * Gemini embeddings (`gemini-embedding-001`, 768 dimensions) through the same REST pattern as the chat calls: the key goes
 * only in the `x-goog-api-key` header. Embedding is an optimisation: any failure (no key, timeout, HTTP error, wrong shape)
 * returns null and the caller keeps the lexical half of retrieval. Never throws.
 */
export const EMBEDDING_MODEL = 'gemini-embedding-001'
export const EMBEDDING_DIM = 768

export type EmbedTask = 'RETRIEVAL_QUERY' | 'RETRIEVAL_DOCUMENT' | 'SEMANTIC_SIMILARITY'

export interface EmbedOptions {
  apiKey: string
  fetch?: typeof fetch
  timeoutMs?: number
  task?: EmbedTask
  baseUrl?: string
}

export type Embedder = (text: string, task?: EmbedTask) => Promise<number[] | null>

/** unit length, so cosine similarity is a dot product (truncated 768-d Gemini vectors are not normalised by the API) */
export function normalizeVector(v: number[]): number[] {
  let n = 0
  for (const x of v) n += x * x
  n = Math.sqrt(n)
  return n > 0 ? v.map((x) => x / n) : v
}

export function cosine(a: number[], b: number[]): number {
  if (a.length !== b.length || !a.length) return 0
  let dot = 0
  let na = 0
  let nb = 0
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i]
    na += a[i] * a[i]
    nb += b[i] * b[i]
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0
}

/** pgvector's text form */
export const toPgVector = (v: number[]): string => `[${v.map((x) => (Number.isFinite(x) ? Number(x.toFixed(7)) : 0)).join(',')}]`

export async function embedText(text: string, o: EmbedOptions): Promise<number[] | null> {
  const input = String(text ?? '').trim().slice(0, 8000)
  if (!input || !o.apiKey) return null
  const f = o.fetch ?? fetch
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), o.timeoutMs ?? 1500)
  try {
    const res = await f(`${o.baseUrl ?? GEMINI_BASE}/v1beta/models/${EMBEDDING_MODEL}:embedContent`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': o.apiKey },
      body: JSON.stringify({ model: `models/${EMBEDDING_MODEL}`, content: { parts: [{ text: input }] }, taskType: o.task ?? 'RETRIEVAL_QUERY', outputDimensionality: EMBEDDING_DIM }),
      signal: ctl.signal,
    })
    if (!res.ok) return null
    const body = (await res.json()) as { embedding?: { values?: unknown } }
    const v = body.embedding?.values
    if (!Array.isArray(v) || v.length !== EMBEDDING_DIM || !v.every((x) => typeof x === 'number' && Number.isFinite(x))) return null
    return normalizeVector(v as number[])
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

/** an Embedder bound to one key/fetch; null when there is no key (semantic stages are then skipped) */
export function makeEmbedder(o: EmbedOptions): Embedder | null {
  if (!o.apiKey) return null
  return (text, task) => embedText(text, { ...o, task: task ?? o.task })
}
