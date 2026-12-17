import { buildTable, tableToTsv } from './tables'
import { tidyText } from './text'
import type { ExtractedTable } from './types'
import { local, parseXml, XmlError, type XNode } from './xml'

type Json = unknown
const isObj = (v: Json): v is Record<string, Json> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** One level of nesting becomes dotted columns (`address.city`); arrays and deeper objects become short text. */
function flatten(o: Record<string, Json>, prefix = '', depth = 0, out: Record<string, string> = {}): Record<string, string> {
  for (const [k, v] of Object.entries(o)) {
    const key = prefix ? `${prefix}.${k}` : k
    if (isObj(v) && depth < 1) flatten(v, key, depth + 1, out)
    else if (Array.isArray(v)) out[key] = v.every((x) => x === null || typeof x !== 'object') ? v.map((x) => String(x ?? '')).join(', ') : JSON.stringify(v)
    else if (isObj(v)) out[key] = JSON.stringify(v)
    else out[key] = v === null || v === undefined ? '' : String(v)
  }
  return out
}

function recordsToTable(name: string, records: Record<string, Json>[]): ExtractedTable | null {
  const flat = records.map((r) => flatten(r))
  const headers: string[] = []
  const seen = new Set<string>()
  for (const r of flat.slice(0, 500)) for (const k of Object.keys(r)) if (!seen.has(k)) (seen.add(k), headers.push(k))
  if (!headers.length) return null
  return buildTable(name, [headers, ...flat.map((r) => headers.map((h) => r[h] ?? ''))])
}

/** The array of records inside a JSON value: the value itself, or the one array-of-objects property of an object. */
function findRecords(v: Json): { name: string; records: Record<string, Json>[] } | null {
  const isRecs = (a: Json): a is Record<string, Json>[] => Array.isArray(a) && a.length > 0 && a.every(isObj)
  if (isRecs(v)) return { name: 'Records', records: v }
  if (isObj(v)) {
    const arrays = Object.entries(v).filter(([, x]) => isRecs(x))
    if (arrays.length === 1) return { name: arrays[0][0], records: arrays[0][1] as Record<string, Json>[] }
  }
  return null
}

export function extractJson(text: string): { text: string; tables: ExtractedTable[]; warnings: string[] } {
  let value: Json
  try {
    value = JSON.parse(text)
  } catch (e) {
    return { text: tidyText(text), tables: [], warnings: [`This is not valid JSON (${e instanceof Error ? e.message : 'parse error'}); it was read as plain text.`] }
  }
  const found = findRecords(value)
  const table = found ? recordsToTable(found.name, found.records) : null
  if (table) return { text: `## ${table.name} (${table.totalRows} records)\n${tableToTsv(table)}`, tables: [table], warnings: [] }
  return { text: JSON.stringify(value, null, 2), tables: [], warnings: [] }
}

const leafText = (n: XNode) => n.text.replace(/\s+/g, ' ').trim()

/** Rows of a repeating element (`<customer>…</customer>` x N): leaf children and attributes become columns. */
function xmlTable(root: XNode): ExtractedTable | null {
  const groups = new Map<string, XNode[]>()
  const consider = (parent: XNode) => {
    const g = new Map<string, XNode[]>()
    for (const c of parent.children) g.set(c.tag, [...(g.get(c.tag) ?? []), c])
    for (const [tag, nodes] of g) if (nodes.length >= 2 && (groups.get(tag)?.length ?? 0) < nodes.length) groups.set(tag, nodes)
  }
  consider(root)
  for (const c of root.children) consider(c)
  let best: XNode[] | null = null
  let bestTag = ''
  for (const [tag, nodes] of groups) if (!best || nodes.length > best.length) (best = nodes, bestTag = tag)
  if (!best) return null
  const records = best.map((n) => {
    const r: Record<string, string> = {}
    for (const [k, v] of Object.entries(n.attrs)) r[`@${local(k)}`] = v
    for (const c of n.children) if (!c.children.length) r[local(c.tag)] = leafText(c)
    if (!n.children.length && leafText(n)) r.value = leafText(n)
    return r
  })
  return recordsToTable(local(bestTag), records)
}

function xmlOutline(n: XNode, depth: number, out: string[], budget: { left: number }) {
  if (budget.left-- <= 0) return
  const attrs = Object.entries(n.attrs).map(([k, v]) => `${k}=${v}`).join(' ')
  const t = leafText(n)
  out.push(`${'  '.repeat(depth)}${local(n.tag)}${attrs ? ` (${attrs})` : ''}${t ? `: ${t}` : ''}`)
  for (const c of n.children) xmlOutline(c, depth + 1, out, budget)
}

export function extractXml(text: string): { text: string; tables: ExtractedTable[]; warnings: string[] } {
  let root: XNode
  try {
    root = parseXml(text)
  } catch (e) {
    const plain = tidyText(text.replace(/<[^>]*>/g, ' ').replace(/[ \t]+/g, ' '))
    return { text: plain, tables: [], warnings: [`${e instanceof XmlError ? e.message : 'This XML could not be parsed'} It was read as plain text with the tags removed.`] }
  }
  const table = xmlTable(root)
  const outline: string[] = []
  xmlOutline(root, 0, outline, { left: 5000 })
  const head = table ? `## ${table.name} (${table.totalRows} records)\n${tableToTsv(table)}\n\n## Structure\n` : ''
  return { text: head + outline.join('\n'), tables: table ? [table] : [], warnings: [] }
}
