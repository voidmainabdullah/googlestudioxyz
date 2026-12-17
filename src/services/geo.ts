import type { CrmRecord, Field, Module } from '#/types'

/**
 * Pure geo helpers for the Map view. No network and no API key: coordinates come from the record itself
 * (a "lat, lng" text field, a latitude + longitude number pair, an address carrying lat/lng) or, failing that,
 * from the built-in gazetteer of major cities and countries below. Rendering projects them with the standard
 * web-mercator maths, so the same numbers line up with OpenStreetMap tiles.
 */

export interface LatLng {
  lat: number
  lng: number
}
export interface GeoPoint extends LatLng {
  id: string
  /** `coords` came from the record, `place` from the built-in city / country list (approximate) */
  source: 'coords' | 'place'
}
export interface Bounds {
  north: number
  south: number
  east: number
  west: number
}

// name -> [lat, lng]. Cities first; countries (centroids) are the coarse fallback.
const CITIES: Record<string, [number, number]> = {
  london: [51.5074, -0.1278], manchester: [53.4808, -2.2426], birmingham: [52.4862, -1.8904], leeds: [53.8008, -1.5491], glasgow: [55.8642, -4.2518], edinburgh: [55.9533, -3.1883],
  liverpool: [53.4084, -2.9916], bristol: [51.4545, -2.5879], cardiff: [51.4816, -3.1791], belfast: [54.5973, -5.9301], dublin: [53.3498, -6.2603], cork: [51.8985, -8.4756],
  paris: [48.8566, 2.3522], lyon: [45.764, 4.8357], marseille: [43.2965, 5.3698], toulouse: [43.6047, 1.4442], nice: [43.7102, 7.262], bordeaux: [44.8378, -0.5792],
  berlin: [52.52, 13.405], munich: [48.1351, 11.582], hamburg: [53.5511, 9.9937], frankfurt: [50.1109, 8.6821], cologne: [50.9375, 6.9603], stuttgart: [48.7758, 9.1829], dusseldorf: [51.2277, 6.7735],
  madrid: [40.4168, -3.7038], barcelona: [41.3851, 2.1734], valencia: [39.4699, -0.3763], seville: [37.3891, -5.9845], lisbon: [38.7223, -9.1393], porto: [41.1579, -8.6291],
  rome: [41.9028, 12.4964], milan: [45.4642, 9.19], naples: [40.8518, 14.2681], turin: [45.0703, 7.6869], florence: [43.7696, 11.2558], venice: [45.4408, 12.3155],
  amsterdam: [52.3676, 4.9041], rotterdam: [51.9244, 4.4777], brussels: [50.8503, 4.3517], antwerp: [51.2194, 4.4025], zurich: [47.3769, 8.5417], geneva: [46.2044, 6.1432], vienna: [48.2082, 16.3738],
  copenhagen: [55.6761, 12.5683], stockholm: [59.3293, 18.0686], oslo: [59.9139, 10.7522], helsinki: [60.1699, 24.9384], warsaw: [52.2297, 21.0122], krakow: [50.0647, 19.945],
  prague: [50.0755, 14.4378], budapest: [47.4979, 19.0402], bucharest: [44.4268, 26.1025], athens: [37.9838, 23.7275], istanbul: [41.0082, 28.9784], kyiv: [50.4501, 30.5234], moscow: [55.7558, 37.6173],
  'new york': [40.7128, -74.006], 'los angeles': [34.0522, -118.2437], chicago: [41.8781, -87.6298], houston: [29.7604, -95.3698], phoenix: [33.4484, -112.074], philadelphia: [39.9526, -75.1652],
  'san antonio': [29.4241, -98.4936], 'san diego': [32.7157, -117.1611], dallas: [32.7767, -96.797], austin: [30.2672, -97.7431], 'san francisco': [37.7749, -122.4194], 'san jose': [37.3382, -121.8863],
  seattle: [47.6062, -122.3321], denver: [39.7392, -104.9903], boston: [42.3601, -71.0589], miami: [25.7617, -80.1918], atlanta: [33.749, -84.388], washington: [38.9072, -77.0369],
  'las vegas': [36.1699, -115.1398], portland: [45.5152, -122.6784], detroit: [42.3314, -83.0458], minneapolis: [44.9778, -93.265], nashville: [36.1627, -86.7816], orlando: [28.5383, -81.3792],
  toronto: [43.6532, -79.3832], montreal: [45.5017, -73.5673], vancouver: [49.2827, -123.1207], calgary: [51.0447, -114.0719], ottawa: [45.4215, -75.6972],
  'mexico city': [19.4326, -99.1332], guadalajara: [20.6597, -103.3496], 'sao paulo': [-23.5505, -46.6333], 'rio de janeiro': [-22.9068, -43.1729], 'buenos aires': [-34.6037, -58.3816],
  santiago: [-33.4489, -70.6693], bogota: [4.711, -74.0721], lima: [-12.0464, -77.0428],
  tokyo: [35.6762, 139.6503], osaka: [34.6937, 135.5023], seoul: [37.5665, 126.978], beijing: [39.9042, 116.4074], shanghai: [31.2304, 121.4737], shenzhen: [22.5431, 114.0579],
  'hong kong': [22.3193, 114.1694], taipei: [25.033, 121.5654], singapore: [1.3521, 103.8198], bangkok: [13.7563, 100.5018], jakarta: [-6.2088, 106.8456], manila: [14.5995, 120.9842],
  'kuala lumpur': [3.139, 101.6869], hanoi: [21.0278, 105.8342], mumbai: [19.076, 72.8777], delhi: [28.6139, 77.209], bangalore: [12.9716, 77.5946], bengaluru: [12.9716, 77.5946],
  hyderabad: [17.385, 78.4867], chennai: [13.0827, 80.2707], kolkata: [22.5726, 88.3639], karachi: [24.8607, 67.0011], dhaka: [23.8103, 90.4125],
  dubai: [25.2048, 55.2708], 'abu dhabi': [24.4539, 54.3773], riyadh: [24.7136, 46.6753], doha: [25.2854, 51.531], 'tel aviv': [32.0853, 34.7818], jerusalem: [31.7683, 35.2137], tehran: [35.6892, 51.389],
  cairo: [30.0444, 31.2357], lagos: [6.5244, 3.3792], nairobi: [-1.2921, 36.8219], johannesburg: [-26.2041, 28.0473], 'cape town': [-33.9249, 18.4241], casablanca: [33.5731, -7.5898], accra: [5.6037, -0.187],
  sydney: [-33.8688, 151.2093], melbourne: [-37.8136, 144.9631], brisbane: [-27.4698, 153.0251], perth: [-31.9505, 115.8605], adelaide: [-34.9285, 138.6007], auckland: [-36.8485, 174.7633], wellington: [-41.2866, 174.7756],
}

