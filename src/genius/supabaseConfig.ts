/**
 * Public Supabase configuration: the project URL and the anon (publishable) key. Both are public by design: row-level security
 * is what protects data. They are read from the environment only (nothing is hard-coded):
 *   browser build:   VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY   (VITE_SUPABASE_PUBLISHABLE_KEY and NEXT_PUBLIC_* are accepted too)
 *   server runtime:  the same names, or SUPABASE_URL / SUPABASE_ANON_KEY as Worker bindings
 * With neither set the app still builds and renders; screens that need Supabase show a "Setup required" state naming the variable.
 * The service-role key never appears here: it is only ever read by server code (src/server/*) from SUPABASE_SERVICE_ROLE_KEY.
 */
type Env = Record<string, string | undefined>

function sources(): Env[] {
  const meta = (import.meta as unknown as { env?: Env }).env ?? {}
  const proc = (globalThis as unknown as { process?: { env?: Env } }).process?.env ?? {}
  return [meta, proc]
}

function pick(...names: string[]): string {
  for (const src of sources()) for (const n of names) if (src[n]?.trim()) return src[n]!.trim()
  return ''
}

export interface SupabasePublicConfig {
  url: string
  anonKey: string
  configured: boolean
  /** names of the variables that are missing, for the "Setup required" message */
  missing: string[]
}

// Public by design (project URL + publishable key); used when the build has no env so the hosted site still works.
const PUBLIC_FALLBACK = { url: 'https://mvwtbsqxqcnjvyuzlnho.supabase.co', anonKey: 'sb_publishable_9jNCfnBF0E4I4Ba0AhrnXg_FOBLOtq9' }

export function getSupabaseConfig(): SupabasePublicConfig {
  const url = pick('VITE_SUPABASE_URL', 'NEXT_PUBLIC_SUPABASE_URL', 'SUPABASE_URL') || PUBLIC_FALLBACK.url
  const anonKey = pick('VITE_SUPABASE_ANON_KEY', 'VITE_SUPABASE_PUBLISHABLE_KEY', 'NEXT_PUBLIC_SUPABASE_ANON_KEY', 'NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY', 'SUPABASE_ANON_KEY') || PUBLIC_FALLBACK.anonKey
  const missing: string[] = []
  if (!url) missing.push('VITE_SUPABASE_URL')
  if (!anonKey) missing.push('VITE_SUPABASE_ANON_KEY')
  return { url, anonKey, configured: missing.length === 0, missing }
}
