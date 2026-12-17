import { format } from 'date-fns'
import { Download, Eye, Trash2 } from 'lucide-react'
import { Icon } from '#/components/ui/Icon'
import { Badge } from '#/components/ui/misc'
import { formatBytes } from '#/utils/fieldTypes'
import { openStoredFile } from '#/hooks/useFileUrl'
import { toast } from '#/utils/toast'
import type { DocItem } from '../../types'
import { KIND_COLOR, KIND_ICON, viewerKind } from '../../documents/kinds'
import { openCrmDialog } from '../../actions/dialogs'

export function DocIcon({ doc, size = 32 }: { doc: Pick<DocItem, 'name' | 'mime'>; size?: number }) {
  const k = viewerKind(doc.name, doc.mime)
  return (
    <span className="flex shrink-0 items-center justify-center rounded-lg" style={{ width: size, height: size, background: `color-mix(in srgb, ${KIND_COLOR[k]} 14%, transparent)`, color: KIND_COLOR[k] }}>
      <Icon name={KIND_ICON[k]} size={Math.round(size * 0.5)} className="text-current" />
    </span>
  )
}

export async function downloadDoc(d: DocItem) {
  if (!(await openStoredFile(d.fileId, d.name, true))) toast.error('File not found in this browser', 'It may have been uploaded on another device or cleared from browser storage.')
}

/** One document as a row: icon, name, size/date, quick view / download / remove. */
export function DocRow({ doc, onRemove, removeLabel = 'Delete' }: { doc: DocItem; onRemove?: () => void; removeLabel?: string }) {
  return (
    <li className="group flex items-center gap-3 rounded-lg border border-line px-2.5 py-2">
      <button type="button" onClick={() => openCrmDialog({ type: 'viewDocument', documentId: doc.id })} className="flex min-w-0 flex-1 items-center gap-3 text-left">
        <DocIcon doc={doc} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13px] font-medium hover:underline">{doc.name}</span>
          <span className="block text-xs text-muted">{formatBytes(doc.size)} · {format(new Date(doc.createdAt), 'MMM d, yyyy')}</span>
        </span>
        {doc.category && <Badge>{doc.category}</Badge>}
      </button>
      <button type="button" aria-label={`View ${doc.name}`} onClick={() => openCrmDialog({ type: 'viewDocument', documentId: doc.id })} className="rounded p-1.5 text-muted hover:bg-subtle hover:text-fg"><Eye size={14} /></button>
      <button type="button" aria-label={`Download ${doc.name}`} onClick={() => void downloadDoc(doc)} className="rounded p-1.5 text-muted hover:bg-subtle hover:text-fg"><Download size={14} /></button>
      {onRemove && <button type="button" aria-label={`${removeLabel} ${doc.name}`} title={removeLabel} onClick={onRemove} className="rounded p-1.5 text-muted hover:bg-danger/10 hover:text-danger"><Trash2 size={14} /></button>}
    </li>
  )
}
