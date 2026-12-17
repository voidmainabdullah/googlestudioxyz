/**
 * Server entry of the integration framework. Importing it registers the built-in connector descriptions and their server hooks.
 * Feature modules use:
 *   registerConnectorServer(id, hooks)        attach connect / test / profile / disconnect behaviour
 *   getProviderAccessToken(ctx, id)            a fresh OAuth access token (server only)
 *   readCredentials(ie, row) / getConnection   raw stored credentials for non-OAuth connectors
 *   sendEmail / sendWhatsApp                   send through the user's connected provider, logged
 */
import '#/lib/integrations'
import './builtinServer'

export { registerConnectorServer, getConnectorServer, type ConnectorServerHooks, type ConnectResult } from './serverRegistry'
export { getProviderAccessToken, startOAuth, OAUTH_CALLBACK_PATH, type OAuthTokens } from './oauth'
export { readIntegrationEnv, publicOrigin, envValue, type IntegrationEnv } from './env'
export { getConnection, listConnections, logEvent, markError, readCredentials, requireConnected } from './store'
export { sendEmail } from './email'
export { sendWhatsApp } from './whatsapp'
export type { Actor } from './actor'
