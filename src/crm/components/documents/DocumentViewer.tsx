import { useEffect, useState } from 'react'
import { format } from 'date-fns'
import { Modal } from '#/components/ui/Modal'
import { Button } from '#/components/ui/Button'
import { Field, Input, Select, Textarea } from '#/components/ui/controls'
import { EmptyState, Notice, Spinner, Tabs } from '#/components/ui/misc'
import { getFile } from '#/services/storage/fileStorage'
import { extractDocx } from '#/files/office'
import { extractCsv, extractWorkbook } from '#/files/sheet'
import type { ExtractedTable } from '#/files/types'
import { formatBytes } from '#/utils/fieldTypes'
import { confirmDialog, toast } from '#/utils/toast'
import type { DocItem, Ref } from '../../types'
import { KIND_LABEL, viewerKind } from '../../documents/kinds'
import { deleteDocument, folderPath, updateDocument, useDocStore, useFolderStore } from '../../documents/store'
import { syncLinks } from '../../relations/store'
import { useWsCollection } from '../../persist'
import { useRefsOf } from '../hooks'
import { LinksField } from '../LinksField'
import { DocIcon, downloadDoc } from './DocRow'
import { DOC_CATEGORIES } from './DocumentUploadDialog'

type Content =
  | { state: 'loading' }
  | { state: 'missing' }
  | { state: 'url'; url: string }
  | { state: 'text'; text: string }
  | { state: 'docx'; text: string; tables: ExtractedTable[] }
  | { state: 'sheet'; tables: ExtractedTable[] }
  | { state: 'error'; message: string }

const MAX_TEXT = 400_000

