import { CATEGORY_ORDER, type ConnectorDefinition, type SyncOption } from './types'

/**
 * The connector registry. Register a connector once, from a module that both the browser and the server import:
 *
 *   registerConnector({ id: 'zoom', name: 'Zoom', category: 'meetings', auth: 'oauth', oauth: {...}, requiredEnv: [...], ... })
 *
 * Registering an id that already exists replaces it (fields you leave out are kept), so a feature module can refine a
 * built-in description without editing this folder.
 */
const connectors = new Map<string, ConnectorDefinition>()
const listeners = new Set<() => void>()

const ID = /^[a-z][a-z0-9_]{1,40}$/

export function registerConnector(def: ConnectorDefinition): ConnectorDefinition {
  if (!ID.test(def.id)) throw new Error(`Connector id "${def.id}" must be lowercase snake_case`)
  if (def.auth === 'oauth' && !def.oauth && !connectors.get(def.id)?.oauth) throw new Error(`Connector "${def.id}" uses oauth but has no oauth spec`)
  const merged = { ...(connectors.get(def.id) ?? {}), ...def }
  connectors.set(def.id, merged)
  listeners.forEach((fn) => fn())
  return merged
}

export const getConnector = (id: string): ConnectorDefinition | undefined => connectors.get(id)

export function listConnectors(): ConnectorDefinition[] {
  return [...connectors.values()].sort((a, b) => CATEGORY_ORDER.indexOf(a.category) - CATEGORY_ORDER.indexOf(b.category) || (a.order ?? 50) - (b.order ?? 50) || a.name.localeCompare(b.name))
}

export function onConnectorsChanged(fn: () => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

/** The saved sync preferences, with every option the connector declares filled in (unknown keys are dropped). */
export function resolveSyncPrefs(options: SyncOption[] | undefined, saved: Record<string, unknown> | null | undefined): Record<string, boolean | string> {
  const out: Record<string, boolean | string> = {}
  for (const o of options ?? []) {
    const v = saved?.[o.id]
    if (o.type === 'boolean') out[o.id] = typeof v === 'boolean' ? v : Boolean(o.default)
    else out[o.id] = typeof v === 'string' && (o.options ?? []).some((x) => x.value === v) ? v : String(o.default)
  }
  return out
}

/** Env vars from `names` that are empty in `env`. */
export const missingEnv = (names: string[], env: Record<string, string | undefined>) => names.filter((n) => !(env[n] ?? '').trim())

/** Test helper: forget everything registered (built-ins are registered again by importing builtin.ts). */
export function _resetRegistry() {
  connectors.clear()
}
