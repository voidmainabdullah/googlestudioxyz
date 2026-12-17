/**
 * Integration connector framework: the shared vocabulary. Everything here is plain data, safe for the browser and the server.
 * A connector is described once (registerConnector) and the Integrations page, the server API and the status checks all read
 * that one description. Server behaviour (connect, test, disconnect, OAuth profile) is attached separately with
 * registerConnectorServer in `#/lib/integrations/server`, so no server code is ever bundled for the browser.
 */

export type ConnectorCategory = 'email' | 'messaging' | 'calendar' | 'meetings' | 'support' | 'payments' | 'other'

/**
 * How a connection is made:
 * - `oauth`: generic OAuth 2 (authorize -> callback -> token, stored encrypted); described by `oauth`.
 * - `embedded_signup`: a provider-hosted signup popup (WhatsApp Embedded Signup); the connector ships its own button.
 * - `credentials`: the user enters account details (`configFields`), validated and stored encrypted on the server.
 * - `env`: the operator configures it with server environment variables; the user only enables it.
 */
export type ConnectorAuth = 'oauth' | 'embedded_signup' | 'credentials' | 'env'

export type ConnectionStatus = 'not_connected' | 'setup_required' | 'pending' | 'connected' | 'error' | 'disconnected'

export interface ConfigField {
  id: string
  label: string
  type: 'text' | 'password' | 'email' | 'url' | 'select'
  required?: boolean
  placeholder?: string
  hint?: string
  options?: { value: string; label: string }[]
  /** never sent back to the browser once saved (passwords, tokens) */
  secret?: boolean
}

export interface SyncOption {
  id: string
  label: string
  description?: string
  type: 'boolean' | 'select'
  options?: { value: string; label: string }[]
  default: boolean | string
}

export interface OAuthSpec {
  authorizeUrl: string
  tokenUrl: string
  scopes: string[]
  /** server env var holding the OAuth client id / secret */
  clientIdEnv: string
  clientSecretEnv: string
  /** extra query parameters on the authorize URL (e.g. access_type=offline) */
  authorizeParams?: Record<string, string>
  /** `basic`: client credentials in an Authorization header (Zoom); `body`: in the form body (Google) */
  tokenAuth?: 'basic' | 'body'
  scopeSeparator?: string
}

export interface ConnectorDefinition {
  id: string
  name: string
  category: ConnectorCategory
  description: string
  /** an icon name from components/ui/Icon */
  icon: string
  auth: ConnectorAuth
  /** server env vars that must be set before the connector can work at all (shown in the Setup required card) */
  requiredEnv: string[]
  /** env vars that are used when present */
  optionalEnv?: string[]
  /** what the connection is allowed to do, in plain words (shown before connecting) */
  permissions: string[]
  oauth?: OAuthSpec
  configFields?: ConfigField[]
  syncOptions?: SyncOption[]
  /** what disconnecting does and keeps; shown in the confirmation */
  disconnectNote?: string
  docsUrl?: string
  /** lower sorts first inside its category */
  order?: number
  /** where in GeniCRM the connected data is used (route path) */
  appPath?: string
}

/** What the server reports for one connector (never contains credentials). */
export interface ConnectorState {
  id: string
  status: ConnectionStatus
  /** env vars still missing on the server */
  missing: string[]
  accountLabel?: string
  externalId?: string
  connectedAt?: string
  lastSyncAt?: string
  lastError?: string
  lastErrorAt?: string
  syncPrefs: Record<string, boolean | string>
  /** non-secret config values (secret ones come back as `true` when set) */
  config: Record<string, unknown>
  /** values the browser needs to start a connection (e.g. Meta app id); never secrets */
  publicConfig?: Record<string, string>
}

export interface IntegrationEvent {
  id: string
  provider: string
  level: 'info' | 'warning' | 'error'
  message: string
  created_at: string
}

export const CATEGORY_LABELS: Record<ConnectorCategory, string> = {
  email: 'Email providers',
  messaging: 'Messaging',
  calendar: 'Calendars',
  meetings: 'Video meetings',
  support: 'Support',
  payments: 'Payment providers',
  other: 'Other',
}

export const CATEGORY_ORDER: ConnectorCategory[] = ['email', 'messaging', 'calendar', 'meetings', 'support', 'payments', 'other']
