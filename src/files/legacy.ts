import { ExtractError } from './types'
import { tidyText } from './text'

/**
 * Legacy binary .doc / .ppt: best effort only. There is no parser for the old OLE formats that runs in a Worker, so this
 * scans the bytes for readable text (8-bit and UTF-16LE, which is how Word and PowerPoint store it), drops the font /
 * style / template names that live in the same file, and keeps what looks like prose. Formatting and tables are lost.
 */
const JUNK = /^(times new roman|arial|calibri|cambria|courier|symbol|wingdings|verdana|tahoma|helvetica|normal|default|heading \d|title|body text|header|footer|table (normal|grid)|office theme|click to (edit|add)|master (title|text)|second level|third level|fourth level|fifth level|microsoft|slide \d+|document|word\.document|powerpoint|summaryinformation|root entry|macintosh|default paragraph font|no list|list paragraph|hyperlink|page number)\b/i

const textual = (c: number) => (c >= 0x20 && c < 0x7f) || c === 0x09 || c === 0x0d || c === 0x0a

function scan(bytes: Uint8Array, wide: boolean, minRun: number): string[] {
  const runs: string[] = []
  let cur = ''
  const flush = () => {
    if (cur.length >= minRun) runs.push(cur)
    cur = ''
  }
  let i = 0
  while (i < bytes.length) {
    if (wide) {
      // UTF-16LE text is <char, 0x00> pairs; on a mismatch step one byte so the next pair can line up
      if (i + 1 < bytes.length && bytes[i + 1] === 0 && textual(bytes[i])) {
        cur += String.fromCharCode(bytes[i])
        i += 2
      } else {
        flush()
        i += 1
      }
    } else {
      if (textual(bytes[i]) || bytes[i] >= 0xa0) cur += String.fromCharCode(bytes[i])
      else flush()
      i += 1
    }
  }
  flush()
  return runs
}

const proseLike = (s: string, kind: 'doc' | 'ppt') => {
  const t = s.trim()
  if (JUNK.test(t)) return false
  const letters = (t.match(/[A-Za-z\u00c0-\u024f]/g) ?? []).length
  if (letters / Math.max(1, t.length) < 0.6) return false
  if (/^[A-Za-z0-9_.\\/:-]+$/.test(t)) return false // identifiers, paths, file names
  const words = t.split(/\s+/).length
  return kind === 'doc' ? words >= 3 : t.length >= 4
}

export function extractLegacy(bytes: Uint8Array, kind: 'doc' | 'ppt'): { text: string; warnings: string[] } {
  const minRun = kind === 'doc' ? 16 : 6
  const seen = new Set<string>()
  const lines: string[] = []
  for (const run of [...scan(bytes, true, minRun), ...scan(bytes, false, minRun)]) {
    for (const part of run.split(/[\r\n]+/)) {
      const line = part.replace(/\s+/g, ' ').trim()
      if (!line || seen.has(line) || !proseLike(line, kind)) continue
      seen.add(line)
      lines.push(line)
    }
  }
  const text = tidyText(lines.join('\n'))
  const ext = kind === 'doc' ? 'DOCX' : 'PPTX'
  if (text.replace(/\s/g, '').length < 60) {
    throw new ExtractError('unsupported', `This is an old .${kind} file and its text could not be read reliably. Open it in ${kind === 'doc' ? 'Word' : 'PowerPoint'}, use Save As ${ext}, and attach the ${ext} file.`)
  }
  return { text, warnings: [`This is an old .${kind} file, so the text was recovered on a best-effort basis: formatting, tables and some text may be missing or out of order. For a reliable read, save it as ${ext} and attach that.`] }
}
