import { describe, expect, it } from 'vitest'
import { strToU8, zipSync } from 'fflate'
import * as XLSX from 'xlsx'
import { extractFile } from '#/files/extract'
import { chunkText, batchRows, sampleEvenly, scoreChunks, selectRelevant } from '#/files/chunk'
import { detectKind, sniffMismatch, validateUpload, MAX_BYTES } from '#/files/kinds'
import { buildTable, describeTable, inferKind } from '#/files/tables'
import { decodeText, parseDelimited, sniffDelimiter } from '#/files/text'
import { decodeEntities, parseXml, XmlError } from '#/files/xml'
import { ExtractError } from '#/files/types'
import { detectDateOrder, isEmail, isPhone, parseLooseDate, phoneKey } from '#/files/values'

const u8 = strToU8
const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
const docx = (body: string, extra: Record<string, string> = {}) =>
  zipSync({ '[Content_Types].xml': u8('<Types/>'), 'word/document.xml': u8(`<?xml version="1.0"?><w:document ${W}><w:body>${body}</w:body></w:document>`), ...Object.fromEntries(Object.entries(extra).map(([k, v]) => [k, u8(v)])) })
const para = (t: string, style?: string) => `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ''}<w:r><w:t xml:space="preserve">${t}</w:t></w:r></w:p>`

describe('file kinds and validation', () => {
  it('detects every supported extension and rejects the rest', () => {
    const cases: Record<string, string | null> = { 'a.PDF': 'pdf', 'a.docx': 'docx', 'a.doc': 'doc', 'a.xlsx': 'xlsx', 'a.xls': 'xls', 'a.csv': 'csv', 'a.txt': 'txt', 'a.json': 'json', 'a.xml': 'xml', 'a.pptx': 'pptx', 'a.ppt': 'ppt', 'a.png': 'image', 'a.JPG': 'image', 'a.jpeg': 'image', 'a.webp': 'image', 'a.exe': null, 'a.zip': null, noext: null }
    for (const [name, kind] of Object.entries(cases)) expect(detectKind(name)).toBe(kind)
  })
  it('validates size per kind and explains the problem', () => {
    expect(validateUpload({ name: 'a.pdf', size: 1000 })).toMatchObject({ ok: true, kind: 'pdf', mime: 'application/pdf' })
    expect(validateUpload({ name: 'a.png', size: MAX_BYTES.image + 1 })).toMatchObject({ ok: false, code: 'too_large' })
    expect(validateUpload({ name: 'a.exe', size: 10 })).toMatchObject({ ok: false, code: 'unsupported_type' })
    expect(validateUpload({ name: 'a.txt', size: 0 })).toMatchObject({ ok: false, code: 'empty' })
  })
  it('catches files whose content does not match the extension', () => {
    expect(sniffMismatch('pdf', u8('%PDF-1.7\n'))).toBeNull()
    expect(sniffMismatch('pdf', u8('MZ\u0090\u0000'))).toMatch(/not a valid PDF/)
    expect(sniffMismatch('image', new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2]))).toBeNull()
    expect(sniffMismatch('image', u8('GIF89a'))).toMatch(/PNG, JPG or WEBP/)
    expect(sniffMismatch('docx', u8('plain text'))).toMatch(/not a valid DOCX/)
    expect(sniffMismatch('csv', new Uint8Array([97, 0, 1, 2]))).toMatch(/binary/)
    expect(sniffMismatch('csv', u8('a,b\n1,2'))).toBeNull()
  })
  it('refuses to extract a mislabeled or unsupported file with a clear error', () => {
    expect(() => extractFile(u8('hello'), { name: 'x.docx' })).toThrow(/not a valid DOCX/)
    expect(() => extractFile(u8('hello'), { name: 'x.exe' })).toThrow(/not a supported file/)
    expect(() => extractFile(new Uint8Array(0), { name: 'x.txt' })).toThrow(/empty/)
  })
})

