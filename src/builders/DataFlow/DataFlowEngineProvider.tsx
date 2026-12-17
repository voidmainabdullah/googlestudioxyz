import { useMemo, type ReactNode } from 'react'
import { useWsId } from '#/hooks/useData'
import { api } from '#/lib/api'
import { unavailable } from '#/crm/sync/api'
import { useModuleStore } from '#/stores/moduleStore'
import { toast } from '#/utils/toast'
import { createRemoteAdapter, DataFlowAdapterProvider, defaultAdapter } from './model/adapter'

/** Gives the Data Flow canvas the workspace's database-backed field mappings (POST /api/dataflow), with browser storage as fallback. */
export function DataFlowEngineProvider({ children }: { children: ReactNode }) {
  const ws = useWsId()
  const adapter = useMemo(
    () =>
      ws
        ? createRemoteAdapter({
            workspaceId: ws,
            call: <T,>(body: Record<string, unknown>) => api<T>('/api/dataflow', { body }),
            modules: () => useModuleStore.getState().modules.filter((m) => m.workspaceId === ws),
            fallback: defaultAdapter,
            unavailable: (e) => unavailable(e)?.message ?? null,
            onError: (title, message) => toast.error(title, message),
            onWarning: (title, message) => toast.warning(title, message),
          })
        : null,
    [ws],
  )
  if (!adapter) return <>{children}</>
  return <DataFlowAdapterProvider adapter={adapter}>{children}</DataFlowAdapterProvider>
}
