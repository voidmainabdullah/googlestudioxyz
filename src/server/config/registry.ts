import { z } from 'zod'

/**
 * Every environment variable Zedue reads, with how it may be managed. Built from the variables the code actually references
 * (readConfig, readIntegrationEnv, crmPayments, mail/provider, meetings/providers, genius/server/handlers, genius/ai/models).
 *
 * management:
 * - dynamic:    the owner may set an encrypted override in /owner; it wins over the deployment value for new requests.
 * - platform:   injected by the Whop runtime (reserved). Shown with its source, never overridden or shadowed.
 * - bootstrap:  needed before the override store can be read or trusted (database access, the encryption key, who is owner).
 *               Set only as deployment secrets (`whop apps secrets`), never through the self-service form.
 * - deployment: build-time or host-level values (public Vite variables, local test switches, per-isolate quotas).
 */
export type Management = 'dynamic' | 'platform' | 'bootstrap' | 'deployment'
export type ConfigGroup = 'gemini' | 'model' | 'whop' | 'billing' | 'email' | 'meta' | 'google' | 'zoom' | 'stripe' | 'zendesk' | 'scheduling' | 'site' | 'supabase' | 'security'
export type TestKind = 'gemini' | 'model' | 'whop_api' | 'whop_webhook'

export interface ConfigKeyDef {
  key: string
  group: ConfigGroup
  label: string
  description: string
  secret: boolean
  /** required for the feature named in requiredFor to work */
  required: boolean
  requiredFor?: string
  management: Management
  /** validates a value before it is stored; returns the normalised value */
  schema?: z.ZodType<string, string>
  test?: TestKind
  /** what stops working when this value is removed */
  dependents: string[]
  /** keys the code reads when this one is empty (e.g. CRM_WHOP_API_KEY falls back to WHOP_API_KEY) */
  fallbackTo?: string[]
  note?: string
}

export const GROUP_LABELS: Record<ConfigGroup, string> = {
  gemini: 'Gemini provider',
  model: 'Model configuration',
  whop: 'Whop API and company',
  billing: 'Whop billing and webhooks',
  email: 'Email',
  meta: 'Meta / WhatsApp',
  google: 'Google Calendar / Meet',
  zoom: 'Zoom',
  stripe: 'Stripe',
  zendesk: 'Zendesk',
  scheduling: 'Scheduling',
  site: 'Site',
  supabase: 'Supabase',
  security: 'Security and ownership',
}

const trimmed = z.string().trim()
const token = (min: number, max = 512) => trimmed.min(min, `Must be at least ${min} characters.`).max(max, `Must be at most ${max} characters.`).regex(/^\S+$/, 'Must not contain spaces or line breaks.')
const intIn = (min: number, max: number) =>
  trimmed.regex(/^\d+$/, 'Must be a whole number.').refine((v) => Number(v) >= min && Number(v) <= max, `Must be between ${min.toLocaleString('en-US')} and ${max.toLocaleString('en-US')}.`).transform((v) => String(Number(v)))
const numIn = (min: number, max: number) =>
  trimmed.regex(/^\d+(\.\d+)?$/, 'Must be a number.').refine((v) => Number(v) >= min && Number(v) <= max, `Must be between ${min} and ${max}.`).transform((v) => String(Number(v)))
