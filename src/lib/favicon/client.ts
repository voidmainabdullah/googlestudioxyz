import { getAccessToken, isSupabaseConfigured, missingSupabaseVars } from '#/genius/auth/authStore'
import { getPref, resetPref, setPref } from '#/lib/prefs/userPrefs'
import { faviconProxyPath, siteDomain } from './url'

/**
 * Browser side of the favicon fetcher: asks the same-origin proxy (with the session token), caches the answer per domain
 * for this page load, and applies the user's manual overrides (saved with their preferences).
 */
export type FaviconResult =
  | { status: 'ok'; src: string; overridden?: boolean }
  | { status: 'none' }
  | { status: 'setup_required'; missing: string[] }
  | { status: 'signed_out' }

const cache = new Map<string, Promise<FaviconResult>>()
const OVERRIDES = 'favicon-overrides'
const SCOPE = 'account'

export function faviconOverrides(): Record<string, string> {
  return getPref<Record<string, string>>(SCOPE, OVERRIDES, {})
}

export function setFaviconOverride(website: string, src: string | null) {
  const d = siteDomain(website)
  if (!d) return
  const next = { ...faviconOverrides() }
  if (src) next[d] = src
  else delete next[d]
  if (Object.keys(next).length) setPref(SCOPE, OVERRIDES, next)
  else resetPref(SCOPE, OVERRIDES)
}

/** A manual icon must be an https image URL or a small inline image. */
export function validOverride(src: string): string | undefined {
  const s = src.trim()
  if (/^data:image\/(png|x-icon|vnd\.microsoft\.icon|gif|jpeg|webp|svg\+xml);base64,[A-Za-z0-9+/=]+$/.test(s)) return s.length <= 96_000 ? undefined : 'That image is too large (keep it under 64 KB).'
  try {
    const u = new URL(s)
    return u.protocol === 'https:' ? undefined : 'Use an https:// image address.'
  } catch {
    return 'Enter an image address (https://…) or upload a small image.'
  }
}

async function fetchThroughProxy(website: string): Promise<FaviconResult> {
  if (!isSupabaseConfigured()) return { status: 'setup_required', missing: missingSupabaseVars() }
  const token = await getAccessToken()
  if (!token) return { status: 'signed_out' }
  let res: Response
  try {
    res = await fetch(faviconProxyPath(website), { headers: { authorization: `Bearer ${token}` } })
  } catch {
    return { status: 'none' }
  }
  if (res.status === 503) {
    const body = (await res.json().catch(() => ({}))) as { code?: string; missing?: string[] }
    if (body.code === 'setup_required') return { status: 'setup_required', missing: body.missing ?? [] }
  }
  if (res.status === 401) return { status: 'signed_out' }
  if (!res.ok || !(res.headers.get('content-type') ?? '').startsWith('image/')) return { status: 'none' }
  return { status: 'ok', src: URL.createObjectURL(await res.blob()) }
}

/** The icon for a website: the manual override when there is one, else the fetched favicon (cached per domain). */
export function loadFavicon(website: string): Promise<FaviconResult> {
  const d = siteDomain(website)
  if (!d) return Promise.resolve({ status: 'none' })
  const own = faviconOverrides()[d]
  if (own) return Promise.resolve({ status: 'ok', src: own, overridden: true })
  let p = cache.get(d)
  if (!p) {
    p = fetchThroughProxy(website)
    cache.set(d, p)
    // a transient "signed out" answer must not stick for the whole session
    void p.then((r) => { if (r.status === 'signed_out') cache.delete(d) })
  }
  return p
}

export function forgetFavicon(website: string) {
  const d = siteDomain(website)
  if (d) cache.delete(d)
}