describe('text helpers', () => {
  it('decodes UTF-8, BOMs, UTF-16 and falls back to Windows-1252', () => {
    expect(decodeText(new Uint8Array([0xef, 0xbb, 0xbf, 0x68, 0x69]))).toBe('hi')
    expect(decodeText(new Uint8Array([0xff, 0xfe, 0x68, 0x00, 0x69, 0x00]))).toBe('hi')
    expect(decodeText(u8('café'))).toBe('café')
    expect(decodeText(new Uint8Array([0x63, 0x61, 0x66, 0xe9]))).toBe('café')
  })
  it('sniffs the CSV delimiter and handles quotes and embedded newlines', () => {
    expect(sniffDelimiter('a;b;c\n1;2;3')).toBe(';')
    expect(sniffDelimiter('a\tb\n1\t2')).toBe('\t')
    expect(sniffDelimiter('a,b,c\n1,2,3')).toBe(',')
    expect(parseDelimited('name,note\n"Smith, Jo","said ""hi""\nthere"\nLee,ok')).toEqual([['name', 'note'], ['Smith, Jo', 'said "hi"\nthere'], ['Lee', 'ok']])
  })
})

describe('tables', () => {
  it('picks the real header under a title row, makes names unique, drops empty columns', () => {
    const t = buildTable('S', [['Customers 2024', '', ''], ['Name', 'Name', ''], ['Ann', 'A', ''], ['Bob', 'B', '']])
    expect(t?.headers).toEqual(['Name', 'Name (2)'])
    expect(t?.rows).toEqual([['Ann', 'A'], ['Bob', 'B']])
    expect(buildTable('S', [])).toBeNull()
  })
  it('caps rows and reports the real total', () => {
    const rows = [['a'], ...Array.from({ length: 30 }, (_, i) => [String(i)])]
    const t = buildTable('S', rows, { maxRows: 10 })!
    expect(t.rows).toHaveLength(10)
    expect(t.totalRows).toBe(30)
    expect(t.truncated).toBe(true)
  })
  it('infers column kinds and describes a table', () => {
    expect(inferKind(['a@b.co', 'c@d.org'])).toBe('email')
    expect(inferKind(['(415) 555-0100', '+1 415 555 0101'])).toBe('phone')
    expect(inferKind(['12', '3.5', '$1,200'])).toBe('number')
    expect(inferKind(['2024-01-05', '2024-02-10'])).toBe('date')
    expect(inferKind(['hello', 'world'])).toBe('text')
    expect(inferKind(['', ' '])).toBe('empty')
    const d = describeTable(buildTable('People', [['Name', 'Email'], ['Ann', 'ann@x.com'], ['Bob', 'bob@x.com']])!)
    expect(d).toContain('Table “People”: 2 rows, 2 columns')
    expect(d).toContain('Email [email]')
  })
})

describe('value checks', () => {
  it('validates emails strictly', () => {
    expect(isEmail('ann@example.com')).toBe(true)
    for (const bad of ['ann@', '@x.com', 'ann@x', 'a nn@x.com', 'ann@x..com', 'ann@@x.com']) expect(isEmail(bad)).toBe(false)
  })
  it('validates phone numbers and builds a comparable key', () => {
    expect(isPhone('+1 (415) 555-0100')).toBe(true)
    expect(isPhone('415.555.0100 ext 22')).toBe(true)
    expect(isPhone('12345')).toBe(false)
    expect(isPhone('call me')).toBe(false)
    expect(phoneKey('+1 (415) 555-0100')).toBe(phoneKey('415-555-0100'))
  })
  it('reads dates, flags ambiguity, and honours a detected order', () => {
    expect(parseLooseDate('2024-03-05')).toEqual({ date: '2024-03-05', time: undefined, ambiguous: false })
    expect(parseLooseDate('13/03/2024')).toMatchObject({ date: '2024-03-13', ambiguous: false })
    expect(parseLooseDate('03/05/2024')).toMatchObject({ date: '2024-03-05', ambiguous: true })
    expect(parseLooseDate('03/05/2024', 'dmy')).toMatchObject({ date: '2024-05-03', ambiguous: false })
    expect(parseLooseDate('5 Mar 2024')).toMatchObject({ date: '2024-03-05' })
    expect(parseLooseDate('March 5, 2024')).toMatchObject({ date: '2024-03-05' })
    expect(parseLooseDate('2024-03-05 14:30')).toMatchObject({ date: '2024-03-05', time: '14:30' })
    expect(parseLooseDate('2024-02-30')).toBeNull()
    expect(parseLooseDate('not a date')).toBeNull()
    expect(detectDateOrder(['03/05/2024', '25/05/2024'])).toBe('dmy')
    expect(detectDateOrder(['03/05/2024', '05/25/2024'])).toBe('mdy')
    expect(detectDateOrder(['03/05/2024'])).toBe('unknown')
  })
})

