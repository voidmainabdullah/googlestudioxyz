import type { ExecutionProvider, ExecutionRequest, RuntimeProvider } from './provider'

/** HTTP starters for the external runtimes. Neither carries user credentials: only the run id, the plan hash and a single-use claim token. */
export interface StartPayload { runId: string; workspaceId: string; planHash: string; bootstrapToken: string; actions: { id: string; type: string; dependsOn: string[]; idempotencyKey: string }[] }
interface Cfg { url: string; token: string; fetch?: typeof fetch }

function http(name: Exclude<RuntimeProvider, 'inline'>, c: Cfg, path: string): ExecutionProvider {
  return {
    name,
    async start(req: ExecutionRequest) {
      const res = await (c.fetch ?? fetch)(`${c.url.replace(/\/$/, '')}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${c.token}` }, body: JSON.stringify(req.payload) })
      if (!res.ok) throw new Error(`${name} start failed (${res.status})`)
      const body = (await res.json()) as { id?: string; workflowId?: string }
      const id = body.id ?? body.workflowId
      if (!id) throw new Error(`${name} did not return an execution id`)
      return { providerExecutionId: id }
    },
    async cancel(id: string) {
      const res = await (c.fetch ?? fetch)(`${c.url.replace(/\/$/, '')}/cancel/${encodeURIComponent(id)}`, { method: 'POST', headers: { authorization: `Bearer ${c.token}` } })
      if (!res.ok) throw new Error(`${name} cancel failed (${res.status})`)
    },
  }
}
export const cloudflareProvider = (c: Cfg) => http('cloudflare_workflows', c, '/start')
export const temporalProvider = (c: Cfg) => http('temporal', c, '/start')

/**
 * Which runtimes are genuinely configured. A runtime is enabled only when its flag is on AND its URL and the service token exist.
 * GENIUS_RUNTIME picks the one runtime used for new runs (default inline). An unconfigured pick falls back to inline and says so.
 */
export function runtimeFromEnv(env: Record<string, string | undefined>): { flags: { cloudflare: boolean; temporal: boolean }; wanted: RuntimeProvider; note?: string } {
  const token = (env.ZEDUE_SERVICE_TOKEN ?? '').length >= 32
  const flags = { cloudflare: env.GENIUS_PROVIDER_CLOUDFLARE === '1' && !!env.CF_WORKFLOWS_URL && token, temporal: env.GENIUS_PROVIDER_TEMPORAL === '1' && !!env.TEMPORAL_STARTER_URL && token }
  const pick = env.GENIUS_RUNTIME === 'cloudflare_workflows' || env.GENIUS_RUNTIME === 'temporal' ? env.GENIUS_RUNTIME : 'inline'
  if (pick === 'cloudflare_workflows' && !flags.cloudflare) return { flags, wanted: 'inline', note: 'Cloudflare Workflows is not configured; ran inline.' }
  if (pick === 'temporal' && !flags.temporal) return { flags, wanted: 'inline', note: 'Temporal is not configured; ran inline.' }
  return { flags, wanted: pick }
}
