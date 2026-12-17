import type { CrmRecord, ID, Module, Workspace } from '#/types'

/**
 * The sidebar's "Spaces": every workspace with the modules that belong to it and how many records each holds.
 * Built from the stores, so a workspace or module that was just created shows up on the next render.
 */
export interface SpaceModule {
  module: Module
  /** live records in the module (not deleted, not archived) */
  count: number
  /** nested under another module of the same space */
  depth: 0 | 1
}
export interface Space {
  workspace: Workspace
  current: boolean
  modules: SpaceModule[]
}

export function spacesTree(workspaces: Workspace[], modules: Module[], records: CrmRecord[], currentId: ID | null | undefined): Space[] {
  const counts = new Map<ID, number>()
  for (const r of records) if (!r.deletedAt && !r.archived) counts.set(r.moduleId, (counts.get(r.moduleId) ?? 0) + 1)
  return workspaces.map((workspace) => {
    const own = modules.filter((m) => m.workspaceId === workspace.id && !m.system && !m.archived).sort((a, b) => a.order - b.order)
    const ids = new Set(own.map((m) => m.id))
    const top = own.filter((m) => !m.parentId || !ids.has(m.parentId))
    const rows: SpaceModule[] = top.flatMap((m) => [
      { module: m, count: counts.get(m.id) ?? 0, depth: 0 as const },
      ...own.filter((c) => c.parentId === m.id).map((c) => ({ module: c, count: counts.get(c.id) ?? 0, depth: 1 as const })),
    ])
    return { workspace, current: workspace.id === currentId, modules: rows }
  })
}
