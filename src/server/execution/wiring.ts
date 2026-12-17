import { RpcCheckpointSaver } from '#/genius/plan/checkpointer'
import { adminClient, userClient } from '#/server/context'
import { CrmRepository } from '#/server/crm/repository'
import type { ServerConfig } from '#/server/env'
import { ApiError, setupRequired } from '#/server/http'
import { RunStore, type GrantDeps } from './grants'
import { cloudflareProvider, runtimeFromEnv, temporalProvider } from './adapters'
import type { ExecutionProvider, RuntimeProvider } from './provider'

const b64u = (b: ArrayBuffer | string) => btoa(typeof b === 'string' ? b : String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

/**
 * A 60-second Supabase JWT for ONE user, minted on the server only when an approved action is executed, so the database still
 * applies that user's membership, permissions and RLS. It is used in-process for one call and never stored, logged or sent to a runtime.
 */
export async function mintUserJwt(jwtSecret: string, userId: string, now = Date.now()): Promise<string> {
  if (jwtSecret.length < 32) throw setupRequired(['SUPABASE_JWT_SECRET'])
  const body = `${b64u(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))}.${b64u(JSON.stringify({ sub: userId, role: 'authenticated', aud: 'authenticated', iat: Math.floor(now / 1000), exp: Math.floor(now / 1000) + 60 }))}`
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(jwtSecret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return `${body}.${b64u(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body)))}`
}

export interface ExecutionEnv { env: Record<string, string | undefined>; config: ServerConfig }

export function grantDeps({ env, config }: ExecutionEnv): { grants: GrantDeps; secret: string } {
  const secret = (env.EXECUTION_SIGNING_SECRET ?? '').trim()
  if (secret.length < 32) throw setupRequired(['EXECUTION_SIGNING_SECRET'])
  const admin = adminClient(config)
  return {
    secret,
    grants: {
      store: new RunStore(admin),
      repoFor: async (userId) => {
        const jwt = (env.SUPABASE_JWT_SECRET ?? '').trim()
        if (!jwt) throw new ApiError(503, 'delegation_unavailable', 'Machine execution needs SUPABASE_JWT_SECRET. Nothing was run.', { details: {} })
        return new CrmRepository(userClient(config, await mintUserJwt(jwt, userId)))
      },
    },
  }
}

export function runtimeDeps({ env }: ExecutionEnv) {
  const rt = runtimeFromEnv(env)
  const providers: Partial<Record<RuntimeProvider, ExecutionProvider>> = {}
  const token = (env.ZEDUE_SERVICE_TOKEN ?? '').trim()
  if (rt.flags.cloudflare) providers.cloudflare_workflows = cloudflareProvider({ url: env.CF_WORKFLOWS_URL!, token })
  if (rt.flags.temporal) providers.temporal = temporalProvider({ url: env.TEMPORAL_STARTER_URL!, token })
  return { runtime: { wanted: rt.wanted, note: rt.note }, providers }
}

export const checkpointerFor = (config: ServerConfig) => new RpcCheckpointSaver(adminClient(config))