const COUNTRIES: Record<string, [number, number]> = {
  'united kingdom': [54.0, -2.0], uk: [54.0, -2.0], 'great britain': [54.0, -2.0], england: [52.8, -1.5], scotland: [56.5, -4.2], wales: [52.1, -3.8], ireland: [53.4, -8.0],
  'united states': [39.8, -98.6], usa: [39.8, -98.6], us: [39.8, -98.6], 'united states of america': [39.8, -98.6], canada: [56.1, -106.3], mexico: [23.6, -102.5], brazil: [-14.2, -51.9],
  argentina: [-38.4, -63.6], chile: [-35.7, -71.5], colombia: [4.6, -74.1], peru: [-9.2, -75.0], france: [46.2, 2.2], germany: [51.2, 10.4], spain: [40.5, -3.7], portugal: [39.4, -8.2],
  italy: [41.9, 12.6], netherlands: [52.1, 5.3], belgium: [50.5, 4.5], switzerland: [46.8, 8.2], austria: [47.5, 14.6], denmark: [56.3, 9.5], sweden: [60.1, 18.6], norway: [60.5, 8.5],
  finland: [61.9, 25.7], poland: [51.9, 19.1], czechia: [49.8, 15.5], 'czech republic': [49.8, 15.5], hungary: [47.2, 19.5], romania: [45.9, 24.97], greece: [39.1, 21.8], turkey: [38.96, 35.24],
  ukraine: [48.4, 31.2], russia: [61.5, 105.3], india: [20.6, 78.96], pakistan: [30.4, 69.3], bangladesh: [23.7, 90.4], china: [35.9, 104.2], japan: [36.2, 138.3], 'south korea': [35.9, 127.8],
  singapore: [1.35, 103.8], thailand: [15.9, 100.99], vietnam: [14.1, 108.3], indonesia: [-0.8, 113.9], philippines: [12.9, 121.8], malaysia: [4.2, 101.98], australia: [-25.3, 133.8],
  'new zealand': [-40.9, 174.9], 'united arab emirates': [23.4, 53.8], uae: [23.4, 53.8], 'saudi arabia': [23.9, 45.1], israel: [31.0, 34.9], egypt: [26.8, 30.8], nigeria: [9.1, 8.7],
  kenya: [-0.02, 37.9], 'south africa': [-30.6, 22.9], morocco: [31.8, -7.1], ghana: [7.9, -1.0],
}

