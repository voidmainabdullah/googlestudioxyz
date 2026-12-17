import { createFileRoute } from '@tanstack/react-router'
import { readServerEnv } from '#/genius/server/env'
import { adminClient, userClient } from '#/server/context'
import { crmRespond } from '#/server/crm/http'
import { drainOutbox, type Webhook } from '#/server/crm/outbox'
import { CrmRepository } from '#/server/crm/repository'
import { dataflowOutboxHook, retryDataflows } from '#/server/dataflow/outbox'
import { mintUserJwt } from '#/server/execution/wiring'
import { primeRuntimeConfig, readConfig } from '#/server/env'
import { ApiError, setupRequired } from '#/server/http'
import { safeEqual } from '#/server/scheduling/status'

/**
 * Drains the CRM domain-event outbox. Call it from any scheduler every minute or so with `Authorization: Bearer <CRON_SECRET>`.
 * Needs SUPABASE_SERVICE_ROLE_KEY (server only); outgoing webhooks are signed with CRM_WEBHOOK_SECRET.
 */
const run = ({ request }: { request: Request }) =>
  crmRespond(async () => {
    await primeRuntimeConfig()
    const env = readServerEnv()
    const secret = (env.CRON_SECRET ?? '').trim()
    if (!secret) throw setupRequired(['CRON_SECRET'])
    const got = (request.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '').trim()
    if (!safeEqual(got, secret)) throw new ApiError(401, 'unauthorized', 'Send the CRON_SECRET as a bearer token.')
    const admin = adminClient(readConfig())
    const webhooksFor = async (workspaceId: string): Promise<Webhook[]> => {
      const { data } = await admin.from('workspaces').select('settings').eq('id', workspaceId).maybeSingle()
      const hooks = (data?.settings as { webhooks?: unknown } | undefined)?.webhooks
      return Array.isArray(hooks) ? hooks.filter((h): h is Webhook => !!h && typeof (h as Webhook).url === 'string').slice(0, 10) : []
    }
    // data flows run before webhooks, as the member who activated each flow (needs SUPABASE_JWT_SECRET to act as them)
    const config = readConfig()
    const jwtSecret = (env.SUPABASE_JWT_SECRET ?? '').trim()
    const flowDeps = jwtSecret ? { admin, repoFor: async (userId: string) => new CrmRepository(userClient(config, await mintUserJwt(jwtSecret, userId))) } : null
    const beforeDeliver = flowDeps ? dataflowOutboxHook(flowDeps) : async (e: { workspaceId: string; type: string }) => {
      if (e.type !== 'record.created' && e.type !== 'record.updated') return { ok: true }
      const { data } = await admin.rpc('crm_dataflow_active', { p_workspace: e.workspaceId })
      // active flows cannot run without acting as their activator: keep the event for a retry instead of dropping the flows
      return Array.isArray(data) && data.length ? { ok: false, reason: 'SUPABASE_JWT_SECRET is not set; data flows cannot run' } : { ok: true }
    }
    const result = await drainOutbox(admin, { worker: `worker-${crypto.randomUUID().slice(0, 8)}`, signingSecret: (env.CRM_WEBHOOK_SECRET ?? '').trim() || undefined, webhooksFor, beforeDeliver })
    const retried = flowDeps ? await retryDataflows(flowDeps) : []
    return { ok: true, ...result, dataflowRetries: retried.map((r) => ({ flowId: r.flowId, status: r.status, attempts: r.attempts })) }
  })

export const Route = createFileRoute('/api/crm-outbox')({
  server: { handlers: { GET: run, POST: run } },
})
