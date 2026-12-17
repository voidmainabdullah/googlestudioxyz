import { standardWebhookSignature, verifyStandardWebhook } from '#/lib/billingEvents'
import { MODEL_ID_RE } from './registry'

/**
 * Connectivity checks for owner-managed settings. Every check is read-only: Gemini lists or reads a model (no tokens spent),
 * Whop retrieves the company (or lists one plan when no company id is known), and a webhook secret signs and verifies a synthetic
 * event locally with the same Standard Webhooks code the live webhook uses. Messages never include the credential.
 */
export interface TestResult {
  ok: boolean
  message: string
  /** extra facts that are safe to show (model count, company name) */
  detail?: Record<string, string | number | boolean>
}

const GEMINI = 'https://generativelanguage.googleapis.com/v1beta'
const WHOP = 'https://api.whop.com/api/v1'
const TIMEOUT_MS = 10_000

async function timed(f: typeof fetch, url: string, init: RequestInit): Promise<Response> {
  const ctl = new AbortController()
  const t = setTimeout(() => ctl.abort(), TIMEOUT_MS)
  try {
    return await f(url, { ...init, signal: ctl.signal })
  } finally {
    clearTimeout(t)
  }
}

const unreachable = (who: string, e: unknown): TestResult => ({ ok: false, message: e instanceof Error && e.name === 'AbortError' ? `${who} did not answer within ${TIMEOUT_MS / 1000} s.` : `Could not reach ${who}.` })

export async function testGeminiKey(apiKey: string, f: typeof fetch = fetch, model?: string): Promise<TestResult> {
  if (!apiKey) return { ok: false, message: 'No Gemini API key is configured.' }
  try {
    const res = await timed(f, `${GEMINI}/models?pageSize=50`, { headers: { 'x-goog-api-key': apiKey } })
    if (res.status === 400 || res.status === 401 || res.status === 403) return { ok: false, message: res.status === 403 ? 'Gemini refused the key (no permission for the Generative Language API).' : 'Gemini rejected the key.' }
    if (res.status === 429) return { ok: false, message: 'Gemini accepted the request but is rate limiting this key right now. Try again in a minute.' }
    if (!res.ok) return { ok: false, message: `Gemini answered HTTP ${res.status}.` }
    const body = (await res.json().catch(() => ({}))) as { models?: { name?: string }[] }
    const count = body.models?.length ?? 0
    if (model) {
      const m = await testGeminiModel(apiKey, model, f)
      if (!m.ok) return { ok: false, message: `The key works, but ${m.message}`, detail: { models: count } }
    }
    return { ok: true, message: 'Gemini accepted the key.', detail: { models: count } }
  } catch (e) {
    return unreachable('Gemini', e)
  }
}

export async function testGeminiModel(apiKey: string, model: string, f: typeof fetch = fetch): Promise<TestResult> {
  if (!MODEL_ID_RE.test(model)) return { ok: false, message: `${model} is not a Gemini model id.` }
  if (!apiKey) return { ok: false, message: 'a Gemini API key is needed to check the model.' }
  try {
    const res = await timed(f, `${GEMINI}/models/${encodeURIComponent(model)}`, { headers: { 'x-goog-api-key': apiKey } })
    if (res.status === 404) return { ok: false, message: `the model ${model} is not available to this key.` }
    if (!res.ok) return { ok: false, message: `checking ${model} failed (HTTP ${res.status}).` }
    const body = (await res.json().catch(() => ({}))) as { supportedGenerationMethods?: string[] }
    if (body.supportedGenerationMethods && !body.supportedGenerationMethods.includes('generateContent')) return { ok: false, message: `${model} does not support text generation.` }
    return { ok: true, message: `${model} is available.` }
  } catch (e) {
    return unreachable('Gemini', e)
  }
}

export async function testWhopApi(apiKey: string, companyId: string | undefined, f: typeof fetch = fetch): Promise<TestResult> {
  if (!apiKey) return { ok: false, message: 'No Whop API key is configured (CRM_WHOP_API_KEY or the runtime WHOP_API_KEY).' }
  const headers = { authorization: `Bearer ${apiKey}`, accept: 'application/json' }
  try {
    if (companyId) {
      const res = await timed(f, `${WHOP}/companies/${encodeURIComponent(companyId)}`, { headers })
      if (res.status === 401) return { ok: false, message: 'Whop rejected the API key.' }
      if (res.status === 403) return { ok: false, message: `The API key has no access to company ${companyId}.` }
      if (res.status === 404) return { ok: false, message: `Whop has no company ${companyId} visible to this key.` }
      if (!res.ok) return { ok: false, message: `Whop answered HTTP ${res.status}.` }
      const body = (await res.json().catch(() => ({}))) as { title?: string; name?: string; id?: string }
      return { ok: true, message: `Whop accepted the key and can read ${body.title || body.name || companyId}.`, detail: { company: body.title || body.name || companyId } }
    }
    const res = await timed(f, `${WHOP}/plans?first=1`, { headers })
    if (res.status === 401 || res.status === 403) return { ok: false, message: 'Whop rejected the API key.' }
    if (!res.ok) return { ok: false, message: `Whop answered HTTP ${res.status}.` }
    return { ok: true, message: 'Whop accepted the key. Set WHOP_COMPANY_ID to also check company access.' }
  } catch (e) {
    return unreachable('Whop', e)
  }
}

/** Signs a synthetic event with the secret and verifies it with the live verifier; also checks a wrong signature is refused. */
export async function testWebhookSecret(secret: string): Promise<TestResult> {
  if (!secret) return { ok: false, message: 'No webhook secret is configured.' }
  try {
    const id = `msg_selftest_${crypto.randomUUID()}`
    const ts = String(Math.floor(Date.now() / 1000))
    const body = JSON.stringify({ id: `evt_selftest`, type: 'genicrm.self_test', data: {} })
    const sig = await standardWebhookSignature(secret, id, ts, body)
    const good = await verifyStandardWebhook({ secret, headers: { id, timestamp: ts, signature: `v1,${sig}` }, body })
    const bad = await verifyStandardWebhook({ secret, headers: { id, timestamp: ts, signature: `v1,${sig}` }, body: `${body} ` })
    if (!good.ok) return { ok: false, message: 'The secret could not verify its own signature.' }
    if (bad.ok) return { ok: false, message: 'The verifier accepted a tampered body. Do not use this secret.' }
    return { ok: true, message: 'Signature self-test passed. Send a test event from Whop to confirm the secret matches the dashboard.' }
  } catch {
    return { ok: false, message: 'The secret is not in a usable format (a whsec_ secret must be base64 after the prefix).' }
  }
}
