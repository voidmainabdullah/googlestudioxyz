import { strFromU8, unzipSync } from 'fflate'
import { buildTable, tableToTsv } from './tables'
import { tidyText } from './text'
import { ExtractError, type ExtractedTable } from './types'
import { attr, local, parseXml, walk, XmlError, type XNode } from './xml'

/** Uncompressed size ceilings: a small zip must not be able to expand into the Worker's whole memory. */
const MAX_ENTRY = 40 * 1024 * 1024
const MAX_TOTAL = 80 * 1024 * 1024

/** Unzip only the entries `want` accepts. Corrupt packages become a clear error, never a crash. */
export function unzipWanted(bytes: Uint8Array, want: (name: string) => boolean, what: string): Record<string, Uint8Array> {
  let total = 0
  try {
    return unzipSync(bytes, {
      filter: (f) => {
        if (!want(f.name)) return false
        total += f.originalSize
        if (f.originalSize > MAX_ENTRY || total > MAX_TOTAL) throw new ExtractError('too_complex', `This ${what} is too large once unpacked to read safely.`)
        return true
      },
    })
  } catch (e) {
    if (e instanceof ExtractError) throw e
    throw new ExtractError('corrupt', `This ${what} could not be opened. It may be damaged, password-protected, or not really a ${what}.`)
  }
}

function xml(files: Record<string, Uint8Array>, name: string): XNode | null {
  const f = files[name]
  if (!f) return null
  try {
    return parseXml(strFromU8(f))
  } catch (e) {
    if (e instanceof XmlError) throw new ExtractError('corrupt', `Part “${name}” of this file is damaged (${e.message}).`)
    throw e
  }
}

const child = (n: XNode, name: string) => n.children.find((c) => local(c.tag) === name)

// ---------------------------------------------------------------- DOCX

function wordParagraph(p: XNode): string {
  let out = ''
  const rec = (n: XNode) => {
    for (const c of n.children) {
      switch (local(c.tag)) {
        case 't': out += c.text; break
        case 'tab': out += '\t'; break
        case 'br':
        case 'cr': out += '\n'; break
        case 'noBreakHyphen': out += '-'; break
        case 'pPr':
        case 'rPr':
        case 'delText':
        case 'drawing':
        case 'pict':
        case 'object': break
        default: rec(c)
      }
    }
  }
  rec(p)
  return out
}

function wordTable(tbl: XNode, index: number): ExtractedTable | null {
  const rows: string[][] = []
  for (const tr of tbl.children) {
    if (local(tr.tag) !== 'tr') continue
    const cells: string[] = []
    for (const tc of tr.children) {
      if (local(tc.tag) !== 'tc') continue
      const parts: string[] = []
      for (const n of walk(tc)) if (local(n.tag) === 'p') parts.push(wordParagraph(n))
      cells.push(parts.filter((x) => x.trim()).join(' '))
    }
    rows.push(cells)
  }
  return buildTable(`Table ${index}`, rows)
}

function wordBlocks(node: XNode, out: string[], tables: ExtractedTable[]) {
  for (const c of node.children) {
    switch (local(c.tag)) {
      case 'p': {
        const t = wordParagraph(c)
        if (!t.trim()) { out.push(''); break }
        const ppr = child(c, 'pPr')
        const style = ppr && child(ppr, 'pStyle') ? attr(child(ppr, 'pStyle')!, 'val') ?? '' : ''
        const h = /^heading\s*(\d)$/i.exec(style)
        if (h) out.push(`${'#'.repeat(Math.min(6, Number(h[1])))} ${t.trim()}`)
        else if (/^title$/i.test(style)) out.push(`# ${t.trim()}`)
        else if (ppr && child(ppr, 'numPr')) out.push(`- ${t.trim()}`)
        else out.push(t)
        break
      }
      case 'tbl': {
        const t = wordTable(c, tables.length + 1)
        if (t) {
          tables.push(t)
          out.push(`[${t.name}]`, tableToTsv(t), '')
        }
        break
      }
      case 'body':
      case 'sdt':
      case 'sdtContent':
      case 'ins':
      case 'customXml':
      case 'smartTag': wordBlocks(c, out, tables); break
    }
  }
}

export function extractDocx(bytes: Uint8Array): { text: string; tables: ExtractedTable[] } {
  const files = unzipWanted(bytes, (n) => n === 'word/document.xml' || n === 'word/footnotes.xml' || n === 'word/endnotes.xml', 'DOCX file')
  const doc = xml(files, 'word/document.xml')
  if (!doc) throw new ExtractError('corrupt', 'This does not look like a Word document (word/document.xml is missing).')
  const out: string[] = []
  const tables: ExtractedTable[] = []
  wordBlocks(doc, out, tables)
  for (const part of ['word/footnotes.xml', 'word/endnotes.xml']) {
    const n = xml(files, part)
    if (!n) continue
    const notes: string[] = []
    for (const fn of n.children) {
      if (!['footnote', 'endnote'].includes(local(fn.tag)) || ['separator', 'continuationSeparator'].includes(attr(fn, 'type') ?? '')) continue
      const t = tidyText(Array.from(walk(fn)).filter((x) => local(x.tag) === 'p').map(wordParagraph).join(' '))
      if (t) notes.push(t)
    }
    if (notes.length) out.push('', part.includes('foot') ? 'Footnotes:' : 'Endnotes:', ...notes.map((t, i) => `${i + 1}. ${t}`))
  }
  return { text: tidyText(out.join('\n')), tables }
}

