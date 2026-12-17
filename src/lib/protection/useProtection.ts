import { useMemo } from 'react'
import type { Module } from '#/types'
import { usePerms } from '#/hooks/useData'
import { checkPermission, classifyAction, type ProtectedAction } from './policy'

/** React side of the shared permission check: `can('permanent_delete', module)` and whether an action would ask first. */
export function useProtection() {
  const { role } = usePerms()
  return useMemo(
    () => ({
      role,
      can: (action: ProtectedAction, module?: Module) => checkPermission(role, action, module).allowed,
      check: (action: ProtectedAction, module?: Module) => checkPermission(role, action, module),
      willConfirm: (action: ProtectedAction, count = 1) => classifyAction({ action, count }).sensitive,
    }),
    [role],
  )
}
