/**
 * A tiny PDF writer (text, lines and filled boxes, Helvetica, A4) so invoices, quotes and contracts become real PDF files without
 * a dependency. Pure: returns the bytes. Characters outside Latin-1 are replaced by "?" (the standard fonts use WinAnsi).
 */
export interface PdfText { type: 'text'; x: number; y: number; text: string; size?: number; bold?: boolean; color?: [number, number, number]; align?: 'left' | 'right' }
export interface PdfLine { type: 'line'; x1: number; y1: number; x2: number; y2: number; width?: number; color?: [number, number, number] }
export interface PdfRect { type: 'rect'; x: number; y: number; w: number; h: number; fill: [number, number, number] }
export type PdfOp = PdfText | PdfLine | PdfRect

export const A4 = { w: 595.28, h: 841.89 }

const latin1 = (s: string) => s.replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/[\u2013\u2014]/g, '-').replace(/\u2026/g, '...').replace(/[^\x20-\xff]/g, '?')
const esc = (s: string) => latin1(s).replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)')
const num = (n: number) => (Math.round(n * 100) / 100).toString()
const rgb = (c: [number, number, number] | undefined) => (c ?? [0.1, 0.1, 0.12]).map((v) => num(v)).join(' ')

/** Helvetica advance widths (per 1000 em) for the printable ASCII range; everything else uses 556. */
const HELV = '278,278,355,556,556,889,667,191,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,278,278,584,584,584,556,1015,667,667,722,722,667,611,778,722,278,500,667,556,833,722,778,667,778,722,667,611,722,667,944,667,667,611,278,278,278,469,556,333,556,556,500,556,556,278,556,556,222,222,500,222,833,556,556,556,556,333,500,278,556,500,722,500,500,500,334,260,334,584'.split(',').map(Number)

export function textWidth(text: string, size: number, bold = false): number {
  let w = 0
  for (const ch of latin1(text)) {
    const c = ch.charCodeAt(0)
    w += c >= 32 && c <= 126 ? HELV[c - 32]! : 556
  }
  return (w / 1000) * size * (bold ? 1.05 : 1)
}

/** Break text into lines that fit `maxWidth`. */
export function wrapText(text: string, size: number, maxWidth: number, bold = false): string[] {
  const out: string[] = []
  for (const para of text.split(/\r?\n/)) {
    let line = ''
    for (const word of para.split(/\s+/)) {
      if (!word) continue
      const next = line ? `${line} ${word}` : word
      if (textWidth(next, size, bold) <= maxWidth || !line) line = next
      else {
        out.push(line)
        line = word
      }
    }
    out.push(line)
  }
  return out
}

function contentStream(ops: PdfOp[]): string {
  const parts: string[] = []
  for (const op of ops) {
    if (op.type === 'rect') parts.push(`${rgb(op.fill)} rg ${num(op.x)} ${num(op.y)} ${num(op.w)} ${num(op.h)} re f`)
    else if (op.type === 'line') parts.push(`${rgb(op.color)} RG ${num(op.width ?? 0.6)} w ${num(op.x1)} ${num(op.y1)} m ${num(op.x2)} ${num(op.y2)} l S`)
    else {
      const size = op.size ?? 10
      const x = op.align === 'right' ? op.x - textWidth(op.text, size, op.bold) : op.x
      parts.push(`BT ${rgb(op.color)} rg /${op.bold ? 'F2' : 'F1'} ${num(size)} Tf ${num(x)} ${num(op.y)} Td (${esc(op.text)}) Tj ET`)
    }
  }
  return parts.join('\n')
}

export function buildPdf(pages: PdfOp[][], title = 'Document'): Uint8Array {
  const objs: string[] = []
  const add = (body: string) => {
    objs.push(body)
    return objs.length
  }
  const catalog = add('') // placeholder 1
  const pagesId = add('') // placeholder 2
  const f1 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>')
  const f2 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>')
  const kids: number[] = []
  for (const ops of pages.length ? pages : [[]]) {
    const stream = contentStream(ops)
    const content = add(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`)
    kids.push(add(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${num(A4.w)} ${num(A4.h)}] /Resources << /Font << /F1 ${f1} 0 R /F2 ${f2} 0 R >> >> /Contents ${content} 0 R >>`))
  }
  objs[catalog - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`
  objs[pagesId - 1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`
  const info = add(`<< /Title (${esc(title)}) /Producer (Zedue) >>`)
  let out = '%PDF-1.4\n%\xe2\xe3\xcf\xd3\n'
  const offsets: number[] = []
  objs.forEach((body, i) => {
    offsets.push(out.length)
    out += `${i + 1} 0 obj\n${body}\nendobj\n`
  })
  const xref = out.length
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`
  out += `trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R /Info ${info} 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  const bytes = new Uint8Array(out.length)
  for (let i = 0; i < out.length; i++) bytes[i] = out.charCodeAt(i) & 0xff
  return bytes
}

/** A simple flowing layout: call `text` / `row` / `gap`; pages break automatically. */
export class PdfFlow {
  pages: PdfOp[][] = [[]]
  y = A4.h - 56
  readonly left = 50
  readonly right = A4.w - 50
  private get ops() {
    return this.pages[this.pages.length - 1]!
  }
  ensure(h: number) {
    if (this.y - h < 56) {
      this.pages.push([])
      this.y = A4.h - 56
    }
  }
  push(op: PdfOp) {
    this.ops.push(op)
  }
  text(text: string, opts: { size?: number; bold?: boolean; color?: [number, number, number]; indent?: number; width?: number } = {}) {
    const size = opts.size ?? 10
    const x = this.left + (opts.indent ?? 0)
    for (const line of wrapText(text, size, opts.width ?? this.right - x, opts.bold)) {
      this.ensure(size * 1.4)
      this.y -= size * 1.4
      this.ops.push({ type: 'text', x, y: this.y, text: line, size, bold: opts.bold, color: opts.color })
    }
  }
  /** one row of cells at fixed x positions; `align: right` cells are anchored at their x */
  row(cells: { x: number; text: string; align?: 'left' | 'right'; bold?: boolean }[], size = 10, color?: [number, number, number]) {
    this.ensure(size * 1.6)
    this.y -= size * 1.6
    for (const c of cells) this.ops.push({ type: 'text', x: c.x, y: this.y, text: c.text, size, bold: c.bold, align: c.align, color })
  }
  rule(color: [number, number, number] = [0.85, 0.85, 0.87]) {
    this.ensure(8)
    this.y -= 6
    this.ops.push({ type: 'line', x1: this.left, y1: this.y, x2: this.right, y2: this.y, color })
  }
  gap(h = 10) {
    this.y -= h
  }
}