describe('XML reader', () => {
  it('parses elements, attributes, CDATA, entities, comments and skips the DOCTYPE', () => {
    const n = parseXml('<?xml version="1.0"?><!DOCTYPE r [<!ENTITY a "boom">]><!-- c --><r id="1" t=\'x &amp; y\'><a>1 &lt; 2</a><b><![CDATA[<raw>]]></b><c/></r>')
    expect(n.tag).toBe('r')
    expect(n.attrs).toEqual({ id: '1', t: 'x & y' })
    expect(n.children.map((c) => [c.tag, c.text])).toEqual([['a', '1 < 2'], ['b', '<raw>'], ['c', '']])
    expect(decodeEntities('&#65;&#x42;&unknown;')).toBe('AB&unknown;')
  })
  it('rejects malformed XML with an XmlError', () => {
    expect(() => parseXml('<a><b></a>')).toThrow(XmlError)
    expect(() => parseXml('<a>')).toThrow(XmlError)
    expect(() => parseXml('')).toThrow(XmlError)
  })
})

describe('DOCX', () => {
  it('extracts headings, paragraphs, lists, tabs and tables', () => {
    const table = '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>Name</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Email</w:t></w:r></w:p></w:tc></w:tr><w:tr><w:tc><w:p><w:r><w:t>Ann</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>ann@x.com</w:t></w:r></w:p></w:tc></w:tr></w:tbl>'
    const body = para('Quarterly report', 'Heading1') + para('Revenue &amp; costs rose.') + '<w:p><w:pPr><w:numPr/></w:pPr><w:r><w:t>First point</w:t></w:r></w:p>' + '<w:p><w:r><w:t>A</w:t></w:r><w:r><w:tab/></w:r><w:r><w:t>B</w:t></w:r></w:p>' + table
    const r = extractFile(docx(body), { name: 'report.docx' })
    expect(r.kind).toBe('docx')
    expect(r.text).toContain('# Quarterly report')
    expect(r.text).toContain('Revenue & costs rose.')
    expect(r.text).toContain('- First point')
    expect(r.text).toContain('A\tB')
    expect(r.tables).toHaveLength(1)
    expect(r.tables[0].headers).toEqual(['Name', 'Email'])
    expect(r.tables[0].rows).toEqual([['Ann', 'ann@x.com']])
    expect(r.vision).toBe(false)
  })
  it('ignores tracked deletions and reads footnotes', () => {
    const body = '<w:p><w:r><w:t>Kept</w:t></w:r><w:del><w:r><w:delText>Removed</w:delText></w:r></w:del></w:p>'
    const fn = `<w:footnotes ${W}><w:footnote w:type="separator" w:id="0"><w:p><w:r><w:t>---</w:t></w:r></w:p></w:footnote><w:footnote w:id="1"><w:p><w:r><w:t>See appendix.</w:t></w:r></w:p></w:footnote></w:footnotes>`
    const r = extractFile(docx(body, { 'word/footnotes.xml': fn }), { name: 'a.docx' })
    expect(r.text).toContain('Kept')
    expect(r.text).not.toContain('Removed')
    expect(r.text).toContain('1. See appendix.')
    expect(r.text).not.toContain('---')
  })
  it('reports a damaged package or a missing document part plainly', () => {
    const bad = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4, 5])
    expect(() => extractFile(bad, { name: 'a.docx' })).toThrow(/could not be opened/)
    expect(() => extractFile(zipSync({ 'other.xml': u8('<a/>') }), { name: 'a.docx' })).toThrow(/word\/document\.xml is missing/)
    expect(() => extractFile(docx(''), { name: 'a.docx' })).toThrow(/no readable text/)
  })
  it('treats a .doc that is really a DOCX package as DOCX', () => {
    const r = extractFile(docx(para('Hello from a mislabeled file')), { name: 'old.doc' })
    expect(r.kind).toBe('docx')
    expect(r.text).toContain('Hello from a mislabeled file')
  })
})

