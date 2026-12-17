/**
 * Small text helpers shared by the retrieval funnel, the router and the caches. Unicode-aware so Urdu (Arabic script),
 * Roman Urdu and Hinglish tokenise as well as English. Pure functions, no I/O.
 */

const STOP = new Set([
  'the', 'a', 'an', 'to', 'of', 'for', 'and', 'or', 'in', 'on', 'is', 'it', 'be', 'that', 'this', 'with', 'by', 'as', 'at', 'are', 'was', 'were',
  'do', 'does', 'did', 'i', 'me', 'my', 'we', 'our', 'you', 'your', 'please', 'can', 'could', 'would', 'will', 'just', 'so', 'what', 'which',
  // Roman Urdu / Hinglish fillers
  'ka', 'ki', 'ke', 'ko', 'se', 'hai', 'hain', 'tha', 'thi', 'the', 'mein', 'main', 'mera', 'meri', 'mere', 'kya', 'aur', 'bhi', 'ye', 'yeh', 'woh', 'wo', 'na', 'ne', 'to', 'par',
  // Urdu fillers
  'کا', 'کی', 'کے', 'کو', 'سے', 'ہے', 'ہیں', 'میں', 'اور', 'یہ', 'وہ', 'نے', 'پر', 'کیا',
])

/** lower-cased, whitespace-collapsed, punctuation-trimmed text: the exact-match cache key */
export const normalizeText = (s: string): string =>
  String(s ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\u200c\u200f]+/g, ' ')
    .replace(/^[\s?!.,؟۔]+|[\s?!.,؟۔]+$/g, '')
    .trim()

/** meaningful words of a text (letters and digits of any script), stop words removed */
export function tokenize(s: string): string[] {
  return (normalizeText(s).match(/[\p{L}\p{N}][\p{L}\p{N}\p{M}'_-]*/gu) ?? []).map((w) => w.replace(/'s$/, '')).filter((w) => w.length > 1 && !STOP.has(w))
}

/** rough token count for budgeting (~4 chars per token, at least the word count) */
export const estimateTokens = (s: string): number => Math.max(Math.ceil(String(s ?? '').length / 4), tokenize(s).length)

/** sentences (Latin and Urdu full stops), never empty */
export function sentences(s: string): string[] {
  return String(s ?? '')
    .split(/(?<=[.!?؟۔])\s+|\n+/u)
    .map((x) => x.trim())
    .filter(Boolean)
}

/** Okapi BM25 of each document against the query, over the given small corpus (k1 = 1.2, b = 0.75). */
export function bm25Scores(query: string, docs: string[], k1 = 1.2, b = 0.75): number[] {
  const q = [...new Set(tokenize(query))]
  if (!q.length || !docs.length) return docs.map(() => 0)
  const toks = docs.map(tokenize)
  const avg = toks.reduce((n, t) => n + t.length, 0) / toks.length || 1
  const df = new Map<string, number>()
  for (const t of toks) for (const w of new Set(t)) df.set(w, (df.get(w) ?? 0) + 1)
  return toks.map((t) => {
    const tf = new Map<string, number>()
    for (const w of t) tf.set(w, (tf.get(w) ?? 0) + 1)
    let s = 0
    for (const w of q) {
      const f = tf.get(w)
      if (!f) continue
      const n = df.get(w) ?? 0
      const idf = Math.log(1 + (docs.length - n + 0.5) / (n + 0.5))
      s += idf * ((f * (k1 + 1)) / (f + k1 * (1 - b + (b * t.length) / avg)))
    }
    return s
  })
}

/** share of the query's words that appear in the text (0..1) */
export function termOverlap(query: string, text: string): number {
  const q = new Set(tokenize(query))
  if (!q.size) return 0
  const t = new Set(tokenize(text))
  let hit = 0
  for (const w of q) if (t.has(w)) hit++
  return hit / q.size
}

export const clipText = (s: string, n: number): string => (s.length > n ? `${s.slice(0, Math.max(0, n - 1))}…` : s)
