import { api, ApiFailure } from '#/lib/api'

/**
 * Client side of POST /api/genius-execute. The browser never executes anything: it asks for a plan, shows it, and sends back the
 * exact operations and plan hash the person approved. Everything else (grant, runtime, permissions, read-back) is the server's.
 */
export interface ServerAction { id: string; type: string; dependsOn: string[]; status: string; error?: string }
export interface ServerPlan {
  route: 'read' | 'write' | 'conversation'
  lifecycle: string
  ok: boolean
  response: string
  planHash?: string
  ops?: unknown[]
  runId?: string
  runtime?: string
  presentation?: unknown
  actions: ServerAction[]
  /** which specialist agents worked on the request and what each did (only when more than one was involved) */
  agents?: ServerAgent[]
}
export interface ServerAgent { id: string; agent: string; label: string; status: string; detail: string; opIds: string[] }

const KEY = 'genius.serverExecution'
/** On by default, so Genius Studio and Genius Core share one execution path. The caller falls back to the browser builder when the server path is unavailable (see serverPathUnavailable); '0' opts out. */
export const serverExecutionEnabled = (): boolean => {
  // only a browser runs the server path (no storage means a script or test environment, which keeps the in-process builder)
  try { return typeof localStorage !== 'undefined' && localStorage.getItem(KEY) !== '0' } catch { return false }
}
export const setServerExecution = (on: boolean) => { try { if (on) localStorage.removeItem(KEY); else localStorage.setItem(KEY, '0') } catch { /* private mode */ } }

export const proposeOnServer = (workspaceId: string, request: string, history: string[], discussOnly = false) =>
  api<ServerPlan>('/api/genius-execute', { method: 'POST', body: { workspaceId, request, history: history.slice(-6), writeOnly: true, discussOnly } })
export const approveOnServer = (workspaceId: string, request: string, ops: unknown[], planHash: string) =>
  api<ServerPlan>('/api/genius-execute', { method: 'POST', body: { workspaceId, request, ops, planHash, approved: true } })
export const cancelRunOnServer = (runId: string) => api<{ ok: boolean }>('/api/genius-execute', { method: 'POST', body: { op: 'cancel', runId } })
export const runStatusOnServer = (runId: string) => api<{ run: { state: string; lifecycle: string; actions: Record<string, { status: string; error?: string }> } }>('/api/genius-execute', { method: 'POST', body: { op: 'status', runId } })

/** codes that mean "the server path is not available here": the caller falls back to the existing builder instead of failing */
export const serverPathUnavailable = (e: unknown) => e instanceof ApiFailure && (e.status === 503 || e.status === 404 || e.status === 401)
export { ApiFailure }
