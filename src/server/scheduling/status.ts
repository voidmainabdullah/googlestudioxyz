import type { SupabaseClient } from '@supabase/supabase-js'
import { readServerEnv } from '#/genius/server/env'
import { readConfig } from '#/server/env'
import { mailStatus } from '#/server/mail/provider'
import { providerStatus } from '#/server/meetings/providers'
import type { IntegrationStatus } from '#/scheduling/types'

/** Public origin for links in emails and OAuth redirects: SITE_URL when set, else the origin the request came to. */
export function publicOrigin(request: Request): string {
  const site = readConfig().siteUrl.replace(/\/+$/, '')
  return site || new URL(request.url).origin
}

export async function integrationStatus(admin: SupabaseClient | null, userId: string | null): Promise<IntegrationStatus> {
  const env = readServerEnv()
  const { zoom, google } = await providerStatus(admin, userId, env)
  const cron = (env.CRON_SECRET ?? '').trim()
  return { zoom, google, email: mailStatus(env), cron: { configured: !!cron, missing: cron ? [] : ['CRON_SECRET'] } }
}

/** Constant-time comparison for the cron secret. */
export function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length || !a) return false
  let d = 0
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return d === 0
}
