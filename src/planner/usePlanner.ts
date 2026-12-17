import { useEffect, useMemo } from 'react'
import type { Module, SelectOption } from '#/types'
import { useAllModules, useRecords, useWsId } from '#/hooks/useData'
import { useModuleStore } from '#/stores/moduleStore'
import { useRecordStore, type WriteResult } from '#/stores/recordStore'
import { ensureTasksModule } from '#/services/moduleService'
import { TASK_PRIORITY, TASK_STATUS } from '#/services/defaults'
import { missingPlannerFields, toData, toItem, type ItemPatch, type PlannerItem } from './model'

/** Makes sure the workspace has its Tasks module with every planner field; returns the module. */
export function ensurePlannerModule(ws: string): Module {
  const m = ensureTasksModule(ws)
  const add = missingPlannerFields(m)
  if (!add.length) return m
  useModuleStore.getState().update(m.id, { fields: [...m.fields, ...add] })
  return useModuleStore.getState().modules.find((x) => x.id === m.id) ?? m
}

export function createItem(moduleId: string, patch: ItemPatch): WriteResult {
  return useRecordStore.getState().create(moduleId, toData({ kind: 'task', status: 'to_do', priority: 'medium', ...patch }))
}

export function updateItem(id: string, patch: ItemPatch) {
  return useRecordStore.getState().update(id, toData(patch))
}

export interface Planner {
  module: Module | undefined
  items: PlannerItem[]
  statusOptions: SelectOption[]
  priorityOptions: SelectOption[]
}

/** Every planner view reads through this, so all of them show the same records. */
export function usePlanner(): Planner {
  const ws = useWsId()
  const modules = useAllModules()
  const module = modules.find((m) => m.system === 'tasks')
  const missing = module ? missingPlannerFields(module).length : -1
  useEffect(() => {
    if (ws && missing !== 0) ensurePlannerModule(ws)
  }, [ws, missing])
  const records = useRecords(module?.id)
  const items = useMemo(() => (module ? records.filter((r) => !r.archived).map(toItem) : []), [records, module])
  const statusOptions = module?.fields.find((f) => f.id === 'status')?.options ?? TASK_STATUS
  const priorityOptions = module?.fields.find((f) => f.id === 'priority')?.options ?? TASK_PRIORITY
  return { module, items, statusOptions, priorityOptions }
}