const norm = (s: string) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z\s]/g, ' ').replace(/\s+/g, ' ').trim()

/** a built-in city or country by name ("Leeds", "leeds, uk", "Paris France"); null when unknown */
export function lookupPlace(...parts: (string | undefined)[]): LatLng | null {
  const bits = parts.map((p) => norm(p ?? '')).filter(Boolean)
  for (const b of bits) {
    const c = CITIES[b]
    if (c) return { lat: c[0], lng: c[1] }
  }
  // "Paris France" / "123 Park Road, Leeds, UK": try each comma / word window as a city
  for (const b of bits) {
    const words = b.split(' ')
    for (let n = Math.min(3, words.length); n >= 1; n--) {
      for (let i = 0; i + n <= words.length; i++) {
        const c = CITIES[words.slice(i, i + n).join(' ')]
        if (c) return { lat: c[0], lng: c[1] }
      }
    }
  }
  for (const b of bits.slice().reverse()) {
    const c = COUNTRIES[b]
    if (c) return { lat: c[0], lng: c[1] }
  }
  return null
}

export const validLat = (n: number) => Number.isFinite(n) && n >= -90 && n <= 90
export const validLng = (n: number) => Number.isFinite(n) && n >= -180 && n <= 180

/** "51.5074, -0.1278" · "51.5074 -0.1278" · {lat, lng} · {latitude, longitude} · [lat, lng] */
export function parseLatLng(v: unknown): LatLng | null {
  if (v == null || v === '') return null
  if (typeof v === 'string') {
    const m = v.trim().match(/^(-?\d+(?:\.\d+)?)\s*[,;\s]\s*(-?\d+(?:\.\d+)?)$/)
    if (!m) return null
    const lat = Number(m[1])
    const lng = Number(m[2])
    return validLat(lat) && validLng(lng) ? { lat, lng } : null
  }
  if (Array.isArray(v) && v.length === 2 && v.every((x) => typeof x === 'number')) {
    return validLat(v[0] as number) && validLng(v[1] as number) ? { lat: v[0] as number, lng: v[1] as number } : null
  }
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>
    const lat = Number(o.lat ?? o.latitude)
    const lng = Number(o.lng ?? o.lon ?? o.long ?? o.longitude)
    if (o.lat != null || o.latitude != null) return validLat(lat) && validLng(lng) ? { lat, lng } : null
  }
  return null
}

const LAT_NAME = /^(lat|latitude)$|(^|[^a-z])lat(itude)?($|[^a-z])/i
const LNG_NAME = /^(lng|lon|long|longitude)$|(^|[^a-z])(lng|lon|long|longitude)($|[^a-z])/i
const GEO_TEXT_NAME = /location|coordinates?|coords|geo|position|place|city|town/i

/** fields that can place a record on a map */
export function locationFields(m: Module): Field[] {
  return m.fields.filter((f) => f.type === 'address' || (f.type === 'number' && LAT_NAME.test(`${f.name} ${f.label}`)) || ((f.type === 'shortText' || f.type === 'longText') && GEO_TEXT_NAME.test(`${f.name} ${f.label}`)))
}

/** the longitude number field that pairs with a latitude number field */
export function guessLngField(m: Module, geo?: Field): Field | undefined {
  if (geo && geo.type !== 'number') return undefined
  return m.fields.find((f) => f.type === 'number' && f.id !== geo?.id && LNG_NAME.test(`${f.name} ${f.label}`))
}

export function pickGeoField(m: Module, id?: string): Field | undefined {
  const all = locationFields(m)
  return all.find((f) => f.id === id) ?? all.find((f) => f.type === 'number') ?? all.find((f) => f.type === 'address') ?? all[0]
}

export function pointFor(m: Module, r: CrmRecord, geo: Field, lng?: Field): (LatLng & { source: 'coords' | 'place' }) | null {
  const raw = r.data[geo.id]
  if (geo.type === 'number') {
    const lngField = lng ?? guessLngField(m, geo)
    if (!lngField) return null
    const lat = Number(raw)
    const ln = Number(r.data[lngField.id])
    if (raw == null || raw === '' || r.data[lngField.id] == null || r.data[lngField.id] === '') return null
    return validLat(lat) && validLng(ln) ? { lat, lng: ln, source: 'coords' } : null
  }
  const direct = parseLatLng(raw)
  if (direct) return { ...direct, source: 'coords' }
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const a = raw as Record<string, unknown>
    const place = lookupPlace(String(a.city ?? ''), [a.city, a.state, a.country].filter(Boolean).join(' '), String(a.street ?? ''), String(a.country ?? ''))
    return place ? { ...place, source: 'place' } : null
  }
  if (typeof raw === 'string' && raw.trim()) {
    const place = lookupPlace(raw, ...raw.split(','))
    return place ? { ...place, source: 'place' } : null
  }
  return null
}