function useContent(doc: DocItem | undefined): Content {
  const [c, setC] = useState<Content>({ state: 'loading' })
  useEffect(() => {
    if (!doc) return
    let live = true
    let url: string | null = null
    setC({ state: 'loading' })
    const kind = viewerKind(doc.name, doc.mime)
    void (async () => {
      const blob = await getFile(doc.fileId)
      if (!live) return
      if (!blob) return setC({ state: 'missing' })
      try {
        if (kind === 'pdf' || kind === 'image') {
          const typed = blob.type ? blob : new Blob([blob], { type: kind === 'pdf' ? 'application/pdf' : doc.mime || 'image/*' })
          url = URL.createObjectURL(typed)
          return setC({ state: 'url', url })
        }
        if (kind === 'text') {
          const text = await blob.text()
          return live && setC({ state: 'text', text: text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}\n\n… (truncated)` : text })
        }
        const bytes = new Uint8Array(await blob.arrayBuffer())
        if (!live) return
        if (kind === 'docx') return setC({ state: 'docx', ...extractDocx(bytes) })
        if (kind === 'sheet') return setC({ state: 'sheet', tables: /\.(csv|tsv)$/i.test(doc.name) ? extractCsv(bytes, doc.name).tables : extractWorkbook(bytes).tables })
        setC({ state: 'error', message: 'This file type cannot be previewed.' })
      } catch (e) {
        if (live) setC({ state: 'error', message: e instanceof Error ? e.message : 'This file could not be read.' })
      }
    })()
    return () => {
      live = false
      if (url) URL.revokeObjectURL(url)
    }
  }, [doc?.id, doc?.fileId]) // eslint-disable-line react-hooks/exhaustive-deps
  return c
}

function TableView({ table }: { table: ExtractedTable }) {
  return (
    <div className="scroll-thin max-h-[60vh] overflow-auto rounded-lg border border-line">
      <table className="w-full border-collapse text-[12px]">
        <thead className="sticky top-0 bg-subtle">
          <tr>{table.headers.map((h, i) => <th key={i} className="border-b border-line px-2 py-1.5 text-left font-medium whitespace-nowrap">{h}</th>)}</tr>
        </thead>
        <tbody>
          {table.rows.slice(0, 1000).map((r, i) => (
            <tr key={i} className="odd:bg-subtle/40">{table.headers.map((_, j) => <td key={j} className="border-b border-line/60 px-2 py-1 whitespace-nowrap">{r[j] ?? ''}</td>)}</tr>
          ))}
        </tbody>
      </table>
      {(table.truncated || table.rows.length > 1000) && <p className="px-2 py-1.5 text-xs text-muted">Showing the first {Math.min(1000, table.rows.length)} of {table.totalRows} rows — download for the full file.</p>}
    </div>
  )
}

function Preview({ doc }: { doc: DocItem }) {
  const c = useContent(doc)
  const [sheet, setSheet] = useState(0)
  const fallback = (msg: string) => (
    <EmptyState icon="FileQuestion" title={msg} description="Download the file to open it on your device." action={<Button icon="Download" onClick={() => void downloadDoc(doc)}>Download</Button>} />
  )
  if (c.state === 'loading') return <div className="flex h-60 items-center justify-center"><Spinner /></div>
  if (c.state === 'missing') return <Notice tone="warning">This file is not stored in this browser. It may have been uploaded on another device or cleared from browser storage.</Notice>
  if (c.state === 'error') return fallback(c.message)
  const kind = viewerKind(doc.name, doc.mime)
  if (c.state === 'url' && kind === 'image') return <div className="flex justify-center rounded-lg bg-subtle p-2"><img src={c.url} alt={doc.name} className="max-h-[65vh] max-w-full object-contain" /></div>
  if (c.state === 'url') return (
    <object data={c.url} type="application/pdf" className="h-[65vh] w-full rounded-lg border border-line" aria-label={doc.name}>
      {fallback('Your browser cannot show PDFs inline.')}
    </object>
  )
  if (c.state === 'text') return <pre className="scroll-thin max-h-[65vh] overflow-auto rounded-lg border border-line bg-subtle p-3 text-[12px] whitespace-pre-wrap">{c.text || '(empty file)'}</pre>
  if (c.state === 'docx') return (
    <div className="scroll-thin max-h-[65vh] space-y-3 overflow-auto rounded-lg border border-line bg-white p-6 text-[13px] leading-relaxed text-neutral-900">
      {c.text ? c.text.split(/\n{2,}|\n/).map((p, i) => (p.trim() ? <p key={i}>{p}</p> : null)) : <p className="text-neutral-500">(no text)</p>}
      {c.tables.map((t, i) => <TableView key={i} table={t} />)}
    </div>
  )
  if (c.state === 'sheet') {
    if (!c.tables.length) return fallback('This spreadsheet has no data.')
    const t = c.tables[Math.min(sheet, c.tables.length - 1)]!
    return (
      <div className="space-y-2">
        {c.tables.length > 1 && <Tabs tabs={c.tables.map((x, i) => ({ id: String(i), label: x.name }))} value={String(sheet)} onChange={(v) => setSheet(Number(v))} />}
        <TableView table={t} />
      </div>
    )
  }
  return fallback('This file type cannot be previewed.')
}

/** Universal document viewer: PDF, images, Word, Excel/CSV and text in the browser; anything else falls back to download. Plus metadata and links. */
export function DocumentViewer({ documentId, onClose }: { documentId: string; onClose: () => void }) {
  const doc = useDocStore((s) => s.items.find((d) => d.id === documentId))
  const folders = useWsCollection(useFolderStore)
  const savedLinks = useRefsOf(doc ? { kind: 'document', id: doc.id } : null, 'record')
  const [editing, setEditing] = useState(false)
  const [name, setName] = useState(doc?.name ?? '')
  const [folderId, setFolderId] = useState(doc?.folderId ?? '')
  const [category, setCategory] = useState(doc?.category ?? '')
  const [tags, setTags] = useState(doc?.tags.join(', ') ?? '')
  const [description, setDescription] = useState(doc?.description ?? '')
  if (!doc) return null
  const kind = viewerKind(doc.name, doc.mime)

  const save = () => {
    if (!name.trim()) return void toast.warning('The document needs a name')
    updateDocument(doc.id, { name: name.trim(), folderId: folderId || undefined, category: category || undefined, tags: tags.split(',').map((t) => t.trim()).filter(Boolean), description: description.trim() || undefined })
    setEditing(false)
    toast.success('Document saved')
  }
  const setLinks = (refs: Ref[]) => syncLinks({ kind: 'document', id: doc.id }, refs)

  return (
    <Modal open onClose={onClose} size="xl" title={doc.name} description={`${KIND_LABEL[kind]} · ${formatBytes(doc.size)} · added ${format(new Date(doc.createdAt), 'MMM d, yyyy')}`}
      footer={
        <>
          <Button variant="ghost" icon="Trash2" className="mr-auto" onClick={async () => { if (await confirmDialog({ title: `Delete ${doc.name}?`, message: 'The file is removed from Documents and from every record it is linked to.', confirmLabel: 'Delete', danger: true })) { deleteDocument(doc.id); onClose() } }}>Delete</Button>
          <Button icon="Download" onClick={() => void downloadDoc(doc)}>Download</Button>
          <Button variant="primary" onClick={onClose}>Done</Button>
        </>
      }>
      <div className="grid gap-5 lg:grid-cols-[1fr_280px]">
        <div className="min-w-0"><Preview doc={doc} /></div>
        <aside className="space-y-3.5 text-[13px]">
          <div className="flex items-center gap-2"><DocIcon doc={doc} size={28} /><span className="font-medium">Details</span>
            {!editing && <Button size="xs" variant="ghost" icon="Pencil" className="ml-auto" onClick={() => setEditing(true)}>Edit</Button>}
          </div>
          {editing ? (
            <>
              <Field label="Name"><Input value={name} onChange={(e) => setName(e.target.value)} /></Field>
              <Field label="Folder">
                <Select value={folderId} onChange={(e) => setFolderId(e.target.value)} searchable>
                  <option value="">Top level</option>
                  {folders.map((f) => <option key={f.id} value={f.id}>{folderPath(folders, f.id).map((x) => x.name).join(' / ')}</option>)}
                </Select>
              </Field>
              <Field label="Category">
                <Select value={category} onChange={(e) => setCategory(e.target.value)}>
                  <option value="">None</option>
                  {DOC_CATEGORIES.map((c) => <option key={c} value={c}>{c[0]!.toUpperCase() + c.slice(1)}</option>)}
                </Select>
              </Field>
              <Field label="Tags" hint="Comma separated"><Input value={tags} onChange={(e) => setTags(e.target.value)} /></Field>
              <Field label="Description"><Textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={3} /></Field>
              <div className="flex gap-2"><Button size="sm" onClick={() => setEditing(false)}>Cancel</Button><Button size="sm" variant="primary" onClick={save}>Save</Button></div>
            </>
          ) : (
            <dl className="grid grid-cols-[80px_1fr] gap-x-2 gap-y-1.5">
              <dt className="text-muted">Folder</dt><dd>{doc.folderId ? folderPath(folders, doc.folderId).map((x) => x.name).join(' / ') || '—' : 'Top level'}</dd>
              <dt className="text-muted">Category</dt><dd>{doc.category ?? '—'}</dd>
              <dt className="text-muted">Tags</dt><dd>{doc.tags.length ? doc.tags.join(', ') : '—'}</dd>
              <dt className="text-muted">Type</dt><dd className="truncate">{doc.mime || KIND_LABEL[kind]}</dd>
              <dt className="text-muted">Updated</dt><dd>{format(new Date(doc.updatedAt), 'MMM d, yyyy HH:mm')}</dd>
              {doc.description && <><dt className="text-muted">Notes</dt><dd className="whitespace-pre-wrap">{doc.description}</dd></>}
            </dl>
          )}
          <LinksField value={savedLinks} onChange={setLinks} />
        </aside>
      </div>
    </Modal>
  )
}
