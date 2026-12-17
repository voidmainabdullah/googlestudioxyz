import { create } from 'zustand'
import { api, ApiFailure } from '#/lib/api'
import type { ImportSource } from '#/imports/mapping'
import { uid } from '#/utils/id'
import { MAX_ATTACHMENTS, isVisionKind, sniffMismatch, validateUpload, type FileKind } from './kinds'
import { MAX_TEXT_CHARS, type Extraction } from './types'

/**
 * Files attached to an assistant chat, per scope ('geni' | 'studio'). Everything except PDFs and images is read by the server
 * (/api/attachments) into text and tables; PDFs and images stay here as base64 and travel with the message so Gemini reads
 * them itself. State per file: reading -> ready | error, with a message that says what to do.
 */
export interface Attached {
  id: string
  name: string
  kind: FileKind
  size: number
  status: 'reading' | 'ready' | 'error'
  /** what is happening while status is 'reading' */
  phase?: string
  error?: string
  extraction?: Extraction
  /** base64 of a PDF / image */
  data?: string
  warnings: string[]
}

/** The shape the server's AttachmentList (src/server/attachments.ts) accepts for each attachment. */
export interface AttachmentPayload {
  name: string
  kind: FileKind
  text?: string
  profile?: string
  data?: string
}

const MAX_BINARY = 14 * 1024 * 1024

interface State {
  items: Record<string, Attached[]>
  add: (scope: string, files: File[]) => Promise<void>
  remove: (scope: string, id: string) => void
  clear: (scope: string) => void
}

export function toBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf)
  let bin = ''
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(bin)
}

export const useAttachments = create<State>((set, get) => {
  const patch = (scope: string, id: string, p: Partial<Attached>) => set((s) => ({ items: { ...s.items, [scope]: (s.items[scope] ?? []).map((a) => (a.id === id ? { ...a, ...p } : a)) } }))

  return {
    items: {},
    add: async (scope, files) => {
      for (const file of files) {
        const have = get().items[scope] ?? []
        const id = uid('att')
        const fail = (kind: FileKind | undefined, error: string) =>
          set((s) => ({ items: { ...s.items, [scope]: [...(s.items[scope] ?? []), { id, name: file.name, kind: kind ?? 'txt', size: file.size, status: 'error', error, warnings: [] }] } }))
        if (have.filter((a) => a.status !== 'error').length >= MAX_ATTACHMENTS) {
          fail(undefined, `You can attach up to ${MAX_ATTACHMENTS} files at once. Remove one first.`)
          continue
        }
        const v = validateUpload(file)
        if (!v.ok) {
          fail(undefined, v.message)
          continue
        }
        set((s) => ({ items: { ...s.items, [scope]: [...(s.items[scope] ?? []), { id, name: file.name, kind: v.kind, size: file.size, status: 'reading', phase: isVisionKind(v.kind) ? 'Preparing…' : 'Uploading…', warnings: [] }] } }))
        try {
          if (isVisionKind(v.kind)) {
            const buf = await file.arrayBuffer()
            const mismatch = sniffMismatch(v.kind, new Uint8Array(buf.slice(0, 2048)))
            if (mismatch) throw new Error(mismatch)
            const used = (get().items[scope] ?? []).reduce((n, a) => n + (a.data ? (a.data.length * 3) / 4 : 0), 0)
            if (used + file.size > MAX_BINARY) throw new Error('PDFs and images together are too large for the AI. Remove one first.')
            patch(scope, id, { status: 'ready', phase: undefined, data: toBase64(buf) })
          } else {
            const form = new FormData()
            form.append('file', file, file.name)
            patch(scope, id, { phase: 'Reading the file…' })
            const res = await api<{ extraction: Extraction }>('/api/attachments', { form })
            patch(scope, id, { status: 'ready', phase: undefined, extraction: res.extraction, warnings: res.extraction.warnings })
          }
        } catch (e) {
          const message = e instanceof ApiFailure ? (e.code === 'feature_unavailable' ? 'Attaching files needs the Genius assistant feature, which is not in your plan.' : e.message) : e instanceof Error ? e.message : 'The file could not be read.'
          patch(scope, id, { status: 'error', phase: undefined, error: message })
        }
      }
    },
    remove: (scope, id) => set((s) => ({ items: { ...s.items, [scope]: (s.items[scope] ?? []).filter((a) => a.id !== id) } })),
    clear: (scope) => set((s) => ({ items: { ...s.items, [scope]: [] } })),
  }
})

export const readyOf = (list: Attached[] | undefined) => (list ?? []).filter((a) => a.status === 'ready')

/** What goes to the server with the next message. */
export function toPayload(list: Attached[]): AttachmentPayload[] {
  return readyOf(list).map((a) =>
    a.data
      ? { name: a.name, kind: a.kind, data: a.data }
      : { name: a.name, kind: a.kind, text: (a.extraction?.text ?? '').slice(0, MAX_TEXT_CHARS), profile: a.extraction?.profile || undefined },
  )
}

/** A table of an attached file as an import source: the named table, or the only / largest one. */
export function tableSource(a: Attached, table?: string): ImportSource | null {
  const tables = a.extraction?.tables ?? []
  if (!tables.length) return null
  const t = (table && tables.find((x) => x.name.toLowerCase() === table.toLowerCase())) || [...tables].sort((x, y) => y.rows.length - x.rows.length)[0]
  return { name: tables.length > 1 ? `${a.name} · ${t.name}` : a.name, headers: t.headers, rows: t.rows }
}

/** Find an attached file by the name the model used (exact first, then case-insensitive / partial). */
export function findAttached(list: Attached[], name: string): Attached | undefined {
  const q = name.trim().toLowerCase()
  const ready = readyOf(list)
  return ready.find((a) => a.name === name) ?? ready.find((a) => a.name.toLowerCase() === q) ?? ready.find((a) => a.name.toLowerCase().includes(q) || q.includes(a.name.toLowerCase()))
}

export const hasTables = (a: Attached) => (a.extraction?.tables.length ?? 0) > 0

/** Studio's chat sends text only: the file's text (and table structure), cut to a budget with a visible note when it is cut. */
export function studioText(a: Attached, maxChars: number): { text: string; cut: boolean } {
  const body = a.extraction?.text ?? ''
  const profile = a.extraction?.profile ? `${a.extraction.profile}\n\n` : ''
  const full = `${profile}${body}`
  if (full.length <= maxChars) return { text: full, cut: false }
  return { text: `${full.slice(0, maxChars)}\n[File cut: only the first ${maxChars.toLocaleString('en-US')} of ${full.length.toLocaleString('en-US')} characters are included.]`, cut: true }
}

export const sizeLabel = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${Math.round((n / 1024 / 1024) * 10) / 10} MB`)
