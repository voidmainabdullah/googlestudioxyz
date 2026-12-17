import { extractIconLinks, isIconType, normalizeWebsite } from '#/lib/favicon/url'

/**
 * Server side of the favicon proxy: finds a site's icon (declared <link rel=icon>, then /favicon.ico) and returns the
 * bytes. Every hop is re-validated (public http/https hosts only), redirects are followed by hand, and reads are capped.
 */
const MAX_HTML = 256 * 1024
const MAX_ICON = 512 * 1024
const TIMEOUT_MS = 5000
const MAX_REDIRECTS = 3
const UA = 'Mozilla/5.0 (compatible; Zedue-FaviconFetcher/1.0)'

export interface FetchedIcon {
  bytes: Uint8Array
  contentType: string
  source: string
}

async function readCapped(res: Response, max: number): Promise<Uint8Array | null> {
  const declared = Number(res.headers.get('content-length') ?? 0)
  if (declared > max) return null
  if (!res.body) return new Uint8Array(await res.arrayBuffer()).slice(0, max)
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > max) {
      void reader.cancel()
      return null
    }
    chunks.push(value)
  }
  const out = new Uint8Array(total)
  let at = 0
  for (const c of chunks) {
    out.set(c, at)
    at += c.byteLength
  }
  return out
}

/** fetch that only ever talks to public web hosts, following at most a few redirects itself. */
export async function safeFetch(url: string, accept: string, f: typeof fetch = fetch): Promise<{ res: Response; url: URL } | null> {
  let current = normalizeWebsite(url)
  for (let hop = 0; current && hop <= MAX_REDIRECTS; hop++) {
    let res: Response
    try {
      res = await f(current.toString(), { redirect: 'manual', headers: { accept, 'user-agent': UA }, signal: AbortSignal.timeout(TIMEOUT_MS) })
    } catch {
      return null
    }
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location')
      if (!loc) return null
      try {
        current = normalizeWebsite(new URL(loc, current).toString())
      } catch {
        return null
      }
      continue
    }
    return res.ok ? { res, url: current } : null
  }
  return null
}

const looksLikeIcon = (b: Uint8Array) =>
  (b[0] === 0x89 && b[1] === 0x50) || // png
  (b[0] === 0x00 && b[1] === 0x00 && (b[2] === 0x01 || b[2] === 0x02)) || // ico / cur
  (b[0] === 0x47 && b[1] === 0x49) || // gif
  (b[0] === 0xff && b[1] === 0xd8) || // jpeg
  (b[0] === 0x52 && b[1] === 0x49) || // webp (RIFF)
  /^\s*(<\?xml|<svg)/i.test(new TextDecoder().decode(b.slice(0, 64)))

async function fetchIcon(href: string, f: typeof fetch): Promise<FetchedIcon | null> {
  if (href.startsWith('data:')) return null
  const got = await safeFetch(href, 'image/avif,image/webp,image/png,image/svg+xml,image/*;q=0.8,*/*;q=0.5', f)
  if (!got) return null
  const bytes = await readCapped(got.res, MAX_ICON)
  if (!bytes || bytes.byteLength < 16 || !looksLikeIcon(bytes)) return null
  let type = got.res.headers.get('content-type') ?? ''
  if (!isIconType(type)) {
    // plenty of servers send favicon.ico as text/plain or octet-stream: trust the bytes instead
    type = bytes[0] === 0x89 ? 'image/png' : bytes[0] === 0x00 ? 'image/x-icon' : bytes[0] === 0x47 ? 'image/gif' : bytes[0] === 0xff ? 'image/jpeg' : bytes[0] === 0x52 ? 'image/webp' : 'image/svg+xml'
  }
  return { bytes, contentType: type.split(';')[0]!.trim(), source: got.url.toString() }
}

/** The best icon for a website, or null when the site has none we can reach. */
export async function findFavicon(website: string, f: typeof fetch = fetch): Promise<FetchedIcon | null> {
  const site = normalizeWebsite(website)
  if (!site) return null
  const origin = new URL('/', site)
  const page = await safeFetch(site.toString(), 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5', f)
  const candidates: string[] = []
  if (page && /html|xml/i.test(page.res.headers.get('content-type') ?? 'text/html')) {
    const raw = await readCapped(page.res, MAX_HTML).catch(() => null)
    if (raw) candidates.push(...extractIconLinks(new TextDecoder().decode(raw), page.url).map((l) => l.href).slice(0, 4))
  }
  candidates.push(new URL('/favicon.ico', page?.url ?? origin).toString())
  if (page && page.url.origin !== origin.origin) candidates.push(new URL('/favicon.ico', origin).toString())
  for (const href of [...new Set(candidates)]) {
    const icon = await fetchIcon(href, f)
    if (icon) return icon
  }
  return null
}
