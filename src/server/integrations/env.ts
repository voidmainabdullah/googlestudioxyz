import { readServerEnv, type ServerEnv } from '#/server/env'

/**
 * Integration settings from the server environment. Read per request (call inside a handler): Worker secrets only appear on
 * process.env while a request runs. Nothing here is ever sent to the browser except the explicitly public values
 * (Meta app id, Embedded Signup config id, Graph version).
 */
const clean = (v: string | undefined) => (v ?? '').trim()

export interface IntegrationEnv {
  raw: ServerEnv
  encryptionKey: string
  siteUrl: string
  meta: { appId: string; appSecret: string; configId: string; verifyToken: string; graphVersion: string }
  email: { from: string; replyTo: string }
}

export function readIntegrationEnv(env: ServerEnv = readServerEnv()): IntegrationEnv {
  const v = clean(env.META_GRAPH_API_VERSION)
  return {
    raw: env,
    encryptionKey: clean(env.INTEGRATIONS_ENCRYPTION_KEY),
    siteUrl: clean(env.SITE_URL).replace(/\/+$/, ''),
    meta: {
      appId: clean(env.META_APP_ID),
      appSecret: clean(env.META_APP_SECRET),
      configId: clean(env.WHATSAPP_EMBEDDED_SIGNUP_CONFIG_ID),
      verifyToken: clean(env.WHATSAPP_WEBHOOK_VERIFY_TOKEN),
      graphVersion: /^v\d{2}\.\d$/.test(v) ? v : 'v24.0',
    },
    email: { from: clean(env.EMAIL_FROM), replyTo: clean(env.EMAIL_REPLY_TO) },
  }
}

export const envValue = (ie: IntegrationEnv, name: string) => clean(ie.raw[name])

/** The public origin for redirect and webhook URLs: SITE_URL when set, else the origin of the current request. */
export function publicOrigin(ie: IntegrationEnv, request: Request): string {
  if (ie.siteUrl) return ie.siteUrl
  const u = new URL(request.url)
  const proto = request.headers.get('x-forwarded-proto') ?? u.protocol.replace(':', '')
  const host = request.headers.get('x-forwarded-host') ?? u.host
  return `${proto}://${host}`
}
