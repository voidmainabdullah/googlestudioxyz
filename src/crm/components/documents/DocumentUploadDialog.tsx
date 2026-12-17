import { useState } from 'react'
import { Modal } from '#/components/ui/Modal'
import { Button } from '#/components/ui/Button'
import { Dropzone, Field, Input, Select } from '#/components/ui/controls'
import { Spinner } from '#/components/ui/misc'
import { formatBytes } from '#/utils/fieldTypes'
import { toast } from '#/utils/toast'
import type { Ref } from '../../types'
import { MAX_DOC_BYTES, folderPath, updateDocument, uploadDocuments, useFolderStore } from '../../documents/store'
import { useWsCollection } from '../../persist'
import { LinksField } from '../LinksField'

export const DOC_CATEGORIES = ['contract', 'invoice', 'quote', 'proposal', 'receipt', 'report', 'other']

/** Upload one or more files into Documents, optionally into a folder and linked to records. */
export function DocumentUploadDialog({ links: initialLinks, category: initialCategory, folderId: initialFolder, onClose }: { links: Ref[]; category?: string; folderId?: string; onClose: () => void }) {
  const folders = useWsCollection(useFolderStore)
  const [files, setFiles] = useState<File[]>([])
  const [folderId, setFolderId] = useState(initialFolder ?? '')
  const [category, setCategory] = useState(initialCategory ?? '')
  const [tags, setTags] = useState('')
  const [links, setLinks] = useState<Ref[]>(initialLinks)
  const [busy, setBusy] = useState(false)

  const add = (list: File[]) => {
    const big = list.filter((f) => f.size > MAX_DOC_BYTES)
    if (big.length) toast.warning(`${big.length} file${big.length === 1 ? ' is' : 's are'} over ${formatBytes(MAX_DOC_BYTES)}`, big.map((f) => f.name).join(', '))
    setFiles((cur) => [...cur, ...list.filter((f) => f.size <= MAX_DOC_BYTES)])
  }
  const upload = async () => {
    if (!files.length) return void toast.warning('Choose at least one file')
    setBusy(true)
    const done = await uploadDocuments(files, { folderId: folderId || undefined, links, category: category || undefined })
    const tagList = tags.split(',').map((t) => t.trim()).filter(Boolean)
    if (tagList.length) for (const d of done) updateDocument(d.id, { tags: tagList })
    setBusy(false)
    if (done.length) toast.success(`Uploaded ${done.length} file${done.length === 1 ? '' : 's'}`)
    if (done.length < files.length) toast.error('Some files could not be saved', 'Browser storage may be full.')
    onClose()
  }

  return (
    <Modal open onClose={onClose} title="Upload documents"
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" icon="Upload" disabled={busy || !files.length} onClick={() => void upload()}>{busy ? <Spinner size={14} /> : null}Upload{files.length ? ` ${files.length}` : ''}</Button></>}>
      <div className="space-y-3.5">
        <Dropzone multiple onFiles={add} hint={`PDF, images, Word, Excel, text and more — up to ${formatBytes(MAX_DOC_BYTES)} each`} />
        {files.length > 0 && (
          <ul className="divide-y divide-line rounded-lg border border-line text-[13px]">
            {files.map((f, i) => (
              <li key={`${f.name}-${i}`} className="flex items-center gap-2 px-3 py-1.5">
                <span className="min-w-0 flex-1 truncate">{f.name}</span>
                <span className="text-muted">{formatBytes(f.size)}</span>
                <button type="button" className="text-muted hover:text-danger" aria-label={`Remove ${f.name}`} onClick={() => setFiles((cur) => cur.filter((_, j) => j !== i))}>×</button>
              </li>
            ))}
          </ul>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Folder">
            <Select value={folderId} onChange={(e) => setFolderId(e.target.value)} searchable>
              <option value="">All documents (top level)</option>
              {folders.map((f) => <option key={f.id} value={f.id}>{folderPath(folders, f.id).map((x) => x.name).join(' / ')}</option>)}
            </Select>
          </Field>
          <Field label="Category">
            <Select value={category} onChange={(e) => setCategory(e.target.value)}>
              <option value="">None</option>
              {DOC_CATEGORIES.map((c) => <option key={c} value={c}>{c[0]!.toUpperCase() + c.slice(1)}</option>)}
            </Select>
          </Field>
        </div>
        <Field label="Tags" hint="Comma separated"><Input value={tags} onChange={(e) => setTags(e.target.value)} placeholder="signed, 2026" /></Field>
        <LinksField value={links} onChange={setLinks} />
      </div>
    </Modal>
  )
}
