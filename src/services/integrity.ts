import type { ID, Workspace } from '#/types'
import { nowIso } from '#/utils/id'
import { useWorkspaceStore } from '#/stores/workspaceStore'
import { useModuleStore } from '#/stores/moduleStore'
import { useRecordStore } from '#/stores/recordStore'
import { useFormStore, useViewStore, useDashboardStore, useWorkflowStore, useDataFlowStore } from '#/stores/collections'
import { bootstrapWorkspace } from './workspaceService'

/**
 * Keeps the workspace <-> project relationships whole. Every module, form, view, dashboard, workflow, data flow and record
 * belongs to exactly one workspace, and every module sits under a parent in that same workspace. A crash between two saves,
 * a failed publish, or a restored backup can leave pieces pointing at a workspace that no longer exists; those pieces are then
 * invisible everywhere (no sidebar entry, no module list, "Module not found").
 *
 * The repair never deletes anything: an unknown workspace id is given a real workspace again (same id, so every id inside it
 * keeps working) and a module with a missing parent becomes a top-level module.
 */
export interface IntegrityReport {
  /** workspaces that were re-created for items that pointed at a missing one */
  recovered: { id: ID; items: number }[]
  /** modules whose parent was missing or in another workspace */
  detached: number
  changed: boolean
}

export function repairWorkspaceRelationships(): IntegrityReport {
  const wsStore = useWorkspaceStore.getState()
  const known = new Set(wsStore.workspaces.map((w) => w.id))
  const missing = new Map<ID, number>()
  const note = (id: ID | undefined) => {
    if (id && !known.has(id)) missing.set(id, (missing.get(id) ?? 0) + 1)
  }
  const modules = useModuleStore.getState().modules
  for (const m of modules) note(m.workspaceId)
  for (const s of [useFormStore, useViewStore, useDashboardStore, useWorkflowStore, useDataFlowStore]) for (const i of s.getState().items) note(i.workspaceId)
  // records only matter when their module's workspace is what is missing (they carry the same id), so they are counted once
  for (const r of useRecordStore.getState().records) note(r.workspaceId)

  const recovered: IntegrityReport['recovered'] = []
  if (missing.size) {
    const now = nowIso()
    const created: Workspace[] = [...missing.keys()].map((id, i) => ({
      id,
      name: missing.size > 1 ? `Recovered project ${i + 1}` : 'Recovered project',
      description: 'Found without a workspace and put back so nothing is lost',
      icon: 'LifeBuoy',
      color: '#8ab4f8',
      kind: 'project' as const,
      createdAt: now,
      updatedAt: now,
    }))
    useWorkspaceStore.getState().setAll([...useWorkspaceStore.getState().workspaces, ...created], useWorkspaceStore.getState().currentId)
    for (const w of created) {
      bootstrapWorkspace(w.id)
      recovered.push({ id: w.id, items: missing.get(w.id) ?? 0 })
    }
  }

  // modules under a parent that is gone, or that lives in another workspace
  const byId = new Map(useModuleStore.getState().modules.map((m) => [m.id, m]))
  let detached = 0
  const fixed = useModuleStore.getState().modules.map((m) => {
    if (!m.parentId) return m
    const parent = byId.get(m.parentId)
    if (parent && parent.workspaceId === m.workspaceId && parent.id !== m.id) return m
    detached += 1
    return { ...m, parentId: undefined }
  })
  if (detached) useModuleStore.getState().setAll(fixed)

  return { recovered, detached, changed: recovered.length > 0 || detached > 0 }
}