describe('PPTX', () => {
  const P = 'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'
  const slide = (title: string, body: string[], extra = '') => `<p:sld ${P}><p:cSld><p:spTree><p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>${title}</a:t></a:r></a:p></p:txBody></p:sp><p:sp><p:nvSpPr><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr><p:txBody>${body.map((b) => `<a:p><a:r><a:t>${b}</a:t></a:r></a:p>`).join('')}</p:txBody></p:sp>${extra}</p:spTree></p:cSld></p:sld>`
  const deck = (files: Record<string, string>) => zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, u8(v)])))

  it('reads slides in presentation order with titles, tables and speaker notes', () => {
    const tbl = '<p:graphicFrame><a:graphic><a:graphicData><a:tbl><a:tr><a:tc><a:txBody><a:p><a:r><a:t>Plan</a:t></a:r></a:p></a:txBody></a:tc><a:tc><a:txBody><a:p><a:r><a:t>Price</a:t></a:r></a:p></a:txBody></a:tc></a:tr><a:tr><a:tc><a:txBody><a:p><a:r><a:t>Pro</a:t></a:r></a:p></a:txBody></a:tc><a:tc><a:txBody><a:p><a:r><a:t>$20</a:t></a:r></a:p></a:txBody></a:tc></a:tr></a:tbl></a:graphicData></a:graphic></p:graphicFrame>'
    const notes = `<p:notes ${P}><p:cSld><p:spTree><p:sp><p:nvSpPr><p:nvPr><p:ph type="sldImg"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>IMAGE</a:t></a:r></a:p></p:txBody></p:sp><p:sp><p:nvSpPr><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Mention the discount</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:notes>`
    const bytes = deck({
      'ppt/presentation.xml': `<p:presentation ${P}><p:sldIdLst><p:sldId id="256" r:id="rId2"/><p:sldId id="257" r:id="rId1"/></p:sldIdLst></p:presentation>`,
      'ppt/_rels/presentation.xml.rels': '<Relationships><Relationship Id="rId1" Target="slides/slide1.xml"/><Relationship Id="rId2" Target="slides/slide2.xml"/></Relationships>',
      'ppt/slides/slide1.xml': slide('Second in order', ['closing words']),
      'ppt/slides/slide2.xml': slide('First in order', ['Opening point', 'Another point'], tbl),
      'ppt/slides/_rels/slide2.xml.rels': '<Relationships><Relationship Id="rId1" Target="../notesSlides/notesSlide1.xml"/></Relationships>',
      'ppt/notesSlides/notesSlide1.xml': notes,
    })
    const r = extractFile(bytes, { name: 'deck.pptx' })
    expect(r.kind).toBe('pptx')
    expect(r.slides).toBe(2)
    expect(r.text.indexOf('First in order')).toBeLessThan(r.text.indexOf('Second in order'))
    expect(r.text).toContain('## Slide 1\n# First in order')
    expect(r.text).toContain('Opening point')
    expect(r.text).toContain('Speaker notes:\nMention the discount')
    expect(r.text).not.toContain('IMAGE')
    expect(r.tables[0].rows).toEqual([['Pro', '$20']])
  })
  it('falls back to slide file order and rejects a deck without slides', () => {
    const r = extractFile(deck({ 'ppt/slides/slide10.xml': slide('Ten', ['x']), 'ppt/slides/slide2.xml': slide('Two', ['y']) }), { name: 'd.pptx' })
    expect(r.text.indexOf('Two')).toBeLessThan(r.text.indexOf('Ten'))
    expect(() => extractFile(deck({ 'ppt/other.xml': '<a/>' }), { name: 'd.pptx' })).toThrow(/no slides/)
  })
})

