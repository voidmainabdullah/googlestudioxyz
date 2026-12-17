import { getConnector } from '#/lib/integrations/registry'
import type { ConnectorDefinition } from '#/lib/integrations/types'
import { adminClient, type Ctx } from '#/server/context'
import { readConfig } from '#/server/env'
import { ApiError, setupRequired } from '#/server/http'
import { randomToken } from './crypto'
import { envValue, publicOrigin, readIntegrationEnv, type IntegrationEnv } from './env'
import { getConnectorServer } from './serverRegistry'
import { getConnection, logEvent, markError, readCredentials, requireEncryption, saveConnection, sealCredentials } from './store'

/**
 * Generic OAuth 2 (authorization code + PKCE) for every connector whose description has an `oauth` spec. Tokens are sealed and
 * refreshed here, so a feature only ever calls getProviderAccessToken(ctx, id).
 */
export const OAUTH_CALLBACK_PATH = (id: string) => `/api/integrations/oauth/callback/${id}`
const STATE_TTL_MS = 15 * 60_000

export interface OAuthTokens {
  access_token: string
  refresh_token?: string
  /** epoch ms */
  expires_at?: number
  token_type?: string
  scope?: string
}

const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
async function challenge(verifier: string) {
  return b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))))
}

function oauthSpec(def: ConnectorDefinition | undefined) {
  if (!def?.oauth) throw new ApiError(404, 'not_found', 'That integration does not use OAuth.')
  return def.oauth
}

function clientCreds(def: ConnectorDefinition, ie: IntegrationEnv) {
  const spec = oauthSpec(def)
  const id = envValue(ie, spec.clientIdEnv)
  const secret = envValue(ie, spec.clientSecretEnv)
  const missing = [...(id ? [] : [spec.clientIdEnv]), ...(secret ? [] : [spec.clientSecretEnv])]
  if (missing.length) throw setupRequired(missing)
  return { id, secret, spec }
}

export async function startOAuth(ctx: Ctx, ie: IntegrationEnv, providerId: string, request: Request): Promise<{ url: string; redirectUri: string }> {
  const def = getConnector(providerId)
  const { id, spec } = clientCreds(def!, ie)
  requireEncryption(ie)
  const state = randomToken(24)
  const verifier = randomToken(48)
  const redirectUri = publicOrigin(ie, request) + OAUTH_CALLBACK_PATH(providerId)
  const { error } = await ctx.admin.from('integration_oauth_states').insert({ state, user_id: ctx.userId, provider: providerId, redirect_uri: redirectUri, code_verifier: verifier })
  if (error) throw new ApiError(500, 'db_error', 'Could not start the connection. Please try again.')
  await ctx.admin.rpc('purge_integration_oauth_states')
  const u = new URL(spec.authorizeUrl)
  u.searchParams.set('response_type', 'code')
  u.searchParams.set('client_id', id)
  u.searchParams.set('redirect_uri', redirectUri)
  u.searchParams.set('state', state)
  u.searchParams.set('code_challenge', await challenge(verifier))
  u.searchParams.set('code_challenge_method', 'S256')
  if (spec.scopes.length) u.searchParams.set('scope', spec.scopes.join(spec.scopeSeparator ?? ' '))
  for (const [k, v] of Object.entries(spec.authorizeParams ?? {})) u.searchParams.set(k, v)
  await saveConnection(ctx.admin, ctx.userId, providerId, { status: (await getConnection(ctx.admin, ctx.userId, providerId))?.status === 'connected' ? 'connected' : 'pending' })
  return { url: u.toString(), redirectUri }
}