const httpsUrl = trimmed.max(300).url('Must be a full URL.').refine((v) => /^https:\/\//.test(v), 'Must start with https://.').transform((v) => v.replace(/\/+$/, ''))
/** a Gemini model id; whether the provider actually serves it is checked separately (validateModels) */
export const MODEL_ID_RE = /^gemini-[a-z0-9][a-z0-9.\-]{1,60}$/
const modelId = trimmed.regex(MODEL_ID_RE, 'Must be a Gemini model id such as gemini-3.5-flash.')
const bizId = trimmed.regex(/^biz_[A-Za-z0-9]{4,40}$/, 'Must be a Whop company id (biz_…).')
const webhookSecret = token(16, 300).refine((v) => !v.startsWith('whsec_') || /^[A-Za-z0-9+/=_-]{16,}$/.test(v.slice(6)), 'A whsec_ secret must be followed by base64 text.')
const emailAddress = trimmed.max(200).refine((v) => /^[^<>@\s]+@[^<>@\s]+\.[^<>@\s]+$/.test(v) || /^[^<>]{1,100}<[^<>@\s]+@[^<>@\s]+\.[^<>@\s]+>$/.test(v), 'Must be an email address or "Name <address>".')
const digits = (label: string) => trimmed.regex(/^\d{5,25}$/, `Must be a numeric ${label}.`)

const dyn = (d: Omit<ConfigKeyDef, 'management' | 'dependents'> & { dependents?: string[] }): ConfigKeyDef => ({ management: 'dynamic', dependents: [], ...d })
const fixed = (management: Exclude<Management, 'dynamic'>, d: Omit<ConfigKeyDef, 'management' | 'dependents' | 'schema' | 'test'> & { dependents?: string[] }): ConfigKeyDef => ({ management, dependents: [], ...d })

const AI = ['Genius chat', 'Studio (/genius)', 'AI memory and embeddings']

export const CONFIG_REGISTRY: readonly ConfigKeyDef[] = [
  // ---- Gemini
  dyn({ key: 'GEMINI_API_KEY', group: 'gemini', label: 'Gemini API key', description: 'Google AI Studio key used for every model call.', secret: true, required: true, requiredFor: 'AI features', schema: token(20, 200).regex(/^[A-Za-z0-9_\-.~]+$/, 'Must contain only letters, numbers, - _ . and ~.'), test: 'gemini', dependents: AI }),
  fixed('deployment', { key: 'GEMINI_BASE_URL', group: 'gemini', label: 'Gemini base URL (local mocks)', description: 'Only honoured for http://localhost mock servers in local tests.', secret: false, required: false }),
  fixed('deployment', { key: 'GEMINI_RPM_LIMIT', group: 'gemini', label: 'Requests per minute limit', description: 'Client-side Gemini rate budget. Read once per server isolate.', secret: false, required: false, note: 'Read once per server isolate, so it is a deployment setting.' }),
  fixed('deployment', { key: 'GEMINI_TPM_LIMIT', group: 'gemini', label: 'Tokens per minute limit', description: 'Client-side Gemini token budget. Read once per server isolate.', secret: false, required: false, note: 'Read once per server isolate, so it is a deployment setting.' }),
  fixed('deployment', { key: 'GEMINI_RPD_LIMIT', group: 'gemini', label: 'Requests per day limit', description: 'Client-side Gemini daily budget. Read once per server isolate.', secret: false, required: false, note: 'Read once per server isolate, so it is a deployment setting.' }),

  // ---- model settings (all optional; empty means the built-in default)
  dyn({ key: 'GEMINI_MODEL', group: 'model', label: 'Genius chat model', description: 'Model for Genius chat. Default: the built-in Studio model.', secret: false, required: false, schema: modelId, test: 'model', dependents: ['Genius chat'] }),
  dyn({ key: 'GENIUS_MODEL_FAST', group: 'model', label: 'Studio fast model', description: 'Model for quick Studio steps.', secret: false, required: false, schema: modelId, test: 'model', dependents: ['Studio (/genius)'] }),
  dyn({ key: 'GENIUS_MODEL_STRONG', group: 'model', label: 'Studio strong model', description: 'Model for designing and repairing in Studio.', secret: false, required: false, schema: modelId, test: 'model', dependents: ['Studio (/genius)'] }),
  dyn({
    key: 'GENIUS_MODEL_FALLBACKS', group: 'model', label: 'Fallback models', description: 'Comma-separated models tried in order when a model\'s daily quota is used up.', secret: false, required: false, test: 'model',
    schema: trimmed.max(400).transform((v) => v.split(',').map((x) => x.trim()).filter(Boolean)).refine((xs) => xs.length > 0 && xs.length <= 8, 'List 1 to 8 models.').refine((xs) => xs.every((x) => MODEL_ID_RE.test(x)), 'Every entry must be a Gemini model id.').transform((xs) => [...new Set(xs)].join(',')),
  }),
  dyn({ key: 'GEMINI_TEMPERATURE', group: 'model', label: 'Temperature', description: 'Sampling temperature for Genius chat (0–2). Default 0.2.', secret: false, required: false, schema: numIn(0, 2) }),
  dyn({ key: 'GEMINI_MAX_OUTPUT_TOKENS', group: 'model', label: 'Max output tokens', description: 'Output token room per Genius reply (256–32,768). Default 8,192.', secret: false, required: false, schema: intIn(256, 32_768) }),
  dyn({ key: 'GEMINI_TIMEOUT_MS', group: 'model', label: 'Request timeout (ms)', description: 'Time allowed for one Genius model request (5,000–120,000 ms). Default 60,000.', secret: false, required: false, schema: intIn(5_000, 120_000) }),
  dyn({ key: 'GENIUS_MAX_RETRIES', group: 'model', label: 'Retries', description: 'Studio retries for transient model failures (0–6). Default 1.', secret: false, required: false, schema: intIn(0, 6) }),
  dyn({ key: 'GENIUS_INPUT_TOKEN_BUDGET', group: 'model', label: 'Input token budget', description: 'Largest prompt Studio sends in one request (2,000–1,000,000 tokens). Default 120,000.', secret: false, required: false, schema: intIn(2_000, 1_000_000) }),
  dyn({ key: 'GENIUS_TIMEOUT_SCALE', group: 'model', label: 'Studio timeout scale', description: 'Multiplies Studio\'s per-step timeouts (0.1–5). Default 1.', secret: false, required: false, schema: numIn(0.1, 5) }),
  fixed('deployment', { key: 'GENIUS_E2E_NO_AUTH', group: 'model', label: 'End-to-end test switch', description: 'Local test switch that skips sign-in. Must never be set on a published site.', secret: false, required: false, note: 'Can never be set from /owner.' }),

  // ---- Whop
  fixed('platform', { key: 'WHOP_API_KEY', group: 'whop', label: 'Whop API key (runtime binding)', description: 'Reserved binding injected by the Whop runtime. Used when CRM_WHOP_API_KEY is empty.', secret: true, required: false, dependents: ['CRM payment links', 'Whop checkout configurations'], note: 'Managed by the Whop platform. Zedue never overrides it; set CRM_WHOP_API_KEY to use a different key.' }),
  dyn({ key: 'CRM_WHOP_API_KEY', group: 'whop', label: 'Whop API key (Zedue)', description: 'Company API key used for payment links and checkout configurations. Wins over the runtime WHOP_API_KEY.', secret: true, required: false, schema: token(10, 300), test: 'whop_api', fallbackTo: ['WHOP_API_KEY'], dependents: ['CRM payment links', 'Whop checkout configurations', 'Whop connector'] }),
  dyn({ key: 'WHOP_COMPANY_ID', group: 'whop', label: 'Whop company id', description: 'The Whop business (biz_…) payment links are created for.', secret: false, required: false, requiredFor: 'CRM payment links', schema: bizId, test: 'whop_api', dependents: ['CRM payment links'] }),
  dyn({ key: 'CRM_WHOP_COMPANY_ID', group: 'whop', label: 'Whop company id (CRM override)', description: 'Optional company id for CRM payment links. Falls back to WHOP_COMPANY_ID.', secret: false, required: false, schema: bizId, test: 'whop_api', fallbackTo: ['WHOP_COMPANY_ID'], dependents: ['CRM payment links'] }),
  dyn({ key: 'WHOP_WEBHOOK_SECRET', group: 'billing', label: 'Whop webhook secret (billing)', description: 'Verifies /api/billing/webhook deliveries (Standard Webhooks signature).', secret: true, required: true, requiredFor: 'subscriptions and plan credits', schema: webhookSecret, test: 'whop_webhook', dependents: ['Subscription billing webhook', 'CRM payment webhook (fallback)'] }),
  dyn({ key: 'WHOP_CRM_WEBHOOK_SECRET', group: 'billing', label: 'Whop webhook secret (CRM payments)', description: 'Verifies /api/crm-payment-webhook deliveries. Falls back to WHOP_WEBHOOK_SECRET.', secret: true, required: false, schema: webhookSecret, test: 'whop_webhook', fallbackTo: ['WHOP_WEBHOOK_SECRET'], dependents: ['CRM payment webhook'] }),
  dyn({ key: 'BILLING_PROVIDER', group: 'billing', label: 'Billing provider', description: 'Which billing adapter handles checkout and webhooks. Default: whop.', secret: false, required: false, schema: trimmed.toLowerCase().refine((v) => v === 'whop', 'The only billing provider available is whop.'), dependents: ['Checkout', 'Billing webhook'] }),
  dyn({ key: 'BILLING_MANAGE_URL', group: 'billing', label: 'Manage-subscription URL', description: 'Where "Manage subscription" sends customers. Default: Whop memberships.', secret: false, required: false, schema: httpsUrl }),

  // ---- email
  dyn({ key: 'EMAIL_FROM', group: 'email', label: 'From address', description: 'Sender for booking and automation emails.', secret: false, required: false, requiredFor: 'email', schema: emailAddress, dependents: ['Booking emails', 'Email automations'] }),
  dyn({ key: 'EMAIL_REPLY_TO', group: 'email', label: 'Reply-to address', description: 'Optional reply-to for outgoing email.', secret: false, required: false, schema: emailAddress }),
  dyn({ key: 'EMAIL_PROVIDER', group: 'email', label: 'Email provider', description: 'Forces one provider when several keys are set (resend, sendgrid, postmark, mailgun).', secret: false, required: false, schema: trimmed.toLowerCase().refine((v) => ['resend', 'sendgrid', 'postmark', 'mailgun'].includes(v), 'Must be resend, sendgrid, postmark or mailgun.') }),
  dyn({ key: 'RESEND_API_KEY', group: 'email', label: 'Resend API key', description: 'Sends email through Resend.', secret: true, required: false, schema: token(10, 200), dependents: ['Booking emails', 'Email automations'] }),
  dyn({ key: 'SENDGRID_API_KEY', group: 'email', label: 'SendGrid API key', description: 'Sends email through SendGrid.', secret: true, required: false, schema: token(10, 200), dependents: ['Booking emails', 'Email automations'] }),
  dyn({ key: 'POSTMARK_SERVER_TOKEN', group: 'email', label: 'Postmark server token', description: 'Sends email through Postmark.', secret: true, required: false, schema: token(10, 200), dependents: ['Booking emails', 'Email automations'] }),
  dyn({ key: 'MAILGUN_API_KEY', group: 'email', label: 'Mailgun API key', description: 'Sends email through Mailgun.', secret: true, required: false, schema: token(10, 200), dependents: ['Mailgun connector'] }),
  dyn({ key: 'MAILGUN_DOMAIN', group: 'email', label: 'Mailgun domain', description: 'Sending domain configured in Mailgun.', secret: false, required: false, schema: trimmed.regex(/^[a-z0-9.-]+\.[a-z]{2,}$/i, 'Must be a domain name.'), dependents: ['Mailgun connector'] }),
  dyn({ key: 'MAILGUN_REGION', group: 'email', label: 'Mailgun region', description: 'us or eu.', secret: false, required: false, schema: trimmed.toLowerCase().refine((v) => v === 'us' || v === 'eu', 'Must be us or eu.') }),
  dyn({ key: 'MAILGUN_WEBHOOK_SIGNING_KEY', group: 'email', label: 'Mailgun webhook signing key', description: 'Verifies Mailgun inbound routes.', secret: true, required: false, schema: token(10, 200), dependents: ['Mailgun inbound email'] }),

  // ---- Meta / WhatsApp
  dyn({ key: 'META_APP_ID', group: 'meta', label: 'Meta app id', description: 'Public Meta app id for WhatsApp Embedded Signup.', secret: false, required: false, schema: digits('app id'), dependents: ['WhatsApp'] }),
  dyn({ key: 'META_APP_SECRET', group: 'meta', label: 'Meta app secret', description: 'Verifies WhatsApp webhooks and exchanges signup codes.', secret: true, required: false, schema: token(16, 200), dependents: ['WhatsApp'] }),
  dyn({ key: 'WHATSAPP_EMBEDDED_SIGNUP_CONFIG_ID', group: 'meta', label: 'Embedded Signup config id', description: 'Public configuration id for WhatsApp Embedded Signup.', secret: false, required: false, schema: digits('configuration id'), dependents: ['WhatsApp'] }),
  dyn({ key: 'WHATSAPP_WEBHOOK_VERIFY_TOKEN', group: 'meta', label: 'WhatsApp webhook verify token', description: 'Token Meta echoes when it verifies the webhook URL.', secret: true, required: false, schema: token(8, 200), dependents: ['WhatsApp webhook'] }),
  dyn({ key: 'META_GRAPH_API_VERSION', group: 'meta', label: 'Graph API version', description: 'Such as v24.0.', secret: false, required: false, schema: trimmed.regex(/^v\d{2}\.\d$/, 'Must look like v24.0.') }),

  // ---- Google / Zoom
  dyn({ key: 'GOOGLE_CLIENT_ID', group: 'google', label: 'Google OAuth client id', description: 'OAuth client for Google Calendar and Meet.', secret: false, required: false, schema: trimmed.regex(/^[\w.-]+\.apps\.googleusercontent\.com$/, 'Must end with .apps.googleusercontent.com.'), dependents: ['Google Calendar / Meet'] }),
  dyn({ key: 'GOOGLE_CLIENT_SECRET', group: 'google', label: 'Google OAuth client secret', description: 'Secret for the Google OAuth client.', secret: true, required: false, schema: token(10, 200), dependents: ['Google Calendar / Meet'] }),
  dyn({ key: 'ZOOM_CLIENT_ID', group: 'zoom', label: 'Zoom client id', description: 'OAuth client for Zoom meetings.', secret: false, required: false, schema: token(8, 100), dependents: ['Zoom'] }),
  dyn({ key: 'ZOOM_CLIENT_SECRET', group: 'zoom', label: 'Zoom client secret', description: 'Secret for the Zoom OAuth client.', secret: true, required: false, schema: token(10, 200), dependents: ['Zoom'] }),

  // ---- other integrations read from the environment
  dyn({ key: 'STRIPE_SECRET_KEY', group: 'stripe', label: 'Stripe secret key', description: 'Stripe connector for payment links.', secret: true, required: false, schema: token(20, 300).regex(/^(sk|rk)_(test|live)_/, 'Must start with sk_ or rk_.'), dependents: ['Stripe connector'] }),
  dyn({ key: 'STRIPE_WEBHOOK_SECRET', group: 'stripe', label: 'Stripe webhook secret', description: 'Verifies Stripe webhook deliveries.', secret: true, required: false, schema: token(16, 300), dependents: ['Stripe webhooks'] }),
  dyn({ key: 'ZENDESK_SUBDOMAIN', group: 'zendesk', label: 'Zendesk subdomain', description: 'yourcompany in yourcompany.zendesk.com.', secret: false, required: false, schema: trimmed.regex(/^[a-z0-9][a-z0-9-]{0,62}$/i, 'Must be the subdomain only.') }),
  dyn({ key: 'ZENDESK_EMAIL', group: 'zendesk', label: 'Zendesk agent email', description: 'Agent email used with the API token.', secret: false, required: false, schema: emailAddress }),
  dyn({ key: 'ZENDESK_API_TOKEN', group: 'zendesk', label: 'Zendesk API token', description: 'API token for the Zendesk connector.', secret: true, required: false, schema: token(10, 200), dependents: ['Zendesk connector'] }),
  dyn({ key: 'ZENDESK_WEBHOOK_SIGNING_SECRET', group: 'zendesk', label: 'Zendesk webhook signing secret', description: 'Verifies Zendesk webhooks.', secret: true, required: false, schema: token(10, 200), dependents: ['Zendesk webhooks'] }),

  // ---- scheduling / site
  dyn({ key: 'CRON_SECRET', group: 'scheduling', label: 'Cron secret', description: 'Bearer token for POST /api/booking-reminders and POST /api/crm-outbox.', secret: true, required: false, requiredFor: 'booking reminders and CRM event delivery', schema: token(24, 200), dependents: ['Booking reminders', 'CRM event outbox'] }),
  dyn({ key: 'CRM_WEBHOOK_SECRET', group: 'scheduling', label: 'CRM webhook signing secret', description: 'Signs outgoing CRM event webhooks (x-zedue-signature: sha256=HMAC of the body).', secret: true, required: false, requiredFor: 'CRM event webhooks', schema: token(24, 200), dependents: ['CRM event webhooks'] }),
  dyn({ key: 'SITE_URL', group: 'site', label: 'Site URL', description: 'Public origin for OAuth redirects and webhook URLs. Default: the request origin.', secret: false, required: false, schema: httpsUrl, dependents: ['OAuth redirects', 'Webhook URLs'] }),

  // ---- bootstrap and build-time
  fixed('bootstrap', { key: 'SUPABASE_URL', group: 'supabase', label: 'Supabase URL (server)', description: 'Server-side Supabase URL. Falls back to the public URL.', secret: false, required: false }),
  fixed('bootstrap', { key: 'SUPABASE_ANON_KEY', group: 'supabase', label: 'Supabase anon key (server)', description: 'Server-side anon key. Falls back to the public key.', secret: false, required: false }),
  fixed('bootstrap', { key: 'SUPABASE_SERVICE_ROLE_KEY', group: 'supabase', label: 'Supabase service role key', description: 'Server database access. Needed to read the runtime configuration itself.', secret: true, required: true, requiredFor: 'the backend' }),
  fixed('deployment', { key: 'VITE_SUPABASE_URL', group: 'supabase', label: 'Supabase URL (public, build time)', description: 'Bundled into the browser build.', secret: false, required: true, requiredFor: 'sign-in' }),
  fixed('deployment', { key: 'VITE_SUPABASE_ANON_KEY', group: 'supabase', label: 'Supabase anon key (public, build time)', description: 'Bundled into the browser build.', secret: false, required: true, requiredFor: 'sign-in' }),
  fixed('deployment', { key: 'VITE_SUPABASE_PUBLISHABLE_KEY', group: 'supabase', label: 'Supabase publishable key (public, build time)', description: 'Alternative to the anon key, bundled into the browser build.', secret: false, required: false }),
  fixed('bootstrap', { key: 'INTEGRATIONS_ENCRYPTION_KEY', group: 'security', label: 'Encryption key', description: 'Root key that encrypts integration credentials and these runtime settings (32+ characters).', secret: true, required: true, requiredFor: 'saving settings in /owner' }),
  fixed('bootstrap', { key: 'INTEGRATIONS_ENCRYPTION_KEY_PREVIOUS', group: 'security', label: 'Previous encryption key', description: 'Set while rotating the root key so values sealed with the old key stay readable.', secret: true, required: false }),
  fixed('bootstrap', { key: 'OWNER_EMAILS', group: 'security', label: 'Owner emails', description: 'Verified emails that are granted the owner role on first sign-in.', secret: false, required: false }),
]

const BY_KEY = new Map(CONFIG_REGISTRY.map((d) => [d.key, d]))

export const getKeyDef = (key: string): ConfigKeyDef | undefined => BY_KEY.get(key)
export const isDynamicKey = (key: string) => BY_KEY.get(key)?.management === 'dynamic'
export const DYNAMIC_KEYS: readonly string[] = CONFIG_REGISTRY.filter((d) => d.management === 'dynamic').map((d) => d.key)

export type KeyClass = 'dynamic' | 'platform' | 'bootstrap' | 'deployment' | 'unknown'
/** How a key name is treated by the update endpoints. Anything that is not 'dynamic' is refused. */
export function classifyKey(key: string): KeyClass {
  return BY_KEY.get(key)?.management ?? 'unknown'
}

export function refusalReason(key: string): string | null {
  switch (classifyKey(key)) {
    case 'dynamic':
      return null
    case 'platform':
      return `${key} is a reserved Whop runtime binding. Zedue does not override it; manage it in Whop.`
    case 'bootstrap':
      return `${key} is a bootstrap setting. Change it as a deployment secret (whop apps secrets), not here.`
    case 'deployment':
      return `${key} is a deployment setting and cannot be changed from /owner.`
    default:
      return `${key} is not a setting Zedue uses.`
  }
}

/** Validates and normalises one value for a dynamic key. */
export function validateValue(key: string, raw: string): { ok: true; value: string } | { ok: false; error: string } {
  const def = BY_KEY.get(key)
  if (!def || def.management !== 'dynamic') return { ok: false, error: refusalReason(key) ?? 'Not allowed.' }
  if (typeof raw !== 'string') return { ok: false, error: 'Must be text.' }
  if (raw.length > 4096) return { ok: false, error: 'The value is too long.' }
  if (/[\u0000-\u001f\u007f]/.test(raw.trim())) return { ok: false, error: 'The value contains control characters.' }
  if (!raw.trim()) return { ok: false, error: 'The value is empty. Use Remove to clear a setting.' }
  const parsed = (def.schema ?? token(1, 4096)).safeParse(raw)
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? 'The value is not valid.' }
  return { ok: true, value: parsed.data }
}