// ---------------------------------------------------------------- PPTX

function slideParagraph(p: XNode): string {
  let out = ''
  for (const c of p.children) {
    const t = local(c.tag)
    if (t === 'r' || t === 'fld') for (const x of c.children) if (local(x.tag) === 't') out += x.text
    if (t === 'br') out += '\n'
  }
  return out
}

function slideTable(tbl: XNode, index: number): ExtractedTable | null {
  const rows: string[][] = []
  for (const tr of tbl.children) {
    if (local(tr.tag) !== 'tr') continue
    rows.push(tr.children.filter((tc) => local(tc.tag) === 'tc').map((tc) => Array.from(walk(tc)).filter((p) => local(p.tag) === 'p').map(slideParagraph).filter((s) => s.trim()).join(' ')))
  }
  return buildTable(`Slide table ${index}`, rows)
}

const placeholderType = (sp: XNode) => {
  for (const n of walk(sp)) if (local(n.tag) === 'ph') return attr(n, 'type') ?? 'body'
  return undefined
}

function slideBlocks(node: XNode, out: string[], tables: ExtractedTable[], onlyBody = false) {
  for (const c of node.children) {
    switch (local(c.tag)) {
      case 'sp': {
        const ph = placeholderType(c)
        // on a notes page only the notes body holds text; slide image / number placeholders are noise
        if (onlyBody && ph !== 'body') break
        if (ph === 'sldNum' || ph === 'dt' || ph === 'ftr') break
        const heading = ph === 'title' || ph === 'ctrTitle'
        let first = true
        for (const p of Array.from(walk(c)).filter((x) => local(x.tag) === 'p')) {
          const t = slideParagraph(p).trim()
          if (!t) continue
          out.push(heading && first ? `# ${t}` : t)
          first = false
        }
        break
      }
      case 'tbl': {
        const t = slideTable(c, tables.length + 1)
        if (t) {
          tables.push(t)
          out.push(`[${t.name}]`, tableToTsv(t))
        }
        break
      }
      case 'pic': break
      default: slideBlocks(c, out, tables, onlyBody)
    }
  }
}

const relTargets = (n: XNode | null) => {
  const m = new Map<string, string>()
  if (n) for (const r of n.children) if (local(r.tag) === 'Relationship') m.set(r.attrs.Id, r.attrs.Target)
  return m
}
const resolve = (base: string, target: string) => {
  if (target.startsWith('/')) return target.slice(1)
  const parts = base.split('/').slice(0, -1)
  for (const seg of target.split('/')) {
    if (seg === '..') parts.pop()
    else if (seg !== '.') parts.push(seg)
  }
  return parts.join('/')
}

export function extractPptx(bytes: Uint8Array): { text: string; tables: ExtractedTable[]; slides: number } {
  const files = unzipWanted(bytes, (n) => /^ppt\/(presentation\.xml|_rels\/presentation\.xml\.rels|slides\/slide\d+\.xml|slides\/_rels\/slide\d+\.xml\.rels|notesSlides\/notesSlide\d+\.xml)$/.test(n), 'PPTX file')
  const slideFiles = Object.keys(files).filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n))
  if (!slideFiles.length) throw new ExtractError('corrupt', 'This does not look like a PowerPoint file (it has no slides).')
  // presentation order comes from presentation.xml; file numbers are the fallback
  let ordered: string[] = []
  const pres = xml(files, 'ppt/presentation.xml')
  const rels = relTargets(xml(files, 'ppt/_rels/presentation.xml.rels'))
  if (pres) {
    for (const n of walk(pres)) {
      if (local(n.tag) !== 'sldId') continue
      const rid = n.attrs['r:id'] ?? Object.entries(n.attrs).find(([k]) => k.endsWith(':id'))?.[1]
      const target = rid ? rels.get(rid) : undefined
      if (target) ordered.push(resolve('ppt/presentation.xml', target))
    }
  }
  ordered = ordered.filter((n) => files[n])
  if (!ordered.length) ordered = slideFiles.sort((a, b) => Number(/(\d+)\.xml$/.exec(a)![1]) - Number(/(\d+)\.xml$/.exec(b)![1]))
  const out: string[] = []
  const tables: ExtractedTable[] = []
  ordered.forEach((name, i) => {
    const slide = xml(files, name)
    if (!slide) return
    out.push(`## Slide ${i + 1}`)
    slideBlocks(slide, out, tables)
    const relName = `${name.replace(/[^/]+$/, '_rels/')}${name.split('/').pop()}.rels`
    const noteTarget = [...relTargets(xml(files, relName)).values()].find((t) => /notesSlide\d+\.xml$/.test(t))
    const notes = noteTarget ? xml(files, resolve(name, noteTarget)) : null
    if (notes) {
      const nl: string[] = []
      slideBlocks(notes, nl, [], true)
      if (nl.length) out.push('Speaker notes:', ...nl)
    }
    out.push('')
  })
  return { text: tidyText(out.join('\n')), tables, slides: ordered.length }
}
