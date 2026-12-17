import type { FileKind } from './kinds'

export interface ExtractedTable {
  name: string
  headers: string[]
  rows: string[][]
  /** rows in the source (rows.length can be less when truncated) */
  totalRows: number
  truncated: boolean
}

/** What reading one file produced. Everything is plain data so it crosses the API boundary as JSON. */
export interface Extraction {
  kind: FileKind
  name: string
  size: number
  mime: string
  /** readable text (spreadsheets as tab-separated rows), capped at MAX_TEXT_CHARS */
  text: string
  tables: ExtractedTable[]
  /** a short description of each table: columns, fill rate, sample values. Cheap context for the model. */
  profile: string
  pages?: number
  sheets?: number
  slides?: number
  truncated: boolean
  warnings: string[]
  /** PDFs and images are not turned into text here: the model reads the file itself */
  vision: boolean
}

export const MAX_TEXT_CHARS = 250_000
export const MAX_TABLE_ROWS = 5_000
export const MAX_TABLE_CELLS = 250_000
export const MAX_SHEETS = 12

export class ExtractError extends Error {
  constructor(
    public code: 'corrupt' | 'unsupported' | 'empty' | 'encrypted' | 'too_complex',
    message: string,
  ) {
    super(message)
  }
}