async function tokenRequest(def: ConnectorDefinition, ie: IntegrationEnv, body: Record<string, string>, f: typeof fetch = fetch): Promise<OAuthTokens> {
  const { id, secret, spec } = clientCreds(def, ie)
  const headers: Record<string, string> = { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' }
  const form = new URLSearchParams(body)
  if (spec.tokenAuth === 'basic') headers.authorization = `Basic ${btoa(`${id}:${secret}`)}`
  else {
    form.set('client_id', id)
    form.set('client_secret', secret)
  }
  const res = await f(spec.tokenUrl, { method: 'POST', headers, body: form })
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>
  if (!res.ok || typeof data.access_token !== 'string') {
    const msg = String(data.error_description ?? data.error ?? data.reason ?? `HTTP ${res.status}`)
    throw new ApiError(502, 'oauth_failed', `${def.name} refused the authorization: ${msg.slice(0, 200)}`)
  }
  const expiresIn = Number(data.expires_in)
  return {
    access_token: data.access_token,
    refresh_token: typeof data.refresh_token === 'string' ? data.refresh_token : undefined,
    expires_at: Number.isFinite(expiresIn) && expiresIn > 0 ? Date.now() + expiresIn * 1000 : undefined,
    token_type: typeof data.token_type === 'string' ? data.token_type : undefined,
    scope: typeof data.scope === 'string' ? data.scope : undefined,
  }
}

/** GET /api/integrations/oauth/callback/<provider>: the provider redirects the browser here. Always answers with a redirect. */
export async function handleOAuthCallback(request: Request, providerId: string): Promise<Response> {
  const back = (q: string) => new Response(null, { status: 302, headers: { location: `/integrations?${q}`, 'cache-control': 'no-store' } })
  const def = getConnector(providerId)
  if (!def?.oauth) return back('oauth_error=unknown_provider')
  const url = new URL(request.url)
  const state = url.searchParams.get('state') ?? ''
  const code = url.searchParams.get('code') ?? ''
  const providerError = url.searchParams.get('error')
  let admin
  try {
    admin = adminClient(readConfig())
  } catch {
    return back(`oauth_error=setup_required&provider=${providerId}`)
  }
  const { data: st } = state ? await admin.from('integration_oauth_states').select('*').eq('state', state).maybeSingle() : { data: null }
  if (state) await admin.from('integration_oauth_states').delete().eq('state', state)
  if (!st || st.provider !== providerId || Date.now() - Date.parse(st.created_at) > STATE_TTL_MS) return back(`oauth_error=expired&provider=${providerId}`)
  const userId = st.user_id as string
  if (providerError || !code) {
    await logEvent(admin, userId, providerId, 'warning', `Authorization was not completed (${(providerError ?? 'no code').slice(0, 80)}).`)
    const row = await getConnection(admin, userId, providerId)
    if (row?.status === 'pending') await saveConnection(admin, userId, providerId, { status: 'disconnected' })
    return back(`oauth_error=denied&provider=${providerId}`)
  }
  const ie = readIntegrationEnv()
  try {
    const tokens = await tokenRequest(def, ie, { grant_type: 'authorization_code', code, redirect_uri: st.redirect_uri, code_verifier: st.code_verifier ?? '' })
    const profile = await getConnectorServer(providerId).profile?.(tokens.access_token, ie).catch(() => undefined)
    await saveConnection(admin, userId, providerId, {
      status: 'connected',
      credentials_enc: await sealCredentials(ie, tokens as unknown as Record<string, unknown>),
      account_label: profile?.label ?? null,
      external_id: profile?.externalId ?? null,
      scopes: tokens.scope ? tokens.scope.split(/[\s,]+/) : def.oauth.scopes,
      connected_at: new Date().toISOString(),
      disconnected_at: null,
      last_error: null,
      last_error_at: null,
    })
    await logEvent(admin, userId, providerId, 'info', `Connected${profile?.label ? ` as ${profile.label}` : ''}.`)
    return back(`connected=${providerId}`)
  } catch (e) {
    const msg = e instanceof Error ? e.message : 'The connection failed.'
    await markError(admin, userId, providerId, msg)
    return back(`oauth_error=exchange_failed&provider=${providerId}`)
  }
}

/**
 * A valid access token for an OAuth connector, refreshed when it is about to expire. Server only. Throws 409 `not_connected` /
 * `reconnect_required` (shown as "Reconnect" on the Integrations page).
 */
export async function getProviderAccessToken(ctx: Ctx, providerId: string, ie: IntegrationEnv = readIntegrationEnv(), f: typeof fetch = fetch): Promise<string> {
  const def = getConnector(providerId)
  const row = await getConnection(ctx.admin, ctx.userId, providerId)
  if (!row || row.status === 'disconnected' || !row.credentials_enc) throw new ApiError(409, 'not_connected', `${def?.name ?? providerId} is not connected. Connect it on the Integrations page first.`, { provider: providerId })
  const tokens = await readCredentials<OAuthTokens>(ie, row)
  if (!tokens?.access_token) throw new ApiError(409, 'reconnect_required', `Reconnect ${def?.name ?? providerId}.`, { provider: providerId })
  if (!tokens.expires_at || tokens.expires_at - 60_000 > Date.now()) return tokens.access_token
  if (!tokens.refresh_token || !def?.oauth) {
    await markError(ctx.admin, ctx.userId, providerId, 'The access token expired and cannot be refreshed. Reconnect.')
    throw new ApiError(409, 'reconnect_required', `${def?.name ?? providerId} needs to be reconnected.`, { provider: providerId })
  }
  try {
    const next = await tokenRequest(def, ie, { grant_type: 'refresh_token', refresh_token: tokens.refresh_token }, f)
    const merged: OAuthTokens = { ...tokens, ...next, refresh_token: next.refresh_token ?? tokens.refresh_token }
    await saveConnection(ctx.admin, ctx.userId, providerId, { credentials_enc: await sealCredentials(ie, merged as unknown as Record<string, unknown>), status: 'connected', last_error: null, last_error_at: null })
    return merged.access_token
  } catch (e) {
    await markError(ctx.admin, ctx.userId, providerId, `Refreshing the access token failed: ${e instanceof Error ? e.message : 'unknown error'}`)
    throw new ApiError(409, 'reconnect_required', `${def.name} needs to be reconnected.`, { provider: providerId })
  }
}
