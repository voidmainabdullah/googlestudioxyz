import { getAccessToken, getSupabase, isSupabaseConfigured } from '#/genius/auth/authStore'

/** Error from one of our /api routes. `code` is the stable machine code from the server (see server/http.ts). */
export class ApiFailure extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public data: Record<string, any> = {},
  ) {
    super(message)
  }
  get setupRequired() { return this.code === 'setup_required' || this.code === 'ai_not_configured' }
}

const FRIENDLY: Record<string, string> = {
  unauthorized: 'Your session has ended. Please sign in again.',
  forbidden: 'You do not have access to that.',
  feature_unavailable: 'That feature is not included in your plan.',
  insufficient_credits: 'You do not have enough credits for that.',
  quota_exceeded: 'You have run out of storage space.',
  limit_reached: 'You have reached the limit for your plan.',
  rate_limited: 'Too many requests. Wait a few seconds and try again.',
}

/** Authenticated JSON call. Refreshes an expired token once; if the session is really gone, signs the user out (they see "session expired"). */
export async function api<T = any>(path: string, opts: { method?: string; body?: unknown; form?: FormData; signal?: AbortSignal } = {}): Promise<T> {
  const send = async () => {
    const token = await getAccessToken()
    const headers: Record<string, string> = {}
    if (token) headers.authorization = `Bearer ${token}`
    let body: BodyInit | undefined
    if (opts.form) body = opts.form
    else if (opts.body !== undefined) {
      headers['content-type'] = 'application/json'
      body = JSON.stringify(opts.body)
    }
    // never serve an account / owner / credits response from the browser HTTP cache: a saved change must show on the next read
    return fetch(path, { method: opts.method ?? (body ? 'POST' : 'GET'), headers, body, signal: opts.signal, cache: 'no-store' })
  }
  let res: Response
  try {
    res = await send()
    if (res.status === 401 && isSupabaseConfigured()) {
      const { data } = await getSupabase().auth.refreshSession()
      if (data.session) res = await send()
      else void getSupabase().auth.signOut()
    }
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') throw e
    throw new ApiFailure(0, 'network', 'Could not reach the server. Check your connection and try again.')
  }
  let data: Record<string, any> = {}
  try {
    data = await res.json()
  } catch {
    /* non-JSON body */
  }
  if (!res.ok || data.ok === false) {
    const code = String(data.code ?? (res.status === 401 ? 'unauthorized' : res.status === 403 ? 'forbidden' : 'error'))
    throw new ApiFailure(res.status, code, String(data.message ?? FRIENDLY[code] ?? 'Something went wrong. Please try again.'), data)
  }
  return data as T
}

/** Public (no auth) JSON call, e.g. the pricing page. */
export async function publicApi<T = any>(path: string): Promise<T> {
  let res: Response
  try {
    res = await fetch(path, { cache: 'no-store' })
  } catch {
    throw new ApiFailure(0, 'network', 'Could not reach the server. Check your connection and try again.')
  }
  let data: Record<string, any> = {}
  try {
    data = await res.json()
  } catch {
    /* ignore */
  }
  if (!res.ok || data.ok === false) throw new ApiFailure(res.status, String(data.code ?? 'error'), String(data.message ?? 'Something went wrong. Please try again.'), data)
  return data as T
}

export const errorMessage = (e: unknown) => (e instanceof ApiFailure ? e.message : e instanceof Error ? e.message : 'Something went wrong.')
