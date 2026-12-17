import { useMemo } from 'react'
import { listConnectors } from '#/lib/integrations'
import type { ConnectorDefinition, ConnectorState } from '#/lib/integrations/types'
import { useApiData } from '#/lib/useApiData'
import type { ConnectorsResponse } from '#/services/integrations/client'

export interface ConnectorView {
  def: ConnectorDefinition
  state?: ConnectorState
}

/** Connector descriptions (browser registry + anything only the server registered) with the server's live status. */
export function useConnectors() {
  const q = useApiData<ConnectorsResponse>('/api/integrations/connectors')
  const views = useMemo<ConnectorView[]>(() => {
    const defs = new Map(listConnectors().map((d) => [d.id, d]))
    for (const d of q.data?.definitions ?? []) defs.set(d.id, { ...d, ...(defs.get(d.id) ?? {}) })
    return [...defs.values()].map((def) => ({ def, state: q.data?.states.find((s) => s.id === def.id) }))
  }, [q.data])
  return { ...q, views, byId: (id: string) => views.find((v) => v.def.id === id) }
}

export const isLive = (s?: ConnectorState) => s?.status === 'connected' || s?.status === 'error'

export const STATUS_LABEL: Record<ConnectorState['status'], string> = {
  not_connected: 'Not connected',
  setup_required: 'Setup required',
  pending: 'Connecting…',
  connected: 'Connected',
  error: 'Needs attention',
  disconnected: 'Disconnected',
}
export const STATUS_COLOR: Partial<Record<ConnectorState['status'], string>> = { connected: '#34a853', error: '#ff5c8a', pending: '#ffa800' }
