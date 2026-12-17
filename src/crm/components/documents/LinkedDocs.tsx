import { useMemo, useState } from 'react'
import { Dropzone } from '#/components/ui/controls'
import { confirmDialog, toast } from '#/utils/toast'
import type { Ref } from '../../types'
import { useWsCollection } from '../../persist'
import { useDocStore, uploadDocuments } from '../../documents/store'
import { dissociate } from '../../relations/store'
import { useIdsLinkedTo } from '../hooks'
import { DocRow } from './DocRow'

/** Documents linked to one or more refs, with upload (new files are linked to the first ref). */
export function LinkedDocs({ refs, uploadLinks, unlinkRefs, category, emptyText = 'No documents yet.', canUpload = true }: { refs: Ref[]; uploadLinks?: Ref[]; /** what "Remove link" detaches from (default: all refs) */ unlinkRefs?: Ref[]; category?: string; emptyText?: string; canUpload?: boolean }) {
  const docs = useWsCollection(useDocStore)
  const ids = useIdsLinkedTo(refs, 'document')
  const list = useMemo(() => docs.filter((d) => ids.has(d.id)).sort((a, b) => b.createdAt.localeCompare(a.createdAt)), [docs, ids])
  const [busy, setBusy] = useState(false)
  const upload = async (files: File[]) => {
    setBusy(true)
    const out = await uploadDocuments(files, { links: uploadLinks ?? refs.slice(0, 1), category })
    setBusy(false)
    if (out.length) toast.success(out.length === 1 ? 'Document added' : `${out.length} documents added`)
  }
  const unlink = async (docId: string, name: string) => {
    if (!(await confirmDialog({ title: 'Remove from this record?', message: `"${name}" stays in Documents; only the link is removed.`, confirmLabel: 'Remove link' }))) return
    for (const r of unlinkRefs ?? refs) dissociate({ kind: 'document', id: docId }, r)
  }
  return (
    <div className="space-y-2">
      {canUpload && <Dropzone compact multiple disabled={busy} aria-label="Upload documents" title={busy ? 'Uploading…' : 'Drop files or click to upload'} hint="PDF, images, Word, Excel, text — up to 50 MB each" onFiles={(fs) => void upload(fs)} />}
      {list.length === 0 ? <p className="py-2 text-[13px] text-muted">{emptyText}</p> : <ul className="space-y-1.5">{list.map((d) => <DocRow key={d.id} doc={d} removeLabel="Remove link" onRemove={() => void unlink(d.id, d.name)} />)}</ul>}
    </div>
  )
}
