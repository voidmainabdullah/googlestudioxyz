import { extractJson, extractXml } from './data'
import { isLegacyKind, isVisionKind, mimeFor, sniffMismatch, validateUpload, type FileKind } from './kinds'
import { extractLegacy } from './legacy'
import { extractDocx, extractPptx } from './office'
import { extractCsv, extractWorkbook } from './sheet'
import { describeTable } from './tables'
import { decodeText, tidyText } from './text'
import { ExtractError, MAX_TEXT_CHARS, type ExtractedTable, type Extraction } from './types'

const isZip = (b: Uint8Array) => b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04

/**
 * Read one file's bytes into text and tables. Pure and synchronous, so it runs in the Worker, in a test, or in the
 * browser. PDFs and images are NOT read here (`vision: true`): Gemini reads those natively. Throws ExtractError with a
 * message that is safe to show to the person.
 */
export function extractFile(bytes: Uint8Array, file: { name: string; size?: number }): Extraction {
  const size = file.size ?? bytes.length
  const v = validateUpload({ name: file.name, size })
  if (!v.ok) throw new ExtractError(v.code === 'empty' ? 'empty' : 'unsupported', v.message)
  const mismatch = sniffMismatch(v.kind, bytes)
  if (mismatch) throw new ExtractError('corrupt', mismatch)

  let kind: FileKind = v.kind
  let text = ''
  let tables: ExtractedTable[] = []
  let warnings: string[] = []
  const extra: Pick<Extraction, 'sheets' | 'slides' | 'pages'> = {}

  // a .doc / .ppt that is really an OOXML package (renamed or mis-saved) reads as the modern format
  if (isLegacyKind(kind) && isZip(bytes)) kind = kind === 'doc' ? 'docx' : 'pptx'

  if (isVisionKind(kind)) {
    return { kind, name: file.name, size, mime: mimeFor(kind, file.name), text: '', tables: [], profile: '', truncated: false, warnings: [], vision: true }
  }

  switch (kind) {
    case 'docx': ({ text, tables } = extractDocx(bytes)); break
    case 'pptx': {
      const r = extractPptx(bytes)
      text = r.text
      tables = r.tables
      extra.slides = r.slides
      break
    }
    case 'doc':
    case 'ppt': ({ text, warnings } = extractLegacy(bytes, kind)); break
    case 'xlsx':
    case 'xls': {
      const r = extractWorkbook(bytes)
      text = r.text
      tables = r.tables
      warnings = r.warnings
      extra.sheets = r.sheets
      break
    }
    case 'csv': ({ text, tables, warnings } = extractCsv(bytes, file.name)); break
    case 'json': ({ text, tables, warnings } = extractJson(decodeText(bytes))); break
    case 'xml': ({ text, tables, warnings } = extractXml(decodeText(bytes))); break
    case 'txt': text = tidyText(decodeText(bytes)); break
  }

  // one response carries every table: keep the total bounded however many sheets there are
  let cells = 400_000
  tables = tables.map((t) => {
    const allowed = Math.max(0, Math.floor(cells / Math.max(1, t.headers.length)))
    if (t.rows.length > allowed) {
      warnings = [...warnings, `Table “${t.name}” was cut to its first ${allowed} rows to keep the file manageable.`]
      t = { ...t, rows: t.rows.slice(0, allowed), truncated: true }
    }
    cells -= t.rows.length * t.headers.length
    return t
  })
  text = text.trim()
  if (!text && !tables.length) throw new ExtractError('empty', `“${file.name}” has no readable text in it. If it is a scan, save or export it as a PDF or an image and attach that instead.`)
  let truncated = tables.some((t) => t.truncated)
  if (text.length > MAX_TEXT_CHARS) {
    text = text.slice(0, MAX_TEXT_CHARS)
    truncated = true
    warnings = [...warnings, `The file is very long; the first ${MAX_TEXT_CHARS.toLocaleString('en-US')} characters were read.`]
  }
  const profile = tables.slice(0, 6).map((t) => describeTable(t)).join('\n\n')
  return { kind, name: file.name, size, mime: mimeFor(kind, file.name), text, tables, profile, truncated, warnings, vision: false, ...extra }
}
