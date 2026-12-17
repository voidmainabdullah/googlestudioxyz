import { createFileRoute } from '@tanstack/react-router'
import { readServerEnv } from '#/genius/server/env'
import { activeProvider, getAdapter } from '#/server/billing'
import { adminClient } from '#/server/context'
import { crmRespond } from '#/server/crm/http'
import { primeRuntimeConfig, readConfig } from '#/server/env'
import { billingEventHandler } from '#/server/execution/handlers'
import { drain } from '#/server/execution/queue'
import { ApiError, setupRequired } from '#/server/http'
import { safeEqual } from '#/server/scheduling/status'

/** Server-only PGMQ consumer. Call from a scheduler with `Authorization: Bearer <CRON_SECRET>`. Browsers get 401. */
const run = ({ request }: { request: Request }) =>
  crmRespond(async () => {
    await primeRuntimeConfig()
    const env = readServerEnv()
    const secret = (env.CRON_SECRET ?? '').trim()
    if (!secret) throw setupRequired(['CRON_SECRET'])
    const got = (request.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '').trim()
    if (!safeEqual(got, secret)) throw new ApiError(401, 'unauthorized', 'Send the CRON_SECRET as a bearer token.')
    const admin = adminClient(readConfig())
    const adapter = getAdapter(activeProvider(env))
    if (!adapter) throw new ApiError(503, 'billing_not_configured', 'Unknown BILLING_PROVIDER.')
    const result = await drain(admin, { 'billing.event': billingEventHandler(admin, adapter) })
    const depth = await admin.rpc('zedue_queue_depth')
    return { ok: true, ...result, queues: depth.data ?? null }
  })

export const Route = createFileRoute('/api/queue-drain')({ server: { handlers: { GET: run, POST: run } } })
