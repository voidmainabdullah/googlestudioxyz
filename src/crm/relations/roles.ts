import { useMemo } from 'react'
import type { Module } from '#/types'
import type { ModuleRole } from '../types'
import { makeCollection, useWsCollection } from '../persist'

/** What a module is used for, guessed from its name. Users can override it (stored per module). Pure. */
export function detectRole(m: Pick<Module, 'name' | 'singularName' | 'system'>): ModuleRole {
  if (m.system) return 'none'
  const n = `${m.name} ${m.singularName ?? ''}`.toLowerCase()
  if (/\b(deals?|opportunit(y|ies)|opps?|pipelines?)\b/.test(n)) return 'deal'
  if (/\b(compan(y|ies)|accounts?|organi[sz]ations?|orgs?|businesses|business|clients?|vendors?|partners?|firms?)\b/.test(n)) return 'company'
  if (/\b(contacts?|people|persons?|leads?|customers?|prospects?)\b/.test(n)) return 'contact'
  return 'none'
}

export interface RoleOverride {
  /** the module id */
  id: string
  workspaceId: string
  role: ModuleRole
}

export const useRoleStore = makeCollection<RoleOverride>('module-roles')

export function resolveRole(m: Module, overrides: RoleOverride[]): ModuleRole {
  return overrides.find((o) => o.id === m.id)?.role ?? detectRole(m)
}

export function roleOfModule(m: Module): ModuleRole {
  useRoleStore.getState().ensure()
  return resolveRole(m, useRoleStore.getState().items)
}

export function setModuleRole(m: Module, role: ModuleRole) {
  const st = useRoleStore.getState()
  st.ensure()
  if (st.items.some((o) => o.id === m.id)) st.update(m.id, { role })
  else st.add({ id: m.id, workspaceId: m.workspaceId, role })
}

export function useRoleOf(): (m: Module | undefined) => ModuleRole {
  const overrides = useWsCollection(useRoleStore)
  return useMemo(() => (m: Module | undefined) => (m ? resolveRole(m, overrides) : 'none'), [overrides])
}

export const ROLE_LABEL: Record<ModuleRole, { one: string; many: string; icon: string }> = {
  contact: { one: 'Contact', many: 'Contacts', icon: 'Contact' },
  company: { one: 'Company', many: 'Companies', icon: 'Building2' },
  deal: { one: 'Deal', many: 'Deals', icon: 'Handshake' },
  none: { one: 'Record', many: 'Records', icon: 'Box' },
}
