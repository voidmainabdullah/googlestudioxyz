/** Splitting big files for the summarize-then-map strategy, and picking the pieces that matter for a question. Pure. */

function hardSplit(s: string, size: number): string[] {
  const n = Math.max(200, size)
  const out: string[] = []
  for (let i = 0; i < s.length; i += n) out.push(s.slice(i, i + n))
  return out
}

/** One block longer than a chunk: a table keeps its heading and header line on every piece, text splits on lines. */
function splitBlock(block: string, size: number): string[] {
  const lines = block.split('\n')
  const headCount = lines.length > 3 ? (lines[0].startsWith('## ') && lines[1]?.includes('\t') ? 2 : lines[0].includes('\t') ? 1 : 0) : 0
  const header = lines.slice(0, headCount).join('\n')
  const room = Math.max(200, size - (header ? header.length + 1 : 0))
  const pieces: string[] = []
  let cur: string[] = []
  let len = 0
  const flush = () => {
    if (cur.length) pieces.push((header ? `${header}\n` : '') + cur.join('\n'))
    cur = []
    len = 0
  }
  for (const line of lines.slice(headCount)) {
    for (const seg of line.length > room ? hardSplit(line, room) : [line]) {
      if (cur.length && len + seg.length + 1 > room) flush()
      cur.push(seg)
      len += seg.length + 1
    }
  }
  flush()
  return pieces
}

/**
 * Split text into pieces of at most about `size` characters, on paragraph breaks where possible. A tab-separated table
 * keeps its header at the top of every piece, so each piece stands on its own.
 */
export function chunkText(text: string, size = 12_000): string[] {
  const t = text.trim()
  if (!t) return []
  if (t.length <= size) return [t]
  const out: string[] = []
  let cur = ''
  const push = () => {
    if (cur.trim()) out.push(cur.trim())
    cur = ''
  }
  for (const para of t.split(/\n{2,}/)) {
    if (para.length > size) {
      push()
      out.push(...splitBlock(para, size))
    } else {
      if (cur && cur.length + 2 + para.length > size) push()
      cur += (cur ? '\n\n' : '') + para
    }
  }
  push()
  return out
}

/** Groups of at most `size` rows, in order. */
export function batchRows<T>(rows: T[], size: number): T[][] {
  const n = Math.max(1, Math.floor(size))
  const out: T[][] = []
  for (let i = 0; i < rows.length; i += n) out.push(rows.slice(i, i + n))
  return out
}

/** At most `max` items spread evenly across the list (first and last always kept), in order. */
export function sampleEvenly<T>(items: T[], max: number): T[] {
  if (items.length <= max) return items
  if (max <= 1) return items.slice(0, 1)
  const out: T[] = []
  for (let i = 0; i < max; i++) out.push(items[Math.round((i * (items.length - 1)) / (max - 1))])
  return out
}

const STOP = new Set('a an and are as at be by for from has have how i in is it its of on or that the this to was what when where which who why will with you your me my we our can do does did about into than then them they their there these those not no yes'.split(' '))

export const tokenize = (s: string) => (s.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}'@.-]*/gu) ?? []).map((w) => w.replace(/^[.'-]+|[.'-]+$/g, '')).filter((w) => w.length > 1 && !STOP.has(w))

/** Relevance of each chunk to the question (BM25, k1 = 1.5, b = 0.75). Zero for chunks that share no term with it. */
export function scoreChunks(chunks: string[], query: string): number[] {
  const q = [...new Set(tokenize(query))]
  if (!q.length || !chunks.length) return chunks.map(() => 0)
  const docs = chunks.map((c) => {
    const tf = new Map<string, number>()
    const toks = tokenize(c)
    for (const w of toks) tf.set(w, (tf.get(w) ?? 0) + 1)
    return { tf, len: toks.length || 1 }
  })
  const avg = docs.reduce((a, d) => a + d.len, 0) / docs.length
  return docs.map((d) => {
    let score = 0
    for (const w of q) {
      const f = d.tf.get(w) ?? 0
      if (!f) continue
      const df = docs.filter((x) => x.tf.has(w)).length
      const idf = Math.log(1 + (docs.length - df + 0.5) / (df + 0.5))
      score += idf * ((f * 2.5) / (f + 1.5 * (0.25 + 0.75 * (d.len / avg))))
    }
    return score
  })
}

/** The chunks that best answer the question, kept in document order, within a character budget. */
export function selectRelevant(chunks: string[], query: string, budget: number): { index: number; text: string }[] {
  const scores = scoreChunks(chunks, query)
  const ranked = chunks.map((text, index) => ({ index, text, score: scores[index] })).filter((c) => c.score > 0).sort((a, b) => b.score - a.score)
  const picked: { index: number; text: string }[] = []
  let used = 0
  for (const c of ranked) {
    if (used + c.text.length > budget) continue
    picked.push({ index: c.index, text: c.text })
    used += c.text.length
  }
  return picked.sort((a, b) => a.index - b.index)
}