describe('spreadsheets', () => {
  const book = (sheets: Record<string, unknown[][]>, bookType: 'xlsx' | 'xls' = 'xlsx') => {
    const wb = XLSX.utils.book_new()
    for (const [name, rows] of Object.entries(sheets)) XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), name)
    return new Uint8Array(XLSX.write(wb, { type: 'array', bookType }))
  }
  it('reads every sheet as a table, for XLSX and legacy XLS', () => {
    for (const type of ['xlsx', 'xls'] as const) {
      const r = extractFile(book({ Customers: [['Name', 'Email'], ['Ann', 'ann@x.com'], ['Bob', 'bob@x.com']], Empty: [], Deals: [['Deal', 'Amount'], ['A', 100]] }, type), { name: `c.${type}` })
      expect(r.kind).toBe(type)
      expect(r.tables.map((t) => t.name)).toEqual(['Customers', 'Deals'])
      expect(r.tables[0].rows).toEqual([['Ann', 'ann@x.com'], ['Bob', 'bob@x.com']])
      expect(r.tables[1].rows).toEqual([['A', '100']])
      expect(r.text).toContain('## Sheet: Customers (2 rows)')
      expect(r.text).toContain('Name\tEmail')
      expect(r.profile).toContain('Email [email]')
    }
  })
  it('writes date cells as yyyy-mm-dd', () => {
    const ws = XLSX.utils.aoa_to_sheet([['Name', 'Joined'], ['Ann', new Date(Date.UTC(2024, 2, 5))]], { cellDates: true })
    ws['B2'].z = 'm/d/yy'
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, ws, 'S')
    const r = extractFile(new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx', cellDates: true })), { name: 'd.xlsx' })
    expect(r.tables[0].rows[0][1]).toBe('2024-03-05')
  })
  it('stops at the row cap and says how many rows there really are', () => {
    const rows: unknown[][] = [['n'], ...Array.from({ length: 5200 }, (_, i) => [i])]
    const r = extractFile(book({ Big: rows }), { name: 'big.xlsx' })
    expect(r.tables[0].rows.length).toBeLessThanOrEqual(5000)
    expect(r.tables[0].totalRows).toBe(5200)
    expect(r.truncated).toBe(true)
    expect(r.warnings.join(' ')).toMatch(/5200 rows/)
  })
  it('explains an empty or damaged workbook', () => {
    expect(() => extractFile(book({ S: [] }), { name: 'e.xlsx' })).toThrow(/no data/)
    expect(() => extractFile(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 9, 9, 9, 9]), { name: 'bad.xlsx' })).toThrow(ExtractError)
  })
  it('reads CSV with BOM, semicolons and quotes; TSV too', () => {
    const r = extractFile(u8('\uFEFFName;City\n"Ann; Jr";Paris\nBob;Rome\n'), { name: 'p.csv' })
    expect(r.tables[0].headers).toEqual(['Name', 'City'])
    expect(r.tables[0].rows).toEqual([['Ann; Jr', 'Paris'], ['Bob', 'Rome']])
    expect(extractFile(u8('a\tb\n1\t2'), { name: 'p.tsv' }).tables[0].rows).toEqual([['1', '2']])
    expect(() => extractFile(u8('   \n  '), { name: 'p.csv' })).toThrow(/no data/)
  })
})

