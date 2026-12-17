import { useMemo, useState } from 'react'
import { format } from 'date-fns'
import { ChevronRight, Folder, FolderPlus } from 'lucide-react'
import { usePerms } from '#/hooks/useData'
import { Page } from '#/components/layout/Page'
import { Button } from '#/components/ui/Button'
import { SearchInput, Select } from '#/components/ui/controls'
import { EmptyState, PageHeader, Segmented } from '#/components/ui/misc'
import { Menu } from '#/components/ui/Popover'
import { formatBytes } from '#/utils/fieldTypes'
import { cn } from '#/utils/id'
import { confirmDialog, promptDialog, toast } from '#/utils/toast'
import type { DocItem, Ref } from '../types'
import { KIND_LABEL, viewerKind, type ViewerKind } from '../documents/kinds'
import { createFolder, deleteDocument, deleteFolder, folderPath, renameFolder, updateDocument, useDocStore, useFolderStore } from '../documents/store'
import { useWsCollection } from '../persist'
import { openCrmDialog } from '../actions/dialogs'
import { useRefsOf } from '../components/hooks'
import { RecordChip } from '../components/RecordChip'
import { DocIcon, downloadDoc } from '../components/documents/DocRow'
import { DOC_CATEGORIES } from '../components/documents/DocumentUploadDialog'

const ROOT = '__root'

function DocLinks({ id }: { id: string }) {
  const ref = useMemo<Ref>(() => ({ kind: 'document', id }), [id])
  const recs = useRefsOf(ref, 'record')
  return recs.length ? <span className="flex flex-wrap gap-1" onClick={(e) => e.stopPropagation()}>{recs.slice(0, 3).map((r) => <RecordChip key={r.id} recordId={r.id} />)}</span> : <span className="text-xs text-muted">—</span>
}

