/**
 * Website / favicon helpers shared by the browser and the /api/favicon proxy. Pure: no fetch, no DOM.
 */

/** "acme.com", "www.acme.com/about", "https://acme.com" -> a URL, or null when it is not a public web address. */
export function normalizeWebsite(input: unknown): URL | null {
  const raw = typeof input === 'string' ? input.trim() : ''
  if (!raw || raw.length > 2048 || /\s/.test(raw)) return null
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw.replace(/^\/+/, '')}`
  let u: URL
  try {
    u = new URL(withScheme)
  } catch {
    return null
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null
  if (u.username || u.password) return null
  if (u.port && u.port !== '80' && u.port !== '443') return null
  if (!isPublicHost(u.hostname)) return null
  return u
}

/** The registrable-looking host used as a cache / override key ("www." dropped, lower case). */
export function siteDomain(input: unknown): string | null {
  const u = normalizeWebsite(input)
  return u ? u.hostname.toLowerCase().replace(/^www\./, '') : null
}

const PRIVATE_V4: [number, number][] = [
  [0x00000000, 8], // 0.0.0.0/8
  [0x0a000000, 8], // 10/8
  [0x64400000, 10], // 100.64/10 carrier-grade NAT
  [0x7f000000, 8], // loopback
  [0xa9fe0000, 16], // link-local
  [0xac100000, 12], // 172.16/12
  [0xc0000000, 24], // 192.0.0/24
  [0xc0a80000, 16], // 192.168/16
  [0xc6120000, 15], // 198.18/15 benchmarking
  [0xe0000000, 3], // multicast + reserved
]

function v4ToInt(host: string): number | null {
  const parts = host.split('.')
  if (parts.length !== 4 || !parts.every((p) => /^\d{1,3}$/.test(p) && Number(p) <= 255)) return null
  return parts.reduce((n, p) => (n << 8) + Number(p), 0) >>> 0
}

/** Only names on the public internet: no localhost, intranet suffixes, private / loopback / link-local IPs. */
export function isPublicHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '')
  if (!h || h.length > 253) return false
  if (h === 'localhost' || h.endsWith('.localhost') || /\.(local|internal|intranet|lan|home|corp|test|invalid|example)$/.test(h)) return false
  if (h.includes(':')) {
    // IPv6 literal: refuse loopback, unspecified, unique-local, link-local and v4-mapped addresses
    return !(h === '::1' || h === '::' || /^f[cd]/.test(h) || /^fe[89ab]/.test(h) || h.startsWith('::ffff:') || h.startsWith('64:ff9b:'))
  }
  const v4 = v4ToInt(h)
  if (v4 !== null) return !PRIVATE_V4.some(([base, bits]) => (v4 >>> (32 - bits)) === (base >>> (32 - bits)))
  // bare numbers ("2130706433") and single labels never name a public site
  if (/^[\d.]+$/.test(h) || /^0x/i.test(h) || !h.includes('.')) return false
  return /^[a-z0-9.-]+$/.test(h) && !h.split('.').some((l) => !l || l.length > 63 || l.startsWith('-') || l.endsWith('-'))
}

export interface IconLink {
  href: string
  rel: string
  size: number
  type?: string
}

const attr = (tag: string, name: string): string | undefined => {
  const m = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag)
  return m ? (m[1] ?? m[2] ?? m[3]) : undefined
}

/** Icon links declared in a page's <head>, best first (a crisp PNG/SVG around 32-192px beats a 16px .ico). */
export function extractIconLinks(html: string, base: URL): IconLink[] {
  const head = html.slice(0, 200_000)
  const out: IconLink[] = []
  for (const m of head.matchAll(/<link\b[^>]*>/gi)) {
    const tag = m[0]
    const rel = (attr(tag, 'rel') ?? '').toLowerCase()
    if (!/(^|\s)(icon|shortcut icon|apple-touch-icon|apple-touch-icon-precomposed)(\s|$)/.test(rel) && !rel.split(/\s+/).includes('icon')) continue
    const href = attr(tag, 'href')
    if (!href || href.startsWith('data:') && href.length > 100_000) continue
    let abs: string
    try {
      abs = new URL(href.replace(/&amp;/g, '&'), base).toString()
    } catch {
      continue
    }
    const sizes = attr(tag, 'sizes') ?? ''
    const size = sizes === 'any' ? 256 : Math.max(0, ...sizes.split(/\s+/).map((s) => Number(s.split(/x/i)[0]) || 0))
    out.push({ href: abs, rel, size, type: attr(tag, 'type') })
  }
  const score = (l: IconLink) => {
    const s = l.size || (l.rel.includes('apple') ? 180 : 32)
    const fit = s >= 32 && s <= 192 ? 100 : s > 192 ? 80 : 40 + s
    return fit + (l.type?.includes('svg') ? 10 : 0)
  }
  return out.sort((a, b) => score(b) - score(a))
}

/** Same-origin path of the proxy for a website. */
export const faviconProxyPath = (website: string) => `/api/favicon?url=${encodeURIComponent(website)}`

/** Image types the proxy passes through. SVG is allowed but served with a locked-down CSP. */
export function isIconType(contentType: string | null | undefined): boolean {
  const t = (contentType ?? '').split(';')[0]!.trim().toLowerCase()
  return /^image\/(png|x-icon|vnd\.microsoft\.icon|ico|svg\+xml|gif|jpeg|jpg|webp|avif|bmp)$/.test(t)
}
