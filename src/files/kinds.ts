/**
 * Which files the assistants can read, and the limits. Pure and isomorphic: the browser uses it to reject a file before
 * uploading it, the Worker uses it again (never trust the client) before parsing anything.
 */
export const FILE_KINDS = ['pdf', 'image', 'docx', 'doc', 'xlsx', 'xls', 'csv', 'txt', 'json', 'xml', 'pptx', 'ppt'] as const
export type FileKind = (typeof FILE_KINDS)[number]

const EXT_KIND: Record<string, FileKind> = {
  pdf: 'pdf',
  doc: 'doc',
  docx: 'docx',
  xls: 'xls',
  xlsx: 'xlsx',
  csv: 'csv',
  tsv: 'csv',
  txt: 'txt',
  md: 'txt',
  json: 'json',
  xml: 'xml',
  ppt: 'ppt',
  pptx: 'pptx',
  png: 'image',
  jpg: 'image',
  jpeg: 'image',
  webp: 'image',
}

const IMAGE_MIME: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' }

export const ACCEPT_ATTR = '.pdf,.doc,.docx,.xls,.xlsx,.csv,.tsv,.txt,.md,.json,.xml,.ppt,.pptx,.png,.jpg,.jpeg,.webp'
export const KIND_LABEL: Record<FileKind, string> = {
  pdf: 'PDF',
  image: 'Image',
  docx: 'Word document',
  doc: 'Word document (legacy)',
  xlsx: 'Excel workbook',
  xls: 'Excel workbook (legacy)',
  csv: 'CSV',
  txt: 'Text',
  json: 'JSON',
  xml: 'XML',
  pptx: 'PowerPoint',
  ppt: 'PowerPoint (legacy)',
}

const MB = 1024 * 1024
/** Per-kind upload ceilings. PDFs and images travel to Gemini inline (base64), so they get the tightest ones. */
export const MAX_BYTES: Record<FileKind, number> = {
  pdf: 8 * MB,
  image: 5 * MB,
  docx: 10 * MB,
  doc: 10 * MB,
  xlsx: 8 * MB,
  xls: 8 * MB,
  csv: 8 * MB,
  txt: 4 * MB,
  json: 8 * MB,
  xml: 8 * MB,
  pptx: 12 * MB,
  ppt: 12 * MB,
}
/** The largest any upload can be: the route refuses a bigger request before reading it. */
export const MAX_UPLOAD_BYTES = Math.max(...Object.values(MAX_BYTES))

export const MAX_ATTACHMENTS = 4
/** The model reads PDFs and images natively; everything else is turned into text first. */
export const isVisionKind = (k: FileKind) => k === 'pdf' || k === 'image'
export const isLegacyKind = (k: FileKind) => k === 'doc' || k === 'ppt'

export function extOf(name: string): string {
  const i = name.lastIndexOf('.')
  return i < 0 ? '' : name.slice(i + 1).toLowerCase()
}

export function detectKind(name: string): FileKind | null {
  return EXT_KIND[extOf(name)] ?? null
}

export function mimeFor(kind: FileKind, name: string): string {
  switch (kind) {
    case 'pdf': return 'application/pdf'
    case 'image': return IMAGE_MIME[extOf(name)] ?? 'image/png'
    case 'docx': return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    case 'doc': return 'application/msword'
    case 'xlsx': return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    case 'xls': return 'application/vnd.ms-excel'
    case 'csv': return 'text/csv'
    case 'txt': return 'text/plain'
    case 'json': return 'application/json'
    case 'xml': return 'application/xml'
    case 'pptx': return 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
    case 'ppt': return 'application/vnd.ms-powerpoint'
  }
}

export type Validation = { ok: true; kind: FileKind; mime: string } | { ok: false; code: 'unsupported_type' | 'too_large' | 'empty'; message: string }

const fmtMb = (n: number) => `${Math.round((n / MB) * 10) / 10} MB`

/** Type and size checks by name and size alone (cheap enough for the browser, run again on the server). */
export function validateUpload(f: { name: string; size: number }): Validation {
  const kind = detectKind(f.name)
  if (!kind) return { ok: false, code: 'unsupported_type', message: `“${f.name}” is not a supported file. Use PDF, Word, Excel, CSV, text, JSON, XML, PowerPoint or an image (PNG, JPG, WEBP).` }
  if (f.size <= 0) return { ok: false, code: 'empty', message: `“${f.name}” is empty.` }
  if (f.size > MAX_BYTES[kind]) return { ok: false, code: 'too_large', message: `“${f.name}” is ${fmtMb(f.size)}; ${KIND_LABEL[kind]} files can be up to ${fmtMb(MAX_BYTES[kind])}.` }
  return { ok: true, kind, mime: mimeFor(kind, f.name) }
}

const startsWith = (b: Uint8Array, sig: number[], at = 0) => sig.every((v, i) => b[at + i] === v)

/** Does the content look like what the extension claims? A renamed .exe must not reach a parser. Returns a message when it does not. */
export function sniffMismatch(kind: FileKind, bytes: Uint8Array): string | null {
  const zip = startsWith(bytes, [0x50, 0x4b, 0x03, 0x04])
  const ole = startsWith(bytes, [0xd0, 0xcf, 0x11, 0xe0])
  switch (kind) {
    case 'pdf': {
      // the spec lets "%PDF-" sit anywhere in the first 1024 bytes
      const end = Math.min(bytes.length - 4, 1024)
      for (let i = 0; i <= end; i++) if (startsWith(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d], i)) return null
      return 'This file is not a valid PDF.'
    }
    case 'image': {
      const png = startsWith(bytes, [0x89, 0x50, 0x4e, 0x47])
      const jpg = startsWith(bytes, [0xff, 0xd8, 0xff])
      const webp = startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8)
      return png || jpg || webp ? null : 'This file is not a valid PNG, JPG or WEBP image.'
    }
    case 'docx': return zip ? null : 'This file is not a valid DOCX (it is not a zip package). If it is an old .doc, save it as .docx.'
    case 'pptx': return zip ? null : 'This file is not a valid PPTX (it is not a zip package). If it is an old .ppt, save it as .pptx.'
    case 'xlsx': return zip || ole ? null : 'This file is not a valid XLSX workbook.'
    case 'doc':
    case 'ppt': return ole || zip ? null : `This file is not a valid ${kind.toUpperCase()} document.`
    case 'xls': return null // SheetJS also reads HTML / text exports saved as .xls
    case 'csv':
    case 'txt':
    case 'json':
    case 'xml': {
      const head = bytes.subarray(0, 4096)
      // text never contains NUL bytes (UTF-16 text is told apart by its byte-order mark)
      const utf16 = (head[0] === 0xff && head[1] === 0xfe) || (head[0] === 0xfe && head[1] === 0xff)
      return !utf16 && head.includes(0) ? `This does not look like a ${kind.toUpperCase()} text file (it contains binary data).` : null
    }
  }
}
