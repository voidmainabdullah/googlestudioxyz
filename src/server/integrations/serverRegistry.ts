import type { Ctx } from '#/server/context'
import type { IntegrationEnv } from './env'
import type { ConnectionRow } from './store'

/**
 * Server behaviour for a connector, keyed by the same id as its registerConnector description. Every hook is optional:
 * - `publicConfig`: non-secret values the browser needs to start connecting (app ids)
 * - `connect`: validate the fields of a `credentials` connector against the provider; return what to store
 * - `test`: check a saved connection still works (throw an Error with a readable message when it does not)
 * - `profile`: after an OAuth token exchange, name the account ("me@company.com")
 * - `onDisconnect`: best-effort cleanup at the provider (e.g. unsubscribe webhooks); never deletes CRM data
 */
export interface ConnectResult {
  accountLabel?: string
  externalId?: string
  /** stored in plain JSON (non-secret) */
  config?: Record<string, unknown>
  /** sealed with INTEGRATIONS_ENCRYPTION_KEY */
  credentials?: Record<string, unknown>
}

export interface ConnectorServerHooks {
  publicConfig?: (ie: IntegrationEnv) => Record<string, string>
  connect?: (a: { ctx: Ctx; ie: IntegrationEnv; fields: Record<string, string>; existing: ConnectionRow | null; existingCredentials: Record<string, unknown> | null }) => Promise<ConnectResult>
  test?: (a: { ctx: Ctx; ie: IntegrationEnv; row: ConnectionRow | null; credentials: Record<string, unknown> | null }) => Promise<{ accountLabel?: string; detail?: string } | void>
  profile?: (accessToken: string, ie: IntegrationEnv) => Promise<{ label?: string; externalId?: string }>
  onDisconnect?: (a: { ctx: Ctx; ie: IntegrationEnv; row: ConnectionRow; credentials: Record<string, unknown> | null }) => Promise<void>
}

const hooks = new Map<string, ConnectorServerHooks>()

export function registerConnectorServer(id: string, h: ConnectorServerHooks) {
  hooks.set(id, { ...(hooks.get(id) ?? {}), ...h })
}

export const getConnectorServer = (id: string): ConnectorServerHooks => hooks.get(id) ?? {}
