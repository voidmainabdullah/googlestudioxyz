import { api } from '#/lib/api'
import { unavailable } from '#/crm/sync/api'
import { createRemoteAdapter, defaultAdapter } from '#/builders/DataFlow/model/adapter'
import type { PendingDataFlow } from '../compiler/apply'
import { useModuleStore } from '#/stores/moduleStore'

export interface SavedFlow { id: string; name: string; stored: 'database' | 'browser' | 'failed'; reason?: string }

/**
 * Stores the data flows a design asked for, after the design itself has been saved. Every one is saved SWITCHED OFF (draft): it
 * only starts changing records when the person turns it on in the Data Flow canvas. They go to the workspace database through the
 * same adapter the canvas uses, and to this browser when the server cannot be used. Never throws: the result says what happened to each.
 */
export async function saveBlueprintDataFlows(workspaceId: string, flows: PendingDataFlow[], deps: { call?: <T>(body: Record<string, unknown>) => Promise<T> } = {}): Promise<SavedFlow[]> {
  if (!flows.length) return []
  const adapter = createRemoteAdapter({
    workspaceId,
    call: deps.call ?? (<T,>(body: Record<string, unknown>) => api<T>('/api/dataflow', { body })),
    modules: () => useModuleStore.getState().modules.filter((m) => m.workspaceId === workspaceId),
    fallback: defaultAdapter,
    unavailable: (e) => unavailable(e)?.message ?? null,
    retryMs: 0,
    migrateLocal: false,
  })
  const out: SavedFlow[] = []
  try {
    await adapter.load()
    const stored = adapter.getStatus().mode === 'remote' ? 'database' : 'browser'
    for (const f of flows) {
      const m = adapter.create({ workspaceId, source: f.source, target: f.target })
      if (!m) { out.push({ id: f.id, name: f.name, stored: 'failed', reason: 'the connection could not be stored' }); continue }
      const saved = adapter.save(m.id, { ...f.config, enabled: false }, { activate: false, note: 'Created by Genius from your request' })
      out.push(saved ? { id: m.id, name: f.name, stored } : { id: m.id, name: f.name, stored: 'failed', reason: 'it could not be saved' })
    }
    await adapter.idle()
  } catch (e) {
    for (const f of flows) if (!out.some((x) => x.name === f.name)) out.push({ id: f.id, name: f.name, stored: 'failed', reason: e instanceof Error ? e.message : 'unknown error' })
  }
  return out
}
