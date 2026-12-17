import { useSettingsStore } from '#/stores/settingsStore'
import { deleteFile, saveFile } from '#/services/storage/fileStorage'
import { nowIso, uid } from '#/utils/id'
import { toast } from '#/utils/toast'
import type { DocFolder, DocItem, Ref } from '../types'
import { currentWs, makeCollection } from '../persist'
import { associate, dropRef } from '../relations/store'
import { logOnLinked } from '../billing/store'

/** Document library: metadata here, file bytes in the browser's IndexedDB file store (the same one record attachments use). */
export const useFolderStore = makeCollection<DocFolder>('doc-folders')
export const useDocStore = makeCollection<DocItem>('documents')

export const MAX_DOC_BYTES = 50 * 1024 * 1024

export async function saveDocument(file: Blob, opts: { name: string; mime?: string; folderId?: string; links?: Ref[]; category?: string; tags?: string[]; description?: string }): Promise<DocItem | null> {
  if (file.size > MAX_DOC_BYTES) {
    toast.error('File too large', `${opts.name} is over 50 MB.`)
    return null
  }
  const meta = await saveFile(file, opts.name)
  if (!meta) return null
  const t = nowIso()
  const doc = useDocStore.getState().add({
    id: uid('doc'),
    workspaceId: currentWs(),
    name: opts.name,
    fileId: meta.id,
    size: file.size,
    mime: opts.mime || file.type || 'application/octet-stream',
    folderId: opts.folderId,
    tags: opts.tags ?? [],
    description: opts.description,
    category: opts.category,
    createdAt: t,
    updatedAt: t,
    createdBy: useSettingsStore.getState().settings.currentUserId,
  })
  for (const l of opts.links ?? []) {
    associate({ kind: 'document', id: doc.id }, l)
    if (l.kind !== 'record') logOnLinked(l, `Added document "${doc.name}"`)
  }
  logOnLinked({ kind: 'document', id: doc.id }, `Added document "${doc.name}"`)
  return doc
}

export async function uploadDocuments(files: File[], opts: { folderId?: string; links?: Ref[]; category?: string } = {}): Promise<DocItem[]> {
  const out: DocItem[] = []
  for (const f of files) {
    const d = await saveDocument(f, { name: f.name, mime: f.type, ...opts })
    if (d) out.push(d)
  }
  return out
}

export function updateDocument(id: string, patch: Partial<Pick<DocItem, 'name' | 'folderId' | 'tags' | 'description' | 'category'>>) {
  return useDocStore.getState().update(id, patch)
}

export function deleteDocument(id: string) {
  const d = useDocStore.getState().items.find((x) => x.id === id)
  if (!d) return
  useDocStore.getState().remove(id)
  dropRef({ kind: 'document', id })
  void deleteFile(d.fileId)
}

export function createFolder(name: string, parentId?: string): DocFolder {
  const t = nowIso()
  return useFolderStore.getState().add({ id: uid('fld'), workspaceId: currentWs(), name: name.trim() || 'New folder', parentId, createdAt: t, updatedAt: t })
}

export function renameFolder(id: string, name: string) {
  useFolderStore.getState().update(id, { name })
}

/** Removes a folder; its documents and sub-folders move up one level (nothing is deleted with it). */
export function deleteFolder(id: string) {
  const f = useFolderStore.getState().items.find((x) => x.id === id)
  if (!f) return
  for (const d of useDocStore.getState().items.filter((x) => x.folderId === id)) useDocStore.getState().update(d.id, { folderId: f.parentId })
  for (const c of useFolderStore.getState().items.filter((x) => x.parentId === id)) useFolderStore.getState().update(c.id, { parentId: f.parentId })
  useFolderStore.getState().remove(id)
}

/** Folder path from the root, for breadcrumbs. */
export function folderPath(folders: DocFolder[], id: string | undefined): DocFolder[] {
  const out: DocFolder[] = []
  const seen = new Set<string>()
  let cur = folders.find((f) => f.id === id)
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id)
    out.unshift(cur)
    cur = folders.find((f) => f.id === cur!.parentId)
  }
  return out
}
