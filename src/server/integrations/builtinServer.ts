import { ApiError } from '#/server/http'
import { randomToken } from './crypto'
import { EMAIL_PROVIDERS, testEmailProvider } from './email'
import { envValue, type IntegrationEnv } from './env'
import { registerConnectorServer } from './serverRegistry'
import { listConnections, logEvent, saveConnection } from './store'
import { testWhatsApp, unsubscribeWaba, type WaCredentials } from './whatsapp'
import { verifyZendesk, zendeskCredsFrom, type ZendeskCreds } from './zendesk'

/** Server hooks of the built-in connectors (descriptions live in src/lib/integrations/builtin.ts). */

// ---------------------------------------------------------------- email: enabling one provider switches the others off
for (const id of EMAIL_PROVIDERS) {
  registerConnectorServer(id, {
    test: async ({ ie }) => ({ detail: await testEmailProvider(id, ie) }),
    connect: async ({ ctx, ie, existing }) => {
      const detail = await testEmailProvider(id, ie)
      for (const other of await listConnections(ctx.admin, ctx.userId)) {
        if (other.provider !== id && (EMAIL_PROVIDERS as readonly string[]).includes(other.provider) && other.status !== 'disconnected') {
          await saveConnection(ctx.admin, ctx.userId, other.provider, { status: 'disconnected', disconnected_at: new Date().toISOString() })
          await logEvent(ctx.admin, ctx.userId, other.provider, 'info', `Switched off: ${id} is now the email provider.`)
        }
      }
      return { accountLabel: ie.email.from, config: { inbound_key: (existing?.config as { inbound_key?: string })?.inbound_key ?? randomToken(24), test: detail } }
    },
  })
}

// ---------------------------------------------------------------- WhatsApp
registerConnectorServer('whatsapp', {
  publicConfig: (ie) => ({ appId: ie.meta.appId, configId: ie.meta.configId, graphVersion: ie.meta.graphVersion }),
  test: async ({ ctx, ie }) => testWhatsApp(ctx, ie),
  onDisconnect: async ({ ie, row, credentials }) => unsubscribeWaba(ie, row, credentials as WaCredentials | null),
})

// ---------------------------------------------------------------- Zendesk
registerConnectorServer('zendesk', {
  connect: async ({ ie, fields, existing, existingCredentials }) => {
    const creds = zendeskCredsFrom(fields, ie, existingCredentials as Partial<ZendeskCreds> | null)
    const me = await verifyZendesk(creds)
    return {
      accountLabel: `${creds.subdomain}.zendesk.com · ${me.email}`,
      externalId: creds.subdomain,
      config: { subdomain: creds.subdomain, email: creds.email, webhook_key: (existing?.config as { webhook_key?: string })?.webhook_key ?? randomToken(24), _has_api_token: true, _has_webhook_secret: !!creds.webhook_secret },
      credentials: creds as unknown as Record<string, unknown>,
    }
  },
  test: async ({ credentials }) => {
    if (!credentials) throw new ApiError(409, 'reconnect_required', 'Reconnect Zendesk.')
    const me = await verifyZendesk(credentials as unknown as ZendeskCreds)
    return { accountLabel: `${(credentials as unknown as ZendeskCreds).subdomain}.zendesk.com · ${me.email}`, detail: `Signed in as ${me.name} (${me.role}).` }
  },
})

// ---------------------------------------------------------------- calendars and meetings: name the connected account
const googleProfile = async (token: string) => {
  const res = await fetch('https://openidconnect.googleapis.com/v1/userinfo', { headers: { authorization: `Bearer ${token}` } })
  const j = (await res.json().catch(() => ({}))) as { email?: string; sub?: string }
  return { label: j.email, externalId: j.sub }
}
registerConnectorServer('google_calendar', { profile: googleProfile })
registerConnectorServer('google_meet', { profile: googleProfile })
registerConnectorServer('zoom', {
  profile: async (token) => {
    const res = await fetch('https://api.zoom.us/v2/users/me', { headers: { authorization: `Bearer ${token}` } })
    const j = (await res.json().catch(() => ({}))) as { email?: string; id?: string }
    return { label: j.email, externalId: j.id }
  },
})

// ---------------------------------------------------------------- payment providers (operator keys)
const payFail = (name: string, status: number) => new ApiError(502, 'provider_error', `${name} rejected the credentials (HTTP ${status}). Check the server key.`)

const stripeTest = async ({ ie }: { ie: IntegrationEnv }) => {
  const res = await fetch('https://api.stripe.com/v1/account', { headers: { authorization: `Bearer ${envValue(ie, 'STRIPE_SECRET_KEY')}` } })
  if (!res.ok) throw payFail('Stripe', res.status)
  const j = (await res.json().catch(() => ({}))) as { id?: string; business_profile?: { name?: string }; email?: string }
  return { accountLabel: j.business_profile?.name || j.email || j.id, detail: `Live mode: ${envValue(ie, 'STRIPE_SECRET_KEY').startsWith('sk_live_') ? 'yes' : 'no (test key)'}` }
}
registerConnectorServer('stripe', { test: stripeTest, connect: async (a) => ({ accountLabel: (await stripeTest(a)).accountLabel }) })

const paypalTest = async ({ ie }: { ie: IntegrationEnv }) => {
  const live = envValue(ie, 'PAYPAL_ENV').toLowerCase() === 'live'
  const res = await fetch(`https://api-m.${live ? '' : 'sandbox.'}paypal.com/v1/oauth2/token`, { method: 'POST', headers: { authorization: `Basic ${btoa(`${envValue(ie, 'PAYPAL_CLIENT_ID')}:${envValue(ie, 'PAYPAL_CLIENT_SECRET')}`)}`, 'content-type': 'application/x-www-form-urlencoded' }, body: 'grant_type=client_credentials' })
  if (!res.ok) throw payFail('PayPal', res.status)
  return { accountLabel: live ? 'PayPal (live)' : 'PayPal (sandbox)', detail: 'Client credentials accepted.' }
}
registerConnectorServer('paypal', { test: paypalTest, connect: async (a) => ({ accountLabel: (await paypalTest(a)).accountLabel }) })

const whopTest = async ({ ie }: { ie: IntegrationEnv }) => {
  const res = await fetch('https://api.whop.com/api/v1/plans?first=1', { headers: { authorization: `Bearer ${(envValue(ie, 'CRM_WHOP_API_KEY') || envValue(ie, 'WHOP_API_KEY'))}` } })
  if (res.status === 401 || res.status === 403) throw payFail('Whop', res.status)
  if (!res.ok) throw new ApiError(502, 'provider_error', `Whop answered HTTP ${res.status}; the key could not be confirmed.`)
  return { accountLabel: 'Whop', detail: 'API key accepted.' }
}
registerConnectorServer('whop_payments', { test: whopTest, connect: async (a) => ({ accountLabel: (await whopTest(a)).accountLabel }) })