describe('plain text, JSON, XML', () => {
  it('reads TXT as text', () => {
    const r = extractFile(u8('Line one\r\n\r\n\r\n\r\nLine two  \r\n'), { name: 'n.txt' })
    expect(r.text).toBe('Line one\n\nLine two')
    expect(r.tables).toEqual([])
  })
  it('turns a JSON array of objects (or a wrapped one) into a table with dotted columns', () => {
    const arr = extractFile(u8(JSON.stringify([{ name: 'Ann', address: { city: 'Paris' }, tags: ['a', 'b'] }, { name: 'Bob', email: 'b@x.com' }])), { name: 'a.json' })
    expect(arr.tables[0].headers).toEqual(['name', 'address.city', 'tags', 'email'])
    expect(arr.tables[0].rows).toEqual([['Ann', 'Paris', 'a, b', ''], ['Bob', '', '', 'b@x.com']])
    const wrapped = extractFile(u8(JSON.stringify({ customers: [{ n: 1 }, { n: 2 }], meta: { x: 1 } })), { name: 'a.json' })
    expect(wrapped.tables[0].name).toBe('customers')
    const plain = extractFile(u8('{"a":{"b":1}}'), { name: 'a.json' })
    expect(plain.tables).toEqual([])
    expect(plain.text).toContain('"b": 1')
  })
  it('keeps invalid JSON as text with a warning instead of failing', () => {
    const r = extractFile(u8('{"a": 1,}'), { name: 'bad.json' })
    expect(r.text).toContain('{"a": 1,}')
    expect(r.warnings[0]).toMatch(/not valid JSON/)
  })
  it('finds the repeating element in XML and reads attributes as columns', () => {
    const xml = '<customers><customer id="1"><name>Ann</name><email>ann@x.com</email></customer><customer id="2"><name>Bob</name></customer></customers>'
    const r = extractFile(u8(xml), { name: 'c.xml' })
    expect(r.tables[0].name).toBe('customer')
    expect(r.tables[0].headers).toEqual(['@id', 'name', 'email'])
    expect(r.tables[0].rows).toEqual([['1', 'Ann', 'ann@x.com'], ['2', 'Bob', '']])
    expect(r.text).toContain('## Structure')
  })
  it('falls back to tag-stripped text for broken XML', () => {
    const r = extractFile(u8('<a><b>Hello</a> world'), { name: 'x.xml' })
    expect(r.text).toContain('Hello')
    expect(r.text).not.toContain('<b>')
    expect(r.warnings[0]).toMatch(/plain text/)
  })
})

describe('legacy DOC and PPT (best effort)', () => {
  const utf16 = (s: string) => {
    const b = new Uint8Array(s.length * 2)
    for (let i = 0; i < s.length; i++) b[i * 2] = s.charCodeAt(i)
    return b
  }
  const ole = (...parts: Uint8Array[]) => {
    const head = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0, 0])
    const all = [head, ...parts]
    const out = new Uint8Array(all.reduce((n, p) => n + p.length, 0))
    let o = 0
    for (const p of all) (out.set(p, o), (o += p.length))
    return out
  }
  it('recovers prose from 8-bit and UTF-16 runs and drops font / style names', () => {
    const doc = ole(u8('\u0001\u0002Times New Roman\u0000Heading 1\u0000'), utf16('The quarterly review shows steady growth across all regions this year.'), new Uint8Array([0, 0, 1]), u8('Payment terms are net thirty days from the invoice date, no exceptions.'))
    const r = extractFile(doc, { name: 'old.doc' })
    expect(r.kind).toBe('doc')
    expect(r.text).toContain('quarterly review shows steady growth')
    expect(r.text).toContain('Payment terms are net thirty days')
    expect(r.text).not.toContain('Times New Roman')
    expect(r.warnings[0]).toMatch(/best-effort.*DOCX/)
  })
  it('asks to convert when nothing readable is found', () => {
    expect(() => extractFile(ole(new Uint8Array(500).fill(7)), { name: 'old.doc' })).toThrow(/Save As DOCX/)
    expect(() => extractFile(ole(new Uint8Array(500).fill(7)), { name: 'old.ppt' })).toThrow(/Save As PPTX/)
  })
  it('reads short slide titles from a legacy PPT', () => {
    const r = extractFile(ole(utf16('Welcome to the product launch'), new Uint8Array([0, 0]), utf16('Pricing and packaging overview'), new Uint8Array([0, 0]), utf16('Next steps for the sales team')), { name: 'old.ppt' })
    expect(r.text).toContain('Welcome to the product launch')
    expect(r.text).toContain('Pricing and packaging overview')
  })
})

