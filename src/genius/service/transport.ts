import type { GenerateResponse, GenerateWire, Transport, TransportFailure } from '../ai/wire'
import { getAccessToken, isSupabaseConfigured } from '../auth/authStore'
import { useAccountStore } from '#/stores/accountStore'
import { geniusHealth } from '../server/functions'

/**
 * Read a newline-delimited JSON stream: heartbeat lines (`{"hb":1}`) keep the connection alive while the model works,
 * the last line is `{"result": ...}`. `cut` is true when the connection broke before the stream ended normally (the server
 * may or may not have finished; nothing was applied either way). Exported for tests.
 */
export async function readStream(res: Response): Promise<{ result?: GenerateResponse | TransportFailure; cut: boolean; beats: number }> {
  if (!res.body) return { cut: false, beats: 0 }
  const reader = res.body.getReader()
  const dec = new TextDecoder()
  let buf = ''
  let result: GenerateResponse | TransportFailure | undefined
  let beats = 0
  let cut = false
  const take = (text: string) => {
    if (!text) return
    try {
      const o = JSON.parse(text) as { hb?: number; result?: GenerateResponse | TransportFailure }
      if (o.hb) beats += 1
      if (o.result) result = o.result
    } catch {
      /* a partial or unreadable line is ignored; the result line decides */
    }
  }
  for (;;) {
    let chunk: ReadableStreamReadResult<Uint8Array>
    try {
      chunk = await reader.read()
    } catch {
      cut = true
      break
    }
    buf += dec.decode(chunk.value, { stream: !chunk.done })
    let nl = buf.indexOf('\n')
    while (nl >= 0) {
      take(buf.slice(0, nl).trim())
      buf = buf.slice(nl + 1)
      nl = buf.indexOf('\n')
    }
    if (chunk.done) break
  }
  // a last line that arrived without its newline still counts
  take(buf.trim())
  return { result, cut, beats }
}

export async function readResultStream(res: Response): Promise<GenerateResponse | TransportFailure | undefined> {
  return (await readStream(res)).result
}

/** The real transport: a streaming POST carrying the Supabase access token as a Bearer header. */
export const httpTransport: Transport = async (req: GenerateWire): Promise<GenerateResponse | TransportFailure> => {
  const token = await getAccessToken()
  if (!token && !isSupabaseConfigured()) return { ok: false, code: 'setup_required', message: 'Setup required: sign-in is not connected (VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY). Your CRM is unchanged.', retryable: false, preservedRequest: req.variable.request }
  const out = await streamTransport(req, token ? { authorization: `Bearer ${token}` } : {}, !token)
  // credits were reserved / charged / released on the server: refresh the balance the UI shows
  void useAccountStore.getState().refresh()
  return out
}

const fail = (req: GenerateWire, code: TransportFailure['code'], message: string, retryable: boolean): TransportFailure => ({ ok: false, code, message, retryable, preservedRequest: req.variable.request })

/** What an HTTP error that is NOT our own JSON failure (a gateway page, a platform timeout) means, in plain words. */
function httpFailure(req: GenerateWire, status: number): TransportFailure {
  if (status === 413) return fail(req, 'too_large', 'That request and its context are too large to send. Try a smaller, more specific request. Your CRM is unchanged.', false)
  if (status === 429) return fail(req, 'rate_limited', 'You are sending requests too quickly. Wait a few seconds and try again. Your CRM is unchanged.', true)
  if (status === 408 || status === 504 || status === 522 || status === 524) return fail(req, 'unavailable', 'The server stopped waiting for the AI before it finished (a time limit on the connection). Nothing was changed. Try again, or ask for it in smaller parts.', true)
  if (status === 401 || status === 403) return fail(req, 'auth_required', 'Please sign in again to use Studio. Your CRM is unchanged.', false)
  if (status >= 500) return fail(req, 'unavailable', `The server had a temporary problem (HTTP ${status}). Nothing was changed. Please try again in a moment.`, true)
  return fail(req, 'unavailable', `The server could not take that request (HTTP ${status}). Your CRM is unchanged.`, false)
}

export interface StreamOptions {
  /** extra tries when the request never reached the server (offline, DNS, connection refused); default 1 */
  connectRetries?: number
  /** wait before such a retry; tests pass 0 */
  retryDelayMs?: number
}

/**
 * `fetchImpl`/`base` are injectable so the stream can be tested end to end without a browser.
 * A request that fails BEFORE the server answered is retried once: nothing was started, so it cannot duplicate work or charge.
 * A stream that breaks AFTER the server began is never silently re-sent (that could run the model twice); the person gets a specific
 * message and a Retry button, and the server releases the reserved credits when the connection is gone.
 */
export async function streamTransport(req: GenerateWire, headers: Record<string, string>, requireToken = false, fetchImpl: typeof fetch = fetch, base = '', opts: StreamOptions = {}): Promise<GenerateResponse | TransportFailure> {
  if (requireToken) return fail(req, 'auth_required', 'Please sign in to use Studio. Your CRM is unchanged.', false)
  const tries = 1 + Math.max(0, opts.connectRetries ?? 1)
  let res: Response | undefined
  for (let i = 0; i < tries; i++) {
    try {
      res = await fetchImpl(`${base}/api/genius-generate`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(req) })
      break
    } catch {
      if (i < tries - 1) await new Promise((r) => setTimeout(r, opts.retryDelayMs ?? 1200))
    }
  }
  if (!res) return fail(req, 'unavailable', 'Could not reach the server. Check your internet connection and try again. Your CRM is unchanged.', true)
  try {
    if (res.headers.get('content-type')?.includes('application/json')) return (await res.json()) as TransportFailure
    if (!res.ok) return httpFailure(req, res.status)
    const { result, cut, beats } = await readStream(res)
    if (result) return result
    if (cut || beats > 0) return fail(req, 'unavailable', 'The connection dropped while the AI was still working, so its answer was lost. Nothing was changed. Press Retry to ask again.', true)
    return fail(req, 'unavailable', 'The connection closed before the AI answered. Nothing was changed. Please try again.', true)
  } catch {
    return fail(req, 'unavailable', 'The answer from the server could not be read. Nothing was changed. Please try again.', true)
  }
}

export async function fetchHealth() {
  const token = await getAccessToken()
  return geniusHealth({ data: {}, headers: token ? { authorization: `Bearer ${token}` } : undefined })
}
