import * as XLSX from 'xlsx'
import { buildTable, tableToTsv } from './tables'
import { decodeText, parseDelimited, tidyText } from './text'
import { ExtractError, MAX_SHEETS, MAX_TABLE_ROWS, type ExtractedTable } from './types'

/** XLS / XLSX workbooks: every non-empty sheet becomes a table (dates come out as yyyy-mm-dd, numbers as displayed). */
export function extractWorkbook(bytes: Uint8Array): { text: string; tables: ExtractedTable[]; sheets: number; warnings: string[] } {
  let wb: XLSX.WorkBook
  try {
    wb = XLSX.read(bytes, { type: 'array', cellDates: false, dateNF: 'yyyy-mm-dd', sheetRows: MAX_TABLE_ROWS + 8, cellFormula: false, cellStyles: false, bookVBA: false })
  } catch (e) {
    const msg = e instanceof Error ? e.message : ''
    if (/password|encrypt/i.test(msg)) throw new ExtractError('encrypted', 'This workbook is password-protected. Remove the password and attach it again.')
    throw new ExtractError('corrupt', 'This workbook could not be read. It may be damaged or not really an Excel file.')
  }
  const tables: ExtractedTable[] = []
  const warnings: string[] = []
  const names = wb.SheetNames
  for (const name of names.slice(0, MAX_SHEETS)) {
    const ws = wb.Sheets[name]
    if (!ws) continue
    const raw = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, raw: false, defval: '', blankrows: false, dateNF: 'yyyy-mm-dd' })
    const t = buildTable(name, raw)
    if (!t) continue
    // sheetRows stops the parser early; the sheet's full range tells how many rows it really has
    const full = ws['!fullref'] ? XLSX.utils.decode_range(ws['!fullref']) : null
    if (full) {
      const total = Math.max(0, full.e.r - full.s.r)
      if (total > t.totalRows) {
        t.totalRows = total
        t.truncated = true
      }
    }
    tables.push(t)
  }
  if (names.length > MAX_SHEETS) warnings.push(`Only the first ${MAX_SHEETS} of ${names.length} sheets were read.`)
  if (!tables.length) throw new ExtractError('empty', 'This workbook has no data in it.')
  for (const t of tables) if (t.truncated) warnings.push(`Sheet “${t.name}” has ${t.totalRows} rows; the first ${t.rows.length} were read.`)
  return { text: sheetsText(tables), tables, sheets: names.length, warnings }
}

export function sheetsText(tables: ExtractedTable[]): string {
  return tidyText(tables.map((t) => `## Sheet: ${t.name} (${t.totalRows} rows)\n${tableToTsv(t)}`).join('\n\n'))
}

export function extractCsv(bytes: Uint8Array, name: string): { text: string; tables: ExtractedTable[]; warnings: string[] } {
  const rows = parseDelimited(decodeText(bytes))
  const t = buildTable(name.replace(/\.[^.]+$/, '') || 'Data', rows)
  if (!t) throw new ExtractError('empty', 'This file has no data in it.')
  const warnings = t.truncated ? [`The file has ${t.totalRows} rows; the first ${t.rows.length} were read.`] : []
  return { text: sheetsText([t]), tables: [t], warnings }
}
