import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { bearerToken, verifyAccessToken } from '#/genius/server/auth'
import { missingForAuth, missingForBackend, primeRuntimeConfig, readConfig, type ServerConfig } from './env'
import { ApiError, setupRequired } from './http'

/**
 * Per-request context. The user id ALWAYS comes from the verified access token (asked of Supabase itself), never from the
 * request body. `admin` uses the service-role key (server only) and bypasses RLS: use it only after authorising the caller.
 * `db` is a client that acts as the signed-in user, so row-level security applies to it.
 */
export interface Ctx {
  config: ServerConfig
  userId: string
  email?: string
  emailConfirmed: boolean
  token: string
  admin: SupabaseClient
  db: SupabaseClient
}

const clientOpts = { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } } as const

export function adminClient(config: ServerConfig): SupabaseClient {
  if (!config.serviceRoleKey || !config.supabaseUrl) throw setupRequired(missingForBackend(config))
  return createClient(config.supabaseUrl, config.serviceRoleKey, clientOpts)
}

export function userClient(config: ServerConfig, token: string): SupabaseClient {
  return createClient(config.supabaseUrl, config.anonKey, { ...clientOpts, global: { headers: { authorization: `Bearer ${token}` } } })
}

/**
 * Verify the bearer token and build the request context. Throws ApiError (401 / 503) otherwise. Without an explicit config, the
 * owner runtime configuration is refreshed first, so the config reflects the latest activated values.
 */
export async function requireUser(request: Request, cfg?: ServerConfig, f: typeof fetch = fetch): Promise<Ctx> {
  if (!cfg) await primeRuntimeConfig()
  const config = cfg ?? readConfig()
  const missing = missingForBackend(config)
  if (missing.length) throw setupRequired(missing)
  const token = bearerToken(request.headers.get('authorization'))
  const auth = await verifyAccessToken(token, { url: config.supabaseUrl, key: config.anonKey }, f)
  if (!auth.ok) {
    if (auth.reason === 'unavailable') throw new ApiError(503, 'auth_unavailable', 'Could not verify your session right now. Please try again.')
    throw new ApiError(401, 'unauthorized', 'Please sign in again.')
  }
  return { config, userId: auth.userId, email: auth.email, emailConfirmed: !!auth.emailConfirmed, token: token!, admin: adminClient(config), db: userClient(config, token!) }
}

/** For public endpoints that only need to know whether Supabase is reachable (no user). */
export function requireAuthConfig(config: ServerConfig = readConfig()) {
  const missing = missingForAuth(config)
  if (missing.length) throw setupRequired(missing)
}

/** Throws on a Supabase error with a message that is safe to show. */
export function unwrap<T>(res: { data: T | null; error: { message: string; code?: string } | null }, what = 'database'): T {
  if (res.error) {
    console.error(`[db] ${what}:`, res.error.message)
    throw new ApiError(500, 'db_error', 'The database request failed. Please try again.')
  }
  return res.data as T
}
