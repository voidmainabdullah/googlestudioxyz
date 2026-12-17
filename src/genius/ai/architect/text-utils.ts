/**
 * Small, dependency-free text helpers shared by the architect stages: one definition of "the same name" for the
 * normaliser, the memory, the validator and the planner, so they all agree on what counts as a duplicate.
 */

/** Singular form of one lower-case word, good enough for module/field names (tenancies -> tenancy, statuses -> status). */
export function singularWord(w: string): string {
  if (w.length <= 3) return w
  if (w.endsWith('ies')) return `${w.slice(0, -3)}y`
  if (w.endsWith('sses')) return w.slice(0, -2)
  if (/(uses|xes|ches|shes|zes)$/.test(w)) return w.slice(0, -2)
  if (w.endsWith('s') && !/(ss|us|is)$/.test(w)) return w.slice(0, -1)
  return w
}

/** Canonical key of a display name: lower case, words singularised, punctuation and spacing ignored ("Fee Charges" == "fee_charge"). */
export function nameKey(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean)
    .map(singularWord)
    .join('')
}

/** Optimal-string-alignment distance: insert, delete, substitute, and swap of two neighbours each cost 1. */
export function editDistance(a: string, b: string): number {
  if (a === b) return 0
  const al = a.length
  const bl = b.length
  if (!al) return bl
  if (!bl) return al
  const d: number[][] = Array.from({ length: al + 1 }, (_, i) => [i, ...new Array<number>(bl).fill(0)])
  for (let j = 1; j <= bl; j++) d[0][j] = j
  for (let i = 1; i <= al; i++) {
    for (let j = 1; j <= bl; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost)
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1)
    }
  }
  return d[al][bl]
}

/** 0..1 similarity of two names after canonicalisation (1 = same name). */
export function nameSimilarity(a: string, b: string): number {
  const x = nameKey(a)
  const y = nameKey(b)
  if (!x || !y) return 0
  if (x === y) return 1
  if (x.includes(y) || y.includes(x)) return Math.max(0.78, 1 - Math.abs(x.length - y.length) / Math.max(x.length, y.length))
  return Math.max(0, 1 - editDistance(x, y) / Math.max(x.length, y.length))
}

export interface FuzzyHit<T> {
  item: T
  score: number
}

/** Best matches of `query` among `items` (by display name), strongest first, only those at or above `min`. */
export function fuzzyRank<T>(query: string, items: T[], nameOf: (t: T) => string, min = 0.72): FuzzyHit<T>[] {
  return items
    .map((item) => ({ item, score: nameSimilarity(query, nameOf(item)) }))
    .filter((h) => h.score >= min)
    .sort((p, q) => q.score - p.score)
}

/** "phone number" -> "Phone number", "tenant_form" -> "Tenant form". */
export function displayName(s: string): string {
  const t = s.replace(/[_\-]+/g, ' ').replace(/\s+/g, ' ').trim()
  return t ? t[0].toUpperCase() + t.slice(1) : t
}

/** snake_case id from a display name, valid for the blueprint `Id` pattern. */
export function snakeId(s: string): string {
  const x = s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '')
  return /^[a-z]/.test(x) ? x.slice(0, 64) : `x_${x}`.slice(0, 64)
}

export const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)
