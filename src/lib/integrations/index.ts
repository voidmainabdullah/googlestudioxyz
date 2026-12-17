/**
 * Public entry of the integration connector framework. Importing it registers the built-in connectors.
 *
 * Adding a connector (e.g. in a meetings module):
 *   import { registerConnector } from '#/lib/integrations'
 *   registerConnector({ id: 'zoom', ... })                       // description, shared by browser and server
 *   // server side only, e.g. src/server/meetings/zoom.ts:
 *   import { registerConnectorServer, getProviderAccessToken } from '#/server/integrations'
 *   registerConnectorServer('zoom', { profile: async (token) => ({ label: 'me@zoom' }) })
 *   const token = await getProviderAccessToken(ctx, 'zoom')       // refreshed, decrypted, server-only
 */
import './builtin'

export * from './types'
export { registerConnector, getConnector, listConnectors, onConnectorsChanged, resolveSyncPrefs, missingEnv } from './registry'
export { DYNAMIC_FIELDS, renderTemplate, templateTokens, normalizePhone, normalizeEmail, escapeHtml, textToHtml, type TemplateVars } from './templating'
export * from './support'
