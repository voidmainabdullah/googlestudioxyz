import { api, ApiFailure } from '#/lib/api'

/** POST /api/crm and /api/crm-migrate (see src/server/crm/service.ts for the operations). */
export const crmCall = <T = Record<string, unknown>>(body: Record<string, unknown>) => api<T & { ok: true }>('/api/crm', { body })
export const migrateCall = <T = Record<string, unknown>>(body: Record<string, unknown>) => api<T & { ok: true }>('/api/crm-migrate', { body })

export type Unavailable =
  /** no database for this app (Supabase env or migrations missing): the app keeps working from browser storage */
  | { kind: 'local'; message: string; missing?: string[] }
  /** the server or the network is down for now: retry later, keep local changes */
  | { kind: 'offline'; message: string }
  /** the session ended */
  | { kind: 'auth'; message: string }

/** What a failed call means for syncing; `null` = an ordinary error about this one request. */
export function unavailable(e: unknown): Unavailable | null {
  if (!(e instanceof ApiFailure)) return { kind: 'offline', message: e instanceof Error ? e.message : 'The server could not be reached.' }
  if (e.code === 'setup_required') return { kind: 'local', message: e.message, missing: Array.isArray(e.data.missing) ? (e.data.missing as string[]) : undefined }
  if (e.code === 'database_not_ready') return { kind: 'local', message: e.message }
  if (e.status === 0 || e.status === 502 || e.status === 503 || e.status === 504 || e.code === 'auth_unavailable' || e.code === 'rate_limited') return { kind: 'offline', message: e.message }
  if (e.status === 401) return { kind: 'auth', message: e.message }
  return null
}
