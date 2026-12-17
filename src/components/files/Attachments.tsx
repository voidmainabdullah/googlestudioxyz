import { useRef, useState, type DragEvent } from 'react'
import { CircleAlert, FileCode, FileJson, FileSpreadsheet, FileText, Image as ImageIcon, Paperclip, Presentation, Table2, X } from 'lucide-react'
import { hasTables, sizeLabel, tableSource, useAttachments, type Attached } from '#/files/attachStore'
import { ACCEPT_ATTR, type FileKind } from '#/files/kinds'
import { useImportAssistant } from '#/stores/importAssistantStore'
import { Spinner } from '#/components/ui/misc'
import { cn } from '#/utils/id'

const KIND_ICON: Record<FileKind, typeof FileText> = {
  pdf: FileText,
  doc: FileText,
  docx: FileText,
  txt: FileText,
  xls: FileSpreadsheet,
  xlsx: FileSpreadsheet,
  csv: FileSpreadsheet,
  json: FileJson,
  xml: FileCode,
  ppt: Presentation,
  pptx: Presentation,
  image: ImageIcon,
}

export const EMPTY: Attached[] = []

/** Drag-and-drop for a whole area: `over` is true while a file is held above it. */
export function useFileDrop(scope: string, disabled?: boolean) {
  const [over, setOver] = useState(false)
  const depth = useRef(0)
  const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes('Files')
  return {
    over: over && !disabled,
    handlers: {
      onDragEnter: (e: DragEvent) => {
        if (!hasFiles(e)) return
        e.preventDefault()
        depth.current++
        setOver(true)
      },
      onDragOver: (e: DragEvent) => {
        if (!hasFiles(e)) return
        e.preventDefault()
        e.dataTransfer.dropEffect = disabled ? 'none' : 'copy'
      },
      onDragLeave: (e: DragEvent) => {
        if (!hasFiles(e)) return
        depth.current = Math.max(0, depth.current - 1)
        if (!depth.current) setOver(false)
      },
      onDrop: (e: DragEvent) => {
        if (!hasFiles(e)) return
        e.preventDefault()
        depth.current = 0
        setOver(false)
        if (!disabled) void useAttachments.getState().add(scope, Array.from(e.dataTransfer.files))
      },
    },
  }
}

export function AttachButton({ scope, disabled, className }: { scope: string; disabled?: boolean; className?: string }) {
  const input = useRef<HTMLInputElement>(null)
  return (
    <>
      <input
        ref={input}
        type="file"
        multiple
        accept={ACCEPT_ATTR}
        className="sr-only"
        tabIndex={-1}
        aria-hidden
        data-testid="attach-input"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? [])
          e.target.value = ''
          if (files.length) void useAttachments.getState().add(scope, files)
        }}
      />
      <button
        type="button"
        aria-label="Attach a file"
        title="Attach a file: PDF, Word, Excel, CSV, text, JSON, XML, PowerPoint or an image"
        disabled={disabled}
        onClick={() => input.current?.click()}
        className={cn('grid size-7 shrink-0 place-items-center rounded-lg text-muted transition hover:bg-subtle hover:text-fg disabled:opacity-40', className)}
      >
        <Paperclip size={15} />
      </button>
    </>
  )
}

/** The files in the chat: one chip each with its state (reading, ready, or the reason it failed). */
export function AttachmentChips({ scope, items, locked }: { scope: string; items: Attached[]; locked?: boolean }) {
  if (!items.length) return null
  const remove = useAttachments.getState().remove
  return (
    <ul className="mb-2 space-y-1.5" aria-label="Attached files">
      {items.map((a) => {
        const Icon = KIND_ICON[a.kind]
        return (
          <li key={a.id} className={cn('rounded-lg border bg-surface px-2 py-1.5 text-[12.5px]', a.status === 'error' ? 'border-danger/50' : 'border-line')} data-status={a.status}>
            <div className="flex items-center gap-2">
              <span className={cn('grid size-6 shrink-0 place-items-center rounded-md bg-subtle', a.status === 'error' ? 'text-danger' : 'text-link')}>
                {a.status === 'reading' ? <Spinner size={13} /> : a.status === 'error' ? <CircleAlert size={13} /> : <Icon size={13} />}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">{a.name}</span>
                <span className="block truncate text-[11px] text-muted" role={a.status === 'error' ? 'alert' : 'status'}>
                  {a.status === 'reading' ? a.phase ?? 'Reading…' : a.status === 'error' ? a.error : summaryOf(a)}
                </span>
              </span>
              {a.status === 'ready' && hasTables(a) && !locked && (
                <button
                  type="button"
                  title="Load this table into a module"
                  onClick={() => {
                    const source = tableSource(a)
                    if (source) useImportAssistant.getState().open({ source, origin: 'file' })
                  }}
                  className="flex h-6 shrink-0 items-center gap-1 rounded-md px-1.5 text-[11px] font-medium text-link hover:bg-subtle"
                >
                  <Table2 size={12} /> Import
                </button>
              )}
              <button type="button" aria-label={`Remove ${a.name}`} onClick={() => remove(scope, a.id)} className="grid size-6 shrink-0 place-items-center rounded-md text-muted hover:bg-subtle hover:text-fg">
                <X size={12} />
              </button>
            </div>
            {a.status === 'reading' && <div className="mt-1.5 h-0.5 overflow-hidden rounded bg-subtle"><div className="h-full w-1/3 animate-[geni-slide_1.1s_ease-in-out_infinite] rounded bg-primary" /></div>}
            {a.status === 'ready' && a.warnings.length > 0 && <p className="mt-1 text-[11px] text-muted">{a.warnings[0]}</p>}
          </li>
        )
      })}
    </ul>
  )
}

function summaryOf(a: Attached): string {
  const e = a.extraction
  if (!e) return `${sizeLabel(a.size)} · ready for the AI to read`
  const t = e.tables.reduce((n, x) => n + x.totalRows, 0)
  const parts = [sizeLabel(a.size)]
  if (e.tables.length) parts.push(`${t.toLocaleString('en-US')} row${t === 1 ? '' : 's'} in ${e.tables.length} table${e.tables.length === 1 ? '' : 's'}`)
  else parts.push(`${e.text.length.toLocaleString('en-US')} characters`)
  if (e.slides) parts.push(`${e.slides} slides`)
  return `${parts.join(' · ')} · ready`
}

/** Shown over the chat while a file is dragged above it. */
export function DropOverlay({ show }: { show: boolean }) {
  if (!show) return null
  return (
    <div className="pointer-events-none absolute inset-0 z-10 grid place-items-center rounded-2xl border-2 border-dashed border-primary bg-surface/90 text-center" aria-hidden>
      <div>
        <Paperclip size={22} className="mx-auto text-link" />
        <p className="mt-1.5 text-[13px] font-medium">Drop files to attach</p>
        <p className="text-[11px] text-muted">PDF, Word, Excel, CSV, text, JSON, XML, PowerPoint, images</p>
      </div>
    </div>
  )
}
