import { bearerToken, verifyAccessToken } from '#/genius/server/auth'
import { userClient } from '#/server/context'
import { missingForAuth, primeRuntimeConfig, readConfig, type ServerConfig } from '#/server/env'
import { ApiError, setupRequired } from '#/server/http'
import { CrmRepository } from './repository'

/**
 * Request context for CRM data. Fails closed: no token, a token Supabase does not accept, or an auth service that cannot be
 * reached all stop the request before any data is touched. The user id comes from Supabase's answer about the token, never from
 * the request. The repository talks to Postgres with the user's own JWT (anon key + bearer), so this path does not need, and
 * never uses, the service-role key.
 */
export interface CrmCtx {
  config: ServerConfig
  userId: string
  email?: string
  repo: CrmRepository
}

export async function requireCrmUser(request: Request, cfg?: ServerConfig, f: typeof fetch = fetch): Promise<CrmCtx> {
  if (!cfg) await primeRuntimeConfig()
  const config = cfg ?? readConfig()
  const missing = missingForAuth(config)
  if (missing.length) throw setupRequired(missing)
  const token = bearerToken(request.headers.get('authorization'))
  const auth = await verifyAccessToken(token, { url: config.supabaseUrl, key: config.anonKey }, f)
  if (!auth.ok) {
    if (auth.reason === 'unavailable') throw new ApiError(503, 'auth_unavailable', 'Could not verify your session right now. Please try again.', { details: {} })
    throw new ApiError(401, 'unauthorized', 'Please sign in again.', { details: {} })
  }
  return { config, userId: auth.userId, email: auth.email, repo: new CrmRepository(userClient(config, token!)) }
}