/** Every document of the workspace: folders, search and filters, rename / move / delete, and the universal viewer. */
export function DocumentsPage() {
  const docs = useWsCollection(useDocStore)
  const folders = useWsCollection(useFolderStore)
  const perms = usePerms()
  const canEdit = perms.can('editRecords')
  const canDelete = perms.can('deleteRecords')
  const [folder, setFolder] = useState<string>(ROOT)
  const [q, setQ] = useState('')
  const [kind, setKind] = useState<ViewerKind | 'all'>('all')
  const [category, setCategory] = useState('all')
  const [layout, setLayout] = useState<'list' | 'gallery'>('list')

  const searching = !!q.trim() || kind !== 'all' || category !== 'all'
  const folderId = folder === ROOT ? undefined : folder
  const subfolders = searching ? [] : folders.filter((f) => (f.parentId ?? undefined) === folderId).sort((a, b) => a.name.localeCompare(b.name))
  const shown = docs
    .filter((d) => (searching ? true : (d.folderId ?? undefined) === folderId))
    .filter((d) => !q.trim() || `${d.name} ${d.description ?? ''} ${d.tags.join(' ')}`.toLowerCase().includes(q.trim().toLowerCase()))
    .filter((d) => kind === 'all' || viewerKind(d.name, d.mime) === kind)
    .filter((d) => category === 'all' || d.category === category)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  const crumbs = folderPath(folders, folderId)

  const newFolder = async () => {
    const name = await promptDialog({ title: 'New folder', label: 'Folder name', confirmLabel: 'Create' })
    if (name?.trim()) createFolder(name, folderId)
  }
  const rename = async (d: DocItem) => {
    const name = await promptDialog({ title: 'Rename document', label: 'Name', initial: d.name, confirmLabel: 'Rename' })
    if (name?.trim()) updateDocument(d.id, { name: name.trim() })
  }
  const remove = async (d: DocItem) => {
    if (!(await confirmDialog({ title: `Delete “${d.name}”?`, message: 'The file is removed from this browser and unlinked from every record.', confirmLabel: 'Delete', danger: true }))) return
    deleteDocument(d.id)
    toast.success('Document deleted', d.name)
  }
  const docMenu = (d: DocItem) => [
    { label: 'View', icon: 'Eye', onClick: () => openCrmDialog({ type: 'viewDocument', documentId: d.id }) },
    { label: 'Download', icon: 'Download', onClick: () => void downloadDoc(d) },
    ...(canEdit ? [
      { label: 'Rename', icon: 'Pencil', onClick: () => void rename(d) },
      { divider: true },
      { label: 'Move to top level', icon: 'Folder', disabled: !d.folderId, onClick: () => updateDocument(d.id, { folderId: undefined }) },
      ...folders.filter((f) => f.id !== d.folderId).map((f) => ({ label: `Move to ${folderPath(folders, f.id).map((x) => x.name).join(' / ')}`, icon: 'Folder', onClick: () => updateDocument(d.id, { folderId: f.id }) })),
    ] : []),
    ...(canDelete ? [{ divider: true }, { label: 'Delete', icon: 'Trash2', danger: true, onClick: () => void remove(d) }] : []),
  ]

  return (
    <Page title="Documents">
      <PageHeader title="Documents" icon="Folder" description="Upload, organise and preview files. Documents attached to contacts, companies, deals, invoices and contracts all live here."
        actions={<>{canEdit && <Button icon="FolderPlus" onClick={() => void newFolder()}>New folder</Button>}{canEdit && <Button variant="primary" icon="Upload" onClick={() => openCrmDialog({ type: 'document', links: [], folderId })}>Upload</Button>}</>} />
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <SearchInput value={q} onChange={setQ} placeholder="Search name, tags, description…" className="w-full max-w-xs" />
        <Select value={kind} onChange={(e) => setKind(e.target.value as ViewerKind | 'all')} className="w-36" aria-label="File type">
          <option value="all">All types</option>
          {(Object.keys(KIND_LABEL) as ViewerKind[]).map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
        </Select>
        <Select value={category} onChange={(e) => setCategory(e.target.value)} className="w-36" aria-label="Category">
          <option value="all">All categories</option>
          {DOC_CATEGORIES.map((c) => <option key={c} value={c}>{c.charAt(0).toUpperCase() + c.slice(1)}</option>)}
        </Select>
        <span className="ml-auto"><Segmented value={layout} onChange={setLayout} options={[{ id: 'list', label: 'List', icon: 'LayoutList' }, { id: 'gallery', label: 'Gallery', icon: 'LayoutGrid' }]} /></span>
      </div>
      {!searching && (
        <nav aria-label="Folder" className="mb-3 flex flex-wrap items-center gap-1 text-[13px]">
          <button type="button" onClick={() => setFolder(ROOT)} className={cn('rounded px-1.5 py-0.5 hover:bg-subtle', !folderId && 'font-semibold')}>All documents</button>
          {crumbs.map((c) => (
            <span key={c.id} className="inline-flex items-center gap-1">
              <ChevronRight size={13} className="text-muted" />
              <button type="button" onClick={() => setFolder(c.id)} className={cn('rounded px-1.5 py-0.5 hover:bg-subtle', c.id === folderId && 'font-semibold')}>{c.name}</button>
            </span>
          ))}
          {folderId && canEdit && (
            <Menu align="left" width={180} items={[
              { label: 'Rename folder', icon: 'Pencil', onClick: async () => { const cur = folders.find((f) => f.id === folderId); const n = await promptDialog({ title: 'Rename folder', label: 'Name', initial: cur?.name, confirmLabel: 'Rename' }); if (n?.trim()) renameFolder(folderId, n.trim()) } },
              { label: 'Delete folder', icon: 'Trash2', danger: true, onClick: async () => { if (await confirmDialog({ title: 'Delete this folder?', message: 'Its documents and sub-folders move up one level; nothing is deleted.', confirmLabel: 'Delete folder', danger: true })) { const parent = folders.find((f) => f.id === folderId)?.parentId; deleteFolder(folderId); setFolder(parent ?? ROOT) } } },
            ]} trigger={({ toggle, ref }) => <Button ref={ref} size="xs" variant="ghost" icon="Settings2" onClick={toggle} aria-label="Folder options" />} />
          )}
        </nav>
      )}
      {subfolders.length > 0 && (
        <div className="mb-3 grid gap-2 sm:grid-cols-3 lg:grid-cols-5">
          {subfolders.map((f) => (
            <button key={f.id} type="button" onClick={() => setFolder(f.id)} className="flex items-center gap-2 rounded-xl border border-line bg-surface px-3 py-2.5 text-left text-[13px] hover:border-line-strong">
              <Folder size={16} className="text-warning" />
              <span className="min-w-0 flex-1 truncate font-medium">{f.name}</span>
              <span className="text-xs text-muted">{docs.filter((d) => d.folderId === f.id).length}</span>
            </button>
          ))}
        </div>
      )}
      {shown.length === 0 ? (
        <EmptyState icon="Folder" title={searching ? 'No documents match' : docs.length ? 'This folder is empty' : 'No documents yet'} description="Upload PDFs, images, Word, Excel or text files. They open in the built-in viewer." action={canEdit && !searching ? <span className="flex gap-2"><Button icon="Upload" onClick={() => openCrmDialog({ type: 'document', links: [], folderId })}>Upload</Button>{!subfolders.length && <Button variant="ghost" iconRight={<FolderPlus size={14} />} onClick={() => void newFolder()}>New folder</Button>}</span> : undefined} />
      ) : layout === 'gallery' ? (
        <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {shown.map((d) => (
            <li key={d.id} className="group relative rounded-xl border border-line bg-surface p-3 hover:border-line-strong">
              <button type="button" onClick={() => openCrmDialog({ type: 'viewDocument', documentId: d.id })} className="flex w-full flex-col items-center gap-2 text-center">
                <DocIcon doc={d} size={56} />
                <span className="w-full truncate text-[13px] font-medium">{d.name}</span>
                <span className="text-xs text-muted">{KIND_LABEL[viewerKind(d.name, d.mime)]} · {formatBytes(d.size)}</span>
              </button>
              <span className="absolute top-2 right-2"><Menu align="right" width={220} items={docMenu(d)} trigger={({ toggle, ref }) => <Button ref={ref} size="xs" variant="ghost" icon="Settings2" onClick={toggle} aria-label={`Options for ${d.name}`} />} /></span>
            </li>
          ))}
        </ul>
      ) : (
        <div className="scroll-thin overflow-x-auto rounded-xl border border-line bg-surface">
          <table className="w-full text-[13px]">
            <thead><tr className="text-left text-xs text-muted"><th className="px-3 py-2 font-medium">Name</th><th className="px-3 py-2 font-medium">Type</th><th className="px-3 py-2 font-medium">Category</th><th className="px-3 py-2 font-medium">Linked to</th><th className="px-3 py-2 text-right font-medium">Size</th><th className="px-3 py-2 font-medium">Added</th><th /></tr></thead>
            <tbody>
              {shown.map((d) => (
                <tr key={d.id} className="cursor-pointer border-t border-line hover:bg-subtle" onClick={() => openCrmDialog({ type: 'viewDocument', documentId: d.id })}>
                  <td className="px-3 py-2"><span className="flex items-center gap-2"><DocIcon doc={d} size={28} /><span className="min-w-0"><span className="block truncate font-medium">{d.name}</span>{searching && d.folderId && <span className="block text-xs text-muted">{folderPath(folders, d.folderId).map((f) => f.name).join(' / ')}</span>}</span></span></td>
                  <td className="px-3 py-2 text-muted">{KIND_LABEL[viewerKind(d.name, d.mime)]}</td>
                  <td className="px-3 py-2 text-muted">{d.category ?? '—'}</td>
                  <td className="px-3 py-2"><DocLinks id={d.id} /></td>
                  <td className="px-3 py-2 text-right text-muted tabular-nums">{formatBytes(d.size)}</td>
                  <td className="px-3 py-2 text-muted">{format(new Date(d.createdAt), 'MMM d, yyyy')}</td>
                  <td className="px-3 py-2 text-right" onClick={(e) => e.stopPropagation()}><Menu align="right" width={220} items={docMenu(d)} trigger={({ toggle, ref }) => <Button ref={ref} size="xs" variant="ghost" icon="Settings2" onClick={toggle} aria-label={`Options for ${d.name}`} />} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Page>
  )
}
