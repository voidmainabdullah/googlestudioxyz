import { toCanonical } from '../ai/multilingual'
import type { Capability } from './registry'

/**
 * Dynamic tool discovery: with many abilities, the model is shown only the few that are closest in MEANING to the message, plus the
 * always-available ones, so the menu stays short and the tokens are spent on the decision. Scoring is BM25 over each ability's purpose,
 * use-cases and examples (the message is first normalised from Roman Urdu / Urdu / Hinglish to English instruction words). An optional
 * embedding function can be supplied for a semantic score; it is blended in, never required. This only ORDERS the menu: it never decides.
 */
const STOP = new Set('the a an and or of to in on for with from by is are be it that this these those please can could would you i me my we our do does did have has had was were will not at as about then also just into some any all new'.split(' '))
export const tokens = (text: string): string[] => (toCanonical(text).toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? []).filter((w) => !STOP.has(w)).map((w) => (w.length > 4 && w.endsWith('s') ? w.slice(0, -1) : w))

const docOf = (c: Capability) => `${c.name.replace(/_/g, ' ')} ${c.purpose} ${c.whenToUse.join(' ')} ${c.examples.join(' ')}`

export interface Ranked { capability: Capability; score: number }

export interface RetrieveOptions {
  /** how many abilities to show (the always-on ones are added to these) */
  k?: number
  /** always shown whatever the score */
  always?: string[]
  /** semantic similarity of the message to each ability, 0..1 (for example from embeddings) */
  embed?: (message: string, docs: string[]) => Promise<number[] | undefined>
}

export async function retrieveTools(message: string, pool: readonly Capability[], o: RetrieveOptions = {}): Promise<Ranked[]> {
  const k = o.k ?? 6
  const docs = pool.map((c) => tokens(docOf(c)))
  const N = docs.length
  const avg = docs.reduce((n, d) => n + d.length, 0) / Math.max(1, N)
  const df = new Map<string, number>()
  for (const d of docs) for (const w of new Set(d)) df.set(w, (df.get(w) ?? 0) + 1)
  const q = [...new Set(tokens(message))]
  const k1 = 1.4, b = 0.75
  const bm = docs.map((d) => {
    const tf = new Map<string, number>()
    for (const w of d) tf.set(w, (tf.get(w) ?? 0) + 1)
    let s = 0
    for (const w of q) {
      const f = tf.get(w)
      if (!f) continue
      const idf = Math.log(1 + (N - (df.get(w) ?? 0) + 0.5) / ((df.get(w) ?? 0) + 0.5))
      s += idf * ((f * (k1 + 1)) / (f + k1 * (1 - b + (b * d.length) / avg)))
    }
    return s
  })
  const max = Math.max(...bm, 1e-9)
  let sem: number[] | undefined
  try { sem = await o.embed?.(message, pool.map(docOf)) } catch { sem = undefined }
  const ranked: Ranked[] = pool.map((capability, i) => ({ capability, score: (sem?.[i] !== undefined ? 0.5 * (bm[i] / max) + 0.5 * sem[i] : bm[i] / max) }))
  ranked.sort((a, b) => b.score - a.score || a.capability.name.localeCompare(b.capability.name))
  const always = new Set(o.always ?? [])
  const top = ranked.slice(0, k)
  for (const r of ranked) if (always.has(r.capability.name) && !top.includes(r)) top.push(r)
  return top
}
