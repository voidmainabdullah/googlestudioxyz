import { readServerEnv, type ServerEnv } from '#/genius/server/env'
import { DEFAULT_STRONG, MODEL_ID } from '#/genius/ai/models'
import { getSupabaseConfig } from '#/genius/supabaseConfig'
// installs the owner runtime-configuration overlay on readServerEnv() (owner-managed values > deployment bindings, per key)
import { primeRuntimeConfig } from './config/runtime'

export type { ServerEnv }
export { readServerEnv, primeRuntimeConfig }

/** Everything the server reads from bindings. Secrets live here and nowhere in client code. */
export interface ServerConfig {
  supabaseUrl: string
  anonKey: string
  serviceRoleKey: string
  ownerEmails: string[]
  whopWebhookSecret: string
  whopApiKey: string
  billingManageUrl: string
  /**
   * Geni's model: Google Gemini only. `model` is GEMINI_MODEL, or the default Studio model when unset. The optional tuning values
   * (GEMINI_TEMPERATURE, GEMINI_MAX_OUTPUT_TOKENS, GEMINI_TIMEOUT_MS) are present only when set; Geni's defaults apply otherwise.
   */
  ai: { apiKey: string; model: string; temperature?: number; maxOutputTokens?: number; timeoutMs?: number }
  siteUrl: string
}

const clean = (v: string | undefined) => (v ?? '').trim()
/** GEMINI_MODEL when it looks like a model id, else the default Studio model. */
const modelOr = (v: string | undefined) => (MODEL_ID.test(clean(v)) ? clean(v) : DEFAULT_STRONG)
/** A number inside [min, max], or undefined (so the caller's default applies). */
const numIn = (v: string | undefined, min: number, max: number) => {
  const n = Number(clean(v))
  return clean(v) !== '' && Number.isFinite(n) && n >= min && n <= max ? n : undefined
}

function aiConfig(env: ServerEnv): ServerConfig['ai'] {
  const ai: ServerConfig['ai'] = { apiKey: clean(env.GEMINI_API_KEY), model: modelOr(env.GEMINI_MODEL) }
  const temperature = numIn(env.GEMINI_TEMPERATURE, 0, 2)
  const maxOutputTokens = numIn(env.GEMINI_MAX_OUTPUT_TOKENS, 256, 32_768)
  const timeoutMs = numIn(env.GEMINI_TIMEOUT_MS, 5_000, 120_000)
  if (temperature !== undefined) ai.temperature = temperature
  if (maxOutputTokens !== undefined) ai.maxOutputTokens = Math.round(maxOutputTokens)
  if (timeoutMs !== undefined) ai.timeoutMs = Math.round(timeoutMs)
  return ai
}

/**
 * Reads the Worker bindings NOW (call it inside a request handler, never at module load: secrets are only visible on
 * process.env once a request is running). Pass `env` to test with fixed values.
 */
export function readConfig(env: ServerEnv = readServerEnv()): ServerConfig {
  const pub = getSupabaseConfig()
  return {
    supabaseUrl: clean(env.SUPABASE_URL) || pub.url,
    anonKey: clean(env.SUPABASE_ANON_KEY) || pub.anonKey,
    serviceRoleKey: clean(env.SUPABASE_SERVICE_ROLE_KEY),
    ownerEmails: clean(env.OWNER_EMAILS).split(/[\s,;]+/).map((e) => e.toLowerCase()).filter(Boolean),
    whopWebhookSecret: clean(env.WHOP_WEBHOOK_SECRET),
    whopApiKey: clean(env.CRM_WHOP_API_KEY) || clean(env.WHOP_API_KEY),
    billingManageUrl: clean(env.BILLING_MANAGE_URL),
    ai: aiConfig(env),
    siteUrl: clean(env.SITE_URL),
  }
}

/** Names of the variables a feature still needs; empty when it is fully configured. */
export const missingForAuth = (c: ServerConfig) => [...(c.supabaseUrl ? [] : ['VITE_SUPABASE_URL']), ...(c.anonKey ? [] : ['VITE_SUPABASE_ANON_KEY'])]
export const missingForBackend = (c: ServerConfig) => [...missingForAuth(c), ...(c.serviceRoleKey ? [] : ['SUPABASE_SERVICE_ROLE_KEY'])]
/** Geni needs exactly one secret: the Gemini key (GEMINI_MODEL is optional). */
export const missingForAi = (c: ServerConfig) => (c.ai.apiKey ? [] : ['GEMINI_API_KEY'])