describe('PDF and images', () => {
  it('are not parsed here: they are flagged for the model to read natively', () => {
    const pdf = extractFile(u8('%PDF-1.4\n1 0 obj\n'), { name: 'a.pdf' })
    expect(pdf).toMatchObject({ kind: 'pdf', vision: true, mime: 'application/pdf', text: '' })
    const png = extractFile(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]), { name: 'a.png' })
    expect(png).toMatchObject({ kind: 'image', vision: true, mime: 'image/png' })
    expect(extractFile(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), { name: 'a.jpeg' }).mime).toBe('image/jpeg')
    const webp = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50])
    expect(extractFile(webp, { name: 'a.webp' }).mime).toBe('image/webp')
  })
})

describe('chunking and relevance', () => {
  it('splits on paragraphs within the size and loses no text', () => {
    const paras = Array.from({ length: 40 }, (_, i) => `Paragraph ${i} ${'word '.repeat(40)}`.trim())
    const chunks = chunkText(paras.join('\n\n'), 1000)
    expect(chunks.length).toBeGreaterThan(5)
    for (const c of chunks) expect(c.length).toBeLessThanOrEqual(1000)
    expect(chunks.join('\n\n')).toBe(paras.join('\n\n'))
    expect(chunkText('short', 1000)).toEqual(['short'])
    expect(chunkText('   ', 1000)).toEqual([])
  })
  it('keeps a table header on every piece of a long table', () => {
    const lines = ['## Sheet: S (300 rows)', 'Name\tEmail', ...Array.from({ length: 300 }, (_, i) => `Person ${i}\tp${i}@example.com`)]
    const chunks = chunkText(lines.join('\n'), 1500)
    expect(chunks.length).toBeGreaterThan(3)
    for (const c of chunks) {
      expect(c.length).toBeLessThanOrEqual(1500)
      expect(c.startsWith('## Sheet: S (300 rows)\nName\tEmail\n')).toBe(true)
    }
    const rows = chunks.flatMap((c) => c.split('\n').slice(2))
    expect(rows).toEqual(lines.slice(2))
  })
  it('hard-splits one enormous line', () => {
    const chunks = chunkText('x'.repeat(5000), 1000)
    expect(chunks.every((c) => c.length <= 1000)).toBe(true)
    expect(chunks.join('')).toBe('x'.repeat(5000))
  })
  it('batches rows and samples evenly', () => {
    expect(batchRows([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]])
    expect(sampleEvenly([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 4)).toEqual([1, 4, 7, 10])
    expect(sampleEvenly([1, 2], 5)).toEqual([1, 2])
  })
  it('ranks chunks by relevance to the question and returns them in document order', () => {
    const chunks = ['Our refund policy allows returns within 30 days.', 'The office is in Lisbon and has a garden.', 'Shipping takes five days; refund requests need an order number.', 'Weather is nice.']
    const s = scoreChunks(chunks, 'what is the refund policy for returns?')
    expect(s[0]).toBeGreaterThan(s[2])
    expect(s[2]).toBeGreaterThan(s[1])
    expect(s[3]).toBe(0)
    expect(selectRelevant(chunks, 'refund', 10_000).map((c) => c.index)).toEqual([0, 2])
    expect(selectRelevant(chunks, 'refund', 60).map((c) => c.index)).toEqual([0])
    expect(selectRelevant(chunks, 'zzz', 1000)).toEqual([])
  })
})