/** every record that can be placed, plus the ones that cannot (so the view can say how many are missing a location) */
export function geoPoints(m: Module, records: CrmRecord[], geo: Field | undefined, lng?: Field): { points: GeoPoint[]; unlocated: CrmRecord[] } {
  if (!geo) return { points: [], unlocated: records }
  const points: GeoPoint[] = []
  const unlocated: CrmRecord[] = []
  for (const r of records) {
    const p = pointFor(m, r, geo, lng)
    if (p) points.push({ id: r.id, ...p })
    else unlocated.push(r)
  }
  return { points, unlocated }
}

export const inBounds = (p: LatLng, b: Bounds) => {
  const latOk = p.lat <= b.north && p.lat >= b.south
  const lngOk = b.west <= b.east ? p.lng >= b.west && p.lng <= b.east : p.lng >= b.west || p.lng <= b.east
  return latOk && lngOk
}

/** the points inside the visible map window (the list beside the map follows the pan / zoom) */
export const geoFilter = <T extends LatLng>(points: T[], b: Bounds): T[] => points.filter((p) => inBounds(p, b))

// ---- web mercator ------------------------------------------------------------------------------------------------

export const TILE = 256
export const MAX_LAT = 85.0511

export function project(p: LatLng, zoom: number): { x: number; y: number } {
  const scale = TILE * 2 ** zoom
  const lat = Math.max(-MAX_LAT, Math.min(MAX_LAT, p.lat))
  const sin = Math.sin((lat * Math.PI) / 180)
  return { x: ((p.lng + 180) / 360) * scale, y: (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * scale }
}

export function unproject(x: number, y: number, zoom: number): LatLng {
  const scale = TILE * 2 ** zoom
  const lng = (x / scale) * 360 - 180
  const n = Math.PI - (2 * Math.PI * y) / scale
  return { lat: (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n))), lng }
}

export function boundsOf(center: LatLng, zoom: number, width: number, height: number): Bounds {
  const c = project(center, zoom)
  const nw = unproject(c.x - width / 2, c.y - height / 2, zoom)
  const se = unproject(c.x + width / 2, c.y + height / 2, zoom)
  return { north: nw.lat, south: se.lat, west: nw.lng, east: se.lng }
}

/** a centre and zoom that show every point inside a width x height viewport */
export function fitView(points: LatLng[], width: number, height: number, pad = 48, maxZoom = 15): { center: LatLng; zoom: number } {
  if (!points.length) return { center: { lat: 20, lng: 0 }, zoom: 1 }
  const lats = points.map((p) => p.lat)
  const lngs = points.map((p) => p.lng)
  const box = { n: Math.max(...lats), s: Math.min(...lats), e: Math.max(...lngs), w: Math.min(...lngs) }
  const center = { lat: (box.n + box.s) / 2, lng: (box.e + box.w) / 2 }
  for (let z = maxZoom; z >= 0; z--) {
    const a = project({ lat: box.n, lng: box.w }, z)
    const b = project({ lat: box.s, lng: box.e }, z)
    if (Math.abs(b.x - a.x) <= width - pad * 2 && Math.abs(b.y - a.y) <= height - pad * 2) return { center, zoom: z }
  }
  return { center, zoom: 0 }
}

export interface Cluster extends LatLng {
  key: string
  ids: string[]
}

/** greedy pixel-distance clustering at a zoom level: points closer than `radius` px merge into one marker */
export function clusterPoints(points: GeoPoint[], zoom: number, radius = 42): Cluster[] {
  const out: (Cluster & { x: number; y: number })[] = []
  for (const p of points) {
    const px = project(p, zoom)
    const hit = out.find((c) => Math.hypot(c.x - px.x, c.y - px.y) <= radius)
    if (hit) {
      const n = hit.ids.length
      hit.x = (hit.x * n + px.x) / (n + 1)
      hit.y = (hit.y * n + px.y) / (n + 1)
      hit.ids.push(p.id)
      const c = unproject(hit.x, hit.y, zoom)
      hit.lat = c.lat
      hit.lng = c.lng
    } else out.push({ key: p.id, ids: [p.id], lat: p.lat, lng: p.lng, x: px.x, y: px.y })
  }
  return out.map(({ x: _x, y: _y, ...c }) => c)
}

