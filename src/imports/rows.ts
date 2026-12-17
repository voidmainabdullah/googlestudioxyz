import type { ImportSource } from './mapping'

const cell = (v: unknown) => (v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v))

/** Records as the model returns them (objects) become a header + rows table, columns in first-seen order. */
export function sourceFromRows(name: string, records: Record<string, unknown>[]): ImportSource {
  const headers: string[] = []
  for (const r of records) {
    if (r === null || typeof r !== 'object') continue
    for (const k of Object.keys(r)) {
      const key = k.trim()
      if (key && !headers.includes(key)) headers.push(key)
    }
  }
  const rows = records.filter((r) => r && typeof r === 'object').map((r) => {
    const byKey = new Map(Object.entries(r).map(([k, v]) => [k.trim(), v]))
    return headers.map((h) => cell(byKey.get(h)))
  })
  return { name, headers, rows: rows.filter((r) => r.some((c) => c.trim() !== '')) }
}
