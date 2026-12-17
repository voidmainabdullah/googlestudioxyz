import { MAX_TABLE_CELLS, MAX_TABLE_ROWS, type ExtractedTable } from './types'
import { tsvLine } from './text'
import { isEmail, isNumeric, isPhone, isUrl, parseLooseDate } from './values'

const clean = (v: unknown) => (v === null || v === undefined ? '' : String(v)).replace(/\u00a0/g, ' ').trim()

/**
 * Turn raw grid rows into a table: pick the header row (a lone title line above the real header is skipped), make header
 * names unique and non-empty, drop empty columns and rows, pad ragged rows, and cap the size.
 */
export function buildTable(name: string, raw: unknown[][], opts: { maxRows?: number; maxCells?: number } = {}): ExtractedTable | null {
  const grid = raw.map((r) => r.map(clean)).filter((r) => r.some((c) => c !== ''))
  if (!grid.length) return null
  let h = 0
  // a title row ("Customers 2024") has one filled cell while the next row has several: the next row is the header
  if (grid.length > 1 && grid[0].filter(Boolean).length === 1 && grid[1].filter(Boolean).length > 1) h = 1
  const width = Math.max(...grid.slice(h).map((r) => r.length))
  const used: boolean[] = Array.from({ length: width }, (_, c) => grid.slice(h).some((r) => (r[c] ?? '') !== ''))
  const keep = used.map((u, i) => (u ? i : -1)).filter((i) => i >= 0)
  if (!keep.length) return null
  const seen = new Map<string, number>()
  const headers = keep.map((c, i) => {
    let base = grid[h][c] || `Column ${i + 1}`
    const k = base.toLowerCase()
    const n = (seen.get(k) ?? 0) + 1
    seen.set(k, n)
    if (n > 1) base = `${base} (${n})`
    return base
  })
  const body = grid.slice(h + 1).map((r) => keep.map((c) => r[c] ?? ''))
  const maxRows = Math.min(opts.maxRows ?? MAX_TABLE_ROWS, Math.max(1, Math.floor((opts.maxCells ?? MAX_TABLE_CELLS) / headers.length)))
  const rows = body.slice(0, maxRows)
  return { name, headers, rows, totalRows: body.length, truncated: body.length > rows.length }
}

export const tableToTsv = (t: ExtractedTable, from = 0, to = t.rows.length) => [tsvLine(t.headers), ...t.rows.slice(from, to).map(tsvLine)].join('\n')

export type ColumnKind = 'email' | 'phone' | 'number' | 'date' | 'url' | 'text' | 'empty'

export interface ColumnProfile {
  index: number
  name: string
  kind: ColumnKind
  filled: number
  distinct: number
  samples: string[]
}

/** What kind of values a column holds: a type wins when at least 80% of its non-empty cells fit it. */
export function inferKind(values: string[]): ColumnKind {
  const v = values.map((x) => x.trim()).filter(Boolean)
  if (!v.length) return 'empty'
  const share = (f: (s: string) => boolean) => v.filter(f).length / v.length
  if (share(isEmail) >= 0.8) return 'email'
  if (share(isUrl) >= 0.8 && share((s) => /^https?:|www\./i.test(s)) >= 0.8) return 'url'
  if (share((s) => parseLooseDate(s) !== null) >= 0.8) return 'date'
  if (share(isPhone) >= 0.8 && share(isNumeric) < 0.8) return 'phone'
  // phone-looking digits with separators are phones; plain numbers are numbers
  if (share(isNumeric) >= 0.8) return 'number'
  if (share(isPhone) >= 0.8) return 'phone'
  return 'text'
}

export function profileColumns(t: ExtractedTable): ColumnProfile[] {
  return t.headers.map((name, index) => {
    const col = t.rows.map((r) => r[index] ?? '')
    const filledVals = col.filter((c) => c.trim() !== '')
    const distinct = new Set(filledVals.map((c) => c.toLowerCase())).size
    return { index, name, kind: inferKind(filledVals), filled: filledVals.length, distinct, samples: [...new Set(filledVals)].slice(0, 3).map((s) => (s.length > 40 ? `${s.slice(0, 40)}…` : s)) }
  })
}

/** A compact description of a table for the model: size, then one line per column. */
export function describeTable(t: ExtractedTable, sampleRows = 3): string {
  const cols = profileColumns(t)
  const lines = [`Table “${t.name}”: ${t.totalRows} row${t.totalRows === 1 ? '' : 's'}, ${t.headers.length} column${t.headers.length === 1 ? '' : 's'}${t.truncated ? ` (first ${t.rows.length} read)` : ''}`]
  for (const c of cols) lines.push(`- ${c.name} [${c.kind}] ${c.filled}/${t.rows.length} filled, ${c.distinct} distinct${c.samples.length ? `, e.g. ${c.samples.map((s) => JSON.stringify(s)).join(', ')}` : ''}`)
  if (sampleRows > 0 && t.rows.length) lines.push('First rows:', ...t.rows.slice(0, sampleRows).map((r) => `  ${tsvLine(r)}`))
  return lines.join('\n')
}
